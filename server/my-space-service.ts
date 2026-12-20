import { and, desc, eq, gte, inArray, ne, notInArray, or, sql } from "drizzle-orm";
import { db } from "./db";
import { storage } from "./storage";
import { ensureMySpaceStage1Schema } from "../migrate_my_space_stage1";
import {
  approvalAttestations,
  deliveries,
  inventoryApproverPositions,
  materialIssues,
  organizationInvitations,
  paymentBillRequests,
  paymentChargebacks,
  paymentFines,
  paymentOrders,
  paymentSubcontractorCertificates,
  permitTransactions,
  permitTransactionSteps,
  positions,
  progressPaymentCertificates,
  purchaseOrders,
  requestPurposes,
  requestRevisions,
  requests,
  requestStatusHistory,
  rfqs,
  snagItems,
  snagLists,
  subcontractorContractBoqItems,
  subcontractorContracts,
  tasks,
  teamMembers,
  unitHandovers,
  users,
  userTeamMembers,
  workBuckets,
  workDelegations,
  workItemOverlays,
  workflowTransitions,
  type Project,
} from "@shared/schema";
import {
  HandoverPermissions,
  InventoryPermissions,
  MySpacePermissions,
  PermitPermissions,
  ProgressMatrixPermissions,
  ProjectInvitationPermissions,
  ProjectPermissions,
  type PermissionUser,
} from "@shared/permissions";
import {
  CHECKLIST_GATED_REQUEST_CODES,
  computeCriticalPathScore,
  DEFAULT_WORK_BUCKETS,
  INLINE_OFFICE_REQUEST_CODES,
  isDirectDraggableEntity,
  normalizeTaskStatus,
  type ApprovalCategory,
  type AssignableOrgColleague,
  type AttestationMode,
  type BallInCourtState,
  type CriticalPathImpact,
  type DelegationMode,
  type DelegationStatus,
  type InlineTransitionOption,
  type MySpaceStage1Payload,
  type ReviewVerdict,
  type TaskPriority,
  type UnifiedAttestationInfo,
  type UnifiedDelegationInfo,
  type UnifiedOverlayInfo,
  type UnifiedWorkItem,
  type UnifiedWorkStatus,
  type WorkBucketDto,
} from "@shared/my-space";
import { DECISION_OVERDUE_DAYS } from "@shared/payments";
import { OPEN_PERMIT, permitAttention } from "@shared/permits";
import { REQUEST_STALLED_DAYS } from "@shared/home";
import { requestVisibilityClauses } from "./request-visibility";
import { isProjectManagerPosition, memberIsNotifiedAtStep } from "./step-authorization";
import { ACCOUNTANT_TITLES } from "./payments-routes";

export type MySpaceCurrentUser = {
  user: PermissionUser;
  orgId: string | null;
  teamMemberIds: string[];
};

const DAY_MS = 86_400_000;
const DONE_REQUEST_STATUSES = new Set(["Closed", "Resolved"]);
const AUTHOR_REQUEST_STATUSES = new Set(["Draft", "Requires Action"]);

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const num = (v: unknown) => Number(v ?? 0) || 0;

function parseStamp(v: unknown): number | null {
  if (v instanceof Date) return v.getTime();
  if (typeof v !== "string" || !v) return null;
  const t = new Date(v.trim().replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00")).getTime();
  return Number.isNaN(t) ? null : t;
}

function daysBetween(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso}T00:00:00Z`).getTime();
  const b = new Date(`${toIso}T00:00:00Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.floor((b - a) / DAY_MS);
}

const projectRef = (p: Project) => ({
  id: p.id,
  creatorId: p.creatorId,
  organizationId: p.organizationId,
  contractorId: p.contractorId,
  consultantId: p.consultantId,
});

async function loadVisibleProjects(cu: MySpaceCurrentUser): Promise<Project[]> {
  if (ProjectPermissions.canViewAll(cu.user)) return storage.getAllProjects();
  if (!cu.orgId) return [];
  const orgProjects = await storage.getProjectsByOrganization(cu.orgId);
  return orgProjects.filter((p) => ProjectPermissions.canView(cu.user, projectRef(p), cu.orgId));
}

export async function ensureUserDefaultBuckets(userId: string): Promise<WorkBucketDto[]> {
  await ensureMySpaceStage1Schema();
  const existing = await db
    .select()
    .from(workBuckets)
    .where(eq(workBuckets.userId, userId))
    .orderBy(workBuckets.sortOrder);

  const existingSysKeys = new Set(existing.map((b) => b.systemKey).filter(Boolean));
  const missing = DEFAULT_WORK_BUCKETS.filter((seed) => !existingSysKeys.has(seed.systemKey));

  if (missing.length > 0) {
    await db
      .insert(workBuckets)
      .values(
        missing.map((seed) => ({
          userId,
          systemKey: seed.systemKey,
          nameAr: seed.nameAr,
          nameEn: seed.nameEn,
          color: seed.color,
          sortOrder: seed.sortOrder,
          archived: false,
        }))
      )
      .onConflictDoNothing();

    const refreshed = await db
      .select()
      .from(workBuckets)
      .where(eq(workBuckets.userId, userId))
      .orderBy(workBuckets.sortOrder);
    return refreshed
      .filter((b) => !b.archived)
      .map((b) => ({
        id: b.id,
        systemKey: b.systemKey ?? null,
        nameAr: b.nameAr,
        nameEn: b.nameEn,
        color: b.color,
        sortOrder: b.sortOrder,
        archived: b.archived,
      }));
  }

  return existing
    .filter((b) => !b.archived)
    .map((b) => ({
      id: b.id,
      systemKey: b.systemKey ?? null,
      nameAr: b.nameAr,
      nameEn: b.nameEn,
      color: b.color,
      sortOrder: b.sortOrder,
      archived: b.archived,
    }));
}

async function loadOrgColleagues(userId: string, orgId: string | null): Promise<AssignableOrgColleague[]> {
  if (!orgId) return [];
  const rows = await db
    .select({
      userId: users.id,
      teamMemberId: teamMembers.id,
      fullName: users.fullName,
      fullNameArabic: users.fullNameArabic,
      memberName: teamMembers.name,
      memberNameAr: teamMembers.nameArabic,
      position: teamMembers.position,
      role: users.role,
      isActive: users.isActive,
    })
    .from(teamMembers)
    .innerJoin(userTeamMembers, eq(userTeamMembers.teamMemberId, teamMembers.id))
    .innerJoin(users, eq(users.id, userTeamMembers.userId))
    .where(eq(teamMembers.organizationId, orgId));

  const seen = new Map<string, AssignableOrgColleague>();
  for (const r of rows) {
    if (!r.isActive || r.userId === userId || seen.has(r.userId)) continue;
    seen.set(r.userId, {
      userId: r.userId,
      teamMemberId: r.teamMemberId,
      name: r.fullName || r.memberName,
      nameAr: r.fullNameArabic || r.memberNameAr || null,
      position: r.position ?? null,
      role: r.role,
    });
  }
  return Array.from(seen.values()).sort((a, b) => (a.nameAr || a.name).localeCompare(b.nameAr || b.name));
}

const STAGE1_CACHE_TTL_MS = 8_000;
const BADGE_REUSE_TTL_MS = 30_000;

const inFlightPayloads = new Map<string, Promise<MySpaceStage1Payload>>();
const payloadCache = new Map<string, { payload: MySpaceStage1Payload; expiresAt: number; computedAt: number }>();

export function invalidateMySpaceCache(): void {
  payloadCache.clear();
}

export async function buildMySpaceStage1Payload(
  cu: MySpaceCurrentUser,
  options?: { projectId?: string | null; forceRefresh?: boolean }
): Promise<MySpaceStage1Payload> {
  const projectKey =
    options?.projectId && options.projectId !== "all" ? options.projectId : "all";
  const cacheKey = `${cu.user.id}:${projectKey}`;
  const nowCheck = Date.now();

  if (!options?.forceRefresh) {
    const cached = payloadCache.get(cacheKey);
    if (cached && cached.expiresAt > nowCheck) {
      return cached.payload;
    }
  }

  const existingFlight = inFlightPayloads.get(cacheKey);
  if (existingFlight && !options?.forceRefresh) {
    return existingFlight;
  }

  const flight = computeMySpaceStage1Payload(cu, options)
    .then((payload) => {
      const doneAt = Date.now();
      payloadCache.set(cacheKey, {
        payload,
        computedAt: doneAt,
        expiresAt: doneAt + STAGE1_CACHE_TTL_MS,
      });
      return payload;
    })
    .finally(() => {
      if (inFlightPayloads.get(cacheKey) === flight) {
        inFlightPayloads.delete(cacheKey);
      }
    });

  inFlightPayloads.set(cacheKey, flight);
  return flight;
}

async function computeMySpaceStage1Payload(
  cu: MySpaceCurrentUser,
  options?: { projectId?: string | null }
): Promise<MySpaceStage1Payload> {
  await ensureMySpaceStage1Schema();
  const me = cu.user.id;
  const now = new Date();
  const nowMs = now.getTime();
  const todayIso = isoDay(now);

  const [
    userRows,
    myMembers,
    allPositions,
    allTypes,
    allSteps,
    allTransitions,
    visibleProjects,
    buckets,
    colleagues,
    overlayRows,
    delegationRows,
    attestationRows,
  ] = await Promise.all([
    db
      .select({
        fullName: users.fullName,
        fullNameArabic: users.fullNameArabic,
        username: users.username,
        signature: users.signature,
      })
      .from(users)
      .where(eq(users.id, me))
      .limit(1),
    cu.teamMemberIds.length > 0
      ? db.select().from(teamMembers).where(inArray(teamMembers.id, cu.teamMemberIds))
      : Promise.resolve([]),
    storage.getAllPositions(),
    storage.getAllRequestTypes(),
    storage.getAllWorkflowSteps(),
    db.select().from(workflowTransitions),
    loadVisibleProjects(cu),
    ensureUserDefaultBuckets(me),
    loadOrgColleagues(me, cu.orgId),
    db.select().from(workItemOverlays).where(eq(workItemOverlays.userId, me)),
    db
      .select()
      .from(workDelegations)
      .where(
        and(
          inArray(workDelegations.status, ["active", "review_submitted"]),
          ...(cu.orgId
            ? [or(eq(workDelegations.organizationId, cu.orgId), sql`${workDelegations.organizationId} IS NULL`)]
            : [])
        )
      )
      .orderBy(desc(workDelegations.updatedAt)),
    db
      .select({
        id: approvalAttestations.id,
        entityType: approvalAttestations.entityType,
        entityId: approvalAttestations.entityId,
        attestationMode: approvalAttestations.attestationMode,
        signatoryUserId: approvalAttestations.signatoryUserId,
        accountablePrincipalUserId: approvalAttestations.accountablePrincipalUserId,
        payloadSha256: approvalAttestations.payloadSha256,
        hasSignatureImage: sql<boolean>`(${approvalAttestations.signatureSnapshotUrl} IS NOT NULL AND ${approvalAttestations.signatureSnapshotUrl} <> '')`,
        signedAt: approvalAttestations.signedAt,
      })
      .from(approvalAttestations)
      .orderBy(desc(approvalAttestations.signedAt))
      .limit(500),
  ]);

  const userRecord = userRows[0];
  const userNameById = new Map<string, string>();
  if (userRecord) {
    userNameById.set(me, userRecord.fullNameArabic || userRecord.fullName || userRecord.username);
  }
  for (const col of colleagues) {
    userNameById.set(col.userId, col.nameAr || col.name);
  }
  const memberById = new Map<string, { id: string; name: string; nameArabic: string | null }>(
    myMembers.map((m) => [m.id, { id: m.id, name: m.name, nameArabic: m.nameArabic ?? null }])
  );
  const myTitles = myMembers.map((tm) => tm.position?.trim().toLowerCase() ?? "").filter(Boolean);
  const myTitlesSet = new Set(myTitles);

  const isAdminRole = ["super_admin", "org_admin", "developer_admin"].includes(cu.user.role);
  const isProjectManager = myTitles.some((t) => isProjectManagerPosition(t));
  const isAccountant = myTitles.some((t) => ACCOUNTANT_TITLES.has(t));
  const isConsultant = cu.user.organizationSectorType === "Consultant";
  const canSeeCommercial = MySpacePermissions.canSeeCommercialValues(cu.user);
  const canAccessHandover = HandoverPermissions.canAccessSection(
    cu.user,
    myMembers.map((m) => m.position ?? "")
  );
  const hasSavedSignature = MySpacePermissions.hasSavedSignature(userRecord?.signature);
  const canGrantExecutionDelegation = MySpacePermissions.canGrantExecutionDelegation(
    cu.user,
    isProjectManager,
    false
  );

  const projectFilter =
    options?.projectId && options.projectId !== "all" && options.projectId !== "personal"
      ? options.projectId
      : "";
  const personalOnly = options?.projectId === "personal";

  const scopedProjects = personalOnly
    ? []
    : visibleProjects
        .filter((p) => !projectFilter || p.id === projectFilter)
        .sort((a, b) => a.name.localeCompare(b.name));
  const projectIds = scopedProjects.map((p) => p.id);
  const projectById = new Map(visibleProjects.map((p) => [p.id, p]));

  // Maps for overlays, delegations, and attestations keyed by `${entityType}:${entityId}`
  const overlayByUid = new Map(
    overlayRows.map((o) => [`${o.entityType}:${o.entityId}`, o])
  );
  const delegationByUid = new Map<string, (typeof delegationRows)[number]>();
  for (const d of delegationRows) {
    const key = `${d.entityType}:${d.entityId}`;
    if (!delegationByUid.has(key)) {
      // Only expose delegations within the viewer's organization (or super_admin without org)
      if (!cu.orgId || !d.organizationId || d.organizationId === cu.orgId) {
        delegationByUid.set(key, d);
      }
    }
  }
  const attestationByUid = new Map<string, (typeof attestationRows)[number]>();
  for (const a of attestationRows) {
    const key = `${a.entityType}:${a.entityId}`;
    if (!attestationByUid.has(key)) {
      attestationByUid.set(key, a);
    }
  }

  const getOverlay = (entityType: string, entityId: string, isDone: boolean): UnifiedOverlayInfo => {
    const row = overlayByUid.get(`${entityType}:${entityId}`);
    if (!row) {
      return {
        bucketId: null,
        bucketPinned: false,
        pinnedToday: false,
        pinnedTodayDate: null,
        isRolledOverPin: false,
        personalPriority: null,
        personalNote: null,
        sortOrder: 0,
      };
    }
    const pinnedDate = row.pinnedTodayDate ? String(row.pinnedTodayDate).slice(0, 10) : null;
    const isRolledOverPin = Boolean(row.pinnedToday && !isDone && pinnedDate && pinnedDate < todayIso);
    return {
      bucketId: row.bucketId ?? null,
      bucketPinned: row.bucketPinned,
      pinnedToday: row.pinnedToday,
      pinnedTodayDate: pinnedDate,
      isRolledOverPin,
      personalPriority: (row.personalPriority as TaskPriority | null) ?? null,
      personalNote: row.personalNote ?? null,
      sortOrder: row.sortOrder,
    };
  };

  const getDelegationInfo = (entityType: string, entityId: string): UnifiedDelegationInfo | null => {
    const d = delegationByUid.get(`${entityType}:${entityId}`);
    if (!d) return null;
    return {
      id: d.id,
      mode: d.mode as DelegationMode,
      status: d.status as DelegationStatus,
      accountableUserId: d.accountableUserId,
      accountableUserName: userNameById.get(d.accountableUserId) || "—",
      delegateUserId: d.delegateUserId,
      delegateUserName: userNameById.get(d.delegateUserId) || "—",
      instructions: d.instructions ?? null,
      responseNote: d.responseNote ?? null,
      reviewVerdict: (d.reviewVerdict as ReviewVerdict | null) ?? null,
      dueDate: d.dueDate ? d.dueDate.toISOString().slice(0, 10) : null,
      createdAt: d.createdAt.toISOString(),
    };
  };

  const getAttestationInfo = (entityType: string, entityId: string): UnifiedAttestationInfo | null => {
    const a = attestationByUid.get(`${entityType}:${entityId}`);
    if (!a) return null;
    return {
      id: a.id,
      attestationMode: a.attestationMode as AttestationMode,
      signatoryUserId: a.signatoryUserId,
      signatoryName: userNameById.get(a.signatoryUserId) || "—",
      accountablePrincipalUserId: a.accountablePrincipalUserId ?? null,
      accountablePrincipalName: a.accountablePrincipalUserId
        ? userNameById.get(a.accountablePrincipalUserId) || null
        : null,
      payloadSha256: a.payloadSha256,
      hasSignatureImage: Boolean(a.hasSignatureImage),
      signedAt: a.signedAt.toISOString(),
    };
  };

  const calcAgeDays = (stamp: unknown): number => {
    const ms = parseStamp(stamp);
    return ms === null ? 0 : Math.max(0, Math.floor((nowMs - ms) / DAY_MS));
  };

  // =========================================================================
  // PARALLEL MODULE & BATCH PERMISSION QUERIES (SINGLE WAVE)
  // =========================================================================
  const hasProjects = projectIds.length > 0;
  const inProj = (col: any) => (hasProjects ? inArray(col, projectIds) : sql`false`);

  const typeById = new Map(allTypes.map((t) => [t.id, t]));
  const stepById = new Map(allSteps.map((s) => [s.id, s]));
  const positionByTitle = new Map(allPositions.map((p) => [p.titleEnglish, p]));
  const reqVisibility = hasProjects
    ? await requestVisibilityClauses(cu.user, allTypes, {
        userTeamMembersList: myMembers,
        allPositions,
      })
    : [];

  const todayStart = new Date(`${todayIso}T00:00:00.000Z`);
  const activeOrCompletedTodayReq = or(
    notInArray(requests.currentStatus, ["Closed", "Resolved"]),
    gte(requests.updatedAt, todayIso)
  );

  const taskScopeSql = personalOnly
    ? eq(tasks.createdBy, me)
    : cu.orgId
    ? cu.user.role === "super_admin"
      ? or(eq(tasks.createdBy, me), eq(tasks.organizationId, cu.orgId), sql`${tasks.organizationId} IS NULL`)
      : or(eq(tasks.createdBy, me), eq(tasks.organizationId, cu.orgId))
    : cu.user.role === "super_admin"
    ? sql`true`
    : eq(tasks.createdBy, me);

  const [
    wfPermsRecord,
    invApproverRows,
    taskRows,
    requestRows,
    requestPurposeRows,
    requestHistoryRows,
    snagRows,
    progressCertRows,
    subVoRows,
    subCertRows,
    chargebackRows,
    rfqRows,
    poRows,
    discrepancyRows,
    materialIssueRows,
    billRequestRows,
    paymentOrderRows,
    fineRows,
    permitTxRows,
    permitStepRows,
    handoverRows,
    invitationRows,
  ] = await Promise.all([
    // Batch workflow matrix permissions across all visible projects in one shot
    hasProjects
      ? storage.getProjectsWorkflowPermissions(me, projectIds)
      : Promise.resolve({} as Awaited<ReturnType<typeof storage.getProjectsWorkflowPermissions>>),

    // Batch warehouse issue approver check across all visible projects in one shot
    hasProjects && cu.user.role !== "super_admin" && myTitlesSet.size > 0
      ? db
          .select({
            projectId: inventoryApproverPositions.projectId,
            titleEnglish: positions.titleEnglish,
            titleArabic: positions.titleArabic,
          })
          .from(inventoryApproverPositions)
          .innerJoin(positions, eq(inventoryApproverPositions.positionId, positions.id))
          .where(inArray(inventoryApproverPositions.projectId, projectIds))
      : Promise.resolve([]),

    // 1. Tasks (scoped in SQL to viewer/org, excluding permit_step mirror rows and older completed tasks)
    db
      .select()
      .from(tasks)
      .where(
        and(
          or(sql`${tasks.sourceType} IS NULL`, ne(tasks.sourceType, "permit_step")),
          or(ne(tasks.status, "completed"), gte(tasks.completedAt, todayStart)),
          taskScopeSql,
          ...(projectFilter ? [eq(tasks.projectId, projectFilter)] : [])
        )
      ),

    // 2. Engineering Requests (active + closed/resolved today only)
    hasProjects
      ? db
          .select({
            id: requests.id,
            requestNumber: requests.requestNumber,
            referenceCode: requests.referenceCode,
            requestTypeId: requests.requestTypeId,
            projectId: requests.projectId,
            contractorId: requests.contractorId,
            consultantId: requests.consultantId,
            status: requests.currentStatus,
            createdBy: requests.createdBy,
            createdAt: requests.createdAt,
            updatedAt: requests.updatedAt,
            revisionId: requestRevisions.id,
            stepId: requestRevisions.currentStepId,
            title: requestRevisions.title,
            description: requestRevisions.description,
            scheduledDate: requestRevisions.scheduledDate,
            activityName: requestRevisions.activityName,
          })
          .from(requests)
          .leftJoin(requestRevisions, eq(requests.currentRevisionId, requestRevisions.id))
          .where(and(eq(requests.is_deleted, false), inProj(requests.projectId), activeOrCompletedTodayReq, ...reqVisibility))
      : Promise.resolve([]),

    hasProjects
      ? db
          .select({ revisionId: requestPurposes.revisionId, purposeId: requestPurposes.purposeId })
          .from(requestPurposes)
          .innerJoin(requests, eq(requests.currentRevisionId, requestPurposes.revisionId))
          .where(and(eq(requests.is_deleted, false), inProj(requests.projectId), activeOrCompletedTodayReq))
      : Promise.resolve([]),

    hasProjects
      ? db
          .select({
            revisionId: requestStatusHistory.revisionId,
            changedAt: sql<string>`max(${requestStatusHistory.changedAt})`,
          })
          .from(requestStatusHistory)
          .innerJoin(requests, eq(requests.currentRevisionId, requestStatusHistory.revisionId))
          .where(and(eq(requests.is_deleted, false), inProj(requests.projectId), activeOrCompletedTodayReq))
          .groupBy(requestStatusHistory.revisionId)
      : Promise.resolve([]),

    // 3. Snag Items (active + closed today only)
    hasProjects
      ? db
          .select({
            item: snagItems,
            projectId: snagLists.projectId,
            listTitle: snagLists.title,
          })
          .from(snagItems)
          .innerJoin(snagLists, eq(snagItems.snagListId, snagLists.id))
          .where(and(inProj(snagLists.projectId), or(ne(snagItems.status, "closed"), gte(snagItems.closedAt, todayStart))))
      : Promise.resolve([]),

    // 4. Progress Matrix Payment Certificates (exclude historically paid)
    hasProjects
      ? db
          .select()
          .from(progressPaymentCertificates)
          .where(
            and(
              inProj(progressPaymentCertificates.projectId),
              or(ne(progressPaymentCertificates.status, "paid"), gte(progressPaymentCertificates.approvedAt, todayStart))
            )
          )
      : Promise.resolve([]),

    // 5a. Subcontractor Variation Orders (hidden from Consultants)
    hasProjects && !isConsultant
      ? db
          .select({
            item: subcontractorContractBoqItems,
            contractNo: subcontractorContracts.contractNo,
            subcontractorName: subcontractorContracts.subcontractorName,
            contractStatus: subcontractorContracts.status,
          })
          .from(subcontractorContractBoqItems)
          .innerJoin(
            subcontractorContracts,
            eq(subcontractorContractBoqItems.contractId, subcontractorContracts.id)
          )
          .where(
            and(
              inProj(subcontractorContractBoqItems.projectId),
              eq(subcontractorContractBoqItems.isVariation, true),
              eq(subcontractorContractBoqItems.voStatus, "pending_approval")
            )
          )
      : Promise.resolve([]),

    // 5b. Subcontractor IPCs (hidden from Consultants; exclude historically paid)
    hasProjects && !isConsultant
      ? db
          .select()
          .from(paymentSubcontractorCertificates)
          .where(
            and(
              inProj(paymentSubcontractorCertificates.projectId),
              ne(paymentSubcontractorCertificates.status, "cancelled"),
              or(ne(paymentSubcontractorCertificates.status, "paid"), gte(paymentSubcontractorCertificates.approvedAt, todayStart))
            )
          )
      : Promise.resolve([]),

    // 5c. Subcontractor Chargebacks (hidden from Consultants; exclude historically applied/converted)
    hasProjects && !isConsultant
      ? db
          .select()
          .from(paymentChargebacks)
          .where(
            and(
              inProj(paymentChargebacks.projectId),
              ne(paymentChargebacks.status, "cancelled"),
              or(notInArray(paymentChargebacks.status, ["applied", "converted"]), gte(paymentChargebacks.approvedAt, todayStart))
            )
          )
      : Promise.resolve([]),

    // 6a. RFQs (active only)
    hasProjects
      ? db.select().from(rfqs).where(and(inProj(rfqs.projectId), notInArray(rfqs.status, ["cancelled", "awarded", "closed"])))
      : Promise.resolve([]),

    // 6b. Purchase Orders (active + completed/approved today only)
    hasProjects
      ? db
          .select()
          .from(purchaseOrders)
          .where(
            and(
              inProj(purchaseOrders.projectId),
              ne(purchaseOrders.status, "cancelled"),
              or(ne(purchaseOrders.status, "completed"), gte(purchaseOrders.approvedAt, todayStart))
            )
          )
      : Promise.resolve([]),

    // 6c. Open Delivery Discrepancies
    hasProjects
      ? db
          .select()
          .from(deliveries)
          .where(
            and(
              inProj(deliveries.projectId),
              eq(deliveries.status, "active"),
              eq(deliveries.hasDiscrepancy, true),
              eq(deliveries.discrepancyStatus, "open")
            )
          )
      : Promise.resolve([]),

    // 7. Warehouse Material Issues
    hasProjects
      ? db
          .select()
          .from(materialIssues)
          .where(and(inProj(materialIssues.projectId), eq(materialIssues.status, "pending_approval")))
      : Promise.resolve([]),

    // 8a. Bill Requests (hidden from Consultants; exclude historically received)
    hasProjects && !isConsultant
      ? db
          .select()
          .from(paymentBillRequests)
          .where(
            and(
              inProj(paymentBillRequests.projectId),
              ne(paymentBillRequests.status, "cancelled"),
              or(ne(paymentBillRequests.status, "received"), gte(paymentBillRequests.receivedAt, todayStart))
            )
          )
      : Promise.resolve([]),

    // 8b. Payment Orders (hidden from Consultants; exclude historically paid)
    hasProjects && !isConsultant
      ? db
          .select()
          .from(paymentOrders)
          .where(
            and(
              inProj(paymentOrders.projectId),
              ne(paymentOrders.status, "cancelled"),
              or(
                ne(paymentOrders.status, "paid"),
                gte(paymentOrders.paidAt, todayStart),
                gte(paymentOrders.approvedAt, todayStart)
              )
            )
          )
      : Promise.resolve([]),

    // 8c. Fines & Waiver Requests (hidden from Consultants; active only)
    hasProjects && !isConsultant
      ? db.select().from(paymentFines).where(and(inProj(paymentFines.projectId), notInArray(paymentFines.status, ["cancelled", "paid", "waived"])))
      : Promise.resolve([]),

    // 9a. Permit Transactions (keep completed so permitAttention still catches expired/expiring licences)
    hasProjects
      ? db.select().from(permitTransactions).where(and(inProj(permitTransactions.projectId), notInArray(permitTransactions.status, ["cancelled", "rejected"])))
      : Promise.resolve([]),

    // 9b. Permit Transaction Steps (active + done/skipped today only)
    hasProjects
      ? db
          .select()
          .from(permitTransactionSteps)
          .where(
            and(
              inProj(permitTransactionSteps.projectId),
              or(notInArray(permitTransactionSteps.status, ["done", "skipped"]), gte(permitTransactionSteps.completedAt, todayStart))
            )
          )
      : Promise.resolve([]),

    // 10. Unit Handovers (strictly gated by HandoverPermissions; active + handed over today only)
    hasProjects && canAccessHandover
      ? db
          .select()
          .from(unitHandovers)
          .where(
            and(
              inProj(unitHandovers.projectId),
              ne(unitHandovers.status, "cancelled"),
              or(ne(unitHandovers.status, "handed_over"), gte(unitHandovers.completedAt, todayStart))
            )
          )
      : Promise.resolve([]),

    // 11. Project Organization Invitations
    !personalOnly && cu.orgId
      ? db
          .select()
          .from(organizationInvitations)
          .where(
            and(
              eq(organizationInvitations.invitedOrganizationId, cu.orgId),
              eq(organizationInvitations.status, "pending")
            )
          )
      : Promise.resolve([]),
  ]);

  const wfPermsByProject = new Map(Object.entries(wfPermsRecord));
  const whApproverByProject = new Map<string, boolean>();
  if (cu.user.role === "super_admin") {
    for (const pid of projectIds) whApproverByProject.set(pid, true);
  } else {
    for (const row of invApproverRows) {
      const en = row.titleEnglish?.trim().toLowerCase();
      const ar = row.titleArabic?.trim().toLowerCase();
      if ((en && myTitlesSet.has(en)) || (ar && myTitlesSet.has(ar))) {
        whApproverByProject.set(row.projectId, true);
      }
    }
  }

  // Resolve only the missing user names & assigned team member names actually referenced (no Base64 signature/avatar blobs!)
  const missingUserIds = new Set<string>();
  const addUserId = (id: string | null | undefined) => {
    if (id && !userNameById.has(id)) missingUserIds.add(id);
  };
  for (const d of Array.from(delegationByUid.values())) {
    addUserId(d.accountableUserId);
    addUserId(d.delegateUserId);
  }
  for (const a of Array.from(attestationByUid.values())) {
    addUserId(a.signatoryUserId);
    addUserId(a.accountablePrincipalUserId);
  }
  for (const t of taskRows) {
    addUserId(t.assigneeUserId);
    addUserId(t.createdBy);
  }
  for (const r of requestRows) addUserId(r.createdBy);
  for (const row of snagRows) {
    addUserId(row.item.createdBy);
    addUserId(row.item.raisedBy);
  }
  for (const c of progressCertRows) {
    addUserId(c.submittedBy);
    addUserId(c.createdBy);
  }
  for (const row of subVoRows) addUserId(row.item.createdBy);
  for (const sc of subCertRows) addUserId(sc.createdBy);
  for (const cb of chargebackRows) addUserId(cb.createdBy);
  for (const rfq of rfqRows) addUserId(rfq.createdBy);
  for (const po of poRows) addUserId(po.createdBy);
  for (const mi of materialIssueRows) addUserId(mi.createdBy);
  for (const br of billRequestRows) {
    addUserId(br.submittedBy);
    addUserId(br.requestedBy);
  }
  for (const po of paymentOrderRows) addUserId(po.createdBy);
  for (const f of fineRows) {
    addUserId(f.waiverRequestedBy);
    addUserId(f.createdBy);
  }
  for (const s of permitStepRows) addUserId(s.assigneeUserId);
  for (const tx of permitTxRows) addUserId(tx.assigneeUserId);
  for (const ho of handoverRows) addUserId(ho.createdBy);
  for (const inv of invitationRows) addUserId(inv.invitedByUserId);

  const missingMemberIds = new Set<string>();
  for (const t of taskRows) {
    if (t.assignedTo && !memberById.has(t.assignedTo)) missingMemberIds.add(t.assignedTo);
  }
  for (const row of snagRows) {
    if (row.item.assignedTo && !memberById.has(row.item.assignedTo)) missingMemberIds.add(row.item.assignedTo);
  }

  if (missingUserIds.size > 0 || missingMemberIds.size > 0) {
    const [fetchedUsers, fetchedMembers] = await Promise.all([
      missingUserIds.size > 0
        ? db
            .select({
              id: users.id,
              fullName: users.fullName,
              fullNameArabic: users.fullNameArabic,
              username: users.username,
            })
            .from(users)
            .where(inArray(users.id, Array.from(missingUserIds)))
        : Promise.resolve([]),
      missingMemberIds.size > 0
        ? db
            .select({
              id: teamMembers.id,
              name: teamMembers.name,
              nameArabic: teamMembers.nameArabic,
            })
            .from(teamMembers)
            .where(inArray(teamMembers.id, Array.from(missingMemberIds)))
        : Promise.resolve([]),
    ]);
    for (const u of fetchedUsers) {
      userNameById.set(u.id, u.fullNameArabic || u.fullName || u.username);
    }
    for (const m of fetchedMembers) {
      memberById.set(m.id, { id: m.id, name: m.name, nameArabic: m.nameArabic ?? null });
    }
  }

  const items: UnifiedWorkItem[] = [];

  // Helper to apply delegation ballInCourt adjustments on top of native authority
  const applyDelegationOverlay = (
    entityType: string,
    entityId: string,
    nativeMineForDecision: boolean,
    defaultBallInCourt: BallInCourtState
  ): {
    ballInCourt: BallInCourtState;
    activeDelegation: UnifiedDelegationInfo | null;
    canDecideViaDelegation: boolean;
  } => {
    const del = getDelegationInfo(entityType, entityId);
    if (!del) {
      return {
        ballInCourt: defaultBallInCourt,
        activeDelegation: null,
        canDecideViaDelegation: false,
      };
    }
    if (del.delegateUserId === me && del.status === "active") {
      return {
        ballInCourt: "mine_delegated",
        activeDelegation: del,
        canDecideViaDelegation: del.mode === "delegate_execution",
      };
    }
    if (del.accountableUserId === me) {
      if (del.status === "active") {
        return {
          ballInCourt: "waiting_on_delegate",
          activeDelegation: del,
          canDecideViaDelegation: false,
        };
      }
      if (del.status === "review_submitted") {
        return {
          ballInCourt: nativeMineForDecision ? "mine_direct" : defaultBallInCourt,
          activeDelegation: del,
          canDecideViaDelegation: false,
        };
      }
    }
    return {
      ballInCourt: defaultBallInCourt,
      activeDelegation: del,
      canDecideViaDelegation: false,
    };
  };

  // -------------------------------------------------------------------------
  // 1. NATIVE TASKS (Personal + Intra-Organization Project Tasks)
  // -------------------------------------------------------------------------
  for (const t of taskRows) {
    if (!MySpacePermissions.canViewTask(cu.user, t, cu.orgId)) continue;
    const isPersonal = MySpacePermissions.isPersonalTask(t);
    if (personalOnly && !isPersonal) continue;
    if (projectFilter && t.projectId !== projectFilter) continue;
    if (!isPersonal && t.projectId && !projectById.has(t.projectId)) continue;

    const normStatus = normalizeTaskStatus(t.status);
    const isDone = normStatus === "completed";
    const dueIso = t.dueDate ? String(t.dueDate).slice(0, 10) : null;
    const overdueDays = !isDone && dueIso && dueIso < todayIso ? daysBetween(dueIso, todayIso) : 0;
    const assignedMember = t.assignedTo ? memberById.get(t.assignedTo) : undefined;
    const isAssignedToMe =
      isPersonal ||
      t.assigneeUserId === me ||
      (t.assignedTo ? cu.teamMemberIds.includes(t.assignedTo) : t.createdBy === me);

    const baseBic: BallInCourtState = isDone
      ? "completed"
      : isAssignedToMe
      ? "mine_direct"
      : "waiting_on_counterparty";
    const { ballInCourt, activeDelegation } = applyDelegationOverlay("task", t.id, isAssignedToMe, baseBic);
    const overlay = getOverlay("task", t.id, isDone);
    const proj = t.projectId ? projectById.get(t.projectId) : undefined;
    const completedToday =
      isDone && Boolean(t.completedAt && isoDay(t.completedAt) === todayIso);

    items.push({
      uid: `task:${t.id}`,
      entityType: "task",
      entityId: t.id,
      module: "tasks",
      referenceNo: isPersonal ? "PERSONAL" : `TSK-${t.id.slice(0, 6).toUpperCase()}`,
      title: t.title,
      subtitle: t.discipline ?? null,
      description: t.description ?? null,
      projectId: t.projectId ?? null,
      projectName: proj?.name ?? null,
      organizationId: t.organizationId ?? cu.orgId,
      isPersonal,
      rawStatus: t.status,
      status: normStatus,
      priority: overlay.personalPriority ?? ((t.priority as TaskPriority) || "medium"),
      criticalPathImpact: ((t.criticalPathImpact as CriticalPathImpact) || "none"),
      ballInCourt,
      workflowStage: t.type,
      dueDate: dueIso,
      scheduledDate: null,
      ageDays: calcAgeDays(t.createdAt),
      overdueDays,
      slaBreached: overdueDays > 0,
      slaDueToday: !isDone && dueIso === todayIso,
      completedToday,
      deepLink: "/my-space",
      directDraggable: isDirectDraggableEntity("task", t.sourceType),
      assigneeName:
        (t.assigneeUserId ? userNameById.get(t.assigneeUserId) : null) ||
        assignedMember?.nameArabic ||
        assignedMember?.name ||
        (isPersonal ? userNameById.get(me) || null : null),
      assigneeUserId: t.assigneeUserId ?? (isPersonal ? me : null),
      assignedTeamMemberId: t.assignedTo ?? null,
      preparerUserId: t.createdBy ?? null,
      preparerName: t.createdBy ? userNameById.get(t.createdBy) || null : null,
      commercial: null,
      overlay,
      activeDelegation,
      latestAttestation: getAttestationInfo("task", t.id),
      requiresApprovalDecision: false,
      approvalCategory: null,
      inlineApproveSupported: false,
      requiresFullInspectionPage: false,
      sodConflict: false,
      viaWorkflowMatrix: false,
    });
  }

  // -------------------------------------------------------------------------
  // 2. ENGINEERING REQUESTS (WIR, MIR, MAR, SSR, DSR, SD, ASD, RFI, NCR, SI)
  // -------------------------------------------------------------------------
  const purposesByRevision = new Map<string, Set<string>>();
  for (const p of requestPurposeRows) {
    const set = purposesByRevision.get(p.revisionId) ?? new Set<string>();
    set.add(p.purposeId);
    purposesByRevision.set(p.revisionId, set);
  }
  const movedAtByRevision = new Map(
    requestHistoryRows.map((h) => [h.revisionId, parseStamp(h.changedAt)])
  );
  const emptyPurposes: ReadonlySet<string> = new Set();

  for (const r of requestRows) {
    const type = typeById.get(r.requestTypeId);
    const code = (type?.code ?? "REQ").toUpperCase();
    const isDone = DONE_REQUEST_STATUSES.has(r.status);
    const step = r.stepId != null ? stepById.get(r.stepId) : undefined;
    const withAuthor = AUTHOR_REQUEST_STATUSES.has(r.status) || step?.stepName === "Draft";
    const waitingSince =
      (r.revisionId ? movedAtByRevision.get(r.revisionId) : null) ??
      parseStamp(r.updatedAt) ??
      parseStamp(r.createdAt);
    const age = waitingSince === null ? 0 : Math.max(0, Math.floor((nowMs - waitingSince) / DAY_MS));
    const stalled = !isDone && !withAuthor && age > REQUEST_STALLED_DAYS;

    const wfPerms = wfPermsByProject.get(r.projectId);
    const matrixAllowed =
      Boolean(wfPerms?.req_approve?.hasConfig && wfPerms.req_approve.allowed) ||
      Boolean(wfPerms?.req_inspect?.hasConfig && wfPerms.req_inspect.allowed);

    const isMineAtStep = withAuthor
      ? r.createdBy === me
      : Boolean(
          step &&
            myMembers.some((tm) =>
              memberIsNotifiedAtStep(
                tm,
                r,
                step,
                (r.revisionId && purposesByRevision.get(r.revisionId)) || emptyPurposes,
                positionByTitle
              )
            )
        ) || matrixAllowed;

    const baseBic: BallInCourtState = isDone
      ? "completed"
      : isMineAtStep
      ? withAuthor
        ? "mine_direct"
        : "mine_pool"
      : "waiting_on_counterparty";

    const { ballInCourt, activeDelegation, canDecideViaDelegation } = applyDelegationOverlay(
      "request",
      r.id,
      isMineAtStep && !withAuthor,
      baseBic
    );

    const requiresDecision =
      !isDone && !withAuthor && (isMineAtStep || canDecideViaDelegation);

    const isChecklistGated =
      CHECKLIST_GATED_REQUEST_CODES.has(code) || !INLINE_OFFICE_REQUEST_CODES.has(code);

    // Build valid outgoing workflow transitions for inline office request steps
    let inlineTransitions: InlineTransitionOption[] | undefined;
    if (requiresDecision && !isChecklistGated && step && type) {
      const matched = allTransitions
        .filter((tr) => tr.requestTypeId === type.id_number && tr.fromStepId === step.id)
        .map((tr) => ({
          toStepId: tr.toStepId,
          stepName: stepById.get(tr.toStepId)?.stepName || `Step ${tr.toStepId}`,
          allowedStatus: tr.allowedStatus,
        }));
      inlineTransitions = matched.length > 0 ? matched : undefined;
    }

    const schedIso = r.scheduledDate ? String(r.scheduledDate).slice(0, 10) : null;
    const normStatus: UnifiedWorkStatus = isDone
      ? "completed"
      : r.status === "Requires Action"
      ? "blocked"
      : withAuthor
      ? "in_progress"
      : requiresDecision
      ? "waiting_approval"
      : "waiting_review";

    const overlay = getOverlay("request", r.id, isDone);
    const proj = projectById.get(r.projectId);
    const completedToday = isDone && calcAgeDays(r.updatedAt) === 0;

    items.push({
      uid: `request:${r.id}`,
      entityType: "request",
      entityId: r.id,
      module: "requests",
      referenceNo: r.requestNumber || code,
      title: r.title || r.activityName || r.requestNumber,
      subtitle: `${code} · ${step?.stepName || r.status}`,
      description: r.description ?? null,
      projectId: r.projectId,
      projectName: proj?.name ?? null,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: r.status,
      status: normStatus,
      priority: overlay.personalPriority ?? (stalled ? "urgent" : code === "NCR" ? "high" : "medium"),
      criticalPathImpact: code === "NCR" || stalled ? "high" : "medium",
      ballInCourt,
      workflowStage: step?.stepName || r.status,
      dueDate: schedIso,
      scheduledDate: schedIso,
      ageDays: age,
      overdueDays: stalled ? age - REQUEST_STALLED_DAYS : 0,
      slaBreached: stalled,
      slaDueToday: !isDone && schedIso === todayIso,
      completedToday,
      deepLink: `/requests/${r.id}`,
      directDraggable: false,
      preparerUserId: r.createdBy,
      preparerName: userNameById.get(r.createdBy) || null,
      commercial: null,
      overlay,
      activeDelegation,
      latestAttestation: getAttestationInfo("request", r.id),
      requiresApprovalDecision: requiresDecision,
      approvalCategory: requiresDecision ? "engineering" : null,
      inlineApproveSupported: Boolean(requiresDecision && !isChecklistGated && inlineTransitions?.length),
      requiresFullInspectionPage: Boolean(requiresDecision && isChecklistGated),
      sodConflict: false,
      viaWorkflowMatrix: matrixAllowed,
      inlineTransitions,
    });
  }

  // -------------------------------------------------------------------------
  // 3. SNAG ITEMS
  // -------------------------------------------------------------------------
  for (const row of snagRows) {
    const s = row.item;
    const isDone = s.status === "closed";
    const assignedToMe = Boolean(s.assignedTo && cu.teamMemberIds.includes(s.assignedTo));
    const wfPerms = wfPermsByProject.get(row.projectId);
    const canCloseSnag =
      Boolean(wfPerms?.snag_close?.hasConfig ? wfPerms.snag_close.allowed : isConsultant || isProjectManager || isAdminRole);
    const waitingMyVerify = s.status === "pending_inspection" && canCloseSnag;
    if (!assignedToMe && !waitingMyVerify && s.createdBy !== me && !isProjectManager) continue;

    const dueIso = s.dueDate ? String(s.dueDate).slice(0, 10) : null;
    const overdueDays = !isDone && dueIso && dueIso < todayIso ? daysBetween(dueIso, todayIso) : 0;
    const baseBic: BallInCourtState = isDone
      ? "completed"
      : assignedToMe || waitingMyVerify
      ? "mine_direct"
      : "waiting_on_counterparty";
    const { ballInCourt, activeDelegation } = applyDelegationOverlay("snag_item", s.id, waitingMyVerify, baseBic);
    const overlay = getOverlay("snag_item", s.id, isDone);
    const proj = projectById.get(row.projectId);
    const prio: TaskPriority =
      s.priority === "critical" ? "urgent" : (s.priority as TaskPriority) || "medium";

    items.push({
      uid: `snag_item:${s.id}`,
      entityType: "snag_item",
      entityId: s.id,
      module: "snag_list",
      referenceNo: `SNG-${s.id.slice(0, 6).toUpperCase()}`,
      title: s.title,
      subtitle: [row.listTitle, s.unitNo, s.locationRoom].filter(Boolean).join(" · "),
      description: s.description ?? null,
      projectId: row.projectId,
      projectName: proj?.name ?? null,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: s.status,
      status:
        isDone
          ? "completed"
          : s.status === "pending_inspection"
          ? "waiting_review"
          : s.status === "rejected"
          ? "blocked"
          : s.status === "in_progress"
          ? "in_progress"
          : "not_started",
      priority: overlay.personalPriority ?? prio,
      criticalPathImpact: s.priority === "critical" ? "critical" : "low",
      ballInCourt,
      workflowStage: s.status,
      dueDate: dueIso,
      scheduledDate: null,
      ageDays: calcAgeDays(s.createdAt),
      overdueDays,
      slaBreached: overdueDays > 0,
      slaDueToday: !isDone && dueIso === todayIso,
      completedToday: Boolean(isDone && s.closedAt && isoDay(s.closedAt) === todayIso),
      deepLink: `/projects/${row.projectId}/snag-list`,
      directDraggable: false,
      assigneeName: s.assignedTo ? memberById.get(s.assignedTo)?.name || null : null,
      assignedTeamMemberId: s.assignedTo ?? null,
      preparerUserId: s.createdBy ?? s.raisedBy ?? null,
      preparerName:
        (s.createdBy ? userNameById.get(s.createdBy) : null) ||
        (s.raisedBy ? userNameById.get(s.raisedBy) : null) ||
        null,
      commercial: null,
      overlay,
      activeDelegation,
      latestAttestation: getAttestationInfo("snag_item", s.id),
      requiresApprovalDecision: false,
      approvalCategory: null,
      inlineApproveSupported: false,
      requiresFullInspectionPage: false,
      sodConflict: false,
      viaWorkflowMatrix: Boolean(wfPerms?.snag_close?.hasConfig),
    });
  }

  // -------------------------------------------------------------------------
  // 4. PROGRESS MATRIX PAYMENT CERTIFICATES (Progress IPC)
  // -------------------------------------------------------------------------
  for (const cert of progressCertRows) {
    const proj = projectById.get(cert.projectId);
    if (!proj) continue;
    const perms = ProgressMatrixPermissions.forProject(cu.user, projectRef(proj), cu.orgId);
    const isDone = cert.status === "paid" || cert.status === "approved";
    const awaitsConsultant = cert.status === "submitted" && perms.canApproveCertificate;
    const awaitsOwnerPay = cert.status === "approved" && perms.canMarkPaid;
    const baseBic: BallInCourtState =
      cert.status === "paid"
        ? "completed"
        : awaitsConsultant || awaitsOwnerPay
        ? "mine_pool"
        : cert.status === "rejected" && cert.createdBy === me
        ? "mine_direct"
        : "waiting_on_counterparty";

    const { ballInCourt, activeDelegation, canDecideViaDelegation } = applyDelegationOverlay(
      "progress_certificate",
      cert.id,
      awaitsConsultant,
      baseBic
    );
    const requiresDecision = cert.status === "submitted" && (awaitsConsultant || canDecideViaDelegation);
    const sod = MySpacePermissions.checkSeparationOfDuties({
      actorUserId: me,
      preparerUserId: cert.createdBy,
      submitterUserId: cert.submittedBy,
    });
    const age = calcAgeDays(cert.submittedAt ?? cert.updatedAt);
    const overdueDays =
      cert.status === "submitted" && age > DECISION_OVERDUE_DAYS ? age - DECISION_OVERDUE_DAYS : 0;
    const overlay = getOverlay("progress_certificate", cert.id, cert.status === "paid");

    items.push({
      uid: `progress_certificate:${cert.id}`,
      entityType: "progress_certificate",
      entityId: cert.id,
      module: "progress_matrix",
      referenceNo: `IPC-${String(cert.certNo).padStart(3, "0")}`,
      title: cert.title || `مستخلص إنجاز #${cert.certNo}`,
      subtitle: [cert.periodFrom, cert.periodTo].filter(Boolean).join(" → "),
      description: cert.notes ?? null,
      projectId: cert.projectId,
      projectName: proj.name,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: cert.status,
      status: normalizeTaskStatus(cert.status),
      priority: overlay.personalPriority ?? (overdueDays > 0 ? "urgent" : "high"),
      criticalPathImpact: "high",
      ballInCourt,
      workflowStage: "progress_cert_approve",
      dueDate: null,
      scheduledDate: null,
      ageDays: age,
      overdueDays,
      slaBreached: overdueDays > 0,
      slaDueToday: false,
      completedToday: Boolean(isDone && cert.approvedAt && isoDay(cert.approvedAt) === todayIso),
      deepLink: `/projects/${cert.projectId}/progress-matrix`,
      directDraggable: false,
      preparerUserId: cert.submittedBy ?? cert.createdBy ?? null,
      preparerName:
        (cert.submittedBy ? userNameById.get(cert.submittedBy) : null) ||
        (cert.createdBy ? userNameById.get(cert.createdBy) : null) ||
        null,
      commercial: canSeeCommercial
        ? { amount: num(cert.totalAmount), currency: "SAR" }
        : null,
      overlay,
      activeDelegation,
      latestAttestation: getAttestationInfo("progress_certificate", cert.id),
      requiresApprovalDecision: requiresDecision,
      approvalCategory: requiresDecision ? "progress_ipc" : null,
      inlineApproveSupported: requiresDecision,
      requiresFullInspectionPage: false,
      sodConflict: requiresDecision && !sod.allowed,
      sodConflictReason: !sod.allowed ? sod.conflictRole : null,
      viaWorkflowMatrix: false,
    });
  }

  // -------------------------------------------------------------------------
  // 5a. SUBCONTRACTOR VARIATION ORDERS (VOs)
  // -------------------------------------------------------------------------
  for (const row of subVoRows) {
    const vo = row.item;
    if (row.contractStatus !== "active") continue;
    const proj = projectById.get(vo.projectId);
    const wfPerms = wfPermsByProject.get(vo.projectId);
    const viaMatrix = Boolean(wfPerms?.sub_vo_approve?.hasConfig);
    const canApproveVo = viaMatrix
      ? Boolean(wfPerms?.sub_vo_approve?.allowed)
      : isAdminRole || isProjectManager;

    const baseBic: BallInCourtState = canApproveVo ? "mine_pool" : "waiting_on_counterparty";
    const { ballInCourt, activeDelegation, canDecideViaDelegation } = applyDelegationOverlay(
      "subcontractor_vo",
      vo.id,
      canApproveVo,
      baseBic
    );
    const requiresDecision = canApproveVo || canDecideViaDelegation;
    const sod = MySpacePermissions.checkSeparationOfDuties({
      actorUserId: me,
      preparerUserId: vo.createdBy,
    });
    const age = calcAgeDays(vo.updatedAt);
    const overdueDays = age > DECISION_OVERDUE_DAYS ? age - DECISION_OVERDUE_DAYS : 0;
    const overlay = getOverlay("subcontractor_vo", vo.id, false);

    items.push({
      uid: `subcontractor_vo:${vo.id}`,
      entityType: "subcontractor_vo",
      entityId: vo.id,
      module: "subcontractors",
      referenceNo: vo.variationRef || `VO-${vo.itemCode}`,
      title: vo.description,
      subtitle: `${row.contractNo} · ${row.subcontractorName}`,
      description: vo.notes ?? null,
      projectId: vo.projectId,
      projectName: proj?.name ?? null,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: vo.voStatus,
      status: "waiting_approval",
      priority: overlay.personalPriority ?? (overdueDays > 0 ? "urgent" : "high"),
      criticalPathImpact: "high",
      ballInCourt,
      workflowStage: "sub_vo_approve",
      dueDate: null,
      scheduledDate: null,
      ageDays: age,
      overdueDays,
      slaBreached: overdueDays > 0,
      slaDueToday: false,
      completedToday: false,
      deepLink: `/projects/${vo.projectId}/subcontractors`,
      directDraggable: false,
      preparerUserId: vo.createdBy ?? null,
      preparerName: vo.createdBy ? userNameById.get(vo.createdBy) || null : null,
      commercial: canSeeCommercial
        ? { amount: num(vo.contractAmount), currency: "SAR", secondaryLabel: row.contractNo }
        : null,
      overlay,
      activeDelegation,
      latestAttestation: getAttestationInfo("subcontractor_vo", vo.id),
      requiresApprovalDecision: requiresDecision,
      approvalCategory: requiresDecision ? "subcontractors" : null,
      inlineApproveSupported: requiresDecision,
      requiresFullInspectionPage: false,
      sodConflict: requiresDecision && !sod.allowed,
      sodConflictReason: !sod.allowed ? sod.conflictRole : null,
      viaWorkflowMatrix: viaMatrix,
      contractId: vo.contractId,
    });
  }

  // -------------------------------------------------------------------------
  // 5b. SUBCONTRACTOR PAYMENT CERTIFICATES (SC-XXXX)
  // -------------------------------------------------------------------------
  for (const sc of subCertRows) {
    if (sc.status === "cancelled") continue;
    const proj = projectById.get(sc.projectId);
    const wfPerms = wfPermsByProject.get(sc.projectId);
    const viaMatrix = Boolean(wfPerms?.sub_cert_approve?.hasConfig);
    const canApproveSc = viaMatrix
      ? Boolean(wfPerms?.sub_cert_approve?.allowed)
      : isAdminRole || isProjectManager;
    const canPaySc = wfPerms?.sub_cert_payment?.hasConfig
      ? Boolean(wfPerms.sub_cert_payment.allowed)
      : isAccountant || isAdminRole;

    const isDone = sc.status === "paid";
    const waitingApprove = sc.status === "submitted" && canApproveSc;
    const waitingFinance = sc.status === "approved" && canPaySc;
    const baseBic: BallInCourtState = isDone
      ? "completed"
      : waitingApprove || waitingFinance
      ? "mine_pool"
      : sc.status === "rejected" && sc.createdBy === me
      ? "mine_direct"
      : "waiting_on_counterparty";

    const { ballInCourt, activeDelegation, canDecideViaDelegation } = applyDelegationOverlay(
      "subcontractor_certificate",
      sc.id,
      waitingApprove,
      baseBic
    );
    const requiresDecision = sc.status === "submitted" && (waitingApprove || canDecideViaDelegation);
    const sod = MySpacePermissions.checkSeparationOfDuties({
      actorUserId: me,
      preparerUserId: sc.createdBy,
    });
    const age = calcAgeDays(sc.submittedAt ?? sc.updatedAt);
    const overdueDays =
      sc.status === "submitted" && age > DECISION_OVERDUE_DAYS ? age - DECISION_OVERDUE_DAYS : 0;
    const overlay = getOverlay("subcontractor_certificate", sc.id, isDone);

    items.push({
      uid: `subcontractor_certificate:${sc.id}`,
      entityType: "subcontractor_certificate",
      entityId: sc.id,
      module: "subcontractors",
      referenceNo: sc.certNo,
      title: `${sc.certNo} — ${sc.subcontractorName}`,
      subtitle: sc.scope ?? null,
      description: sc.notes ?? null,
      projectId: sc.projectId,
      projectName: proj?.name ?? null,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: sc.status,
      status:
        sc.status === "paid"
          ? "completed"
          : sc.status === "approved"
          ? "in_progress"
          : normalizeTaskStatus(sc.status),
      priority: overlay.personalPriority ?? (overdueDays > 0 ? "urgent" : "high"),
      criticalPathImpact: "high",
      ballInCourt,
      workflowStage: "sub_cert_approve",
      dueDate: null,
      scheduledDate: null,
      ageDays: age,
      overdueDays,
      slaBreached: overdueDays > 0,
      slaDueToday: false,
      completedToday: Boolean(sc.approvedAt && isoDay(sc.approvedAt) === todayIso),
      deepLink: `/payments/certificates/${sc.id}`,
      directDraggable: false,
      preparerUserId: sc.createdBy ?? null,
      preparerName: sc.createdBy ? userNameById.get(sc.createdBy) || null : null,
      commercial: canSeeCommercial
        ? { amount: num(sc.netPayable), currency: "SAR", secondaryLabel: sc.subcontractorName }
        : null,
      overlay,
      activeDelegation,
      latestAttestation: getAttestationInfo("subcontractor_certificate", sc.id),
      requiresApprovalDecision: requiresDecision,
      approvalCategory: requiresDecision ? "subcontractors" : null,
      inlineApproveSupported: requiresDecision,
      requiresFullInspectionPage: false,
      sodConflict: requiresDecision && !sod.allowed,
      sodConflictReason: !sod.allowed ? sod.conflictRole : null,
      viaWorkflowMatrix: viaMatrix,
    });
  }

  // -------------------------------------------------------------------------
  // 5c. SUBCONTRACTOR CHARGEBACKS (CB-XXXX)
  // -------------------------------------------------------------------------
  for (const cb of chargebackRows) {
    if (cb.status === "cancelled") continue;
    const proj = projectById.get(cb.projectId);
    const wfPerms = wfPermsByProject.get(cb.projectId);
    const viaMatrix = Boolean(wfPerms?.sub_settlement_chargeback?.hasConfig);
    const canApproveCb = viaMatrix
      ? Boolean(wfPerms?.sub_settlement_chargeback?.allowed)
      : isAdminRole || isProjectManager;

    const isDone = cb.status === "applied" || cb.status === "converted";
    const waitingApprove = cb.status === "proposed" && canApproveCb;
    const baseBic: BallInCourtState = isDone
      ? "completed"
      : waitingApprove
      ? "mine_pool"
      : "waiting_on_counterparty";

    const { ballInCourt, activeDelegation, canDecideViaDelegation } = applyDelegationOverlay(
      "chargeback",
      cb.id,
      waitingApprove,
      baseBic
    );
    const requiresDecision = cb.status === "proposed" && (waitingApprove || canDecideViaDelegation);
    const sod = MySpacePermissions.checkSeparationOfDuties({
      actorUserId: me,
      preparerUserId: cb.createdBy,
    });
    const age = calcAgeDays(cb.createdAt);
    const overdueDays =
      cb.status === "proposed" && age > DECISION_OVERDUE_DAYS ? age - DECISION_OVERDUE_DAYS : 0;
    const overlay = getOverlay("chargeback", cb.id, isDone);

    items.push({
      uid: `chargeback:${cb.id}`,
      entityType: "chargeback",
      entityId: cb.id,
      module: "subcontractors",
      referenceNo: cb.chargeNo,
      title: `${cb.chargeNo} — ${cb.subcontractorName}`,
      subtitle: cb.reason,
      description: cb.reason,
      projectId: cb.projectId,
      projectName: proj?.name ?? null,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: cb.status,
      status: isDone ? "completed" : cb.status === "proposed" ? "waiting_approval" : "in_progress",
      priority: overlay.personalPriority ?? (overdueDays > 0 ? "high" : "medium"),
      criticalPathImpact: "medium",
      ballInCourt,
      workflowStage: "sub_settlement_chargeback",
      dueDate: null,
      scheduledDate: null,
      ageDays: age,
      overdueDays,
      slaBreached: overdueDays > 0,
      slaDueToday: false,
      completedToday: Boolean(cb.approvedAt && isoDay(cb.approvedAt) === todayIso),
      deepLink: `/payments?tab=subcontractors&project=${cb.projectId}`,
      directDraggable: false,
      preparerUserId: cb.createdBy ?? null,
      preparerName: cb.createdBy ? userNameById.get(cb.createdBy) || null : null,
      commercial: canSeeCommercial
        ? { amount: num(cb.amount), currency: "SAR", secondaryLabel: cb.subcontractorName }
        : null,
      overlay,
      activeDelegation,
      latestAttestation: getAttestationInfo("chargeback", cb.id),
      requiresApprovalDecision: requiresDecision,
      approvalCategory: requiresDecision ? "subcontractors" : null,
      inlineApproveSupported: requiresDecision,
      requiresFullInspectionPage: false,
      sodConflict: requiresDecision && !sod.allowed,
      sodConflictReason: !sod.allowed ? sod.conflictRole : null,
      viaWorkflowMatrix: viaMatrix,
    });
  }

  // -------------------------------------------------------------------------
  // 6a. RFQs & 6b. PURCHASE ORDERS & 6c. DELIVERY DISCREPANCIES
  // -------------------------------------------------------------------------
  for (const rfq of rfqRows) {
    if (rfq.status === "cancelled") continue;
    const isDone = rfq.status === "awarded" || rfq.status === "closed";
    const wfPerms = wfPermsByProject.get(rfq.projectId);
    const canAward = wfPerms?.rfq_award?.hasConfig ? wfPerms.rfq_award.allowed : isAdminRole || isProjectManager;
    const dueIso = rfq.dueDate ? String(rfq.dueDate).slice(0, 10) : null;
    const overdueDays = !isDone && dueIso && dueIso < todayIso ? daysBetween(dueIso, todayIso) : 0;
    const isMine = (rfq.status === "evaluating" && canAward) || rfq.createdBy === me;
    if (!isMine && !isProjectManager) continue;

    const overlay = getOverlay("rfq", rfq.id, isDone);
    const proj = projectById.get(rfq.projectId);

    items.push({
      uid: `rfq:${rfq.id}`,
      entityType: "rfq",
      entityId: rfq.id,
      module: "procurement",
      referenceNo: rfq.rfqNumber,
      title: rfq.title,
      subtitle: rfq.status,
      description: rfq.description ?? null,
      projectId: rfq.projectId,
      projectName: proj?.name ?? null,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: rfq.status,
      status: isDone ? "completed" : rfq.status === "evaluating" ? "waiting_review" : "in_progress",
      priority: overlay.personalPriority ?? (overdueDays > 0 ? "high" : "medium"),
      criticalPathImpact: "medium",
      ballInCourt: isDone ? "completed" : isMine ? "mine_direct" : "waiting_on_counterparty",
      workflowStage: "rfq_award",
      dueDate: dueIso,
      scheduledDate: null,
      ageDays: calcAgeDays(rfq.createdAt),
      overdueDays,
      slaBreached: overdueDays > 0,
      slaDueToday: !isDone && dueIso === todayIso,
      completedToday: false,
      deepLink: `/projects/${rfq.projectId}/rfqs/${rfq.id}`,
      directDraggable: false,
      preparerUserId: rfq.createdBy ?? null,
      preparerName: rfq.createdBy ? userNameById.get(rfq.createdBy) || null : null,
      commercial: null,
      overlay,
      activeDelegation: getDelegationInfo("rfq", rfq.id),
      latestAttestation: getAttestationInfo("rfq", rfq.id),
      requiresApprovalDecision: false,
      approvalCategory: null,
      inlineApproveSupported: false,
      requiresFullInspectionPage: false,
      sodConflict: false,
      viaWorkflowMatrix: Boolean(wfPerms?.rfq_award?.hasConfig),
    });
  }

  for (const po of poRows) {
    if (po.status === "cancelled") continue;
    const proj = projectById.get(po.projectId);
    const wfPerms = wfPermsByProject.get(po.projectId);
    const viaMatrix = Boolean(wfPerms?.po_approve?.hasConfig);
    const canApprovePo = viaMatrix
      ? Boolean(wfPerms?.po_approve?.allowed)
      : isAdminRole;

    const isDone = po.status === "completed";
    const waitingApprove = po.status === "draft" && canApprovePo;
    const expectedIso = po.expectedDeliveryDate ? String(po.expectedDeliveryDate).slice(0, 10) : null;
    const overdueDays =
      !isDone && expectedIso && expectedIso < todayIso ? daysBetween(expectedIso, todayIso) : 0;

    const baseBic: BallInCourtState = isDone
      ? "completed"
      : waitingApprove
      ? "mine_pool"
      : po.createdBy === me
      ? "active_record"
      : "waiting_on_counterparty";

    const { ballInCourt, activeDelegation, canDecideViaDelegation } = applyDelegationOverlay(
      "purchase_order",
      po.id,
      waitingApprove,
      baseBic
    );
    const requiresDecision = po.status === "draft" && (waitingApprove || canDecideViaDelegation);
    const sod = MySpacePermissions.checkSeparationOfDuties({
      actorUserId: me,
      preparerUserId: po.createdBy,
    });
    const overlay = getOverlay("purchase_order", po.id, isDone);

    items.push({
      uid: `purchase_order:${po.id}`,
      entityType: "purchase_order",
      entityId: po.id,
      module: "procurement",
      referenceNo: po.poNumber,
      title: po.title,
      subtitle: expectedIso ? `التوريد المتوقع: ${expectedIso}` : po.status,
      description: po.termsAndConditions ?? null,
      projectId: po.projectId,
      projectName: proj?.name ?? null,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: po.status,
      status:
        isDone
          ? "completed"
          : po.status === "draft"
          ? "waiting_approval"
          : "in_progress",
      priority: overlay.personalPriority ?? (overdueDays > 0 ? "high" : "medium"),
      criticalPathImpact: overdueDays > 3 ? "high" : "medium",
      ballInCourt,
      workflowStage: "po_approve",
      dueDate: expectedIso,
      scheduledDate: po.status !== "draft" && !isDone ? expectedIso : null,
      ageDays: calcAgeDays(po.createdAt),
      overdueDays,
      slaBreached: overdueDays > 0,
      slaDueToday: !isDone && expectedIso === todayIso,
      completedToday: Boolean(po.approvedAt && isoDay(po.approvedAt) === todayIso),
      deepLink: `/projects/${po.projectId}/purchase-orders/${po.id}`,
      directDraggable: false,
      preparerUserId: po.createdBy ?? null,
      preparerName: po.createdBy ? userNameById.get(po.createdBy) || null : null,
      commercial: canSeeCommercial
        ? { amount: num(po.totalAmount), currency: "SAR" }
        : null,
      overlay,
      activeDelegation,
      latestAttestation: getAttestationInfo("purchase_order", po.id),
      requiresApprovalDecision: requiresDecision,
      approvalCategory: requiresDecision ? "procurement" : null,
      inlineApproveSupported: requiresDecision,
      requiresFullInspectionPage: false,
      sodConflict: requiresDecision && !sod.allowed,
      sodConflictReason: !sod.allowed ? sod.conflictRole : null,
      viaWorkflowMatrix: viaMatrix,
    });
  }

  for (const d of discrepancyRows) {
    const proj = projectById.get(d.projectId);
    const overlay = getOverlay("delivery_discrepancy", d.id, false);
    const age = calcAgeDays(d.createdAt);
    items.push({
      uid: `delivery_discrepancy:${d.id}`,
      entityType: "delivery_discrepancy",
      entityId: d.id,
      module: "procurement",
      referenceNo: d.shipmentNumber,
      title: `فرق استلام توريد — ${d.supplier}`,
      subtitle: d.deliveryInvoiceNumber ?? null,
      description: d.sourceReason ?? null,
      projectId: d.projectId,
      projectName: proj?.name ?? null,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: d.discrepancyStatus,
      status: "blocked",
      priority: overlay.personalPriority ?? "high",
      criticalPathImpact: "medium",
      ballInCourt: isAdminRole || isProjectManager ? "mine_pool" : "active_record",
      workflowStage: "delivery_discrepancy",
      dueDate: d.arrivalDate ? String(d.arrivalDate).slice(0, 10) : null,
      scheduledDate: null,
      ageDays: age,
      overdueDays: age > 3 ? age - 3 : 0,
      slaBreached: age > 3,
      slaDueToday: false,
      completedToday: false,
      deepLink: `/projects/${d.projectId}/deliveries`,
      directDraggable: false,
      commercial: null,
      overlay,
      activeDelegation: getDelegationInfo("delivery_discrepancy", d.id),
      latestAttestation: null,
      requiresApprovalDecision: false,
      approvalCategory: null,
      inlineApproveSupported: false,
      requiresFullInspectionPage: false,
      sodConflict: false,
      viaWorkflowMatrix: false,
    });
  }

  // -------------------------------------------------------------------------
  // 7. WAREHOUSE MATERIAL ISSUES (pending_approval)
  // -------------------------------------------------------------------------
  for (const mi of materialIssueRows) {
    const proj = projectById.get(mi.projectId);
    const isApproverPos = Boolean(whApproverByProject.get(mi.projectId));
    const wfPerms = wfPermsByProject.get(mi.projectId);
    const viaMatrix = Boolean(wfPerms?.wh_issue_approve?.hasConfig);
    const canApproveIssue = viaMatrix
      ? Boolean(wfPerms?.wh_issue_approve?.allowed)
      : InventoryPermissions.canApproveIssue(cu.user, isApproverPos);

    const baseBic: BallInCourtState = canApproveIssue ? "mine_pool" : "waiting_on_counterparty";
    const { ballInCourt, activeDelegation, canDecideViaDelegation } = applyDelegationOverlay(
      "material_issue",
      mi.id,
      canApproveIssue,
      baseBic
    );
    const requiresDecision = canApproveIssue || canDecideViaDelegation;
    const sod = MySpacePermissions.checkSeparationOfDuties({
      actorUserId: me,
      preparerUserId: mi.createdBy,
    });
    const age = calcAgeDays(mi.createdAt);
    const overdueDays = age > 2 ? age - 2 : 0;
    const overlay = getOverlay("material_issue", mi.id, false);

    items.push({
      uid: `material_issue:${mi.id}`,
      entityType: "material_issue",
      entityId: mi.id,
      module: "warehouse",
      referenceNo: mi.issueNumber,
      title: `${mi.issueNumber} — صرف إلى ${mi.issuedTo}`,
      subtitle: mi.purpose ?? mi.recipientType,
      description: mi.notes ?? null,
      projectId: mi.projectId,
      projectName: proj?.name ?? null,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: mi.status,
      status: "waiting_approval",
      priority: overlay.personalPriority ?? (overdueDays > 0 ? "urgent" : "high"),
      criticalPathImpact: "medium",
      ballInCourt,
      workflowStage: "wh_issue_approve",
      dueDate: mi.issueDate ? String(mi.issueDate).slice(0, 10) : null,
      scheduledDate: null,
      ageDays: age,
      overdueDays,
      slaBreached: overdueDays > 0,
      slaDueToday: false,
      completedToday: false,
      deepLink: `/projects/${mi.projectId}/warehouse`,
      directDraggable: false,
      preparerUserId: mi.createdBy ?? null,
      preparerName: mi.createdBy ? userNameById.get(mi.createdBy) || null : null,
      commercial: null,
      overlay,
      activeDelegation,
      latestAttestation: getAttestationInfo("material_issue", mi.id),
      requiresApprovalDecision: requiresDecision,
      approvalCategory: requiresDecision ? "warehouse" : null,
      inlineApproveSupported: requiresDecision,
      requiresFullInspectionPage: false,
      sodConflict: requiresDecision && !sod.allowed,
      sodConflictReason: !sod.allowed ? sod.conflictRole : null,
      viaWorkflowMatrix: viaMatrix,
    });
  }

  // -------------------------------------------------------------------------
  // 8a. BILL REQUESTS (BR-XXXX), 8b. PAYMENT ORDERS (PAY-XXXX), 8c. FINES
  // -------------------------------------------------------------------------
  for (const br of billRequestRows) {
    if (br.status === "cancelled") continue;
    const proj = projectById.get(br.projectId);
    const wfPerms = wfPermsByProject.get(br.projectId);
    const viaMatrix = Boolean(wfPerms?.pay_bill_receive?.hasConfig);
    const canReceiveBill = viaMatrix
      ? Boolean(wfPerms?.pay_bill_receive?.allowed)
      : isAccountant || isAdminRole;

    const isDone = br.status === "received";
    const waitingReceive = br.status === "submitted" && canReceiveBill;
    const waitingSubmit = br.status === "requested" || br.status === "returned";
    const dueIso = br.dueDate ? String(br.dueDate).slice(0, 10) : null;
    const overdueDays = !isDone && dueIso && dueIso < todayIso ? daysBetween(dueIso, todayIso) : 0;

    const baseBic: BallInCourtState = isDone
      ? "completed"
      : waitingReceive
      ? "mine_pool"
      : waitingSubmit && !isAccountant
      ? "mine_pool"
      : "waiting_on_counterparty";

    const { ballInCourt, activeDelegation, canDecideViaDelegation } = applyDelegationOverlay(
      "bill_request",
      br.id,
      waitingReceive,
      baseBic
    );
    const requiresDecision = br.status === "submitted" && (waitingReceive || canDecideViaDelegation);
    const sod = MySpacePermissions.checkSeparationOfDuties({
      actorUserId: me,
      submitterUserId: br.submittedBy,
    });
    const overlay = getOverlay("bill_request", br.id, isDone);

    items.push({
      uid: `bill_request:${br.id}`,
      entityType: "bill_request",
      entityId: br.id,
      module: "payments",
      referenceNo: br.requestNo,
      title: `${br.requestNo} — ${br.payeeName}`,
      subtitle: br.description,
      description: br.notes ?? br.description,
      projectId: br.projectId,
      projectName: proj?.name ?? null,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: br.status,
      status:
        isDone
          ? "completed"
          : br.status === "returned"
          ? "blocked"
          : br.status === "submitted"
          ? "waiting_approval"
          : "in_progress",
      priority: overlay.personalPriority ?? (overdueDays > 0 ? "high" : "medium"),
      criticalPathImpact: "medium",
      ballInCourt,
      workflowStage: br.status === "submitted" ? "pay_bill_receive" : "pay_bill_submit",
      dueDate: dueIso,
      scheduledDate: null,
      ageDays: calcAgeDays(br.createdAt),
      overdueDays,
      slaBreached: overdueDays > 0,
      slaDueToday: !isDone && dueIso === todayIso,
      completedToday: Boolean(br.receivedAt && isoDay(br.receivedAt) === todayIso),
      deepLink: `/payments?tab=bills&project=${br.projectId}&focus=${br.id}`,
      directDraggable: false,
      preparerUserId: br.submittedBy ?? br.requestedBy ?? null,
      preparerName:
        (br.submittedBy ? userNameById.get(br.submittedBy) : null) ||
        (br.requestedBy ? userNameById.get(br.requestedBy) : null) ||
        null,
      commercial: canSeeCommercial
        ? { amount: num(br.amount), currency: "SAR", secondaryLabel: br.payeeName }
        : null,
      overlay,
      activeDelegation,
      latestAttestation: getAttestationInfo("bill_request", br.id),
      requiresApprovalDecision: requiresDecision,
      approvalCategory: requiresDecision ? "finance" : null,
      inlineApproveSupported: requiresDecision,
      requiresFullInspectionPage: false,
      sodConflict: requiresDecision && !sod.allowed,
      sodConflictReason: !sod.allowed ? sod.conflictRole : null,
      viaWorkflowMatrix: viaMatrix,
    });
  }

  for (const po of paymentOrderRows) {
    if (po.status === "cancelled") continue;
    const proj = projectById.get(po.projectId);
    const wfPerms = wfPermsByProject.get(po.projectId);
    const viaMatrix = Boolean(wfPerms?.pay_order_approve?.hasConfig);
    const canApprovePay = viaMatrix
      ? Boolean(wfPerms?.pay_order_approve?.allowed)
      : isAdminRole || isProjectManager;
    const canDisburse = wfPerms?.pay_order_pay?.hasConfig
      ? Boolean(wfPerms.pay_order_pay.allowed)
      : isAccountant || isAdminRole;

    const isDone = po.status === "paid";
    const awaitsPm = (po.status === "pending_approval" || po.status === "requested") && canApprovePay;
    const awaitsAcc = (po.status === "approved" || po.status === "request_approved") && canDisburse;
    const age = calcAgeDays(po.submittedAt ?? po.createdAt);
    const overdueDays =
      (po.status === "pending_approval" || po.status === "requested") && age > DECISION_OVERDUE_DAYS
        ? age - DECISION_OVERDUE_DAYS
        : 0;

    const baseBic: BallInCourtState = isDone
      ? "completed"
      : awaitsPm || awaitsAcc
      ? "mine_pool"
      : po.status === "rejected" && po.createdBy === me
      ? "mine_direct"
      : "waiting_on_counterparty";

    const { ballInCourt, activeDelegation, canDecideViaDelegation } = applyDelegationOverlay(
      "payment_order",
      po.id,
      awaitsPm,
      baseBic
    );
    const requiresDecision =
      (po.status === "pending_approval" || po.status === "requested") &&
      (awaitsPm || canDecideViaDelegation);
    const sod = MySpacePermissions.checkSeparationOfDuties({
      actorUserId: me,
      preparerUserId: po.createdBy,
    });
    const overlay = getOverlay("payment_order", po.id, isDone);

    items.push({
      uid: `payment_order:${po.id}`,
      entityType: "payment_order",
      entityId: po.id,
      module: "payments",
      referenceNo: po.orderNo,
      title: `${po.orderNo} — ${po.payeeName}`,
      subtitle: po.reason ?? po.purpose ?? null,
      description: po.reason ?? null,
      projectId: po.projectId,
      projectName: proj?.name ?? null,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: po.status,
      status:
        isDone
          ? "completed"
          : po.status === "rejected"
          ? "blocked"
          : po.status === "pending_approval" || po.status === "requested"
          ? "waiting_approval"
          : "in_progress",
      priority: overlay.personalPriority ?? (overdueDays > 0 ? "urgent" : "high"),
      criticalPathImpact: "high",
      ballInCourt,
      workflowStage: "pay_order_approve",
      dueDate: null,
      scheduledDate: null,
      ageDays: age,
      overdueDays,
      slaBreached: overdueDays > 0,
      slaDueToday: false,
      completedToday: Boolean(
        (po.approvedAt && isoDay(po.approvedAt) === todayIso) ||
          (po.paidAt && isoDay(po.paidAt) === todayIso)
      ),
      deepLink: `/payments?tab=orders&project=${po.projectId}&focus=${po.id}`,
      directDraggable: false,
      preparerUserId: po.createdBy ?? null,
      preparerName: po.createdBy ? userNameById.get(po.createdBy) || null : null,
      commercial: canSeeCommercial
        ? { amount: num(po.amount), currency: "SAR", secondaryLabel: po.payeeName }
        : null,
      overlay,
      activeDelegation,
      latestAttestation: getAttestationInfo("payment_order", po.id),
      requiresApprovalDecision: requiresDecision,
      approvalCategory: requiresDecision ? "finance" : null,
      inlineApproveSupported: requiresDecision,
      requiresFullInspectionPage: false,
      sodConflict: requiresDecision && !sod.allowed,
      sodConflictReason: !sod.allowed ? sod.conflictRole : null,
      viaWorkflowMatrix: viaMatrix,
    });
  }

  for (const fine of fineRows) {
    if (fine.status === "cancelled") continue;
    const proj = projectById.get(fine.projectId);
    const isDone = fine.status === "paid" || fine.status === "waived";
    const canDecideWaiver = isAdminRole || isProjectManager;
    const waitingWaiver = fine.status === "waiver_requested" && canDecideWaiver;
    const dueIso = fine.dueDate ? String(fine.dueDate).slice(0, 10) : null;
    const overdueDays = !isDone && dueIso && dueIso < todayIso ? daysBetween(dueIso, todayIso) : 0;

    const baseBic: BallInCourtState = isDone
      ? "completed"
      : waitingWaiver
      ? "mine_pool"
      : "active_record";
    const { ballInCourt, activeDelegation, canDecideViaDelegation } = applyDelegationOverlay(
      "payment_fine",
      fine.id,
      waitingWaiver,
      baseBic
    );
    const requiresDecision = fine.status === "waiver_requested" && (waitingWaiver || canDecideViaDelegation);
    const sod = MySpacePermissions.checkSeparationOfDuties({
      actorUserId: me,
      requesterUserId: fine.waiverRequestedBy,
    });
    const overlay = getOverlay("payment_fine", fine.id, isDone);

    items.push({
      uid: `payment_fine:${fine.id}`,
      entityType: "payment_fine",
      entityId: fine.id,
      module: "payments",
      referenceNo: fine.referenceNo || `FINE-${fine.id.slice(0, 5).toUpperCase()}`,
      title: fine.title,
      subtitle: fine.authority ?? fine.liableParty,
      description: fine.waiverReason ?? fine.reason ?? null,
      projectId: fine.projectId,
      projectName: proj?.name ?? null,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: fine.status,
      status: isDone ? "completed" : fine.status === "waiver_requested" ? "waiting_approval" : "in_progress",
      priority: overlay.personalPriority ?? (overdueDays > 0 ? "urgent" : "medium"),
      criticalPathImpact: "medium",
      ballInCourt,
      workflowStage: "fine_waiver",
      dueDate: dueIso,
      scheduledDate: null,
      ageDays: calcAgeDays(fine.createdAt),
      overdueDays,
      slaBreached: overdueDays > 0,
      slaDueToday: !isDone && dueIso === todayIso,
      completedToday: false,
      deepLink: `/payments?tab=fines&project=${fine.projectId}&focus=${fine.id}`,
      directDraggable: false,
      preparerUserId: fine.waiverRequestedBy ?? fine.createdBy ?? null,
      preparerName:
        (fine.waiverRequestedBy ? userNameById.get(fine.waiverRequestedBy) : null) ||
        (fine.createdBy ? userNameById.get(fine.createdBy) : null) ||
        null,
      commercial: canSeeCommercial
        ? { amount: num(fine.amount), currency: "SAR" }
        : null,
      overlay,
      activeDelegation,
      latestAttestation: getAttestationInfo("payment_fine", fine.id),
      requiresApprovalDecision: requiresDecision,
      approvalCategory: requiresDecision ? "finance" : null,
      inlineApproveSupported: requiresDecision,
      requiresFullInspectionPage: false,
      sodConflict: requiresDecision && !sod.allowed,
      sodConflictReason: !sod.allowed ? sod.conflictRole : null,
      viaWorkflowMatrix: false,
    });
  }

  // -------------------------------------------------------------------------
  // 9. PERMITS & GOVERNMENT TRANSACTIONS (Steps + Attention Alerts)
  // -------------------------------------------------------------------------
  const permitTxById = new Map(permitTxRows.map((tx) => [tx.id, tx]));
  for (const step of permitStepRows) {
    const tx = permitTxById.get(step.transactionId);
    if (!tx || !(OPEN_PERMIT as readonly string[]).includes(tx.status)) continue;
    const proj = projectById.get(step.projectId);
    if (!proj) continue;
    const canManage = PermitPermissions.canManage(cu.user, projectRef(proj), cu.orgId);
    const isMyStep = step.assigneeUserId === me || (!step.assigneeUserId && tx.assigneeUserId === me);
    if (!isMyStep && !canManage) continue;

    const isDone = step.status === "done" || step.status === "skipped";
    const dueIso = (step.dueDate || tx.dueDate) ? String(step.dueDate || tx.dueDate).slice(0, 10) : null;
    const overdueDays = !isDone && dueIso && dueIso < todayIso ? daysBetween(dueIso, todayIso) : 0;
    const feeBlocksDone = step.isPaymentStep && num(tx.feeAmount) > 0 && !tx.feePaid;

    const baseBic: BallInCourtState = isDone
      ? "completed"
      : isMyStep
      ? "mine_direct"
      : "active_record";
    const { ballInCourt, activeDelegation, canDecideViaDelegation } = applyDelegationOverlay(
      "permit_step",
      step.id,
      isMyStep && !isDone,
      baseBic
    );
    const requiresDecision = !isDone && (isMyStep || canDecideViaDelegation) && !feeBlocksDone;
    const overlay = getOverlay("permit_step", step.id, isDone);

    items.push({
      uid: `permit_step:${step.id}`,
      entityType: "permit_step",
      entityId: step.id,
      module: "permits",
      referenceNo: `${tx.transactionNo}#${step.seq}`,
      title: `${step.title} (${tx.title})`,
      subtitle: tx.authorityName ?? tx.category,
      description: step.description ?? tx.notes ?? null,
      projectId: step.projectId,
      projectName: proj.name,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: step.status,
      status: isDone ? "completed" : feeBlocksDone ? "blocked" : step.status === "in_progress" ? "in_progress" : "not_started",
      priority: overlay.personalPriority ?? (overdueDays > 0 ? "urgent" : "medium"),
      criticalPathImpact: overdueDays > 0 ? "high" : "medium",
      ballInCourt,
      workflowStage: "permit_step",
      dueDate: dueIso,
      scheduledDate: null,
      ageDays: calcAgeDays(tx.createdAt),
      overdueDays,
      slaBreached: overdueDays > 0,
      slaDueToday: !isDone && dueIso === todayIso,
      completedToday: Boolean(isDone && step.completedAt && isoDay(step.completedAt) === todayIso),
      deepLink: `/permits/${tx.id}`,
      directDraggable: false,
      assigneeName: step.assigneeUserId ? userNameById.get(step.assigneeUserId) || null : null,
      assigneeUserId: step.assigneeUserId ?? null,
      commercial:
        canSeeCommercial && step.isPaymentStep && num(tx.feeAmount) > 0
          ? { amount: num(tx.feeAmount), currency: "SAR" }
          : null,
      overlay,
      activeDelegation,
      latestAttestation: getAttestationInfo("permit_step", step.id),
      requiresApprovalDecision: requiresDecision,
      approvalCategory: requiresDecision ? "permits_invitations" : null,
      inlineApproveSupported: requiresDecision,
      requiresFullInspectionPage: false,
      sodConflict: false,
      viaWorkflowMatrix: false,
    });
  }

  for (const tx of permitTxRows) {
    const proj = projectById.get(tx.projectId);
    if (!proj) continue;
    const canManage = PermitPermissions.canManage(cu.user, projectRef(proj), cu.orgId);
    if (!canManage && tx.assigneeUserId !== me) continue;
    const attention = permitAttention(tx as any, todayIso);
    if (!attention && tx.assigneeUserId !== me) continue;

    const isDone = tx.status === "completed";
    const dueIso = (tx.expiryDate || tx.dueDate) ? String(tx.expiryDate || tx.dueDate).slice(0, 10) : null;
    const overdueDays =
      attention === "expired" || attention === "overdue"
        ? dueIso && dueIso < todayIso
          ? daysBetween(dueIso, todayIso)
          : 1
        : 0;
    const overlay = getOverlay("permit_transaction", tx.id, isDone);

    items.push({
      uid: `permit_transaction:${tx.id}`,
      entityType: "permit_transaction",
      entityId: tx.id,
      module: "permits",
      referenceNo: tx.transactionNo,
      title: tx.title,
      subtitle: tx.authorityName ?? null,
      description: tx.notes ?? null,
      projectId: tx.projectId,
      projectName: proj.name,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: tx.status,
      status: isDone ? "completed" : tx.status === "returned" ? "blocked" : "in_progress",
      priority:
        overlay.personalPriority ??
        (attention === "expired" || attention === "overdue" ? "urgent" : attention ? "high" : "medium"),
      criticalPathImpact: attention === "expired" ? "critical" : "medium",
      ballInCourt: isDone ? "completed" : tx.assigneeUserId === me || canManage ? "mine_direct" : "active_record",
      workflowStage: attention ?? tx.status,
      dueDate: dueIso,
      scheduledDate: null,
      ageDays: calcAgeDays(tx.createdAt),
      overdueDays,
      slaBreached: overdueDays > 0,
      slaDueToday: !isDone && dueIso === todayIso,
      completedToday: false,
      deepLink: `/permits/${tx.id}`,
      directDraggable: false,
      assigneeName: tx.assigneeUserId ? userNameById.get(tx.assigneeUserId) || null : tx.responsibleName ?? null,
      assigneeUserId: tx.assigneeUserId ?? null,
      commercial:
        canSeeCommercial && num(tx.feeAmount) > 0
          ? { amount: num(tx.feeAmount), currency: "SAR" }
          : null,
      overlay,
      activeDelegation: getDelegationInfo("permit_transaction", tx.id),
      latestAttestation: getAttestationInfo("permit_transaction", tx.id),
      requiresApprovalDecision: false,
      approvalCategory: null,
      inlineApproveSupported: false,
      requiresFullInspectionPage: false,
      sodConflict: false,
      viaWorkflowMatrix: false,
    });
  }

  // -------------------------------------------------------------------------
  // 10. UNIT HANDOVERS (Customer Service / Developer Admin / Super Admin only)
  // -------------------------------------------------------------------------
  for (const ho of handoverRows) {
    if (ho.status === "cancelled") continue;
    const proj = projectById.get(ho.projectId);
    const isDone = ho.status === "handed_over";
    const schedIso =
      (ho.inspectionDate ? String(ho.inspectionDate).slice(0, 10) : null) ||
      (ho.handoverDate ? String(ho.handoverDate).slice(0, 10) : null);
    const overdueDays = !isDone && schedIso && schedIso < todayIso ? daysBetween(schedIso, todayIso) : 0;
    const overlay = getOverlay("unit_handover", ho.id, isDone);

    items.push({
      uid: `unit_handover:${ho.id}`,
      entityType: "unit_handover",
      entityId: ho.id,
      module: "handover",
      referenceNo: ho.handoverNo,
      title: `تسليم وحدة — ${ho.handoverNo}`,
      subtitle: ho.contractNumber ? `عقد: ${ho.contractNumber}` : ho.status,
      description: ho.notes ?? null,
      projectId: ho.projectId,
      projectName: proj?.name ?? null,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: ho.status,
      status: isDone ? "completed" : ho.status === "ready_for_handover" ? "waiting_review" : "in_progress",
      priority: overlay.personalPriority ?? (schedIso === todayIso ? "urgent" : "medium"),
      criticalPathImpact: "medium",
      ballInCourt: isDone ? "completed" : "mine_direct",
      workflowStage: ho.status,
      dueDate: schedIso,
      scheduledDate: !isDone ? schedIso : null,
      ageDays: calcAgeDays(ho.createdAt),
      overdueDays,
      slaBreached: overdueDays > 0,
      slaDueToday: !isDone && schedIso === todayIso,
      completedToday: Boolean(isDone && ho.completedAt && isoDay(ho.completedAt) === todayIso),
      deepLink: `/handover/${ho.id}`,
      directDraggable: false,
      preparerUserId: ho.createdBy ?? null,
      preparerName: ho.createdBy ? userNameById.get(ho.createdBy) || null : null,
      commercial: null,
      overlay,
      activeDelegation: getDelegationInfo("unit_handover", ho.id),
      latestAttestation: getAttestationInfo("unit_handover", ho.id),
      requiresApprovalDecision: false,
      approvalCategory: null,
      inlineApproveSupported: false,
      requiresFullInspectionPage: false,
      sodConflict: false,
      viaWorkflowMatrix: false,
    });
  }

  // -------------------------------------------------------------------------
  // 11. ORGANIZATION PROJECT INVITATIONS
  // -------------------------------------------------------------------------
  for (const inv of invitationRows) {
    const canRespond = ProjectInvitationPermissions.canRespond(cu.user, inv, cu.orgId);
    if (!canRespond) continue;
    const expIso = inv.expiresAt ? String(inv.expiresAt).slice(0, 10) : null;
    const age = calcAgeDays(inv.createdAt);
    const overlay = getOverlay("project_invitation", inv.id, false);

    items.push({
      uid: `project_invitation:${inv.id}`,
      entityType: "project_invitation",
      entityId: inv.id,
      module: "invitations",
      referenceNo: `INV-${inv.id.slice(0, 6).toUpperCase()}`,
      title: `دعوة انضمام لمشروع بصفة (${inv.role || inv.sectorType})`,
      subtitle: expIso ? `تنتهي: ${expIso}` : null,
      description: null,
      projectId: inv.projectId ?? null,
      projectName: inv.projectId ? projectById.get(inv.projectId)?.name ?? null : null,
      organizationId: cu.orgId,
      isPersonal: false,
      rawStatus: inv.status,
      status: "waiting_approval",
      priority: overlay.personalPriority ?? "high",
      criticalPathImpact: "medium",
      ballInCourt: "mine_direct",
      workflowStage: "project_invitation",
      dueDate: expIso,
      scheduledDate: null,
      ageDays: age,
      overdueDays: 0,
      slaBreached: false,
      slaDueToday: expIso === todayIso,
      completedToday: false,
      deepLink: `/invitations`,
      directDraggable: false,
      preparerUserId: inv.invitedByUserId ?? null,
      preparerName: inv.invitedByUserId ? userNameById.get(inv.invitedByUserId) || null : null,
      commercial: null,
      overlay,
      activeDelegation: null,
      latestAttestation: getAttestationInfo("project_invitation", inv.id),
      requiresApprovalDecision: true,
      approvalCategory: "permits_invitations",
      inlineApproveSupported: true,
      requiresFullInspectionPage: false,
      sodConflict: false,
      viaWorkflowMatrix: false,
    });
  }

  // =========================================================================
  // SORTING, MY DAY BUCKETING & KPI COMPUTATION
  // =========================================================================
  items.sort((a, b) => {
    const scoreA = computeCriticalPathScore(a.criticalPathImpact, a.priority, a.overdueDays);
    const scoreB = computeCriticalPathScore(b.criticalPathImpact, b.priority, b.overdueDays);
    return scoreB - scoreA || b.ageDays - a.ageDays;
  });

  const isActionableForViewer = (item: UnifiedWorkItem) =>
    item.status !== "completed" &&
    (item.ballInCourt === "mine_direct" ||
      item.ballInCourt === "mine_delegated" ||
      item.ballInCourt === "mine_pool" ||
      item.overlay.pinnedToday);

  const overdueIds = items
    .filter((i) => isActionableForViewer(i) && (i.overdueDays > 0 || i.slaBreached))
    .map((i) => i.uid);

  const approvalsItems = items.filter((i) => i.requiresApprovalDecision && i.status !== "completed");
  const approvalsIds = approvalsItems.map((i) => i.uid);

  const approvalsTodayIds = approvalsItems
    .slice(0, 12)
    .map((i) => i.uid);

  const dueOrPinnedTodayIds = items
    .filter(
      (i) =>
        i.status !== "completed" &&
        (i.overlay.pinnedToday || (i.slaDueToday && isActionableForViewer(i)))
    )
    .map((i) => i.uid);

  const scheduledSiteTodayIds = items
    .filter((i) => i.status !== "completed" && i.scheduledDate === todayIso)
    .map((i) => i.uid);

  const todayUniqueSet = new Set([
    ...overdueIds,
    ...approvalsTodayIds,
    ...dueOrPinnedTodayIds,
    ...scheduledSiteTodayIds,
  ]);

  const urgentOrOverdueApprovals = approvalsItems.filter(
    (i) => i.overdueDays > 0 || i.slaBreached || i.priority === "urgent"
  ).length;

  const pendingCommercialTotalSar = canSeeCommercial
    ? approvalsItems.reduce((sum, i) => sum + (i.commercial?.amount ?? 0), 0)
    : null;

  const reviewerVerifiedReadyCount = approvalsItems.filter(
    (i) =>
      i.activeDelegation?.mode === "assign_reviewer" &&
      i.activeDelegation.status === "review_submitted" &&
      i.activeDelegation.reviewVerdict === "verified"
  ).length;

  return {
    todayIso,
    // Decision 1: Smart Default Landing — opens on Approvals if urgent/overdue approvals await viewer, else My Day
    smartDefaultTab: urgentOrOverdueApprovals > 0 ? "approvals" : "my-day",
    viewer: {
      userId: me,
      fullName: userRecord?.fullNameArabic || userRecord?.fullName || userRecord?.username || "",
      role: cu.user.role,
      organizationId: cu.orgId,
      organizationSectorType: cu.user.organizationSectorType ?? null,
      isProjectManager,
      isAccountant,
      canSeeCommercial,
      canDelegateExecution: canGrantExecutionDelegation,
      hasSavedSignature,
      signatureDataUrl: userRecord?.signature ?? null,
    },
    kpis: {
      todayTotal: todayUniqueSet.size,
      overdueOrSlaBreached: overdueIds.length,
      pendingApprovals: approvalsItems.length,
      urgentOrOverdueApprovals,
      scheduledTodayCount: scheduledSiteTodayIds.length,
      criticalCount: items.filter(
        (i) => isActionableForViewer(i) && i.criticalPathImpact === "critical"
      ).length,
      completedTodayCount: items.filter((i) => i.completedToday).length,
      rolledOverPinsCount: items.filter((i) => i.overlay.isRolledOverPin).length,
      pendingCommercialTotalSar,
      reviewerVerifiedReadyCount,
    },
    projects: visibleProjects
      .map((p) => ({ id: p.id, name: p.name, status: p.status }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    colleagues,
    buckets,
    items,
    myDay: {
      overdueIds,
      approvalsTodayIds,
      dueOrPinnedTodayIds,
      scheduledSiteTodayIds,
    },
    approvalsIds,
  };
}

export async function getMySpaceBadgeCount(cu: MySpaceCurrentUser): Promise<{
  urgentCount: number;
  pendingApprovals: number;
  overdueCount: number;
}> {
  const cacheKey = `${cu.user.id}:all`;
  const cached = payloadCache.get(cacheKey);
  if (cached && Date.now() - cached.computedAt < BADGE_REUSE_TTL_MS) {
    return {
      urgentCount: cached.payload.kpis.pendingApprovals + cached.payload.kpis.overdueOrSlaBreached,
      pendingApprovals: cached.payload.kpis.pendingApprovals,
      overdueCount: cached.payload.kpis.overdueOrSlaBreached,
    };
  }
  const payload = await buildMySpaceStage1Payload(cu);
  return {
    urgentCount: payload.kpis.pendingApprovals + payload.kpis.overdueOrSlaBreached,
    pendingApprovals: payload.kpis.pendingApprovals,
    overdueCount: payload.kpis.overdueOrSlaBreached,
  };
}
