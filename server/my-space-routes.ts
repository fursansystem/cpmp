import crypto from "node:crypto";
import type { Express, Request, Response } from "express";
import { and, asc, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { storage } from "./storage";
import { ensureMySpaceStage1Schema } from "../migrate_my_space_stage1";
import {
  approvalAttestations,
  auditEntityLinks,
  auditEvents,
  insertTaskSchema,
  organizationInvitations,
  paymentActivity,
  paymentBillRequests,
  paymentChargebacks,
  paymentFines,
  paymentOrders,
  paymentSubcontractorCertificates,
  permitTransactions,
  permitTransactionSteps,
  purchaseOrders,
  requestRevisions,
  requests,
  requestStatusHistory,
  subcontractorContractBoqItems,
  subcontractorContracts,
  tasks,
  teamMembers,
  updateTaskSchema,
  userTeamMembers,
  workBuckets,
  workDelegations,
  workItemOverlays,
  workflowTransitions,
  type User,
} from "@shared/schema";
import {
  MySpacePermissions,
  ProgressMatrixPermissions,
  ProjectInvitationPermissions,
  ProjectPermissions,
} from "@shared/permissions";
import {
  ALL_TASK_STATUS_VALUES,
  CHECKLIST_GATED_REQUEST_CODES,
  CRITICAL_PATH_IMPACTS,
  DELEGATION_MODES,
  REVIEW_VERDICTS,
  TASK_PRIORITIES,
  TASK_TYPES,
  type AttestationMode,
} from "@shared/my-space";
import {
  buildMySpaceStage1Payload,
  getMySpaceBadgeCount,
  invalidateMySpaceCache,
  type MySpaceCurrentUser,
} from "./my-space-service";
import { getAuditContext, recordAuditEvent } from "./audit-service";
import { notificationService } from "./notification-service";
import { notificationWss } from "./websocket";
import { webhookService } from "./webhook-service";
import { permitsService } from "./permits-service";
import { transitionCertificate } from "./progress-matrix-service";

interface Deps {
  getCurrentUserWithOrg: (req: Request) => Promise<MySpaceCurrentUser | null>;
  handleError: (res: Response, error: unknown) => any;
}

const isoDay = (d = new Date()) => d.toISOString().slice(0, 10);
const num = (v: unknown) => Number(v ?? 0) || 0;

async function resolveUserOrganizationId(userId: string): Promise<string | null> {
  const rows = await db
    .select({ organizationId: teamMembers.organizationId })
    .from(userTeamMembers)
    .innerJoin(teamMembers, eq(userTeamMembers.teamMemberId, teamMembers.id))
    .where(eq(userTeamMembers.userId, userId))
    .limit(1);
  return rows[0]?.organizationId ?? null;
}

const createMySpaceTaskSchema = z.object({
  title: z.string().trim().min(1, "عنوان المهمة مطلوب").max(300),
  description: z.string().nullable().optional(),
  isPersonal: z.boolean().optional().default(false),
  projectId: z.string().nullable().optional(),
  assignedTo: z.string().nullable().optional(),
  assigneeUserId: z.string().nullable().optional(),
  priority: z.enum(TASK_PRIORITIES).optional().default("medium"),
  criticalPathImpact: z.enum(CRITICAL_PATH_IMPACTS).optional().default("none"),
  status: z.enum(ALL_TASK_STATUS_VALUES).optional().default("not_started"),
  type: z.enum(TASK_TYPES).optional(),
  dueDate: z.string().nullable().optional(),
  discipline: z.string().nullable().optional(),
  workLocationId: z.string().nullable().optional(),
  pinnedToday: z.boolean().optional().default(false),
  bucketId: z.string().nullable().optional(),
});

const overlayPatchSchema = z.object({
  entityType: z.string().trim().min(1).max(50),
  entityId: z.string().trim().min(1).max(128),
  bucketId: z.string().nullable().optional(),
  bucketPinned: z.boolean().optional(),
  pinnedToday: z.boolean().optional(),
  personalPriority: z.enum(TASK_PRIORITIES).nullable().optional(),
  personalNote: z.string().max(4000).nullable().optional(),
  sortOrder: z.number().int().optional(),
});

const bucketCreateSchema = z.object({
  nameAr: z.string().trim().min(1).max(80),
  nameEn: z.string().trim().min(1).max(80),
  color: z.string().trim().min(1).max(24).default("blue"),
});

const bucketPatchSchema = bucketCreateSchema.partial().extend({
  sortOrder: z.number().int().optional(),
  archived: z.boolean().optional(),
});

const createDelegationSchema = z.object({
  entityType: z.string().trim().min(1).max(50),
  entityId: z.string().trim().min(1).max(128),
  mode: z.enum(DELEGATION_MODES),
  delegateUserId: z.string().trim().min(1),
  instructions: z.string().max(2000).nullable().optional(),
  dueDate: z.string().nullable().optional(),
});

const respondDelegationSchema = z.object({
  reviewVerdict: z.enum(REVIEW_VERDICTS),
  responseNote: z.string().max(2000).nullable().optional(),
});

const approvalDecideSchema = z.object({
  entityType: z.string().trim().min(1).max(50),
  entityId: z.string().trim().min(1).max(128),
  decision: z.enum(["approve", "reject"]),
  note: z.string().max(4000).nullable().optional(),
  // Optional transition target for office requests (SD, ASD, DSR, RFI, NCR, SI)
  toStepId: z.number().int().optional(),
  newStatus: z.string().optional(),
});

async function sendDirectUserNotification(params: {
  userId: string;
  title: string;
  message: string;
  projectId?: string | null;
  link?: string;
  type?: "assignment" | "approval" | "info" | "warning" | "success";
}) {
  try {
    const notif = await storage.createNotification({
      userId: params.userId,
      type: params.type || "assignment",
      title: params.title,
      message: params.message,
      isRead: false,
      projectId: params.projectId ?? null,
      link: params.link || "/my-space",
    });
    notificationWss.sendNotification(params.userId, notif);
  } catch (err) {
    console.error("[MySpace] Failed to send notification:", err);
  }
}

async function upsertOverlay(
  userId: string,
  entityType: string,
  entityId: string,
  patch: Partial<{
    bucketId: string | null;
    bucketPinned: boolean;
    pinnedToday: boolean;
    personalPriority: string | null;
    personalNote: string | null;
    sortOrder: number;
  }>
) {
  const today = isoDay();
  const [existing] = await db
    .select()
    .from(workItemOverlays)
    .where(
      and(
        eq(workItemOverlays.userId, userId),
        eq(workItemOverlays.entityType, entityType),
        eq(workItemOverlays.entityId, entityId)
      )
    )
    .limit(1);

  const nextPinnedToday = patch.pinnedToday ?? existing?.pinnedToday ?? false;
  const nextPinnedDate =
    patch.pinnedToday === true
      ? today
      : patch.pinnedToday === false
      ? null
      : existing?.pinnedTodayDate ?? null;

  if (existing) {
    const [updated] = await db
      .update(workItemOverlays)
      .set({
        bucketId: patch.bucketId !== undefined ? patch.bucketId : existing.bucketId,
        bucketPinned: patch.bucketPinned !== undefined ? patch.bucketPinned : existing.bucketPinned,
        pinnedToday: nextPinnedToday,
        pinnedTodayDate: nextPinnedDate,
        personalPriority:
          patch.personalPriority !== undefined ? patch.personalPriority : existing.personalPriority,
        personalNote: patch.personalNote !== undefined ? patch.personalNote : existing.personalNote,
        sortOrder: patch.sortOrder !== undefined ? patch.sortOrder : existing.sortOrder,
        updatedAt: new Date(),
      })
      .where(eq(workItemOverlays.id, existing.id))
      .returning();
    return updated;
  }

  const [created] = await db
    .insert(workItemOverlays)
    .values({
      userId,
      entityType,
      entityId,
      bucketId: patch.bucketId ?? null,
      bucketPinned: patch.bucketPinned ?? Boolean(patch.bucketId),
      pinnedToday: nextPinnedToday,
      pinnedTodayDate: nextPinnedDate,
      personalPriority: patch.personalPriority ?? null,
      personalNote: patch.personalNote ?? null,
      sortOrder: patch.sortOrder ?? 0,
      updatedAt: new Date(),
    })
    .returning();
  return created;
}

export function registerMySpaceRoutes(app: Express, deps: Deps) {
  // Automatically clear short-lived Stage-1 cache whenever any My Space mutation completes
  app.use("/api/my-space", (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.on("finish", () => invalidateMySpaceCache());
    }
    next();
  });

  // 1. Unified Stage-1 Payload (My Day + Workspace + Approvals + Buckets + Colleagues)
  app.get("/api/my-space/stage1", async (req: Request, res: Response) => {
    try {
      const cu = await deps.getCurrentUserWithOrg(req);
      if (!cu) return res.status(401).json({ error: "Authentication required" });
      const projectId = typeof req.query.projectId === "string" ? req.query.projectId : undefined;
      const forceRefresh = req.query.refresh === "1";
      const payload = await buildMySpaceStage1Payload(cu, { projectId, forceRefresh });
      res.json(payload);
    } catch (error) {
      deps.handleError(res, error);
    }
  });

  // 2. Lightweight Sidebar Badge Count
  app.get("/api/my-space/badge-count", async (req: Request, res: Response) => {
    try {
      const cu = await deps.getCurrentUserWithOrg(req);
      if (!cu) return res.status(401).json({ error: "Authentication required" });
      res.json(await getMySpaceBadgeCount(cu));
    } catch (error) {
      deps.handleError(res, error);
    }
  });

  // 3. Scoped Forensic Audit Timeline for Quick-Inspect Drawer
  app.get("/api/my-space/entity-timeline", async (req: Request, res: Response) => {
    try {
      const cu = await deps.getCurrentUserWithOrg(req);
      if (!cu) return res.status(401).json({ error: "Authentication required" });
      const entityType = String(req.query.entityType || "").trim();
      const entityId = String(req.query.entityId || "").trim();
      if (!entityType || !entityId) {
        return res.status(400).json({ error: "entityType and entityId are required" });
      }

      // Enforce visibility: verify item exists in user's authorized Stage-1 scope
      const payload = await buildMySpaceStage1Payload(cu);
      const visible = payload.items.find(
        (i) => i.entityType === entityType && i.entityId === entityId
      );
      if (!visible) {
        return res.status(403).json({ error: "You do not have permission to view this record's timeline" });
      }

      const canSeeCommercial = MySpacePermissions.canSeeCommercialValues(cu.user);

      // Match direct audit events or transitive entity links
      const linkRows = await db
        .select({ eventId: auditEntityLinks.eventId })
        .from(auditEntityLinks)
        .where(
          and(
            sql`LOWER(${auditEntityLinks.linkedEntityType}) = LOWER(${entityType})`,
            eq(auditEntityLinks.linkedEntityId, entityId)
          )
        )
        .limit(50);

      const linkedEventIds = linkRows.map((l) => l.eventId);
      const events = await db
        .select()
        .from(auditEvents)
        .where(
          linkedEventIds.length > 0
            ? or(
                and(
                  sql`LOWER(${auditEvents.entityType}) = LOWER(${entityType})`,
                  eq(auditEvents.entityId, entityId)
                ),
                inArray(auditEvents.id, linkedEventIds)
              )
            : and(
                sql`LOWER(${auditEvents.entityType}) = LOWER(${entityType})`,
                eq(auditEvents.entityId, entityId)
              )
        )
        .orderBy(desc(auditEvents.timestampUtc))
        .limit(40);

      const sanitized = events.map((ev) => ({
        id: ev.id,
        timestampUtc: ev.timestampUtc,
        userName: ev.userName,
        actingOnBehalfOfUserId: ev.actingOnBehalfOfUserId,
        actionType: ev.actionType,
        eventCategory: ev.eventCategory,
        eventCode: ev.eventCode,
        description: ev.description,
        workflowStage: ev.workflowStage,
        approvalStatus: ev.approvalStatus,
        riskLevel: ev.riskLevel,
        outcomeStatus: ev.outcomeStatus,
        financialDelta: canSeeCommercial ? ev.financialDelta : null,
        changedFields: (ev.changedFields || []).filter(
          (f) => canSeeCommercial || f.visibility !== "COMMERCIAL_SEALED"
        ),
      }));

      res.json({ events: sanitized });
    } catch (error) {
      deps.handleError(res, error);
    }
  });

  // 4. Create Personal or Intra-Organization Project Task
  app.post("/api/my-space/tasks", async (req: Request, res: Response) => {
    try {
      await ensureMySpaceStage1Schema();
      const cu = await deps.getCurrentUserWithOrg(req);
      if (!cu) return res.status(401).json({ error: "Authentication required" });

      const input = createMySpaceTaskSchema.parse(req.body);
      const isPersonal = input.isPersonal || input.type === "personal" || !input.projectId;

      let resolvedProjectId: string | null = null;
      let resolvedOrgId: string | null = null;
      let assignedTo: string | null = null;
      let assigneeUserId: string | null = null;

      if (isPersonal) {
        resolvedProjectId = null;
        resolvedOrgId = null;
        assigneeUserId = cu.user.id;
      } else {
        if (!input.projectId) {
          return res.status(400).json({ error: "Project is required for project tasks" });
        }
        const project = await storage.getProject(input.projectId);
        if (!project || !ProjectPermissions.canView(cu.user, project, cu.orgId)) {
          return res.status(403).json({ error: "You do not have access to this project" });
        }
        // Decision 6: Strict intra-organization isolation for project tasks
        resolvedProjectId = project.id;
        resolvedOrgId = cu.orgId ?? project.organizationId;

        if (input.assignedTo) {
          const member = await storage.getTeamMember(input.assignedTo);
          if (
            !member ||
            !MySpacePermissions.canAssignTaskToMember(cu.user, member.organizationId, cu.orgId)
          ) {
            return res.status(403).json({
              error: "يمكن إسناد مهام المشروع لأعضاء منظمتك فقط",
            });
          }
          assignedTo = member.id;
          const links = await storage.getTeamMemberUsers(member.id);
          assigneeUserId = input.assigneeUserId ?? links[0]?.userId ?? null;
        } else if (input.assigneeUserId) {
          if (input.assigneeUserId !== cu.user.id) {
            const targetOrgId = await resolveUserOrganizationId(input.assigneeUserId);
            if (!MySpacePermissions.canAssignTaskToMember(cu.user, targetOrgId, cu.orgId)) {
              return res.status(403).json({
                error: "يمكن إسناد مهام المشروع لأعضاء منظمتك فقط",
              });
            }
          }
          assigneeUserId = input.assigneeUserId;
        }
      }

      const taskPayload = insertTaskSchema.parse({
        projectId: resolvedProjectId,
        organizationId: resolvedOrgId,
        title: input.title,
        description: input.description ?? null,
        type: isPersonal ? "personal" : input.type || "project",
        visibility: isPersonal ? "private" : "org_project",
        assignedTo,
        assigneeUserId,
        createdBy: cu.user.id,
        priority: input.priority,
        criticalPathImpact: input.criticalPathImpact,
        status: input.status,
        dueDate: input.dueDate || null,
        discipline: input.discipline ?? null,
        workLocationId: input.workLocationId ?? null,
      });

      const created = await storage.createTask(taskPayload);

      if (input.pinnedToday || input.bucketId) {
        await upsertOverlay(cu.user.id, "task", created.id, {
          pinnedToday: input.pinnedToday,
          bucketId: input.bucketId ?? null,
          bucketPinned: Boolean(input.bucketId),
        });
      }

      if (!isPersonal && assigneeUserId && assigneeUserId !== cu.user.id) {
        await sendDirectUserNotification({
          userId: assigneeUserId,
          title: "مهمة جديدة مسندة إليك",
          message: created.title,
          projectId: resolvedProjectId,
          link: "/my-space?tab=workspace",
          type: "assignment",
        });
      }

      res.status(201).json(created);
    } catch (error) {
      deps.handleError(res, error);
    }
  });

  // 5. Update Task (Status / Priority / Kanban Drag / Details)
  app.patch("/api/my-space/tasks/:id", async (req: Request, res: Response) => {
    try {
      await ensureMySpaceStage1Schema();
      const cu = await deps.getCurrentUserWithOrg(req);
      if (!cu) return res.status(401).json({ error: "Authentication required" });

      const existing = await storage.getTask(req.params.id);
      if (!existing) return res.status(404).json({ error: "Task not found" });
      if (!MySpacePermissions.canMutateTask(cu.user, existing, cu.orgId)) {
        return res.status(403).json({ error: "You do not have permission to modify this task" });
      }

      const body = { ...req.body };
      if (body.assignedTo) {
        const member = await storage.getTeamMember(body.assignedTo);
        if (
          !member ||
          !MySpacePermissions.canAssignTaskToMember(cu.user, member.organizationId, cu.orgId)
        ) {
          return res.status(403).json({
            error: "يمكن إسناد مهام المشروع لأعضاء منظمتك فقط",
          });
        }
      }

      if (body.status === "completed" && existing.status !== "completed") {
        body.completedBy = cu.user.id;
      }

      const validated = updateTaskSchema.parse(body);
      const updated = await storage.updateTask(existing.id, validated);

      if (updated.sourceType === "permit_step") {
        await permitsService.applyTaskStatus(updated, cu.user.id);
      }

      res.json(updated);
    } catch (error) {
      deps.handleError(res, error);
    }
  });

  // 6. Delete Task
  app.delete("/api/my-space/tasks/:id", async (req: Request, res: Response) => {
    try {
      await ensureMySpaceStage1Schema();
      const cu = await deps.getCurrentUserWithOrg(req);
      if (!cu) return res.status(401).json({ error: "Authentication required" });

      const existing = await storage.getTask(req.params.id);
      if (!existing) return res.status(404).json({ error: "Task not found" });
      if (!MySpacePermissions.canMutateTask(cu.user, existing, cu.orgId)) {
        return res.status(403).json({ error: "You do not have permission to delete this task" });
      }

      await db
        .delete(workItemOverlays)
        .where(
          and(
            eq(workItemOverlays.entityType, "task"),
            eq(workItemOverlays.entityId, existing.id)
          )
        );
      await storage.deleteTask(existing.id);
      res.status(204).send();
    } catch (error) {
      deps.handleError(res, error);
    }
  });

  // 7. Personal Overlays (Pin to My Day, Move Bucket, Personal Note) & Clear Old Rollovers
  app.patch("/api/my-space/overlays", async (req: Request, res: Response) => {
    try {
      await ensureMySpaceStage1Schema();
      const cu = await deps.getCurrentUserWithOrg(req);
      if (!cu) return res.status(401).json({ error: "Authentication required" });

      const input = overlayPatchSchema.parse(req.body);
      if (input.bucketId) {
        const [bucket] = await db
          .select()
          .from(workBuckets)
          .where(and(eq(workBuckets.id, input.bucketId), eq(workBuckets.userId, cu.user.id)))
          .limit(1);
        if (!bucket) return res.status(404).json({ error: "Bucket not found" });
      }

      const overlay = await upsertOverlay(cu.user.id, input.entityType, input.entityId, {
        bucketId: input.bucketId,
        bucketPinned: input.bucketPinned,
        pinnedToday: input.pinnedToday,
        personalPriority: input.personalPriority,
        personalNote: input.personalNote,
        sortOrder: input.sortOrder,
      });

      res.json(overlay);
    } catch (error) {
      deps.handleError(res, error);
    }
  });

  // Decision 5: One-click unpin for rolled-over pins from previous days
  app.post("/api/my-space/overlays/clear-rollovers", async (req: Request, res: Response) => {
    try {
      await ensureMySpaceStage1Schema();
      const cu = await deps.getCurrentUserWithOrg(req);
      if (!cu) return res.status(401).json({ error: "Authentication required" });

      const today = isoDay();
      const cleared = await db
        .update(workItemOverlays)
        .set({
          pinnedToday: false,
          pinnedTodayDate: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(workItemOverlays.userId, cu.user.id),
            eq(workItemOverlays.pinnedToday, true),
            lt(workItemOverlays.pinnedTodayDate, today)
          )
        )
        .returning({ id: workItemOverlays.id });

      res.json({ clearedCount: cleared.length });
    } catch (error) {
      deps.handleError(res, error);
    }
  });

  // 8. Planner Buckets CRUD
  app.post("/api/my-space/buckets", async (req: Request, res: Response) => {
    try {
      await ensureMySpaceStage1Schema();
      const cu = await deps.getCurrentUserWithOrg(req);
      if (!cu) return res.status(401).json({ error: "Authentication required" });

      const input = bucketCreateSchema.parse(req.body);
      const [{ maxOrder }] = await db
        .select({ maxOrder: sql<number>`COALESCE(MAX(${workBuckets.sortOrder}), 90)` })
        .from(workBuckets)
        .where(eq(workBuckets.userId, cu.user.id));

      const [bucket] = await db
        .insert(workBuckets)
        .values({
          userId: cu.user.id,
          systemKey: null,
          nameAr: input.nameAr,
          nameEn: input.nameEn,
          color: input.color,
          sortOrder: Number(maxOrder || 90) + 10,
          archived: false,
        })
        .returning();

      res.status(201).json(bucket);
    } catch (error) {
      deps.handleError(res, error);
    }
  });

  app.patch("/api/my-space/buckets/:id", async (req: Request, res: Response) => {
    try {
      await ensureMySpaceStage1Schema();
      const cu = await deps.getCurrentUserWithOrg(req);
      if (!cu) return res.status(401).json({ error: "Authentication required" });

      const input = bucketPatchSchema.parse(req.body);
      const [existing] = await db
        .select()
        .from(workBuckets)
        .where(and(eq(workBuckets.id, req.params.id), eq(workBuckets.userId, cu.user.id)))
        .limit(1);
      if (!existing) return res.status(404).json({ error: "Bucket not found" });

      const [updated] = await db
        .update(workBuckets)
        .set({
          nameAr: input.nameAr ?? existing.nameAr,
          nameEn: input.nameEn ?? existing.nameEn,
          color: input.color ?? existing.color,
          sortOrder: input.sortOrder ?? existing.sortOrder,
          archived: input.archived ?? existing.archived,
        })
        .where(eq(workBuckets.id, existing.id))
        .returning();

      res.json(updated);
    } catch (error) {
      deps.handleError(res, error);
    }
  });

  app.delete("/api/my-space/buckets/:id", async (req: Request, res: Response) => {
    try {
      await ensureMySpaceStage1Schema();
      const cu = await deps.getCurrentUserWithOrg(req);
      if (!cu) return res.status(401).json({ error: "Authentication required" });

      const [existing] = await db
        .select()
        .from(workBuckets)
        .where(and(eq(workBuckets.id, req.params.id), eq(workBuckets.userId, cu.user.id)))
        .limit(1);
      if (!existing) return res.status(404).json({ error: "Bucket not found" });
      if (existing.systemKey) {
        return res.status(400).json({ error: "Cannot delete built-in default planner buckets" });
      }

      await db.delete(workBuckets).where(eq(workBuckets.id, existing.id));
      res.status(204).send();
    } catch (error) {
      deps.handleError(res, error);
    }
  });

  // 9. Supervised Delegations & Technical Reviewer Assignments
  app.post("/api/my-space/delegations", async (req: Request, res: Response) => {
    try {
      await ensureMySpaceStage1Schema();
      const cu = await deps.getCurrentUserWithOrg(req);
      if (!cu) return res.status(401).json({ error: "Authentication required" });

      const input = createDelegationSchema.parse(req.body);
      const payload = await buildMySpaceStage1Payload(cu);
      const targetItem = payload.items.find(
        (i) => i.entityType === input.entityType && i.entityId === input.entityId
      );
      if (!targetItem || !targetItem.requiresApprovalDecision) {
        return res.status(403).json({
          error: "You do not hold active decision authority on this record",
        });
      }

      const isActingViaDelegation = Boolean(
        targetItem.activeDelegation &&
          targetItem.activeDelegation.status === "active" &&
          targetItem.activeDelegation.delegateUserId === cu.user.id
      );

      const targetUserOrgId = await resolveUserOrganizationId(input.delegateUserId);
      const targetUser = await storage.getUser(input.delegateUserId);
      if (!targetUser || !targetUser.isActive) {
        return res.status(404).json({ error: "Target user not found or inactive" });
      }

      if (input.mode === "assign_reviewer") {
        if (
          !MySpacePermissions.canAssignReviewer(
            cu.user,
            targetUserOrgId,
            cu.orgId,
            input.delegateUserId
          )
        ) {
          return res.status(403).json({
            error: "يمكن تعيين المراجع الفني من داخل نفس منظمتك فقط",
          });
        }
      } else {
        // Decision 4: delegate_execution restricted to PMs & Org/Dev/Super Admins in same org, zero sub-delegation
        if (
          !MySpacePermissions.canDelegateExecutionToTarget(
            cu.user,
            payload.viewer.isProjectManager,
            targetUserOrgId,
            cu.orgId,
            input.delegateUserId,
            isActingViaDelegation
          )
        ) {
          return res.status(403).json({
            error: isActingViaDelegation
              ? "لا يُسمح بالتفويض الفرعي (Sub-delegation)"
              : "تفويض التنفيذ بالإنابة محصور بمديري المشاريع ومديري المنظمات داخل نفس المنظمة",
          });
        }

        // Enforce Separation of Duties (SoD) on the delegate!
        const delegateSod = MySpacePermissions.checkSeparationOfDuties({
          actorUserId: input.delegateUserId,
          preparerUserId: targetItem.preparerUserId,
        });
        if (!delegateSod.allowed) {
          return res.status(403).json({
            error: "تعارض فصل المهام (SoD): لا يمكن تفويض الاعتماد للشخص الذي أعدّ المعاملة",
          });
        }
      }

      // Recall any prior active delegation on this entity before creating the new one
      await db
        .update(workDelegations)
        .set({ status: "recalled", updatedAt: new Date() })
        .where(
          and(
            eq(workDelegations.entityType, input.entityType),
            eq(workDelegations.entityId, input.entityId),
            eq(workDelegations.status, "active")
          )
        );

      const [delegation] = await db
        .insert(workDelegations)
        .values({
          projectId: targetItem.projectId,
          organizationId: cu.orgId,
          entityType: input.entityType,
          entityId: input.entityId,
          entityRef: targetItem.referenceNo,
          workflowStage: targetItem.workflowStage ?? null,
          mode: input.mode,
          accountableUserId: cu.user.id,
          delegateUserId: input.delegateUserId,
          status: "active",
          instructions: input.instructions ?? null,
          dueDate: input.dueDate ? new Date(input.dueDate) : null,
        })
        .returning();

      await recordAuditEvent({
        projectId: targetItem.projectId,
        organizationId: cu.orgId,
        module: "MY_SPACE_GOVERNANCE",
        entityType: input.entityType,
        entityId: input.entityId,
        entityDisplayRef: targetItem.referenceNo,
        actionType: "UPDATE",
        eventCategory: "WORKFLOW",
        eventCode:
          input.mode === "delegate_execution"
            ? "WORKFLOW.DELEGATION.EXECUTION_ASSIGNED"
            : "WORKFLOW.DELEGATION.REVIEWER_ASSIGNED",
        description:
          input.mode === "delegate_execution"
            ? `تفويض تنفيذ الاعتماد لـ (${targetUser.fullNameArabic || targetUser.fullName}) على السجل (${targetItem.referenceNo})`
            : `تعيين مراجع فني (${targetUser.fullNameArabic || targetUser.fullName}) للسجل (${targetItem.referenceNo})`,
        workflowStage: targetItem.workflowStage ?? null,
        riskLevel: input.mode === "delegate_execution" ? "HIGH" : "MEDIUM",
        afterState: {
          delegationId: delegation.id,
          mode: delegation.mode,
          accountableUserId: delegation.accountableUserId,
          delegateUserId: delegation.delegateUserId,
        },
      });

      await sendDirectUserNotification({
        userId: input.delegateUserId,
        title:
          input.mode === "delegate_execution"
            ? "تفويض اعتماد بالإنابة"
            : "طلب مراجعة فنية لمعاملة",
        message: `${targetItem.referenceNo} — ${targetItem.title}`,
        projectId: targetItem.projectId,
        link: "/my-space?tab=approvals",
        type: "approval",
      });

      res.status(201).json(delegation);
    } catch (error) {
      deps.handleError(res, error);
    }
  });

  app.post("/api/my-space/delegations/:id/respond", async (req: Request, res: Response) => {
    try {
      await ensureMySpaceStage1Schema();
      const cu = await deps.getCurrentUserWithOrg(req);
      if (!cu) return res.status(401).json({ error: "Authentication required" });

      const input = respondDelegationSchema.parse(req.body);
      const [del] = await db
        .select()
        .from(workDelegations)
        .where(eq(workDelegations.id, req.params.id))
        .limit(1);
      if (!del) return res.status(404).json({ error: "Delegation not found" });
      if (del.delegateUserId !== cu.user.id || del.status !== "active") {
        return res.status(403).json({ error: "This review assignment is not active for you" });
      }

      const [updated] = await db
        .update(workDelegations)
        .set({
          status: "review_submitted",
          reviewVerdict: input.reviewVerdict,
          responseNote: input.responseNote ?? null,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(workDelegations.id, del.id))
        .returning();

      await recordAuditEvent({
        projectId: del.projectId,
        organizationId: del.organizationId,
        module: "MY_SPACE_GOVERNANCE",
        entityType: del.entityType,
        entityId: del.entityId,
        entityDisplayRef: del.entityRef,
        actionType: "UPDATE",
        eventCategory: "WORKFLOW",
        eventCode: "WORKFLOW.DELEGATION.REVIEW_SUBMITTED",
        description: `تقديم نتيجة المراجعة الفنية (${input.reviewVerdict === "verified" ? "مطابق فنياً" : "يوصى بتعديلات"}) على (${del.entityRef || del.entityId})`,
        workflowStage: del.workflowStage,
        riskLevel: "MEDIUM",
        afterState: {
          reviewVerdict: input.reviewVerdict,
          responseNote: input.responseNote ?? null,
        },
      });

      await sendDirectUserNotification({
        userId: del.accountableUserId,
        title: "اكتملت المراجعة الفنية للمعاملة",
        message: `${del.entityRef || ""} — ${
          input.reviewVerdict === "verified" ? "✓ تمت المراجعة الفنية" : "⚠ طلب تعديلات"
        }`,
        projectId: del.projectId,
        link: "/my-space?tab=approvals",
        type: input.reviewVerdict === "verified" ? "success" : "warning",
      });

      res.json(updated);
    } catch (error) {
      deps.handleError(res, error);
    }
  });

  app.post("/api/my-space/delegations/:id/recall", async (req: Request, res: Response) => {
    try {
      await ensureMySpaceStage1Schema();
      const cu = await deps.getCurrentUserWithOrg(req);
      if (!cu) return res.status(401).json({ error: "Authentication required" });

      const [del] = await db
        .select()
        .from(workDelegations)
        .where(eq(workDelegations.id, req.params.id))
        .limit(1);
      if (!del) return res.status(404).json({ error: "Delegation not found" });
      if (del.accountableUserId !== cu.user.id && cu.user.role !== "super_admin") {
        return res.status(403).json({ error: "Only the delegator can recall this delegation" });
      }

      const [recalled] = await db
        .update(workDelegations)
        .set({ status: "recalled", updatedAt: new Date() })
        .where(eq(workDelegations.id, del.id))
        .returning();

      await recordAuditEvent({
        projectId: del.projectId,
        organizationId: del.organizationId,
        module: "MY_SPACE_GOVERNANCE",
        entityType: del.entityType,
        entityId: del.entityId,
        entityDisplayRef: del.entityRef,
        actionType: "UPDATE",
        eventCategory: "WORKFLOW",
        eventCode: "WORKFLOW.DELEGATION.RECALLED",
        description: `سحب التفويض / المراجعة على السجل (${del.entityRef || del.entityId})`,
        riskLevel: "MEDIUM",
      });

      res.json(recalled);
    } catch (error) {
      deps.handleError(res, error);
    }
  });

  // =========================================================================
  // 10. UNIFIED APPROVAL DECISION & SHA-256 SIGNATURE ATTESTATION GATEWAY
  // =========================================================================
  app.post("/api/my-space/approvals/decide", async (req: Request, res: Response) => {
    try {
      await ensureMySpaceStage1Schema();
      const cu = await deps.getCurrentUserWithOrg(req);
      if (!cu) return res.status(401).json({ error: "Authentication required" });

      const input = approvalDecideSchema.parse(req.body);
      const note = input.note?.trim() || "";

      if (input.decision === "reject" && !note) {
        return res.status(400).json({ error: "يجب ذكر السبب عند الإعادة أو الرفض" });
      }

      // Decision 3: Mandatory saved personal signature (`users.signature`) for ALL approvals
      const userRecord = await storage.getUser(cu.user.id);
      if (input.decision === "approve" && !MySpacePermissions.hasSavedSignature(userRecord?.signature)) {
        return res.status(403).json({
          code: "SIGNATURE_REQUIRED",
          error: "يجب رفع وحفظ صورة توقيعك الشخصي في ملفك الشخصي قبل تنفيذ أي قرار اعتماد",
        });
      }

      const payload = await buildMySpaceStage1Payload(cu);
      const item = payload.items.find(
        (i) => i.entityType === input.entityType && i.entityId === input.entityId
      );
      if (!item || !item.requiresApprovalDecision) {
        return res.status(403).json({
          error: "ليست لديك صلاحية اعتماد نشطة على هذه المعاملة",
        });
      }

      if (item.requiresFullInspectionPage || !item.inlineApproveSupported) {
        return res.status(400).json({
          code: "CHECKLIST_REQUIRED",
          error: "يتطلب هذا السجل استيفاء نموذج الفحص الكامل في صفحته الأصلية",
          deepLink: item.deepLink,
        });
      }

      // Enforce strict Separation of Duties (SoD) on approve
      if (input.decision === "approve" && item.sodConflict) {
        return res.status(403).json({
          code: "SOD_CONFLICT",
          error: "تعارض فصل المهام (SoD): لا يمكنك اعتماد معاملة أعددتها أو رفعتها بنفسك",
        });
      }

      // Check if executing on behalf of a delegator
      const activeExecDelegation =
        item.activeDelegation &&
        item.activeDelegation.mode === "delegate_execution" &&
        item.activeDelegation.status === "active" &&
        item.activeDelegation.delegateUserId === cu.user.id
          ? item.activeDelegation
          : null;

      const accountablePrincipalUserId = activeExecDelegation
        ? activeExecDelegation.accountableUserId
        : null;

      // Propagate actingOnBehalfOfUserId into AsyncLocalStorage audit execution context
      const auditCtx = getAuditContext();
      if (auditCtx && accountablePrincipalUserId) {
        auditCtx.actingOnBehalfOfUserId = accountablePrincipalUserId;
      }

      const now = new Date();

      // Execute module-native transition
      switch (input.entityType) {
        case "purchase_order": {
          const po = await storage.getPurchaseOrder(input.entityId);
          if (!po || po.status !== "draft") {
            return res.status(409).json({ error: "أمر الشراء ليس في حالة انتظار الاعتماد" });
          }
          if (input.decision === "approve") {
            await storage.approvePurchaseOrder(po.id, cu.user.id);
            webhookService.emit({
              event: "purchase_order",
              action: "approved",
              projectId: po.projectId,
              recordId: po.id,
              actorId: cu.user.id,
            });
            notificationService.notifyPoApproved({
              projectId: po.projectId,
              poNumber: po.poNumber,
              poId: po.id,
              approvedByName: userRecord?.fullName || userRecord?.username || "Approver",
              createdByUserId: po.createdBy,
              approvedByUserId: cu.user.id,
            });
          } else {
            await db
              .update(purchaseOrders)
              .set({ status: "cancelled", updatedAt: now })
              .where(eq(purchaseOrders.id, po.id));
            webhookService.emit({
              event: "purchase_order",
              action: "cancelled",
              projectId: po.projectId,
              recordId: po.id,
              actorId: cu.user.id,
              change: { note },
            });
          }
          break;
        }

        case "material_issue": {
          const issue = await storage.getMaterialIssue(input.entityId);
          if (!issue || issue.status !== "pending_approval") {
            return res.status(409).json({ error: "سند الصرف ليس بانتظار الاعتماد" });
          }
          if (input.decision === "approve") {
            await storage.approveMaterialIssue(issue.id, cu.user.id);
            webhookService.emit({
              event: "material_issue",
              action: "approved",
              projectId: issue.projectId,
              recordId: issue.id,
              actorId: cu.user.id,
            });
          } else {
            await storage.rejectMaterialIssue(issue.id, cu.user.id, note);
            webhookService.emit({
              event: "material_issue",
              action: "rejected",
              projectId: issue.projectId,
              recordId: issue.id,
              actorId: cu.user.id,
              change: { note },
            });
          }
          break;
        }

        case "progress_certificate": {
          if (!item.projectId) return res.status(400).json({ error: "Missing project context" });
          const project = await storage.getProject(item.projectId);
          if (!project) return res.status(404).json({ error: "Project not found" });
          const basePerms = ProgressMatrixPermissions.forProject(cu.user, project, cu.orgId);
          const effectivePerms = activeExecDelegation
            ? { ...basePerms, canApproveCertificate: true }
            : basePerms;
          await transitionCertificate(
            project.id,
            input.entityId,
            cu.user.id,
            effectivePerms,
            input.decision,
            note || null
          );
          notificationWss.broadcastProgressMatrixUpdate(project.id, cu.user.id);
          break;
        }

        case "payment_order": {
          const [order] = await db
            .select()
            .from(paymentOrders)
            .where(eq(paymentOrders.id, input.entityId))
            .limit(1);
          if (!order) return res.status(404).json({ error: "أمر الدفع غير موجود" });
          if (!["pending_approval", "requested"].includes(order.status)) {
            return res.status(409).json({ error: "أمر الدفع ليس في مرحلة الاعتماد" });
          }
          const fromStatus = order.status;
          const toStatus =
            fromStatus === "requested"
              ? input.decision === "approve"
                ? "request_approved"
                : "cancelled"
              : input.decision === "approve"
              ? "approved"
              : "rejected";

          await db
            .update(paymentOrders)
            .set({
              status: toStatus,
              approvedBy: input.decision === "approve" ? cu.user.id : order.approvedBy,
              approvedAt: input.decision === "approve" ? now : order.approvedAt,
              rejectReason: input.decision === "reject" ? note : null,
              updatedAt: now,
            })
            .where(eq(paymentOrders.id, order.id));

          await db.insert(paymentActivity).values({
            projectId: order.projectId,
            entityType: "payment_order",
            entityId: order.id,
            action: input.decision,
            fromStatus,
            toStatus,
            note: note || null,
            userId: cu.user.id,
          });
          webhookService.emit({
            event: "payment_order",
            action: input.decision,
            projectId: order.projectId,
            recordId: order.id,
            actorId: cu.user.id,
            change: { from: fromStatus, to: toStatus, note: note || null },
          });
          notificationWss.broadcastPaymentsUpdate(order.projectId, cu.user.id);
          break;
        }

        case "bill_request": {
          const [bill] = await db
            .select()
            .from(paymentBillRequests)
            .where(eq(paymentBillRequests.id, input.entityId))
            .limit(1);
          if (!bill || bill.status !== "submitted") {
            return res.status(409).json({ error: "طلب أصل الفاتورة ليس في حالة المراجعة" });
          }
          const toStatus = input.decision === "approve" ? "received" : "returned";
          await db
            .update(paymentBillRequests)
            .set({
              status: toStatus,
              receivedBy: input.decision === "approve" ? cu.user.id : null,
              receivedAt: input.decision === "approve" ? now : null,
              notes: note || bill.notes,
              updatedAt: now,
            })
            .where(eq(paymentBillRequests.id, bill.id));

          await db.insert(paymentActivity).values({
            projectId: bill.projectId,
            entityType: "bill_request",
            entityId: bill.id,
            action: input.decision === "approve" ? "receive" : "return",
            fromStatus: "submitted",
            toStatus,
            note: note || null,
            userId: cu.user.id,
          });
          webhookService.emit({
            event: "bill_request",
            action: input.decision === "approve" ? "receive" : "return",
            projectId: bill.projectId,
            recordId: bill.id,
            actorId: cu.user.id,
            change: { from: "submitted", to: toStatus, note: note || null },
          });
          notificationWss.broadcastPaymentsUpdate(bill.projectId, cu.user.id);
          break;
        }

        case "subcontractor_certificate": {
          const [cert] = await db
            .select()
            .from(paymentSubcontractorCertificates)
            .where(eq(paymentSubcontractorCertificates.id, input.entityId))
            .limit(1);
          if (!cert || cert.status !== "submitted") {
            return res.status(409).json({ error: "مستخلص مقاول الباطن ليس بانتظار الاعتماد" });
          }
          const toStatus = input.decision === "approve" ? "approved" : "rejected";
          await db
            .update(paymentSubcontractorCertificates)
            .set({
              status: toStatus,
              approvedBy: input.decision === "approve" ? cu.user.id : null,
              approvedAt: input.decision === "approve" ? now : null,
              rejectReason: input.decision === "reject" ? note : null,
              updatedAt: now,
            })
            .where(eq(paymentSubcontractorCertificates.id, cert.id));

          await db.insert(paymentActivity).values({
            projectId: cert.projectId,
            entityType: "subcontractor_certificate",
            entityId: cert.id,
            action: input.decision,
            fromStatus: "submitted",
            toStatus,
            note: note || null,
            userId: cu.user.id,
          });
          webhookService.emit({
            event: "subcontractor_certificate",
            action: input.decision,
            projectId: cert.projectId,
            recordId: cert.id,
            actorId: cu.user.id,
            change: { from: "submitted", to: toStatus, note: note || null },
          });
          notificationWss.broadcastPaymentsUpdate(cert.projectId, cu.user.id);
          break;
        }

        case "subcontractor_vo": {
          const [vo] = await db
            .select()
            .from(subcontractorContractBoqItems)
            .where(eq(subcontractorContractBoqItems.id, input.entityId))
            .limit(1);
          if (!vo || !vo.isVariation || vo.voStatus !== "pending_approval") {
            return res.status(409).json({ error: "بند الأمر التغييري ليس بانتظار الاعتماد" });
          }
          const targetStatus = input.decision === "approve" ? "approved" : "rejected";
          await db.transaction(async (tx) => {
            await tx
              .update(subcontractorContractBoqItems)
              .set({
                voStatus: targetStatus,
                voApprovedBy: cu.user.id,
                voApprovedAt: now,
                voRejectReason: input.decision === "reject" ? note : null,
                updatedAt: now,
              })
              .where(eq(subcontractorContractBoqItems.id, vo.id));

            const allItems = await tx
              .select({
                contractAmount: subcontractorContractBoqItems.contractAmount,
                isVariation: subcontractorContractBoqItems.isVariation,
                voStatus: subcontractorContractBoqItems.voStatus,
              })
              .from(subcontractorContractBoqItems)
              .where(eq(subcontractorContractBoqItems.contractId, vo.contractId));

            const revisedTotal = allItems.reduce((sum, row) => {
              if (row.isVariation && row.voStatus !== "approved") return sum;
              return sum + num(row.contractAmount);
            }, 0);

            await tx
              .update(subcontractorContracts)
              .set({ contractValue: revisedTotal.toFixed(2), updatedAt: now })
              .where(eq(subcontractorContracts.id, vo.contractId));
          });
          notificationWss.broadcastPaymentsUpdate(vo.projectId, cu.user.id);
          break;
        }

        case "chargeback": {
          const [cb] = await db
            .select()
            .from(paymentChargebacks)
            .where(eq(paymentChargebacks.id, input.entityId))
            .limit(1);
          if (!cb || cb.status !== "proposed") {
            return res.status(409).json({ error: "التحميل ليس بانتظار الاعتماد" });
          }
          const toStatus = input.decision === "approve" ? "approved" : "cancelled";
          await db
            .update(paymentChargebacks)
            .set({
              status: toStatus,
              approvedBy: input.decision === "approve" ? cu.user.id : null,
              approvedAt: input.decision === "approve" ? now : null,
              rejectReason: input.decision === "reject" ? note : null,
              updatedAt: now,
            })
            .where(eq(paymentChargebacks.id, cb.id));

          await db.insert(paymentActivity).values({
            projectId: cb.projectId,
            entityType: "chargeback",
            entityId: cb.id,
            action: input.decision,
            fromStatus: "proposed",
            toStatus,
            note: note || null,
            userId: cu.user.id,
          });
          webhookService.emit({
            event: "chargeback",
            action: input.decision,
            projectId: cb.projectId,
            recordId: cb.id,
            actorId: cu.user.id,
            change: { from: "proposed", to: toStatus, note: note || null },
          });
          notificationWss.broadcastPaymentsUpdate(cb.projectId, cu.user.id);
          break;
        }

        case "payment_fine": {
          const [fine] = await db
            .select()
            .from(paymentFines)
            .where(eq(paymentFines.id, input.entityId))
            .limit(1);
          if (!fine || fine.status !== "waiver_requested") {
            return res.status(409).json({ error: "لا يوجد طلب إعفاء معلّق على هذه الغرامة" });
          }
          const toStatus = input.decision === "approve" ? "waived" : "open";
          await db
            .update(paymentFines)
            .set({
              status: toStatus,
              waiverDecidedBy: cu.user.id,
              updatedAt: now,
            })
            .where(eq(paymentFines.id, fine.id));

          await db.insert(paymentActivity).values({
            projectId: fine.projectId,
            entityType: "fine",
            entityId: fine.id,
            action: `waiver_${input.decision}`,
            fromStatus: "waiver_requested",
            toStatus,
            note: note || null,
            userId: cu.user.id,
          });
          webhookService.emit({
            event: "fine",
            action: `waiver_${input.decision}`,
            projectId: fine.projectId,
            recordId: fine.id,
            actorId: cu.user.id,
            change: { from: "waiver_requested", to: toStatus, note: note || null },
          });
          notificationWss.broadcastPaymentsUpdate(fine.projectId, cu.user.id);
          break;
        }

        case "permit_step": {
          const [step] = await db
            .select()
            .from(permitTransactionSteps)
            .where(eq(permitTransactionSteps.id, input.entityId))
            .limit(1);
          if (!step) return res.status(404).json({ error: "خطوة الرخصة غير موجودة" });
          const [tx] = await db
            .select()
            .from(permitTransactions)
            .where(eq(permitTransactions.id, step.transactionId))
            .limit(1);
          if (!tx) return res.status(404).json({ error: "المعاملة غير موجودة" });
          if (step.isPaymentStep && num(tx.feeAmount) > 0 && !tx.feePaid) {
            return res.status(409).json({
              error: "تُستكمل خطوة الرسوم تلقائياً عند صرف أمر الدفع الخاص بها في قسم المدفوعات",
            });
          }

          if (input.decision === "approve") {
            await db
              .update(permitTransactionSteps)
              .set({
                status: "done",
                completedBy: cu.user.id,
                completedAt: now,
                note: note || step.note,
              })
              .where(eq(permitTransactionSteps.id, step.id));
            await permitsService.log(db, tx, "step_completed", cu.user.id, {
              note: `${step.title}${note ? ` — ${note}` : ""}`,
            });
            if (tx.status === "not_started") {
              await db
                .update(permitTransactions)
                .set({ status: "in_progress", updatedAt: now })
                .where(eq(permitTransactions.id, tx.id));
            }
          } else {
            await db
              .update(permitTransactionSteps)
              .set({
                status: "pending",
                completedBy: null,
                completedAt: null,
                note: note || step.note,
              })
              .where(eq(permitTransactionSteps.id, step.id));
            await permitsService.log(db, tx, "step_reopened", cu.user.id, {
              note: `${step.title} — ${note}`,
            });
          }
          await permitsService.syncTasks(tx.id);
          permitsService.broadcast(tx.projectId, cu.user.id);
          break;
        }

        case "project_invitation": {
          const invitation = await storage.getOrganizationInvitation(input.entityId);
          if (!invitation || invitation.status !== "pending") {
            return res.status(409).json({ error: "تم الرد على هذه الدعوة مسبقاً" });
          }
          if (!cu.orgId || !ProjectInvitationPermissions.canRespond(cu.user, invitation, cu.orgId)) {
            return res.status(403).json({ error: "ليست لديك صلاحية الرد على هذه الدعوة" });
          }
          if (input.decision === "approve") {
            if (new Date(invitation.expiresAt) < now) {
              return res.status(400).json({ error: "انتهت صلاحية هذه الدعوة" });
            }
            const accepted = await storage.acceptProjectInvitation(
              invitation.id,
              cu.orgId,
              cu.user.id
            );
            const proj = accepted.projectId ? await storage.getProject(accepted.projectId) : undefined;
            const org = await storage.getOrganization(cu.orgId);
            if (proj && invitation.invitedByUserId) {
              await notificationService.notifyProjectInvitationAnswer({
                userId: invitation.invitedByUserId,
                projectId: proj.id,
                projectName: proj.name,
                organizationName: org?.name || "",
                accepted: true,
              });
            }
          } else {
            await db
              .update(organizationInvitations)
              .set({
                status: "rejected",
                respondedByUserId: cu.user.id,
              })
              .where(eq(organizationInvitations.id, invitation.id));
          }
          break;
        }

        case "request": {
          // Decision 2: Office requests only (SD, ASD, DSR, RFI, NCR, SI) — never checklist-gated WIR/MIR/MAR/SSR
          const request = await storage.getRequest(input.entityId);
          if (!request) return res.status(404).json({ error: "Request not found" });
          const reqType = await storage.getRequestType(request.requestTypeId);
          const code = (reqType?.code ?? "").toUpperCase();
          if (!reqType || CHECKLIST_GATED_REQUEST_CODES.has(code)) {
            return res.status(400).json({
              code: "CHECKLIST_REQUIRED",
              error: "يتطلب هذا الطلب تعبئة قائمة الفحص في صفحة الطلب الكاملة",
            });
          }

          const currentRev = request.currentRevisionId
            ? await storage.getRequestRevisionById(request.currentRevisionId)
            : null;
          const steps = await storage.getWorkflowSteps(reqType.id_number);
          const fromStep = steps.find((s) => s.id === currentRev?.currentStepId);
          if (!fromStep) {
            return res.status(400).json({ error: "Cannot determine current workflow step" });
          }

          const allTransitions = await db.select().from(workflowTransitions);
          const validOutgoing = allTransitions.filter(
            (tr) => tr.requestTypeId === reqType.id_number && tr.fromStepId === fromStep.id
          );

          let chosen =
            input.toStepId && input.newStatus
              ? validOutgoing.find(
                  (tr) => tr.toStepId === input.toStepId && tr.allowedStatus === input.newStatus
                )
              : undefined;

          if (!chosen) {
            if (input.decision === "reject") {
              chosen =
                validOutgoing.find((tr) => tr.allowedStatus === "Requires Action") ||
                validOutgoing.find((tr) => tr.toStepId < fromStep.id);
            } else {
              chosen =
                validOutgoing.find(
                  (tr) =>
                    tr.allowedStatus !== "Requires Action" && tr.toStepId >= fromStep.id
                ) || validOutgoing[0];
            }
          }

          if (!chosen) {
            return res.status(400).json({ error: "لا يوجد انتقال متاح لهذه المرحلة" });
          }

          const oldStatus = request.currentStatus;
          let targetRevisionId = request.currentRevisionId;

          if (chosen.allowedStatus === "Requires Action") {
            const nextRevNo = await storage.getNextRevisionNo(request.id);
            const newRev = await storage.createRequestRevision({
              requestId: request.id,
              revisionNo: nextRevNo,
              createdBy: cu.user.id,
              title: currentRev?.title || request.requestNumber,
            });
            targetRevisionId = newRev.id;
          }

          await storage.updateRequest(request.id, {
            currentStatus: chosen.allowedStatus as any,
            currentRevisionId: targetRevisionId,
          });
          if (targetRevisionId) {
            await storage.updateRequestRevision(targetRevisionId, {
              currentStepId: chosen.toStepId,
              approvalComments: note || undefined,
            });
            await storage.createRequestStatusHistory({
              revisionId: targetRevisionId,
              oldStatus,
              newStatus: chosen.allowedStatus,
              changedBy: cu.user.id,
              remarks: note || null,
            });
          }
          notificationWss.broadcastRequestUpdate(request.id, cu.user.id, "status_changed");
          break;
        }

        default:
          return res.status(400).json({ error: `Unsupported inline decision entity: ${input.entityType}` });
      }

      // Compute deterministic SHA-256 cryptographic signature & payload attestation
      const signatureRaw = userRecord?.signature?.trim() || "";
      const signatureDigest = signatureRaw
        ? crypto.createHash("sha256").update(signatureRaw).digest("hex")
        : null;

      const canonicalPayload = JSON.stringify({
        entityType: input.entityType,
        entityId: input.entityId,
        referenceNo: item.referenceNo,
        decision: input.decision,
        workflowStage: item.workflowStage ?? null,
        signatoryUserId: cu.user.id,
        accountablePrincipalUserId,
        signatureDigest,
        note,
        signedAtIso: now.toISOString(),
      });
      const payloadSha256 = crypto.createHash("sha256").update(canonicalPayload).digest("hex");

      const attestationMode: AttestationMode = activeExecDelegation
        ? "acting_on_behalf_of"
        : item.viaWorkflowMatrix
        ? "delegated_matrix_authority"
        : signatureRaw
        ? "digital_signature"
        : "standard";

      const [attestation] = await db
        .insert(approvalAttestations)
        .values({
          projectId: item.projectId,
          entityType: input.entityType,
          entityId: input.entityId,
          workflowStage: item.workflowStage ?? null,
          attestationMode,
          signatoryUserId: cu.user.id,
          accountablePrincipalUserId,
          delegationId: activeExecDelegation?.id ?? null,
          signatureSnapshotUrl: signatureDigest ? `sha256:${signatureDigest}` : null,
          payloadSha256,
          signedAt: now,
        })
        .returning();

      // Close active / review_submitted delegations on this record
      await db
        .update(workDelegations)
        .set({
          status: "completed",
          completedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(workDelegations.entityType, input.entityType),
            eq(workDelegations.entityId, input.entityId),
            inArray(workDelegations.status, ["active", "review_submitted"])
          )
        );

      await recordAuditEvent({
        projectId: item.projectId,
        organizationId: cu.orgId,
        actingOnBehalfOfUserId: accountablePrincipalUserId,
        module: "MY_SPACE_APPROVALS",
        entityType: input.entityType,
        entityId: input.entityId,
        entityDisplayRef: item.referenceNo,
        actionType: input.decision === "approve" ? "APPROVE" : "REJECT",
        eventCategory: "WORKFLOW",
        eventCode:
          input.decision === "approve"
            ? "WORKFLOW.APPROVAL.SIGNED_SHA256"
            : "WORKFLOW.APPROVAL.RETURNED",
        description:
          input.decision === "approve"
            ? `اعتماد وتوقيع رقمي موثّق (SHA-256: ${payloadSha256.slice(0, 12)}…) للسجل (${item.referenceNo})`
            : `إعادة / رفض مسبّب للسجل (${item.referenceNo}) — السبب: ${note}`,
        workflowStage: item.workflowStage ?? null,
        approvalStatus: input.decision === "approve" ? "APPROVED" : "REJECTED",
        riskLevel: "HIGH",
        afterState: {
          decision: input.decision,
          attestationId: attestation.id,
          attestationMode,
          payloadSha256,
          actingOnBehalfOfUserId: accountablePrincipalUserId,
          note: note || null,
        },
      });

      res.json({
        ok: true,
        decision: input.decision,
        attestation: {
          id: attestation.id,
          attestationMode,
          payloadSha256,
          signedAt: attestation.signedAt.toISOString(),
        },
      });
    } catch (error) {
      deps.handleError(res, error);
    }
  });
}
