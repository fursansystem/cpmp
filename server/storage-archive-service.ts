// Unified Project Storage Archive & Metadata Service
// Keeps Project Storage (documents + project_folders) automatically organized with rich bilingual folders
// and origin + usages[] metadata across all modules — without duplicating files in R2.

import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "./db";
import {
  clients,
  deliveries,
  documents,
  handoverAttachments,
  materialAttachments,
  materials,
  paymentAttachments,
  paymentBillRequests,
  paymentChargebacks,
  paymentFines,
  paymentOrders,
  paymentSubcontractorCertificates,
  permitAttachments,
  permitTransactions,
  projectFolders,
  projectSubcontractors,
  quotations,
  requestAttachments,
  requestDocuments,
  requestRevisions,
  requests,
  rfqs,
  subcontractorContracts,
  supplierAttachments,
  suppliers,
  unitHandovers,
  users,
} from "@shared/schema";
import {
  DOCUMENT_TYPE_INFO,
  getDocumentMetadata,
  isImageAttachment,
  type DocumentMetadata,
  type DocumentTypeKey,
  type DocumentUsageRef,
} from "@shared/document-metadata";

let metadataColumnEnsured: Promise<void> | null = null;

export function ensureDocumentsMetadataColumn(): Promise<void> {
  if (!metadataColumnEnsured) {
    metadataColumnEnsured = db
      .execute(sql`ALTER TABLE documents ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb`)
      .then(() => undefined)
      .catch((err) => {
        console.error("[StorageArchive] Could not ensure documents.metadata column:", err?.message || err);
        metadataColumnEnsured = null;
      });
  }
  return metadataColumnEnsured;
}

export function formatFileSizeLabel(bytes?: number | null): string {
  const n = Number(bytes ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "unknown";
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${n} B`;
}

function normalizeObjectPath(path: string): string {
  const trimmed = (path || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://") || trimmed.startsWith("data:")) {
    return trimmed;
  }
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function pathLookupKey(raw?: string | null): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  const r2Base = (process.env.R2_PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
  let s = trimmed;
  if (r2Base && s.startsWith(r2Base)) {
    s = s.slice(r2Base.length);
  }
  return s.replace(/^\/+/, "").toLowerCase();
}

function extractFileType(fileName: string): string {
  const ext = (fileName.split(".").pop() || "").trim().toUpperCase();
  return ext && ext.length <= 10 ? ext : "FILE";
}

function mergeTags(existing: string[] | null | undefined, additions: (string | null | undefined)[]): string[] {
  const set = new Set<string>((existing ?? []).map((t) => String(t).trim()).filter(Boolean));
  for (const a of additions) {
    const v = (a ?? "").trim();
    if (v) set.add(v);
  }
  return Array.from(set).slice(0, 12);
}

function usageMatches(a: DocumentUsageRef, b: DocumentUsageRef): boolean {
  if (a.sourceTable && b.sourceTable && a.sourceId && b.sourceId) {
    return a.sourceTable === b.sourceTable && a.sourceId === b.sourceId;
  }
  return a.entityType === b.entityType && a.entityId === b.entityId && a.docType === b.docType;
}

function upsertUsage(existing: DocumentUsageRef[] | undefined, next: DocumentUsageRef): DocumentUsageRef[] {
  const list = Array.isArray(existing) ? [...existing] : [];
  const idx = list.findIndex((u) => usageMatches(u, next));
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...next, addedAt: list[idx].addedAt || next.addedAt };
  } else {
    list.push(next);
  }
  return list;
}

async function resolveActorUserId(preferred?: string | null): Promise<string | null> {
  if (preferred) return preferred;
  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, "super_admin"))
    .limit(1);
  if (admin) return admin.id;
  const [anyUser] = await db.select({ id: users.id }).from(users).limit(1);
  return anyUser?.id ?? null;
}

/**
 * Ensures a nested path of bilingual folders exists inside a project's storage.
 * Creates missing levels lazily; safe against repeated calls.
 */
export async function ensureFolderPath(
  projectId: string,
  folderNames: string[],
  createdBy?: string | null,
): Promise<{ folderId: string | null; createdCount: number }> {
  if (!folderNames || folderNames.length === 0) return { folderId: null, createdCount: 0 };
  const actorId = await resolveActorUserId(createdBy);
  if (!actorId) return { folderId: null, createdCount: 0 };

  let parentId: string | null = null;
  let createdCount = 0;

  for (const rawName of folderNames) {
    const name = rawName.trim();
    if (!name) continue;

    const siblings = await db
      .select()
      .from(projectFolders)
      .where(
        and(
          eq(projectFolders.projectId, projectId),
          parentId ? eq(projectFolders.parentId, parentId) : isNull(projectFolders.parentId),
        ),
      );

    const existing = siblings.find((f) => f.name.trim().toLowerCase() === name.toLowerCase());
    if (existing) {
      parentId = existing.id;
    } else {
      const insertedFolders: Array<{ id: string }> = await db
        .insert(projectFolders)
        .values({
          projectId,
          name,
          parentId,
          createdBy: actorId,
        })
        .returning({ id: projectFolders.id });
      parentId = insertedFolders[0]?.id ?? null;
      createdCount += 1;
    }
  }

  return { folderId: parentId, createdCount };
}

export interface ArchiveAttachmentParams {
  projectId: string;
  docType: DocumentTypeKey;
  fileName: string;
  objectPath: string;
  contentType?: string | null;
  size?: number | null;
  uploadedBy?: string | null;
  usage: Omit<DocumentUsageRef, "module" | "docType" | "addedAt">;
  extraTags?: (string | null | undefined)[];
}

/**
 * Mirrors an uploaded attachment from any module into Project Storage (`documents`)
 * with bilingual auto-folder routing and unified origin + usages[] metadata.
 * Reuses existing document row if the same objectPath is already registered.
 */
export async function archiveAttachmentToProjectStorage(
  params: ArchiveAttachmentParams,
): Promise<{ documentId: string; created: boolean } | null> {
  try {
    await ensureDocumentsMetadataColumn();
    const info = DOCUMENT_TYPE_INFO[params.docType] ?? DOCUMENT_TYPE_INFO.general;
    const normalizedPath = normalizeObjectPath(params.objectPath);
    if (!normalizedPath) return null;

    const fullUsage: DocumentUsageRef = {
      ...params.usage,
      module: info.module,
      docType: params.docType,
      addedAt: new Date().toISOString(),
    };

    const rawNoSlash = normalizedPath.startsWith("/") ? normalizedPath.slice(1) : normalizedPath;
    const rawTrimmed = (params.objectPath || "").trim();

    // Targeted indexed SQL lookup (never loads all project docs)
    const matchConditions = [
      eq(documents.fileData, normalizedPath),
      eq(documents.fileUrl, normalizedPath),
      eq(documents.fileData, rawNoSlash),
      eq(documents.fileUrl, rawNoSlash),
    ];
    if (rawTrimmed && rawTrimmed !== normalizedPath && rawTrimmed !== rawNoSlash) {
      matchConditions.push(eq(documents.fileData, rawTrimmed), eq(documents.fileUrl, rawTrimmed));
    }

    const [existingByPath] = await db
      .select()
      .from(documents)
      .where(and(eq(documents.projectId, params.projectId), or(...matchConditions)))
      .limit(1);

    let existing = existingByPath;
    if (!existing && params.usage.sourceTable && params.usage.sourceId) {
      const [existingByOrigin] = await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.projectId, params.projectId),
            sql`${documents.metadata}->'origin'->>'sourceTable' = ${params.usage.sourceTable}`,
            sql`${documents.metadata}->'origin'->>'sourceId' = ${params.usage.sourceId}`,
          ),
        )
        .limit(1);
      existing = existingByOrigin;
    }

    const tagCandidates = [
      info.labelAr,
      params.usage.entityRef,
      params.usage.partyName,
      ...(params.extraTags ?? []),
    ];

    if (existing) {
      const curMeta = getDocumentMetadata(existing.metadata);
      const updatedMeta: DocumentMetadata = {
        origin: curMeta.origin ?? {
          module: info.module,
          docType: params.docType,
          folderPath: info.folderPath,
          autoManaged: false,
          sourceTable: params.usage.sourceTable ?? null,
          sourceId: params.usage.sourceId ?? null,
        },
        usages: upsertUsage(curMeta.usages, fullUsage),
      };
      await db
        .update(documents)
        .set({
          metadata: updatedMeta,
          tags: mergeTags(existing.tags, tagCandidates),
        })
        .where(eq(documents.id, existing.id));
      return { documentId: existing.id, created: false };
    }

    const { folderId } = await ensureFolderPath(params.projectId, info.folderPath, params.uploadedBy);
    const initialMeta: DocumentMetadata = {
      origin: {
        module: info.module,
        docType: params.docType,
        folderPath: info.folderPath,
        autoManaged: true,
        sourceTable: params.usage.sourceTable ?? null,
        sourceId: params.usage.sourceId ?? null,
      },
      usages: [fullUsage],
    };

    const [inserted] = await db
      .insert(documents)
      .values({
        projectId: params.projectId,
        folderId,
        name: params.fileName,
        fileName: params.fileName,
        type: extractFileType(params.fileName),
        category: info.category,
        size: formatFileSizeLabel(params.size),
        fileData: normalizedPath,
        fileUrl: normalizedPath,
        uploadedBy: params.uploadedBy ?? null,
        tags: mergeTags([], tagCandidates),
        metadata: initialMeta,
      })
      .returning({ id: documents.id });

    return { documentId: inserted.id, created: true };
  } catch (err: any) {
    console.error("[StorageArchive] archiveAttachmentToProjectStorage failed:", err?.message || err);
    return null;
  }
}

/**
 * Attaches a usage reference to an existing Project Storage document (e.g. chosen via ProjectStorageModal
 * for a supplier, material, quotation, delivery note, or engineering request).
 * Preserves the document's original folder unless moveToPreferredFolder is explicitly requested.
 */
export async function attachUsageToDocument(
  documentId: string,
  usageInput: Omit<DocumentUsageRef, "module" | "addedAt">,
  options?: { moveToPreferredFolder?: boolean; actorUserId?: string | null; extraTags?: (string | null | undefined)[] },
): Promise<{ moved: boolean } | null> {
  try {
    await ensureDocumentsMetadataColumn();
    const [doc] = await db.select().from(documents).where(eq(documents.id, documentId));
    if (!doc) return null;

    const info = DOCUMENT_TYPE_INFO[usageInput.docType] ?? DOCUMENT_TYPE_INFO.general;
    const fullUsage: DocumentUsageRef = {
      ...usageInput,
      module: info.module,
      addedAt: new Date().toISOString(),
    };

    const curMeta = getDocumentMetadata(doc.metadata);
    const nextOrigin = curMeta.origin ?? {
      module: info.module,
      docType: usageInput.docType,
      folderPath: info.folderPath,
      autoManaged: false,
      sourceTable: usageInput.sourceTable ?? null,
      sourceId: usageInput.sourceId ?? null,
    };

    const nextMeta: DocumentMetadata = {
      origin: nextOrigin,
      usages: upsertUsage(curMeta.usages, fullUsage),
    };

    let nextFolderId = doc.folderId;
    let moved = false;
    if (options?.moveToPreferredFolder && info.folderPath.length > 0) {
      const target = await ensureFolderPath(doc.projectId, info.folderPath, options.actorUserId ?? doc.uploadedBy);
      if (target.folderId && target.folderId !== doc.folderId) {
        nextFolderId = target.folderId;
        moved = true;
      }
    }

    const nextTags = mergeTags(doc.tags, [
      info.labelAr,
      usageInput.entityRef,
      usageInput.partyName,
      ...(options?.extraTags ?? []),
    ]);

    await db
      .update(documents)
      .set({
        folderId: nextFolderId,
        category: doc.category === "general" ? info.category : doc.category,
        tags: nextTags,
        metadata: nextMeta,
      })
      .where(eq(documents.id, doc.id));

    return { moved };
  } catch (err: any) {
    console.error("[StorageArchive] attachUsageToDocument failed:", err?.message || err);
    return null;
  }
}

/**
 * Removes a usage reference when an attachment or link is deleted from its owning module.
 * Only deletes the `documents` row if it was autoManaged AND has zero remaining usages.
 */
export async function removeUsageFromProjectStorage(
  projectId: string,
  match: { sourceTable?: string; sourceId?: string; entityType?: string; entityId?: string; documentId?: string },
): Promise<void> {
  try {
    await ensureDocumentsMetadataColumn();
    let candidates: (typeof documents.$inferSelect)[] = [];
    if (match.documentId) {
      candidates = await db.select().from(documents).where(eq(documents.id, match.documentId));
    } else if (projectId && match.sourceTable && match.sourceId) {
      candidates = await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.projectId, projectId),
            sql`${documents.metadata}->'usages' @> ${JSON.stringify([{ sourceTable: match.sourceTable, sourceId: match.sourceId }])}::jsonb`,
          ),
        );
    } else if (projectId && match.entityType && match.entityId) {
      candidates = await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.projectId, projectId),
            sql`${documents.metadata}->'usages' @> ${JSON.stringify([{ entityType: match.entityType, entityId: match.entityId }])}::jsonb`,
          ),
        );
    }

    for (const doc of candidates) {
      const meta = getDocumentMetadata(doc.metadata);
      const usages = meta.usages ?? [];
      if (usages.length === 0) continue;

      const remaining = usages.filter((u) => {
        if (match.sourceTable && match.sourceId) {
          return !(u.sourceTable === match.sourceTable && u.sourceId === match.sourceId);
        }
        if (match.entityType && match.entityId) {
          return !(u.entityType === match.entityType && u.entityId === match.entityId);
        }
        return true;
      });

      if (remaining.length === usages.length) continue;

      if (remaining.length === 0 && meta.origin?.autoManaged) {
        await db.delete(documents).where(eq(documents.id, doc.id));
      } else {
        await db
          .update(documents)
          .set({
            metadata: {
              ...meta,
              usages: remaining,
            },
          })
          .where(eq(documents.id, doc.id));
      }
    }
  } catch (err: any) {
    console.error("[StorageArchive] removeUsageFromProjectStorage failed:", err?.message || err);
  }
}

/**
 * Updates the `locked` flag inside metadata usages for a subcontractor contract's documents
 * whenever the contract is settled, terminated, or reopened.
 */
export async function setContractDocumentsLockState(
  projectId: string,
  contractId: string,
  locked: boolean,
): Promise<void> {
  try {
    await ensureDocumentsMetadataColumn();
    const candidates = await db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.projectId, projectId),
          sql`${documents.metadata}->'usages' @> ${JSON.stringify([{ entityId: contractId }])}::jsonb`,
        ),
      );
    for (const doc of candidates) {
      const meta = getDocumentMetadata(doc.metadata);
      const usages = meta.usages ?? [];
      let changed = false;
      const updatedUsages = usages.map((u) => {
        if (
          u.entityId === contractId &&
          (u.entityType === "subcontractor_contract" || u.entityType === "subcontractor_contract_settlement")
        ) {
          if (Boolean(u.locked) !== locked) {
            changed = true;
            return { ...u, locked };
          }
        }
        return u;
      });
      if (changed) {
        await db
          .update(documents)
          .set({ metadata: { ...meta, usages: updatedUsages } })
          .where(eq(documents.id, doc.id));
      }
    }
  } catch (err: any) {
    console.error("[StorageArchive] setContractDocumentsLockState failed:", err?.message || err);
  }
}

export interface BackfillResult {
  archivedNew: number;
  enrichedExisting: number;
  movedCount: number;
}

interface WorkingDoc {
  id: string;
  folderId: string | null;
  category: string;
  tags: string[];
  metadata: DocumentMetadata;
  fileData: string;
  fileUrl: string | null;
  uploadedBy: string | null;
  // Snapshot of initial serialized state so we only flush real changes to DB
  initialHash: string;
  initialFolderId: string | null;
  dirty: boolean;
}

function docStateHash(folderId: string | null, category: string, tags: string[], metadata: DocumentMetadata): string {
  return JSON.stringify({ folderId: folderId ?? null, category, tags, metadata });
}

/**
 * Fast, batched, idempotent one-click sync & optional reorganization of all existing project
 * attachments into the unified bilingual Project Storage folder hierarchy with rich metadata.
 * Loads project state once, computes all changes in memory, and writes in bulk chunks (1-2s even for 3,000+ docs).
 */
export async function backfillProjectStorageArchive(
  projectId: string,
  actorUserId: string,
  options?: { reorganizeExisting?: boolean },
): Promise<BackfillResult> {
  await ensureDocumentsMetadataColumn();
  const reorganize = Boolean(options?.reorganizeExisting);
  const nowIso = new Date().toISOString();

  // 1. Load all project tables + existing folders & documents ONCE in parallel
  const [
    existingFolders,
    existingDocs,
    payAtts,
    contracts,
    subCerts,
    bills,
    orders,
    fines,
    chargebacks,
    subs,
    permAtts,
    permTxs,
    hoAtts,
    handovers,
    allClients,
    projSuppliers,
    projMaterials,
    projRfqs,
    projDeliveries,
    projRequests,
  ] = await Promise.all([
    db.select().from(projectFolders).where(eq(projectFolders.projectId, projectId)),
    db.select().from(documents).where(eq(documents.projectId, projectId)),
    db.select().from(paymentAttachments).where(eq(paymentAttachments.projectId, projectId)),
    db.select().from(subcontractorContracts).where(eq(subcontractorContracts.projectId, projectId)),
    db.select().from(paymentSubcontractorCertificates).where(eq(paymentSubcontractorCertificates.projectId, projectId)),
    db.select().from(paymentBillRequests).where(eq(paymentBillRequests.projectId, projectId)),
    db.select().from(paymentOrders).where(eq(paymentOrders.projectId, projectId)),
    db.select().from(paymentFines).where(eq(paymentFines.projectId, projectId)),
    db.select().from(paymentChargebacks).where(eq(paymentChargebacks.projectId, projectId)),
    db.select().from(projectSubcontractors).where(eq(projectSubcontractors.projectId, projectId)),
    db.select().from(permitAttachments).where(eq(permitAttachments.projectId, projectId)),
    db.select().from(permitTransactions).where(eq(permitTransactions.projectId, projectId)),
    db.select().from(handoverAttachments).where(eq(handoverAttachments.projectId, projectId)),
    db.select().from(unitHandovers).where(eq(unitHandovers.projectId, projectId)),
    db.select().from(clients),
    db.select().from(suppliers).where(eq(suppliers.projectId, projectId)),
    db.select().from(materials).where(eq(materials.projectId, projectId)),
    db.select().from(rfqs).where(eq(rfqs.projectId, projectId)),
    db.select().from(deliveries).where(eq(deliveries.projectId, projectId)),
    db.select().from(requests).where(eq(requests.projectId, projectId)),
  ]);

  const rfqIds = projRfqs.map((r) => r.id);
  const supplierIds = projSuppliers.map((s) => s.id);
  const materialIds = projMaterials.map((m) => m.id);
  const reqIds = projRequests.map((r) => r.id);

  // Load child attachment tables in parallel
  const [quoteRows, supAtts, matAtts, revs] = await Promise.all([
    rfqIds.length > 0 ? db.select().from(quotations).where(inArray(quotations.rfqId, rfqIds)) : Promise.resolve([]),
    supplierIds.length > 0
      ? db.select().from(supplierAttachments).where(inArray(supplierAttachments.supplierId, supplierIds))
      : Promise.resolve([]),
    materialIds.length > 0
      ? db.select().from(materialAttachments).where(inArray(materialAttachments.materialId, materialIds))
      : Promise.resolve([]),
    reqIds.length > 0 ? db.select().from(requestRevisions).where(inArray(requestRevisions.requestId, reqIds)) : Promise.resolve([]),
  ]);

  const revIds = revs.map((r) => r.id);
  const [reqDocs, reqAtts] =
    revIds.length > 0
      ? await Promise.all([
          db.select().from(requestDocuments).where(inArray(requestDocuments.revisionId, revIds)),
          db
            .select({
              id: requestAttachments.id,
              revisionId: requestAttachments.revisionId,
              fileName: requestAttachments.fileName,
              fileType: requestAttachments.fileType,
              fileUrl: requestAttachments.fileUrl,
              fileSize: requestAttachments.fileSize,
              title: requestAttachments.title,
              uploadedBy: requestAttachments.uploadedBy,
            })
            .from(requestAttachments)
            .where(inArray(requestAttachments.revisionId, revIds)),
        ])
      : [[], []];

  // Build lookup maps
  const contractMap = new Map(contracts.map((c) => [c.id, c]));
  const subCertMap = new Map(subCerts.map((c) => [c.id, c]));
  const billMap = new Map(bills.map((b) => [b.id, b]));
  const orderMap = new Map(orders.map((o) => [o.id, o]));
  const fineMap = new Map(fines.map((f) => [f.id, f]));
  const cbMap = new Map(chargebacks.map((c) => [c.id, c]));
  const subMap = new Map(subs.map((s) => [s.id, s]));
  const permitTxMap = new Map(permTxs.map((t) => [t.id, t]));
  const handoverMap = new Map(handovers.map((h) => [h.id, h]));
  const clientMap = new Map(allClients.map((c) => [c.id, c]));
  const supplierMap = new Map(projSuppliers.map((s) => [s.id, s]));
  const materialMap = new Map(projMaterials.map((m) => [m.id, m]));
  const rfqMap = new Map(projRfqs.map((r) => [r.id, r]));
  const requestMap = new Map(projRequests.map((r) => [r.id, r]));
  const revMap = new Map(revs.map((r) => [r.id, r]));
  const folderById = new Map(existingFolders.map((f) => [f.id, f]));

  // In-memory folder cache so each bilingual path is created at most once
  const folderNodeMap = new Map<string, string>(); // key: `${parentId ?? "ROOT"}::${name.toLowerCase()}` -> folderId
  for (const f of existingFolders) {
    folderNodeMap.set(`${f.parentId ?? "ROOT"}::${f.name.trim().toLowerCase()}`, f.id);
  }
  const resolvedActorId = (await resolveActorUserId(actorUserId)) || actorUserId;

  const ensureFolderCached = async (folderNames: string[]): Promise<string | null> => {
    if (!folderNames || folderNames.length === 0) return null;
    let parentId: string | null = null;
    for (const rawName of folderNames) {
      const name = rawName.trim();
      if (!name) continue;
      const key = `${parentId ?? "ROOT"}::${name.toLowerCase()}`;
      const cached = folderNodeMap.get(key);
      if (cached) {
        parentId = cached;
      } else {
        const inserted: Array<{ id: string }> = await db
          .insert(projectFolders)
          .values({
            projectId,
            name,
            parentId,
            createdBy: resolvedActorId,
          })
          .returning({ id: projectFolders.id });
        const createdId = inserted[0]?.id ?? null;
        if (!createdId) return null;
        folderNodeMap.set(key, createdId);
        parentId = createdId;
      }
    }
    return parentId;
  };

  // Pre-index all existing documents in memory
  const docById = new Map<string, WorkingDoc>();
  const docByPathKey = new Map<string, WorkingDoc>();
  const docByOriginSource = new Map<string, WorkingDoc>();

  for (const d of existingDocs) {
    const meta = getDocumentMetadata(d.metadata);
    const tags = Array.isArray(d.tags) ? [...d.tags] : [];
    const working: WorkingDoc = {
      id: d.id,
      folderId: d.folderId ?? null,
      category: d.category,
      tags,
      metadata: {
        origin: meta.origin ? { ...meta.origin } : undefined,
        usages: meta.usages ? meta.usages.map((u) => ({ ...u })) : [],
      },
      fileData: d.fileData,
      fileUrl: d.fileUrl ?? null,
      uploadedBy: d.uploadedBy ?? null,
      initialFolderId: d.folderId ?? null,
      initialHash: docStateHash(d.folderId ?? null, d.category, tags, {
        origin: meta.origin ? { ...meta.origin } : undefined,
        usages: meta.usages ? meta.usages.map((u) => ({ ...u })) : [],
      }),
      dirty: false,
    };
    docById.set(d.id, working);
    const k1 = pathLookupKey(d.fileData);
    const k2 = pathLookupKey(d.fileUrl);
    if (k1 && !docByPathKey.has(k1)) docByPathKey.set(k1, working);
    if (k2 && !docByPathKey.has(k2)) docByPathKey.set(k2, working);
    if (meta.origin?.sourceTable && meta.origin?.sourceId) {
      docByOriginSource.set(`${meta.origin.sourceTable}::${meta.origin.sourceId}`, working);
    }
  }

  // Pending new inserts (also indexed by pathKey to deduplicate multiple references to the same new file)
  type PendingInsert = typeof documents.$inferInsert & { _pathKey: string; _meta: DocumentMetadata; _tags: string[] };
  const pendingInserts: PendingInsert[] = [];
  const pendingInsertByPathKey = new Map<string, PendingInsert>();
  const pendingInsertByOrigin = new Map<string, PendingInsert>();

  // Track docs already assigned a target folder during reorganize so multi-usage docs keep their highest-priority origin folder
  const alreadyMovedDocIds = new Set<string>();
  const touchedExistingIds = new Set<string>();

  const applyArchiveInMemory = async (params: {
    docType: DocumentTypeKey;
    fileName: string;
    objectPath: string;
    size?: number | null;
    uploadedBy?: string | null;
    usage: Omit<DocumentUsageRef, "module" | "docType" | "addedAt">;
    extraTags?: (string | null | undefined)[];
  }) => {
    const info = DOCUMENT_TYPE_INFO[params.docType] ?? DOCUMENT_TYPE_INFO.general;
    const normalizedPath = normalizeObjectPath(params.objectPath);
    if (!normalizedPath) return;

    const pKey = pathLookupKey(normalizedPath);
    const originKey =
      params.usage.sourceTable && params.usage.sourceId ? `${params.usage.sourceTable}::${params.usage.sourceId}` : "";

    const fullUsage: DocumentUsageRef = {
      ...params.usage,
      module: info.module,
      docType: params.docType,
      addedAt: nowIso,
    };
    const tagCandidates = [info.labelAr, params.usage.entityRef, params.usage.partyName, ...(params.extraTags ?? [])];

    // Check existing persisted doc
    const existing = (pKey ? docByPathKey.get(pKey) : undefined) ?? (originKey ? docByOriginSource.get(originKey) : undefined);
    if (existing) {
      if (!existing.metadata.origin) {
        existing.metadata.origin = {
          module: info.module,
          docType: params.docType,
          folderPath: info.folderPath,
          autoManaged: false,
          sourceTable: params.usage.sourceTable ?? null,
          sourceId: params.usage.sourceId ?? null,
        };
      }
      existing.metadata.usages = upsertUsage(existing.metadata.usages, fullUsage);
      existing.tags = mergeTags(existing.tags, tagCandidates);
      if (reorganize && !alreadyMovedDocIds.has(existing.id) && info.folderPath.length > 0) {
        const targetFolderId = await ensureFolderCached(info.folderPath);
        if (targetFolderId) {
          existing.folderId = targetFolderId;
          alreadyMovedDocIds.add(existing.id);
        }
      }
      existing.dirty = true;
      touchedExistingIds.add(existing.id);
      return;
    }

    // Check already-queued pending insert (deduplicate within same sync run)
    const queued =
      (pKey ? pendingInsertByPathKey.get(pKey) : undefined) ?? (originKey ? pendingInsertByOrigin.get(originKey) : undefined);
    if (queued) {
      queued._meta.usages = upsertUsage(queued._meta.usages, fullUsage);
      queued._tags = mergeTags(queued._tags, tagCandidates);
      queued.metadata = queued._meta;
      queued.tags = queued._tags;
      return;
    }

    const folderId = await ensureFolderCached(info.folderPath);
    const initialMeta: DocumentMetadata = {
      origin: {
        module: info.module,
        docType: params.docType,
        folderPath: info.folderPath,
        autoManaged: true,
        sourceTable: params.usage.sourceTable ?? null,
        sourceId: params.usage.sourceId ?? null,
      },
      usages: [fullUsage],
    };
    const initialTags = mergeTags([], tagCandidates);

    const pending: PendingInsert = {
      projectId,
      folderId,
      name: params.fileName,
      fileName: params.fileName,
      type: extractFileType(params.fileName),
      category: info.category,
      size: formatFileSizeLabel(params.size),
      fileData: normalizedPath,
      fileUrl: normalizedPath,
      uploadedBy: params.uploadedBy ?? resolvedActorId,
      tags: initialTags,
      metadata: initialMeta,
      _pathKey: pKey,
      _meta: initialMeta,
      _tags: initialTags,
    };
    pendingInserts.push(pending);
    if (pKey) pendingInsertByPathKey.set(pKey, pending);
    if (originKey) pendingInsertByOrigin.set(originKey, pending);
  };

  const applyAttachInMemory = async (
    documentId: string,
    usageInput: Omit<DocumentUsageRef, "module" | "addedAt">,
    moveIfReorganize: boolean,
    extraTags?: (string | null | undefined)[],
  ) => {
    const doc = docById.get(documentId);
    if (!doc) return;
    const info = DOCUMENT_TYPE_INFO[usageInput.docType] ?? DOCUMENT_TYPE_INFO.general;
    const fullUsage: DocumentUsageRef = {
      ...usageInput,
      module: info.module,
      addedAt: nowIso,
    };

    if (!doc.metadata.origin) {
      doc.metadata.origin = {
        module: info.module,
        docType: usageInput.docType,
        folderPath: info.folderPath,
        autoManaged: false,
        sourceTable: usageInput.sourceTable ?? null,
        sourceId: usageInput.sourceId ?? null,
      };
    }
    doc.metadata.usages = upsertUsage(doc.metadata.usages, fullUsage);
    doc.tags = mergeTags(doc.tags, [info.labelAr, usageInput.entityRef, usageInput.partyName, ...(extraTags ?? [])]);
    if (doc.category === "general") {
      doc.category = info.category;
    }

    if (moveIfReorganize && reorganize && !alreadyMovedDocIds.has(doc.id) && info.folderPath.length > 0) {
      const targetFolderId = await ensureFolderCached(info.folderPath);
      if (targetFolderId) {
        doc.folderId = targetFolderId;
        alreadyMovedDocIds.add(doc.id);
      }
    }

    doc.dirty = true;
    touchedExistingIds.add(doc.id);
  };

  // === Step 1: Payment & Subcontractor Attachments ===
  for (const att of payAtts) {
    let docType: DocumentTypeKey = "general";
    let entityRef: string | null = null;
    let partyType: DocumentUsageRef["partyType"] = null;
    let partyId: string | null = null;
    let partyName: string | null = null;
    let linkUrl: string | null = `/payments?project=${projectId}`;
    let locked = false;

    if (att.entityType === "subcontractor_contract" || att.entityType === "subcontractor_contract_settlement") {
      const cnt = contractMap.get(att.entityId);
      docType = att.entityType === "subcontractor_contract_settlement" ? "subcontractor_settlement" : "subcontractor_contract";
      entityRef = cnt?.contractNo ?? null;
      partyType = "subcontractor";
      partyId = cnt?.subcontractorId ?? null;
      partyName = cnt?.subcontractorName ?? null;
      linkUrl = `/projects/${projectId}/subcontractors`;
      locked = Boolean(cnt && cnt.status !== "active");
    } else if (att.entityType === "subcontractor_certificate") {
      const cert = subCertMap.get(att.entityId);
      docType = "subcontractor_ipc";
      entityRef = cert?.certNo ?? null;
      partyType = "subcontractor";
      partyId = cert?.subcontractorId ?? null;
      partyName = cert?.subcontractorName ?? null;
      linkUrl = `/payments/certificates/${att.entityId}`;
      locked = cert?.status === "paid";
    } else if (att.entityType === "bill_request") {
      const bill = billMap.get(att.entityId);
      docType = "bill_invoice";
      entityRef = bill?.requestNo ?? null;
      partyType = bill?.supplierId ? "supplier" : null;
      partyId = bill?.supplierId ?? null;
      partyName = bill?.payeeName ?? null;
      linkUrl = `/payments?tab=bills&project=${projectId}&focus=${att.entityId}`;
    } else if (att.entityType === "payment_order") {
      const ord = orderMap.get(att.entityId);
      docType = "payment_order";
      entityRef = ord?.orderNo ?? null;
      partyType = ord?.subcontractorId ? "subcontractor" : ord?.supplierId ? "supplier" : null;
      partyId = ord?.subcontractorId ?? ord?.supplierId ?? null;
      partyName = ord?.payeeName ?? null;
      linkUrl = `/payments?tab=orders&project=${projectId}&focus=${att.entityId}`;
    } else if (att.entityType === "fine") {
      const f = fineMap.get(att.entityId);
      docType = "fine_chargeback";
      entityRef = f?.title ?? null;
      partyType = f?.subcontractorId ? "subcontractor" : null;
      partyId = f?.subcontractorId ?? null;
      partyName = f?.subcontractorId ? subMap.get(f.subcontractorId)?.name ?? null : null;
      linkUrl = `/payments?tab=fines&project=${projectId}&focus=${att.entityId}`;
    } else if (att.entityType === "chargeback") {
      const cb = cbMap.get(att.entityId);
      docType = "fine_chargeback";
      entityRef = cb?.chargeNo ?? null;
      partyType = "subcontractor";
      partyId = cb?.subcontractorId ?? null;
      partyName = cb?.subcontractorName ?? null;
      linkUrl = `/payments?tab=subcontractors&project=${projectId}`;
    }

    await applyArchiveInMemory({
      docType,
      fileName: att.fileName,
      objectPath: att.objectPath,
      size: att.size,
      uploadedBy: att.uploadedBy ?? actorUserId,
      usage: {
        entityType: att.entityType,
        entityId: att.entityId,
        entityRef,
        partyType,
        partyId,
        partyName,
        sourceTable: "payment_attachments",
        sourceId: att.id,
        linkUrl,
        locked,
      },
    });
  }

  // === Step 2: Permit Attachments ===
  for (const att of permAtts) {
    const tx = permitTxMap.get(att.transactionId);
    await applyArchiveInMemory({
      docType: "permit_doc",
      fileName: att.fileName,
      objectPath: att.objectPath,
      size: att.size,
      uploadedBy: att.uploadedBy ?? actorUserId,
      usage: {
        entityType: "permit_transaction",
        entityId: att.transactionId,
        entityRef: tx?.transactionNo ?? null,
        partyType: "authority",
        partyName: tx?.authorityName ?? null,
        sourceTable: "permit_attachments",
        sourceId: att.id,
        linkUrl: `/permits/${att.transactionId}`,
      },
    });
  }

  // === Step 3: Handover Attachments ===
  for (const att of hoAtts) {
    const ho = handoverMap.get(att.handoverId);
    const client = ho?.clientId ? clientMap.get(ho.clientId) : undefined;
    await applyArchiveInMemory({
      docType: "handover_doc",
      fileName: att.fileName,
      objectPath: att.objectPath,
      size: att.size,
      uploadedBy: att.uploadedBy ?? actorUserId,
      usage: {
        entityType: "unit_handover",
        entityId: att.handoverId,
        entityRef: ho?.handoverNo ?? null,
        partyType: client ? "client" : null,
        partyId: client?.id ?? null,
        partyName: client?.fullName ?? null,
        sourceTable: "handover_attachments",
        sourceId: att.id,
        linkUrl: `/handover/${att.handoverId}`,
      },
    });
  }

  // === Step 4: Quotations (existing documentId) ===
  for (const q of quoteRows) {
    if (!q.documentId) continue;
    const rfq = rfqMap.get(q.rfqId);
    const sup = supplierMap.get(q.supplierId);
    await applyAttachInMemory(
      q.documentId,
      {
        docType: "quotation",
        entityType: "quotation",
        entityId: q.id,
        entityRef: q.quotationNumber || rfq?.rfqNumber || null,
        partyType: "supplier",
        partyId: q.supplierId,
        partyName: sup?.supplierName ?? null,
        sourceTable: "quotations",
        sourceId: q.id,
        linkUrl: `/projects/${projectId}/rfqs/${q.rfqId}`,
      },
      true,
      [rfq?.rfqNumber],
    );
  }

  // === Step 5: Deliveries (deliveryNoteId) ===
  for (const d of projDeliveries) {
    if (!d.deliveryNoteId) continue;
    await applyAttachInMemory(
      d.deliveryNoteId,
      {
        docType: "delivery_note",
        entityType: "delivery",
        entityId: d.id,
        entityRef: d.shipmentNumber,
        partyType: "supplier",
        partyId: d.supplierId ?? null,
        partyName: d.supplier,
        sourceTable: "deliveries",
        sourceId: d.id,
        linkUrl: `/projects/${projectId}/deliveries`,
      },
      true,
    );
  }

  // === Step 6: Supplier Attachments (documentId) ===
  for (const sa of supAtts) {
    const sup = supplierMap.get(sa.supplierId);
    await applyAttachInMemory(
      sa.documentId,
      {
        docType: "supplier_doc",
        entityType: "supplier",
        entityId: sa.supplierId,
        entityRef: sup?.supplierName ?? null,
        partyType: "supplier",
        partyId: sa.supplierId,
        partyName: sup?.supplierName ?? null,
        sourceTable: "supplier_attachments",
        sourceId: sa.id,
        linkUrl: `/projects/${projectId}/purchase-orders`,
      },
      true,
    );
  }

  // === Step 7: Material Attachments (documentId) ===
  for (const ma of matAtts) {
    const mat = materialMap.get(ma.materialId);
    await applyAttachInMemory(
      ma.documentId,
      {
        docType: "material_doc",
        entityType: "material",
        entityId: ma.materialId,
        entityRef: mat?.materialName ?? null,
        sourceTable: "material_attachments",
        sourceId: ma.id,
        linkUrl: `/projects/${projectId}/warehouse`,
      },
      true,
    );
  }

  // === Step 8: Engineering Request Documents ===
  for (const rd of reqDocs) {
    const rev = revMap.get(rd.revisionId);
    const reqRow = rev ? requestMap.get(rev.requestId) : undefined;
    const reqRef = reqRow
      ? reqRow.requestNumber && reqRow.referenceCode && reqRow.requestNumber !== reqRow.referenceCode
        ? `${reqRow.requestNumber} (${reqRow.referenceCode})`
        : reqRow.requestNumber || reqRow.referenceCode || rd.documentRef || null
      : rd.documentRef || null;
    const reqLink = reqRow ? `/requests/${reqRow.id}` : null;

    if (rd.projectDocumentId) {
      await applyAttachInMemory(
        rd.projectDocumentId,
        {
          docType: "inspection_request",
          entityType: "inspection_request",
          entityId: reqRow?.id ?? rd.revisionId,
          entityRef: reqRef,
          sourceTable: "request_documents",
          sourceId: rd.id,
          linkUrl: reqLink,
        },
        false, // keep drawings/submittals in their existing manual folders when referenced by requests
      );
    } else if (rd.fileUrl && rd.fileName) {
      await applyArchiveInMemory({
        docType: "inspection_request",
        fileName: rd.fileName,
        objectPath: rd.fileUrl,
        size: rd.fileSize,
        uploadedBy: rd.uploadedBy ?? actorUserId,
        usage: {
          entityType: "inspection_request",
          entityId: reqRow?.id ?? rd.revisionId,
          entityRef: reqRef,
          sourceTable: "request_documents",
          sourceId: rd.id,
          linkUrl: reqLink,
        },
      });
    }
  }

  // === Step 8b: Consultant Attachments (request_attachments -> Section 04 Photos vs Documents) ===
  for (const att of reqAtts) {
    if (!att.fileUrl || !att.fileName) continue;
    const rev = revMap.get(att.revisionId);
    const reqRow = rev ? requestMap.get(rev.requestId) : undefined;
    const docType: DocumentTypeKey = isImageAttachment(att.fileName, att.fileType)
      ? "consultant_photo"
      : "consultant_doc";
    const baseRef = reqRow
      ? reqRow.requestNumber && reqRow.referenceCode && reqRow.requestNumber !== reqRow.referenceCode
        ? `${reqRow.requestNumber} (${reqRow.referenceCode})`
        : reqRow.requestNumber || reqRow.referenceCode || null
      : null;
    const cleanTitle = (att.title || "").trim();
    const isGenericTitle = ["site photo", "photo site", "photo", "image"].includes(cleanTitle.toLowerCase());
    const entityRef = cleanTitle && !isGenericTitle && baseRef ? `${baseRef} — ${cleanTitle}` : baseRef || cleanTitle || null;
    const reqLink = reqRow ? `/requests/${reqRow.id}` : null;

    await applyArchiveInMemory({
      docType,
      fileName: att.fileName,
      objectPath: att.fileUrl,
      size: att.fileSize,
      uploadedBy: att.uploadedBy ?? actorUserId,
      usage: {
        entityType: "consultant_attachment",
        entityId: reqRow?.id ?? att.revisionId,
        entityRef,
        sourceTable: "request_attachments",
        sourceId: att.id,
        linkUrl: reqLink,
        locked: true,
      },
      extraTags: [reqRow?.requestNumber, cleanTitle && !isGenericTitle ? cleanTitle : null],
    });
  }

  // === Step 9: Legacy Snag List & Delivery Note docs (by category OR legacy folder name) ===
  for (const doc of Array.from(docById.values())) {
    const cat = (doc.category || "").trim().toLowerCase();
    const folderName = (doc.folderId ? folderById.get(doc.folderId)?.name || "" : "").trim().toLowerCase();

    if (cat === "snag list" || folderName === "snag list") {
      await applyAttachInMemory(
        doc.id,
        {
          docType: "snag_photo",
          entityType: "snag_item",
          entityId: doc.id,
          entityRef: "Snag List",
          linkUrl: `/projects/${projectId}/snag-list`,
        },
        true,
      );
    } else if (cat === "delivery note" || folderName === "delivery note") {
      await applyAttachInMemory(
        doc.id,
        {
          docType: "delivery_note",
          entityType: "delivery",
          entityId: doc.id,
          entityRef: "Delivery Note",
          linkUrl: `/projects/${projectId}/deliveries`,
        },
        true,
      );
    }
  }

  // === Step 10: Organize loose root-level files (folderId === null) into Section 07 / Section 04 ===
  // Leaves all user-created folders (Submittals, Concrete Works, etc.) untouched.
  if (reorganize) {
    for (const doc of Array.from(docById.values())) {
      if (doc.folderId !== null) continue;
      const cat = (doc.category || "").trim().toLowerCase();

      if (cat === "plan") {
        const info = DOCUMENT_TYPE_INFO.drawing_plan;
        const targetFolderId = await ensureFolderCached(info.folderPath);
        if (targetFolderId) {
          doc.folderId = targetFolderId;
          doc.metadata.origin = {
            module: info.module,
            docType: "drawing_plan",
            folderPath: info.folderPath,
            autoManaged: false,
          };
          doc.tags = mergeTags(doc.tags, [info.labelAr]);
          doc.dirty = true;
        }
      } else if (doc.metadata.origin?.docType && DOCUMENT_TYPE_INFO[doc.metadata.origin.docType]?.folderPath.length > 0) {
        const info = DOCUMENT_TYPE_INFO[doc.metadata.origin.docType];
        const targetFolderId = await ensureFolderCached(info.folderPath);
        if (targetFolderId) {
          doc.folderId = targetFolderId;
          doc.dirty = true;
        }
      } else {
        const info = DOCUMENT_TYPE_INFO.general;
        const targetFolderId = await ensureFolderCached(info.folderPath);
        if (targetFolderId) {
          doc.folderId = targetFolderId;
          if (!doc.metadata.origin) {
            doc.metadata.origin = {
              module: info.module,
              docType: "general",
              folderPath: info.folderPath,
              autoManaged: false,
            };
          }
          doc.tags = mergeTags(doc.tags, [info.labelAr]);
          doc.dirty = true;
        }
      }
    }
  }

  // === Flush 1: Bulk INSERT new documents in chunks of 100 ===
  const CHUNK_SIZE = 100;
  let archivedNew = 0;
  for (let i = 0; i < pendingInserts.length; i += CHUNK_SIZE) {
    const slice = pendingInserts.slice(i, i + CHUNK_SIZE).map(({ _pathKey, _meta, _tags, ...row }) => row);
    if (slice.length > 0) {
      await db.insert(documents).values(slice);
      archivedNew += slice.length;
    }
  }

  // === Flush 2: Bulk UPDATE only actually modified existing documents in chunks of 100 ===
  const changedUpdates: Array<{
    id: string;
    folder_id: string | null;
    category: string;
    tags: string[];
    metadata: DocumentMetadata;
  }> = [];
  let movedCount = 0;

  for (const doc of Array.from(docById.values())) {
    if (!doc.dirty) continue;
    const nextHash = docStateHash(doc.folderId, doc.category, doc.tags, doc.metadata);
    if (nextHash === doc.initialHash) continue;
    if (doc.folderId !== doc.initialFolderId) {
      movedCount += 1;
    }
    changedUpdates.push({
      id: doc.id,
      folder_id: doc.folderId,
      category: doc.category,
      tags: doc.tags,
      metadata: doc.metadata,
    });
  }

  for (let i = 0; i < changedUpdates.length; i += CHUNK_SIZE) {
    const chunk = changedUpdates.slice(i, i + CHUNK_SIZE);
    if (chunk.length === 0) continue;
    const payload = JSON.stringify(chunk);
    await db.execute(sql`
      UPDATE documents AS d
      SET
        folder_id = v.folder_id,
        category = v.category,
        tags = v.tags::json,
        metadata = v.metadata
      FROM jsonb_to_recordset(${payload}::jsonb)
        AS v(id varchar, folder_id varchar, category text, tags jsonb, metadata jsonb)
      WHERE d.id = v.id
    `);
  }

  return {
    archivedNew,
    enrichedExisting: changedUpdates.length,
    movedCount,
  };
}
