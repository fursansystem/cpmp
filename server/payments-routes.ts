// المدفوعات (Payments) — HTTP routes.
//
// Four kinds of record, all scoped to a project the caller can see:
//   bill requests   accounting asks the project side for the original bills/attachments
//   payment orders  accounting's instruction to pay, approved by an administrator
//   fines           fines tracked until they are paid, appealed or waived (waivers need a project manager)
// Payment orders close the loop: paying one marks its fine paid / its licence or transaction fee paid
// (the licences themselves live in الرخص والمعاملات, see permits-routes.ts).
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "./db";
import { storage } from "./storage";
import {
  projects,
  purchaseOrders,
  poItems,
  deliveries,
  deliveryItems,
  suppliers,
  progressPaymentCertificates,
  paymentBillRequests,
  paymentInvoices,
  paymentChargebacks,
  projectSubcontractors,
  subcontractorContracts,
  subcontractorContractBoqItems,
  subcontractorCertificateBoqLines,
  paymentOrders,
  paymentSubcontractorCertificates,
  materialIssues,
  permitTransactions,
  paymentFines,
  paymentAttachments,
  paymentActivity,
  teamMembers,
  users,
  type Project,
} from "@shared/schema";
import {
  BOQ_BILLING_MODES,
  computeBoqContractAmount,
  computeBoqLine,
  roundMoney,
  roundPct,
  roundQty,
  summarizeBoqLines,
  validateCertificateBoqLine,
  type BoqBillingMode,
  type CertificateBoqLineDto,
} from "@shared/subcontractor-boq";
import {
  DEFAULT_VO_THRESHOLD_PERCENT,
  isVoApprovalRequired,
  normalizeVoThresholdPercent,
  resolveStageAccess,
  type SubcontractorWorkflowStageKey,
} from "@shared/subcontractor-workflow";
import {
  type PaymentsWorkflowStageKey,
  type ProjectPaymentsPermissions,
} from "@shared/payments-workflow";
import { ProjectPermissions, type PermissionUser } from "@shared/permissions";
import {
  computeSubCert,
  DECISION_OVERDUE_DAYS,
  type ApprovalsReport,
  type PaymentsMonitoring,
  type ProjectBudgetRow,
  isPoOver,
  poCommitted,
  type PoSummary,
  type OpenDeliveryDiscrepancy,
  SOURCE_TYPES,
  FINE_STATUSES,
  LIABLE_PARTIES,
  OPEN_BILL_REQUEST,
  OPEN_FINE,
  OPEN_PAYMENT_ORDER,
  STANDING_IPC_ORDER_STATUSES,
  isStandingIpcOrderStatus,
  PAYMENT_ENTITY_TYPES,
  ATTACHMENT_ENTITY_TYPES,
  PAYMENT_METHODS,
  type PaymentEntityType,
  type AttachmentEntityType,
  type PaymentsPermissions,
  type PaymentsReport,
  type PaymentMethod,
} from "@shared/payments";
import { notificationWss } from "./websocket";
import { notificationService } from "./notification-service";
import { webhookService } from "./webhook-service";
import { recordAuditEvent, buildDomainAuditDescription } from "./audit-service";
import { permitsService } from "./permits-service";
import {
  archiveAttachmentToProjectStorage,
  removeUsageFromProjectStorage,
  setContractDocumentsLockState,
} from "./storage-archive-service";
import type { DocumentTypeKey, DocumentUsageRef } from "@shared/document-metadata";
import { OPEN_PERMIT, permitAttention, type PermitFeeRow } from "@shared/permits";
import { translate } from "@shared/i18n";

type CurrentUser = {
  user: PermissionUser;
  orgId: string | null;
  teamMemberIds: string[];
  teamMemberPositions?: (string | null)[];
};

interface Deps {
  getCurrentUserWithOrg: (req: Request) => Promise<CurrentUser | null>;
  handleError: (res: any, error: unknown) => any;
}

class PaymentsError extends Error {
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}

const fail = (status: number, message: string, extra?: Record<string, unknown>): never => {
  throw new PaymentsError(status, message, extra);
};

// Only the exact job title "Accountant" counts. "محاسب كميات" (quantity surveyor) contains the
// word محاسب but is a site role, not the accounting department.
export const ACCOUNTANT_TITLES = new Set(["accountant", "محاسب"]);
// Project managers approve payment orders and fine waivers for the projects they can see
const PROJECT_MANAGER_TITLES = new Set(["project manager", "مدير مشروع"]);

const projectRef = (p: Project) => ({
  id: p.id,
  creatorId: p.creatorId,
  organizationId: p.organizationId,
  contractorId: p.contractorId,
  consultantId: p.consultantId,
});

const money = z.coerce.number().min(0).max(1e12);
const optText = (max = 2000) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));
const optDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date").nullish().transform((v) => v || null);

const billRequestSchema = z.object({
  projectId: z.string().min(1),
  payeeName: z.string().trim().min(1, "Payee is required").max(300),
  description: z.string().trim().min(1, "Describe the bills required").max(3000),
  amount: money.default(0),
  dueDate: optDate,
  supplierId: z.string().nullish().transform((v) => v || null),
  purchaseOrderId: z.string().nullish().transform((v) => v || null),
  certificateId: z.string().nullish().transform((v) => v || null),
  sourceType: z.enum(SOURCE_TYPES as unknown as [string, ...string[]]).nullish().transform((v) => v || null),
  sourceId: z.string().nullish().transform((v) => v || null),
  notes: optText(),
});

const orderSchema = z.object({
  projectId: z.string().min(1),
  supplierId: z.string().nullish().transform((v) => v || null),
  subcontractorId: z.string().nullish().transform((v) => v || null),
  subcontractorContractId: z.string().nullish().transform((v) => v || null),
  billRequestId: z.string().nullish().transform((v) => v || null),
  fineId: z.string().nullish().transform((v) => v || null),
  permitTransactionId: z.string().nullish().transform((v) => v || null),
  subcontractorCertificateId: z.string().nullish().transform((v) => v || null),
  purchaseOrderId: z.string().nullish().transform((v) => v || null),
  certificateId: z.string().nullish().transform((v) => v || null),
  payeeName: z.string().trim().min(1, "Payee is required").max(300),
  amount: z.coerce.number().gt(0, "Amount must be greater than zero").max(1e12),
  sourceType: z.enum(SOURCE_TYPES as unknown as [string, ...string[]]).nullish().transform((v) => v || null),
  sourceId: z.string().nullish().transform((v) => v || null),
  // Only meaningful when there is no bill/fine/licence fee behind the order
  purpose: z.enum(["advance", "other", "subcontractor"]).optional(),
  reason: optText(),
});

const orderUpdateSchema = z.object({
  payeeName: z.string().trim().min(1).max(300).optional(),
  amount: z.coerce.number().gt(0).max(1e12).optional(),
  reason: optText(),
});

const fineBase = {
  title: z.string().trim().min(1, "Title is required").max(300),
  authority: optText(300),
  referenceNo: optText(100),
  reason: optText(),
  liableParty: z.enum(LIABLE_PARTIES as unknown as [string, ...string[]]).default("contractor"),
  // required when the liable party is a subcontractor
  subcontractorId: z.string().nullish().transform((v) => v || null),
  amount: money.default(0),
  issueDate: optDate,
  dueDate: optDate,
  // "waived" is reached only through the waiver request/approval flow
  status: z.enum(["open", "under_appeal", "cancelled"]).default("open"),
  notes: optText(),
};
const fineCreateSchema = z.object({
  projectId: z.string().min(1),
  ...fineBase,
  sourceType: z.enum(SOURCE_TYPES as unknown as [string, ...string[]]).nullish().transform((v) => v || null),
  sourceId: z.string().nullish().transform((v) => v || null),
});
const fineUpdateSchema = z.object(fineBase).partial();

const invoiceSchema = z.object({
  invoiceNo: z.string().trim().min(1, "Invoice number is required").max(100),
  invoiceDate: optDate,
  amount: z.coerce.number().gt(0, "Invoice amount must be greater than zero").max(1e12),
  notes: optText(500),
});

const boqBillingModeSchema = z.enum(BOQ_BILLING_MODES as unknown as [string, ...string[]]).default("qty");

const contractBoqItemInputSchema = z.object({
  id: z.string().min(1).optional(),
  projectBoqItemId: z.string().nullish().transform((v) => v || null),
  sortOrder: z.coerce.number().int().min(0).default(0),
  section: optText(200),
  itemCode: z.string().trim().min(1, "Item code is required").max(80),
  costCode: optText(80),
  description: z.string().trim().min(1, "Description is required").max(1000),
  unit: z.string().trim().min(1, "Unit is required").max(40).default("LS"),
  billingMode: boqBillingModeSchema,
  contractQty: z.coerce.number().min(0).max(1e12).default(1),
  unitRate: z.coerce.number().min(0).max(1e12).default(0),
  isVariation: z.boolean().default(false),
  variationRef: optText(80),
  notes: optText(1000),
});

const contractBoqBulkSaveSchema = z.object({
  items: z.array(contractBoqItemInputSchema).max(1000),
});

const certBoqLineInputSchema = z.object({
  contractBoqItemId: z.string().min(1),
  source: z.enum(["current", "cumulative"]).optional(),
  currentQty: z.coerce.number().min(-1e12).max(1e12).optional(),
  cumulativeQty: z.coerce.number().min(-1e12).max(1e12).optional(),
  currentPercent: z.coerce.number().min(-1000).max(1000).optional(),
  cumulativePercent: z.coerce.number().min(-1000).max(1000).optional(),
  notes: optText(1000),
});

const subCertBase = {
  subcontractorId: z.string().min(1, "Subcontractor is required"),
  contractId: z.string().nullish().transform((v) => v || null),
  workLocationIds: z.array(z.string().min(1)).max(500).optional().default([]),
  scope: optText(1000),
  contractValue: money.default(0),
  periodFrom: optDate,
  periodTo: optDate,
  grossAmount: z.coerce.number().min(0).max(1e12).default(0),
  retentionPercent: z.coerce.number().min(0).max(100).default(0),
  advanceRecovery: money.default(0),
  otherDeductions: money.default(0),
  deductionsNote: optText(1000),
  vatPercent: z.coerce.number().min(0).max(100).default(0),
  notes: optText(),
  boqLines: z.array(certBoqLineInputSchema).max(1000).optional(),
};
const subCertCreateSchema = z.object({ projectId: z.string().min(1), ...subCertBase });
const subCertUpdateSchema = z.object(subCertBase);

const subContractBase = {
  subcontractorId: z.string().min(1, "Subcontractor is required"),
  title: z.string().trim().min(1, "Contract title is required").max(300),
  scope: optText(1000),
  contractValue: money.default(0),
  retentionPercent: z.coerce.number().min(0).max(100).default(10),
  vatPercent: z.coerce.number().min(0).max(100).default(15),
  defaultBillingMode: boqBillingModeSchema,
  startDate: optDate,
  endDate: optDate,
  workLocationIds: z.array(z.string().min(1)).max(500).optional().default([]),
  notes: optText(),
};
const subContractCreateSchema = z.object({ projectId: z.string().min(1), ...subContractBase });
const subContractUpdateSchema = z.object(subContractBase);
const subContractTransitionSchema = z.object({
  action: z.enum(["settle", "terminate", "reopen"]),
  settlementDate: optDate,
  note: optText(),
});

const subCertTransitionSchema = z.object({
  action: z.enum(["submit", "approve", "reject", "cancel"]),
  note: optText(),
});

const subcontractorSchema = z.object({
  name: z.string().trim().min(1, "Subcontractor name is required").max(300),
  taxNumber: optText(50),
  contactPerson: optText(200),
  phone: optText(50),
  scope: optText(300),
  erpSupplier: optText(200),
  workLocationIds: z.array(z.string().min(1)).max(500).optional().default([]),
});

const chargebackCreateSchema = z.object({
  invoiceId: z.string().min(1),
  subcontractorId: z.string().min(1, "Subcontractor is required"),
  amount: z.coerce.number().gt(0, "Amount must be greater than zero").max(1e12),
  reason: z.string().trim().min(1, "State why the invoice is charged to the subcontractor").max(2000),
});
const chargebackTransitionSchema = z.object({
  action: z.enum(["approve", "reject", "withdraw", "convert"]),
  note: optText(),
});
const chargebackApplySchema = z.object({
  ids: z.array(z.string().min(1)).max(100),
  // open deductions on the subcontractor to take off the certificate; left out, the current choice stays
  fineIds: z.array(z.string().min(1)).max(100).optional(),
});

const waiverSchema = z.object({
  action: z.enum(["request", "withdraw", "approve", "reject"]),
  note: optText(),
});

const billTransitionSchema = z.object({
  action: z.enum(["submit", "receive", "return", "cancel"]),
  note: optText(),
});

// A project member asking for a transfer. It goes to the project manager first, then to accounting.
const sourceFields = {
  sourceType: z.enum(SOURCE_TYPES as unknown as [string, ...string[]]).nullish().transform((v) => v || null),
  sourceId: z.string().nullish().transform((v) => v || null),
};
const transferRequestSchema = z.object({
  projectId: z.string().min(1),
  payeeName: z.string().trim().min(1, "Payee is required").max(300),
  amount: z.coerce.number().gt(0, "Amount must be greater than zero").max(1e12),
  purpose: z.enum(["advance", "other", "subcontractor"]).default("other"),
  reason: z.string().trim().min(1, "State what the transfer is for").max(2000),
  supplierId: z.string().nullish().transform((v) => v || null),
  purchaseOrderId: z.string().nullish().transform((v) => v || null),
  subcontractorId: z.string().nullish().transform((v) => v || null),
  subcontractorContractId: z.string().nullish().transform((v) => v || null),
  subcontractorCertificateId: z.string().nullish().transform((v) => v || null),
  // asking for a licence / transaction fee to be paid (الرخص والمعاملات)
  permitTransactionId: z.string().nullish().transform((v) => v || null),
  ...sourceFields,
});

const orderTransitionSchema = z.object({
  action: z.enum(["submit", "approve", "reject", "pay", "cancel", "approve_request", "decline_request", "accept_request", "withdraw_request"]),
  note: optText(),
  paymentMethod: z.enum(PAYMENT_METHODS as unknown as [string, ...string[]]).optional(),
  paymentReference: optText(200),
  paidDate: optDate,
});

const attachmentSchema = z.object({
  entityType: z.enum(ATTACHMENT_ENTITY_TYPES as unknown as [string, ...string[]]),
  entityId: z.string().min(1),
  fileName: z.string().trim().min(1).max(300),
  objectPath: z.string().min(1).max(1000),
  contentType: z.string().max(200).nullish(),
  size: z.number().int().min(0).nullish(),
});

const n = (v: unknown) => Number(v ?? 0) || 0;
const today = () => new Date().toISOString().slice(0, 10);
const daysBetween = (fromIso: string, to = new Date()) =>
  Math.floor((to.getTime() - new Date(fromIso).getTime()) / 86_400_000);

export function registerPaymentsRoutes(app: Express, deps: Deps) {
  const base = "/api/payments";

  db.execute(sql`
    CREATE TABLE IF NOT EXISTS system_settings (
      key VARCHAR PRIMARY KEY,
      value TEXT NOT NULL,
      updated_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `)
    .then(() =>
      db.execute(
        sql`INSERT INTO system_settings (key, value) VALUES ('vat_percent', '15') ON CONFLICT (key) DO NOTHING`
      )
    )
    .catch((err) => {
      console.error("[Payments] Could not ensure system_settings table:", err?.message);
    });
  db.execute(sql`ALTER TABLE project_subcontractors ADD COLUMN IF NOT EXISTS work_location_ids TEXT[] NOT NULL DEFAULT '{}'::text[];`).catch((err) => {
    console.error("[Payments] Could not ensure work_location_ids column:", err?.message);
  });

  const getSystemVatPercent = async (): Promise<number> => {
    try {
      const res = await db.execute(sql`SELECT value FROM system_settings WHERE key = 'vat_percent' LIMIT 1`);
      const val = Number((res.rows?.[0] as any)?.value);
      return Number.isFinite(val) && val >= 0 && val <= 100 ? val : 15;
    } catch {
      return 15;
    }
  };

  db.execute(sql`ALTER TABLE IF EXISTS material_issues ADD COLUMN IF NOT EXISTS work_location_ids TEXT[] NOT NULL DEFAULT '{}'::text[];`).catch((err) => {
    console.error("[Payments] Could not ensure material_issues.work_location_ids column:", err?.message);
  });
  db.execute(sql`ALTER TABLE IF EXISTS material_issues ADD COLUMN IF NOT EXISTS contract_id VARCHAR;`).catch((err) => {
    console.error("[Payments] Could not ensure material_issues.contract_id column:", err?.message);
  });
  db.execute(sql`
    CREATE TABLE IF NOT EXISTS subcontractor_contracts (
      id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id VARCHAR NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      contract_no TEXT NOT NULL,
      subcontractor_id VARCHAR NOT NULL REFERENCES project_subcontractors(id) ON DELETE RESTRICT,
      subcontractor_name TEXT NOT NULL,
      title TEXT NOT NULL,
      scope TEXT,
      contract_value DECIMAL(14, 2) NOT NULL DEFAULT 0,
      retention_percent DECIMAL(5, 2) NOT NULL DEFAULT 10,
      vat_percent DECIMAL(5, 2) NOT NULL DEFAULT 15,
      start_date DATE,
      end_date DATE,
      work_location_ids TEXT[] NOT NULL DEFAULT '{}'::text[],
      status TEXT NOT NULL DEFAULT 'active',
      settlement_date DATE,
      settlement_note TEXT,
      settled_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
      settled_at TIMESTAMP,
      notes TEXT,
      created_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
      UNIQUE(project_id, seq)
    );
  `).then(() => {
    return db.execute(sql`
      ALTER TABLE subcontractor_contracts ADD COLUMN IF NOT EXISTS default_billing_mode TEXT NOT NULL DEFAULT 'qty';
      ALTER TABLE payment_subcontractor_certificates ADD COLUMN IF NOT EXISTS contract_id VARCHAR REFERENCES subcontractor_contracts(id) ON DELETE SET NULL;
      ALTER TABLE payment_subcontractor_certificates ADD COLUMN IF NOT EXISTS work_location_ids TEXT[] NOT NULL DEFAULT '{}'::text[];
      ALTER TABLE payment_subcontractor_certificates ADD COLUMN IF NOT EXISTS boq_mode TEXT NOT NULL DEFAULT 'manual';
      CREATE TABLE IF NOT EXISTS project_boq_items (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id VARCHAR NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        sort_order INTEGER NOT NULL DEFAULT 0,
        section TEXT,
        item_code TEXT NOT NULL,
        cost_code TEXT,
        description TEXT NOT NULL,
        unit TEXT NOT NULL DEFAULT 'LS',
        billing_mode TEXT NOT NULL DEFAULT 'qty',
        contract_qty DECIMAL(14, 4) NOT NULL DEFAULT 1,
        unit_rate DECIMAL(14, 2) NOT NULL DEFAULT 0,
        total_amount DECIMAL(14, 2) NOT NULL DEFAULT 0,
        notes TEXT,
        created_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS project_boq_items_project_idx ON project_boq_items (project_id, sort_order);
      CREATE TABLE IF NOT EXISTS subcontractor_contract_boq_items (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id VARCHAR NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        contract_id VARCHAR NOT NULL REFERENCES subcontractor_contracts(id) ON DELETE CASCADE,
        project_boq_item_id VARCHAR REFERENCES project_boq_items(id) ON DELETE SET NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        section TEXT,
        item_code TEXT NOT NULL,
        cost_code TEXT,
        description TEXT NOT NULL,
        unit TEXT NOT NULL DEFAULT 'LS',
        billing_mode TEXT NOT NULL DEFAULT 'qty',
        contract_qty DECIMAL(14, 4) NOT NULL DEFAULT 1,
        unit_rate DECIMAL(14, 2) NOT NULL DEFAULT 0,
        contract_amount DECIMAL(14, 2) NOT NULL DEFAULT 0,
        is_variation BOOLEAN NOT NULL DEFAULT false,
        variation_ref TEXT,
        vo_status TEXT NOT NULL DEFAULT 'approved',
        vo_approved_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        vo_approved_at TIMESTAMP,
        vo_reject_reason TEXT,
        notes TEXT,
        created_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      ALTER TABLE subcontractor_contract_boq_items ADD COLUMN IF NOT EXISTS vo_status TEXT NOT NULL DEFAULT 'approved';
      ALTER TABLE subcontractor_contract_boq_items ADD COLUMN IF NOT EXISTS vo_approved_by VARCHAR REFERENCES users(id) ON DELETE SET NULL;
      ALTER TABLE subcontractor_contract_boq_items ADD COLUMN IF NOT EXISTS vo_approved_at TIMESTAMP;
      ALTER TABLE subcontractor_contract_boq_items ADD COLUMN IF NOT EXISTS vo_reject_reason TEXT;
      CREATE INDEX IF NOT EXISTS sub_contract_boq_contract_idx ON subcontractor_contract_boq_items (contract_id, sort_order);
      CREATE INDEX IF NOT EXISTS sub_contract_boq_project_idx ON subcontractor_contract_boq_items (project_id);
      CREATE INDEX IF NOT EXISTS sub_contract_boq_master_idx ON subcontractor_contract_boq_items (project_boq_item_id);
      CREATE TABLE IF NOT EXISTS subcontractor_certificate_boq_lines (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id VARCHAR NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        certificate_id VARCHAR NOT NULL REFERENCES payment_subcontractor_certificates(id) ON DELETE CASCADE,
        contract_boq_item_id VARCHAR REFERENCES subcontractor_contract_boq_items(id) ON DELETE SET NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        section TEXT,
        item_code TEXT NOT NULL,
        cost_code TEXT,
        description TEXT NOT NULL,
        unit TEXT NOT NULL DEFAULT 'LS',
        billing_mode TEXT NOT NULL DEFAULT 'qty',
        is_variation BOOLEAN NOT NULL DEFAULT false,
        variation_ref TEXT,
        contract_qty DECIMAL(14, 4) NOT NULL DEFAULT 1,
        unit_rate DECIMAL(14, 2) NOT NULL DEFAULT 0,
        contract_amount DECIMAL(14, 2) NOT NULL DEFAULT 0,
        previous_qty DECIMAL(14, 4) NOT NULL DEFAULT 0,
        current_qty DECIMAL(14, 4) NOT NULL DEFAULT 0,
        cumulative_qty DECIMAL(14, 4) NOT NULL DEFAULT 0,
        previous_percent DECIMAL(7, 4) NOT NULL DEFAULT 0,
        current_percent DECIMAL(7, 4) NOT NULL DEFAULT 0,
        cumulative_percent DECIMAL(7, 4) NOT NULL DEFAULT 0,
        previous_amount DECIMAL(14, 2) NOT NULL DEFAULT 0,
        current_amount DECIMAL(14, 2) NOT NULL DEFAULT 0,
        cumulative_amount DECIMAL(14, 2) NOT NULL DEFAULT 0,
        notes TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS sub_cert_boq_lines_cert_idx ON subcontractor_certificate_boq_lines (certificate_id, sort_order);
      CREATE INDEX IF NOT EXISTS sub_cert_boq_lines_item_idx ON subcontractor_certificate_boq_lines (contract_boq_item_id);
    `);
  }).catch((err) => {
    console.error("[Payments] Could not ensure subcontractor_contracts table:", err?.message);
  });

  // Enforce at most one non-cancelled payment order per subcontractor certificate (IPC)
  db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_one_active_per_sub_cert_uq
    ON payment_orders (subcontractor_certificate_id)
    WHERE subcontractor_certificate_id IS NOT NULL AND status <> 'cancelled';
  `).catch((err) => {
    console.warn("[Payments] Could not ensure payment_orders_one_active_per_sub_cert_uq (cancel existing duplicate IPC orders if present):", err?.message);
  });

  type Ctx = {
    cu: CurrentUser;
    perms: PaymentsPermissions;
    projects: Project[];
    projectIds: Set<string>;
  };

  const loadVisibleProjects = async (cu: CurrentUser): Promise<Project[]> => {
    if (ProjectPermissions.canViewAll(cu.user)) return storage.getAllProjects();
    if (!cu.orgId) return [];
    const orgProjects = await storage.getProjectsByOrganization(cu.orgId);
    return orgProjects.filter((p) => ProjectPermissions.canView(cu.user, projectRef(p), cu.orgId));
  };

  const computePerms = async (cu: CurrentUser): Promise<PaymentsPermissions> => {
    const isAdmin = ["super_admin", "org_admin", "developer_admin"].includes(cu.user.role);
    // An organization's admin approves but is not accounting: accounting is the Accountant job title (or a super/developer admin)
    const isSystemAdmin = ["super_admin", "developer_admin"].includes(cu.user.role);
    let isAccountant = false;
    let isProjectManager = false;
    if (!isSystemAdmin && cu.teamMemberIds.length > 0) {
      const positions = cu.teamMemberPositions
        ? cu.teamMemberPositions
        : (await db.select({ position: teamMembers.position }).from(teamMembers).where(inArray(teamMembers.id, cu.teamMemberIds))).map((m) => m.position);
      for (const rawPosition of positions) {
        const title = rawPosition?.trim().toLowerCase();
        if (!title) continue;
        if (ACCOUNTANT_TITLES.has(title)) isAccountant = true;
        if (PROJECT_MANAGER_TITLES.has(title)) isProjectManager = true;
      }
    }
    return { isAccounting: isSystemAdmin || isAccountant, canApprove: isAdmin || isProjectManager };
  };

  // Wraps a handler with auth, the caller's permissions and error mapping.
  const route = (handler: (req: Request, res: Response, ctx: Ctx) => Promise<unknown>) =>
    async (req: Request, res: Response) => {
      try {
        const cu = await deps.getCurrentUserWithOrg(req);
        if (!cu) return res.status(401).json({ error: "Authentication required" });
        const [perms, visible] = await Promise.all([computePerms(cu), loadVisibleProjects(cu)]);
        await handler(req, res, { cu, perms, projects: visible, projectIds: new Set(visible.map((p) => p.id)) });
      } catch (error) {
        if (error instanceof PaymentsError) return res.status(error.status).json({ error: error.message, ...(error.extra ?? {}) });
        if (error instanceof z.ZodError) {
          return res.status(400).json({ error: error.issues.map((e: any) => e.message).join("; ") });
        }
        console.error("[Payments] route error:", error);
        deps.handleError(res, error);
      }
    };

  app.get("/api/system-settings", route(async (_req, res) => {
    const vatPercent = await getSystemVatPercent();
    res.json({ vatPercent });
  }));

  app.patch("/api/system-settings", route(async (req, res, ctx) => {
    const canEditSettings = ["super_admin", "org_admin", "developer_admin"].includes(ctx.cu.user.role) || ctx.perms.isAccounting;
    if (!canEditSettings) return fail(403, "Only system administrators or accounting can update system settings");
    const { vatPercent } = z.object({ vatPercent: z.coerce.number().min(0).max(100) }).parse(req.body);
    await db.execute(sql`
      INSERT INTO system_settings (key, value, updated_by, updated_at)
      VALUES ('vat_percent', ${String(vatPercent)}, ${ctx.cu.user.id}, NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW();
    `);
    res.json({ vatPercent });
  }));

  const requireProject = (ctx: Ctx, projectId: string): Project =>
    ctx.projects.find((p) => p.id === projectId) ?? fail(404, "Project not found");
  const requireAccounting = (ctx: Ctx) => {
    if (!ctx.perms.isAccounting) fail(403, "This action is for the accounting department");
  };

  // ---- Subcontractor Workflow Control & Policy Helpers ----
  const getProjectVoThreshold = async (projectId: string): Promise<number> => {
    try {
      const key = `sub_vo_threshold_pct:${projectId}`;
      const res = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${key} LIMIT 1`);
      if (!res.rows?.length) return DEFAULT_VO_THRESHOLD_PERCENT;
      return normalizeVoThresholdPercent((res.rows[0] as any)?.value);
    } catch {
      return DEFAULT_VO_THRESHOLD_PERCENT;
    }
  };

  const isProjectConsultant = (ctx: Ctx, projectId: string): boolean => {
    if (ctx.cu.user.role === "super_admin") return false;
    const project = ctx.projects.find((p) => p.id === projectId);
    if (ctx.cu.user.organizationSectorType === "Consultant") return true;
    return Boolean(project?.consultantId && ctx.cu.orgId && project.consultantId === ctx.cu.orgId);
  };

  const canRequestTransfer = (ctx: Ctx, project: Project): boolean => {
    if (ctx.cu.user.role === "super_admin") return true;
    const org = ctx.cu.orgId;
    if (!org) return false;
    const isConsultantOnly = project.consultantId === org && project.organizationId !== org && project.contractorId !== org;
    return !isConsultantOnly;
  };

  const checkSubWorkflow = async (
    ctx: Ctx,
    projectId: string,
    stage: SubcontractorWorkflowStageKey,
    fallbackAllowed: boolean,
  ) => {
    const wfPerms = await storage.getProjectWorkflowPermissions(ctx.cu.user.id, projectId);
    return resolveStageAccess(wfPerms[stage], fallbackAllowed, ctx.cu.user.role === "super_admin");
  };

  const requireSubWorkflow = async (
    ctx: Ctx,
    projectId: string,
    stage: SubcontractorWorkflowStageKey,
    fallbackAllowed: boolean,
    defaultError: string,
  ) => {
    const access = await checkSubWorkflow(ctx, projectId, stage, fallbackAllowed);
    if (!access.allowed) {
      if (access.viaDelegation) {
        const names = access.assignedNames.join(", ");
        fail(403, `This action is restricted by Workflow Control to: ${names || "No members assigned"}`);
      }
      fail(403, defaultError);
    }
    return access;
  };

  const checkPayWorkflow = async (
    ctx: Ctx,
    projectId: string,
    stage: PaymentsWorkflowStageKey,
    fallbackAllowed: boolean,
  ) => {
    const wfPerms = await storage.getProjectWorkflowPermissions(ctx.cu.user.id, projectId);
    return resolveStageAccess(wfPerms[stage], fallbackAllowed, ctx.cu.user.role === "super_admin");
  };

  const requirePayWorkflow = async (
    ctx: Ctx,
    projectId: string,
    stage: PaymentsWorkflowStageKey,
    fallbackAllowed: boolean,
    defaultError: string,
  ) => {
    const access = await checkPayWorkflow(ctx, projectId, stage, fallbackAllowed);
    if (!access.allowed) {
      if (access.viaDelegation) {
        const names = access.assignedNames.join(", ");
        fail(403, `This action is restricted by Workflow Control to: ${names || "No members assigned"}`);
      }
      fail(403, defaultError);
    }
    return access;
  };

  const computeProjectsPayPerms = async (
    ctx: Ctx,
    projectList: Project[],
  ): Promise<Map<string, ProjectPaymentsPermissions>> => {
    const result = new Map<string, ProjectPaymentsPermissions>();
    if (projectList.length === 0) return result;
    const isSuper = ctx.cu.user.role === "super_admin";
    const permsByProject = await storage.getProjectsWorkflowPermissions(
      ctx.cu.user.id,
      projectList.map((p) => p.id),
    );
    for (const p of projectList) {
      const m = permsByProject[p.id] ?? {};
      const defaultIsAcc = ctx.perms.isAccounting;
      const defaultCanApp = ctx.perms.canApprove;
      const defaultCanReq = canRequestTransfer(ctx, p);
      const isConsult = isProjectConsultant(ctx, p.id);
      const orderDraft = resolveStageAccess(m.pay_order_draft, defaultIsAcc, isSuper).allowed;
      const subCertPayment = m.sub_cert_payment?.hasConfig
        ? resolveStageAccess(m.sub_cert_payment, defaultIsAcc, isSuper).allowed
        : orderDraft;
      result.set(p.id, {
        billRequest: resolveStageAccess(m.pay_bill_request, defaultIsAcc, isSuper).allowed,
        billSubmit: resolveStageAccess(m.pay_bill_submit, true, isSuper).allowed,
        billReceive: resolveStageAccess(m.pay_bill_receive, defaultIsAcc, isSuper).allowed,
        transferRequest: resolveStageAccess(m.pay_transfer_request, defaultCanReq, isSuper).allowed,
        orderDraft,
        orderApprove: resolveStageAccess(m.pay_order_approve, defaultCanApp, isSuper).allowed,
        orderPay: m.pay_order_pay?.hasConfig
          ? resolveStageAccess(m.pay_order_pay, defaultIsAcc, isSuper).allowed
          : defaultIsAcc,
        subCertPrepare: resolveStageAccess(m.sub_cert_prepare, !isConsult, isSuper).allowed,
        subCertApprove: resolveStageAccess(m.sub_cert_approve, defaultCanApp, isSuper).allowed,
        subCertPayment,
      });
    }
    return result;
  };

  const notifyWorkflowStage = (
    ctx: Ctx,
    projectId: string,
    stage: SubcontractorWorkflowStageKey | PaymentsWorkflowStageKey,
    fallbackAudience: "approvers" | "accounting" | (string | null | undefined)[] | null,
    title: string,
    message: string,
    tab: string,
    focusId?: string,
    typeOverride?: "info" | "success" | "warning" | "error" | "assignment" | "status_change" | "approval" | "mention" | "document",
  ) => {
    void (async () => {
      try {
        const delegated = await storage.getWorkflowStageUserIds(projectId, stage);
        if (delegated.hasConfig && delegated.userIds.length > 0) {
          notify(ctx, projectId, delegated.userIds, title, message, tab, focusId, typeOverride ?? "approval");
          return;
        }
      } catch (err) {
        console.error("[Payments] workflow stage notification lookup failed:", err);
      }
      if (fallbackAudience) {
        notify(ctx, projectId, fallbackAudience, title, message, tab, focusId, typeOverride ?? "approval");
      }
    })();
  };

  const broadcast = (projectId: string, ctx: Ctx) =>
    notificationWss.broadcastPaymentsUpdate(projectId, ctx.cu.user.id);

  // Every logged step is also an outgoing webhook event and an Enterprise Audit Event
  const log = async (
    projectId: string,
    entityType: PaymentEntityType,
    entityId: string,
    action: string,
    userId: string | null,
    extra: { from?: string | null; to?: string | null; note?: string | null } = {},
  ) => {
    await db.insert(paymentActivity).values({
      projectId,
      entityType,
      entityId,
      action,
      fromStatus: extra.from ?? null,
      toStatus: extra.to ?? null,
      note: extra.note ?? null,
      userId,
    });
    webhookService.emit({ event: entityType, action, projectId, recordId: entityId, actorId: userId, change: extra });

    const actUpper = action.toUpperCase();
    const isCert = entityType === "subcontractor_certificate";
    const isOrder = entityType === "payment_order";
    const isBill = entityType === "bill_request";

    void recordAuditEvent({
      userId: userId || undefined,
      projectId,
      module: isCert
        ? "INTERIM_PAYMENT_CERTIFICATES"
        : isOrder
        ? "PAYMENT_APPLICATIONS"
        : isBill
        ? "INVOICES"
        : "FINANCIAL_PAYMENTS",
      entityType: entityType.toUpperCase(),
      entityId,
      actionType:
        actUpper.includes("APPROVE")
          ? "APPROVE"
          : actUpper.includes("REJECT") || actUpper.includes("DECLINE")
          ? "REJECT"
          : actUpper.includes("SUBMIT") || actUpper.includes("REQUEST")
          ? "SUBMIT"
          : actUpper.includes("PAY")
          ? "APPROVE"
          : actUpper.includes("CREATE")
          ? "CREATE"
          : "UPDATE",
      eventCategory:
        entityType === "subcontractor_contract"
          ? actUpper.includes("BOQ")
            ? "BOQ"
            : actUpper.includes("VO_")
            ? "VARIATION"
            : "CONTRACT"
          : isCert
          ? "CERTIFICATE"
          : "FINANCIAL",
      eventCode: `${
        entityType === "subcontractor_contract"
          ? "CONTRACT"
          : isCert
          ? "IPC"
          : "FINANCIAL"
      }.${entityType.toUpperCase()}.${actUpper}`,
      description: buildDomainAuditDescription(entityType, action, extra),
      beforeState: extra.from ? { status: extra.from } : null,
      afterState: extra.to ? { status: extra.to, note: extra.note ?? null } : extra.note ? { note: extra.note } : null,
      workflowStage: extra.to || action,
      approvalStatus: extra.to ? extra.to.toUpperCase() : actUpper,
      riskLevel:
        actUpper.includes("APPROVE") || actUpper.includes("PAY") || actUpper.includes("REJECT")
          ? "CRITICAL"
          : "HIGH",
      outcomeStatus: "SUCCESS",
    });
  };

  // Numbers are per project. The unique index on (project_id, seq) is the real guard, so a
  // concurrent insert that picks the same number is retried rather than trusted.
  async function insertNumbered<T>(
    table: typeof paymentBillRequests | typeof paymentOrders | typeof paymentSubcontractorCertificates | typeof paymentChargebacks | typeof subcontractorContracts,
    projectId: string,
    make: (seq: number) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const [row] = await db
        .select({ next: sql<number>`COALESCE(MAX(${table.seq}), 0) + 1` })
        .from(table)
        .where(eq(table.projectId, projectId));
      try {
        return await make(Number(row.next));
      } catch (error: any) {
        if (error?.code !== "23505" || attempt === 3) throw error;
      }
    }
    return fail(500, "Could not allocate a number");
  }

  const pad = (prefix: string, seq: number) => `${prefix}-${String(seq).padStart(4, "0")}`;

  // ---- Notifications ----
  // Who needs to know that something is waiting for them. Project managers and accountants are found by the same
  // job titles the permissions use, in the project's own organization and its contractor's.
  const usersWithTitle = async (project: Project, titles: Set<string>): Promise<string[]> => {
    const orgIds = Array.from(new Set([project.organizationId, project.contractorId].filter(Boolean) as string[]));
    const found = new Set<string>();
    for (const orgId of orgIds) {
      for (const member of await storage.getTeamMembersByOrganization(orgId)) {
        if (!titles.has((member.position ?? "").trim().toLowerCase())) continue;
        for (const link of await storage.getTeamMemberUsers(member.id)) found.add(link.userId);
      }
    }
    return Array.from(found);
  };

  // Fire and forget: a notification that cannot be sent must never fail the action that caused it.
  const notify = (
    ctx: Ctx,
    projectId: string,
    audience: "approvers" | "accounting" | (string | null | undefined)[],
    title: string,
    message: string,
    tab: string,
    focusId?: string,
    typeOverride?: "info" | "success" | "warning" | "error" | "assignment" | "status_change" | "approval" | "mention" | "document",
  ) => {
    const project = ctx.projects.find((p) => p.id === projectId);
    if (!project) return;
    void (async () => {
      try {
        const userIds = Array.isArray(audience)
          ? (audience.filter(Boolean) as string[])
          : await usersWithTitle(project, audience === "approvers" ? PROJECT_MANAGER_TITLES : ACCOUNTANT_TITLES);
        const targets = Array.from(new Set(userIds)).filter((id) => id !== ctx.cu.user.id);
        if (targets.length === 0) return;
        const type = typeOverride ?? (!Array.isArray(audience) ? "approval" : "info");
        await notificationService.notifyPayments({
          type,
          userIds: targets,
          title,
          message,
          projectId,
          link: `/payments?tab=${tab}&project=${projectId}${focusId ? `&focus=${focusId}` : ""}`,
        });
      } catch (error) {
        console.error("[Payments] notification failed:", error);
      }
    })();
  };
  const amountText = (v: unknown) => n(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // Whoever raised the order, and whoever raised the certificate, bill request or deduction it pays for
  const notifyOrderOwners = (ctx: Ctx, order: typeof paymentOrders.$inferSelect, title: string, message: string, tab: string, focusId?: string, typeOverride?: "info" | "success" | "warning" | "error" | "assignment" | "status_change" | "approval" | "mention" | "document") => {
    void (async () => {
      try {
        const ids: (string | null)[] = [order.createdBy];
        if (order.subcontractorCertificateId) {
          const [c] = await db.select({ by: paymentSubcontractorCertificates.createdBy }).from(paymentSubcontractorCertificates).where(eq(paymentSubcontractorCertificates.id, order.subcontractorCertificateId));
          ids.push(c?.by ?? null);
        }
        if (order.billRequestId) {
          const [b] = await db.select({ by: paymentBillRequests.requestedBy }).from(paymentBillRequests).where(eq(paymentBillRequests.id, order.billRequestId));
          ids.push(b?.by ?? null);
        }
        if (order.fineId) {
          const [f] = await db.select({ by: paymentFines.createdBy }).from(paymentFines).where(eq(paymentFines.id, order.fineId));
          ids.push(f?.by ?? null);
        }
        notify(ctx, order.projectId, ids, title, message, tab, focusId, typeOverride ?? "success");
      } catch (error) {
        console.error("[Payments] notification failed:", error);
      }
    })();
  };

  // Attach files and the owning project's name to every row, in two queries rather than N.
  async function withAttachments<T extends { id: string }>(type: PaymentEntityType, rows: T[]) {
    if (rows.length === 0) return [] as (T & { attachments: unknown[] })[];
    const files = await db
      .select()
      .from(paymentAttachments)
      .where(and(eq(paymentAttachments.entityType, type), inArray(paymentAttachments.entityId, rows.map((r) => r.id))))
      .orderBy(paymentAttachments.createdAt);
    const byEntity = new Map<string, typeof files>();
    for (const f of files) byEntity.set(f.entityId, [...(byEntity.get(f.entityId) ?? []), f]);
    return rows.map((r) => ({ ...r, attachments: byEntity.get(r.id) ?? [] }));
  }

  const scopedIds = (ctx: Ctx, requested?: unknown): string[] => {
    if (typeof requested === "string" && requested) {
      requireProject(ctx, requested);
      return [requested];
    }
    return Array.from(ctx.projectIds);
  };

  // Active warehouse deliveries whose supplier DN differs from physically received quantity
  // and has not yet been resolved. Surfaced as an advisory warning in payments — never a block.
  async function fetchOpenDeliveryDiscrepancies(ids: string[]): Promise<OpenDeliveryDiscrepancy[]> {
    if (ids.length === 0) return [];
    const rows = await db
      .select({
        delivery: deliveries,
        poNumber: purchaseOrders.poNumber,
      })
      .from(deliveries)
      .leftJoin(purchaseOrders, eq(deliveries.purchaseOrderId, purchaseOrders.id))
      .where(
        and(
          inArray(deliveries.projectId, ids),
          ne(deliveries.status, "cancelled"),
          eq(deliveries.hasDiscrepancy, true),
          eq(deliveries.discrepancyStatus, "open"),
        )
      )
      .orderBy(desc(deliveries.arrivalDate));
    if (rows.length === 0) return [];

    const deliveryIds = rows.map((r) => r.delivery.id);
    const items = await db
      .select()
      .from(deliveryItems)
      .where(inArray(deliveryItems.deliveryId, deliveryIds));

    return rows
      .map((r) => {
        const mismatched = items
          .filter(
            (it) =>
              it.deliveryId === r.delivery.id &&
              it.dnQuantity != null &&
              Math.abs(n(it.arrivalQuantity) - n(it.dnQuantity)) > 0.0001
          )
          .map((it) => {
            const actual = n(it.arrivalQuantity);
            const dn = n(it.dnQuantity);
            return {
              materialName: it.materialName,
              unit: it.unit,
              dnQuantity: dn,
              arrivalQuantity: actual,
              variance: Number((actual - dn).toFixed(2)),
              discrepancyType: it.discrepancyType ?? null,
              discrepancyNotes: it.discrepancyNotes ?? null,
            };
          });
        return {
          deliveryId: r.delivery.id,
          projectId: r.delivery.projectId,
          shipmentNumber: r.delivery.shipmentNumber,
          purchaseOrderId: r.delivery.purchaseOrderId ?? null,
          poNumber: r.poNumber ?? null,
          supplierName: r.delivery.supplier,
          arrivalDate: r.delivery.arrivalDate,
          items: mismatched,
        };
      })
      .filter((d) => d.items.length > 0);
  }

  // Per purchase order: its value against what has been received, invoiced, ordered and paid. Every
  // non-cancelled PO of the projects in scope is listed, whether or not payments have touched it, so the
  // reports start from the purchasing section rather than from payment records. Purely a view: nothing
  // here blocks a payment.
  async function buildPoSummaries(ctx: Ctx, ids: string[], preloadedDiscrepancies?: OpenDeliveryDiscrepancy[]): Promise<PoSummary[]> {
    if (ids.length === 0) return [];
    const [pos, bills, orders, openDiscrepancies] = await Promise.all([
      db
        .select({
          id: purchaseOrders.id,
          projectId: purchaseOrders.projectId,
          poNumber: purchaseOrders.poNumber,
          title: purchaseOrders.title,
          status: purchaseOrders.status,
          total: purchaseOrders.totalAmount,
          supplierId: purchaseOrders.supplierId,
          supplierName: suppliers.supplierName,
        })
        .from(purchaseOrders)
        .leftJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
        .where(and(inArray(purchaseOrders.projectId, ids), sql`${purchaseOrders.status} <> 'cancelled'`)),
      db.select().from(paymentBillRequests).where(and(inArray(paymentBillRequests.projectId, ids), isNotNull(paymentBillRequests.purchaseOrderId))),
      db.select().from(paymentOrders).where(and(inArray(paymentOrders.projectId, ids), isNotNull(paymentOrders.purchaseOrderId))),
      preloadedDiscrepancies ? Promise.resolve(preloadedDiscrepancies) : fetchOpenDeliveryDiscrepancies(ids),
    ]);
    if (pos.length === 0) return [];

    // Cancelled/rejected records don't count
    const liveBills = bills.filter((b) => b.status !== "cancelled");
    // A request that nobody has accepted yet is not money committed to the purchase order
    const liveOrders = orders.filter((o) => !["cancelled", "rejected", "requested", "request_approved"].includes(o.status));
    const poIds = pos.map((p) => p.id);
    const [invoices, items] = await Promise.all([
      liveBills.length
        ? db.select().from(paymentInvoices).where(inArray(paymentInvoices.billRequestId, liveBills.map((b) => b.id)))
        : Promise.resolve([] as (typeof paymentInvoices.$inferSelect)[]),
      db
        .select({ poId: poItems.poId, quantity: poItems.quantity, received: poItems.receivedQuantity, unitPrice: poItems.unitPrice, totalPrice: poItems.totalPrice })
        .from(poItems)
        .where(inArray(poItems.poId, poIds)),
    ]);
    const billPo = new Map(liveBills.map((b) => [b.id, b.purchaseOrderId as string]));
    const projectName = new Map(ctx.projects.map((p) => [p.id, p.name]));

    return pos.map((po) => {
      const mine = liveOrders.filter((o) => o.purchaseOrderId === po.id);
      const linkedBills = liveBills.filter((b) => b.purchaseOrderId === po.id);
      const invoiced = invoices.filter((i) => billPo.get(i.billRequestId) === po.id).reduce((s, i) => s + n(i.amount), 0);
      const ordered = mine.reduce((s, o) => s + n(o.amount), 0);
      const paid = mine.filter((o) => o.status === "paid").reduce((s, o) => s + n(o.amount), 0);
      const advances = mine.filter((o) => o.purpose === "advance").reduce((s, o) => s + n(o.amount), 0);
      const poDiscrepancies = openDiscrepancies.filter((d) => d.purchaseOrderId === po.id);

      const lines = items.filter((i) => i.poId === po.id);
      // value of what has actually been received (never more than ordered on a line)
      const receivedValue = lines.reduce((s, i) => s + Math.min(n(i.received), n(i.quantity)) * n(i.unitPrice), 0);
      const value = n(po.total) > 0 ? n(po.total) : lines.reduce((s, i) => s + n(i.totalPrice), 0);
      const committed = poCommitted(invoiced, ordered);
      const isDraft = po.status === "draft";
      return {
        id: po.id,
        projectId: po.projectId,
        projectName: projectName.get(po.projectId) ?? "",
        poNumber: po.poNumber,
        title: po.title,
        status: po.status,
        supplierId: po.supplierId,
        supplierName: po.supplierName,
        value,
        receivedValue,
        receivedPct: value > 0 ? Math.min(100, (receivedValue / value) * 100) : 0,
        invoiced,
        ordered,
        paid,
        advances,
        committed,
        remaining: value - committed,
        over: isPoOver(committed, value),
        linked: linkedBills.length > 0 || mine.length > 0,
        noActivity: !isDraft && linkedBills.length === 0 && mine.length === 0,
        goodsNotInvoiced: isDraft ? 0 : Math.max(0, receivedValue - invoiced),
        openDiscrepancyCount: poDiscrepancies.length,
        openDiscrepancies: poDiscrepancies,
      };
    }).sort((a, b) => a.projectName.localeCompare(b.projectName) || a.poNumber.localeCompare(b.poNumber));
  }

  // ---- Who am I / what can I do ----
  app.get(`${base}/context`, route(async (_req, res, ctx) => {
    const [vatPercent, wfMap] = await Promise.all([
      getSystemVatPercent(),
      computeProjectsPayPerms(ctx, ctx.projects),
    ]);
    res.json({
      perms: ctx.perms,
      vatPercent,
      // canRequest: may this person ask for a transfer on that project (honors Workflow Control delegation)
      projects: ctx.projects
        .map((p) => {
          const wf = wfMap.get(p.id);
          return {
            id: p.id,
            name: p.name,
            canRequest: wf ? wf.transferRequest : canRequestTransfer(ctx, p),
            wf,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
    });
  }));

  // What is waiting for the caller right now. The summary shown at sign-in builds its first section from this.
  // `projectIds` (comma-separated) narrows it to those projects, for the home page's filters.
  app.get(`${base}/inbox`, route(async (req, res, ctx) => {
    const wanted = typeof req.query.projectIds === "string" ? new Set(req.query.projectIds.split(",").filter(Boolean)) : null;
    const scopedProjects = ctx.projects.filter((p) => !wanted || wanted.has(p.id));
    const ids = scopedProjects.map((p) => p.id);
    const items: { key: string; label: string; count: number; tab: string; ids: string[]; projectId: string | null }[] = [];
    if (ids.length === 0) return res.json({ items });
    const me = ctx.cu.user.id;
    // Whoever prepared something does not decide on it (a super admin is the escape hatch)
    const decides = (createdBy: string | null) => ctx.cu.user.role === "super_admin" || createdBy !== me;
    const [wfMap, orders, certs, chargebacks, fines, bills] = await Promise.all([
      computeProjectsPayPerms(ctx, scopedProjects),
      db.select().from(paymentOrders).where(inArray(paymentOrders.projectId, ids)),
      db.select().from(paymentSubcontractorCertificates).where(inArray(paymentSubcontractorCertificates.projectId, ids)),
      db.select().from(paymentChargebacks).where(inArray(paymentChargebacks.projectId, ids)),
      db.select().from(paymentFines).where(inArray(paymentFines.projectId, ids)),
      db.select().from(paymentBillRequests).where(inArray(paymentBillRequests.projectId, ids)),
    ]);
    const add = (key: string, rows: { id: string; projectId: string }[], tab: string) => {
      if (rows.length === 0) return;
      const label = translate("notifications", `summary.inbox.${key}`);
      const projects = new Set(rows.map((r) => r.projectId));
      items.push({ key, label, count: rows.length, tab, ids: rows.map((r) => r.id), projectId: projects.size === 1 ? rows[0].projectId : null });
    };

    const wfOf = (pid: string) => wfMap.get(pid);
    const liveOrderForCert = (certId: string) => orders.some((o) => o.subcontractorCertificateId === certId && isStandingIpcOrderStatus(o.status));

    add("orders_approve", orders.filter((o) => o.status === "pending_approval" && decides(o.createdBy) && Boolean(wfOf(o.projectId)?.orderApprove)), "orders");
    add("requests_approve", orders.filter((o) => o.status === "requested" && decides(o.createdBy) && Boolean(wfOf(o.projectId)?.orderApprove)), "orders");
    add("certs_approve", certs.filter((c) => c.status === "submitted" && decides(c.createdBy) && Boolean(wfOf(c.projectId)?.subCertApprove)), "subcontractors");
    if (ctx.perms.canApprove) {
      add("chargebacks_approve", chargebacks.filter((c) => c.status === "proposed" && decides(c.createdBy)), "subcontractors");
      add("waivers_approve", fines.filter((f) => f.status === "waiver_requested" && decides(f.waiverRequestedBy)), "fines");
    }
    add("requests_accept", orders.filter((o) => o.status === "request_approved" && Boolean(wfOf(o.projectId)?.orderDraft)), "orders");
    add("bills_receive", bills.filter((b) => b.status === "submitted" && Boolean(wfOf(b.projectId)?.billReceive)), "bills");
    add("orders_pay", orders.filter((o) => o.status === "approved" && Boolean(wfOf(o.projectId)?.orderPay)), "orders");
    add("certs_order", certs.filter((c) => c.status === "approved" && !liveOrderForCert(c.id) && Boolean(wfOf(c.projectId)?.subCertPayment)), "subcontractors");

    // Anything sent back to the person who prepared it
    add("returned_orders", orders.filter((o) => o.status === "rejected" && o.createdBy === me), "orders");
    add("returned_certs", certs.filter((c) => c.status === "rejected" && c.createdBy === me), "subcontractors");
    add("returned_bills", bills.filter((b) => b.status === "returned" && b.submittedBy === me), "bills");
    res.json({ items });
  }));

  // Purchase orders and payment certificates a record can be linked to
  app.get(`${base}/sources`, route(async (req, res, ctx) => {
    const projectId = String(req.query.projectId || "");
    requireProject(ctx, projectId);
    const [pos, certs, projectSuppliers, projectSubs, projectContracts, projectSubCerts, standingSubCertOrders] = await Promise.all([
      db
        .select({
          id: purchaseOrders.id,
          poNumber: purchaseOrders.poNumber,
          title: purchaseOrders.title,
          totalAmount: purchaseOrders.totalAmount,
          supplierId: purchaseOrders.supplierId,
          supplierName: suppliers.supplierName,
        })
        .from(purchaseOrders)
        .leftJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
        .where(eq(purchaseOrders.projectId, projectId))
        .orderBy(desc(purchaseOrders.createdAt)),
      db
        .select({
          id: progressPaymentCertificates.id,
          certNo: progressPaymentCertificates.certNo,
          title: progressPaymentCertificates.title,
          totalAmount: progressPaymentCertificates.totalAmount,
          status: progressPaymentCertificates.status,
        })
        .from(progressPaymentCertificates)
        .where(eq(progressPaymentCertificates.projectId, projectId))
        .orderBy(desc(progressPaymentCertificates.certNo)),
      db
        .select({ id: suppliers.id, name: suppliers.supplierName, taxNumber: suppliers.taxNumber })
        .from(suppliers)
        .where(eq(suppliers.projectId, projectId))
        .orderBy(suppliers.supplierName),
      db
        .select({
          id: projectSubcontractors.id,
          name: projectSubcontractors.name,
          scope: projectSubcontractors.scope,
          phone: projectSubcontractors.phone,
          taxNumber: projectSubcontractors.taxNumber,
          erpSupplier: projectSubcontractors.erpSupplier,
        })
        .from(projectSubcontractors)
        .where(eq(projectSubcontractors.projectId, projectId))
        .orderBy(projectSubcontractors.name),
      db
        .select({
          id: subcontractorContracts.id,
          contractNo: subcontractorContracts.contractNo,
          title: subcontractorContracts.title,
          subcontractorId: subcontractorContracts.subcontractorId,
          contractValue: subcontractorContracts.contractValue,
          status: subcontractorContracts.status,
        })
        .from(subcontractorContracts)
        .where(and(eq(subcontractorContracts.projectId, projectId), eq(subcontractorContracts.status, "active")))
        .orderBy(desc(subcontractorContracts.createdAt)),
      db
        .select({
          id: paymentSubcontractorCertificates.id,
          certNo: paymentSubcontractorCertificates.certNo,
          subcontractorId: paymentSubcontractorCertificates.subcontractorId,
          contractId: paymentSubcontractorCertificates.contractId,
          netPayable: paymentSubcontractorCertificates.netPayable,
          status: paymentSubcontractorCertificates.status,
        })
        .from(paymentSubcontractorCertificates)
        .where(and(eq(paymentSubcontractorCertificates.projectId, projectId), eq(paymentSubcontractorCertificates.status, "approved")))
        .orderBy(desc(paymentSubcontractorCertificates.createdAt)),
      db
        .select({ certId: paymentOrders.subcontractorCertificateId })
        .from(paymentOrders)
        .where(
          and(
            eq(paymentOrders.projectId, projectId),
            isNotNull(paymentOrders.subcontractorCertificateId),
            inArray(paymentOrders.status, [...STANDING_IPC_ORDER_STATUSES]),
          ),
        ),
    ]);
    const occupiedSubCertIds = new Set(standingSubCertOrders.map((r) => r.certId).filter(Boolean) as string[]);
    const availableSubCerts = projectSubCerts.filter((c) => !occupiedSubCertIds.has(c.id));
    const openDiscrepancies = await fetchOpenDeliveryDiscrepancies([projectId]);
    res.json({
      purchaseOrders: pos,
      certificates: certs,
      suppliers: projectSuppliers,
      subcontractors: projectSubs,
      subcontractorContracts: projectContracts,
      subcontractorCertificates: availableSubCerts,
      openDiscrepancies,
    });
  }));

  // ---- Everything the page shows, in one round trip ----
  app.get(`${base}/overview`, route(async (req, res, ctx) => {
    const ids = scopedIds(ctx, req.query.projectId);
    if (ids.length === 0) return res.json({ billRequests: [], orders: [], subcontractorCertificates: [], subcontractors: [], subcontractorContracts: [], chargebacks: [], permits: [], fines: [], purchaseOrders: [], openDiscrepancies: [], suppliers: [] });

    const supplierRows = await db
      .select({ id: suppliers.id, projectId: suppliers.projectId, name: suppliers.supplierName, taxNumber: suppliers.taxNumber })
      .from(suppliers)
      .where(inArray(suppliers.projectId, ids));
    const [bills, allOrders, allSubCerts, permitRows, fines, chargebackRows, subcontractorRows, contractRows] = await Promise.all([
      db.select().from(paymentBillRequests).where(inArray(paymentBillRequests.projectId, ids)).orderBy(desc(paymentBillRequests.createdAt)),
      db.select().from(paymentOrders).where(inArray(paymentOrders.projectId, ids)).orderBy(desc(paymentOrders.createdAt)),
      db.select().from(paymentSubcontractorCertificates).where(inArray(paymentSubcontractorCertificates.projectId, ids)).orderBy(desc(paymentSubcontractorCertificates.createdAt)),
      db.select().from(permitTransactions).where(inArray(permitTransactions.projectId, ids)).orderBy(desc(permitTransactions.createdAt)),
      db.select().from(paymentFines).where(inArray(paymentFines.projectId, ids)).orderBy(desc(paymentFines.createdAt)),
      db.select().from(paymentChargebacks).where(inArray(paymentChargebacks.projectId, ids)).orderBy(desc(paymentChargebacks.createdAt)),
      db.select().from(projectSubcontractors).where(inArray(projectSubcontractors.projectId, ids)).orderBy(projectSubcontractors.name),
      db.select().from(subcontractorContracts).where(inArray(subcontractorContracts.projectId, ids)).orderBy(desc(subcontractorContracts.createdAt)).catch(() => []),
    ]);
    const neededUserIds = Array.from(
      new Set(
        [
          ...bills.map((b) => b.requestedBy),
          ...allOrders.flatMap((o) => [o.createdBy, o.approvedBy]),
          ...allSubCerts.flatMap((c) => [c.createdBy, c.approvedBy]),
          ...chargebackRows.flatMap((c) => [c.createdBy, c.approvedBy]),
        ].filter((id): id is string => Boolean(id)),
      ),
    );
    const userRows = neededUserIds.length
      ? await db.select({ id: users.id, name: users.username }).from(users).where(inArray(users.id, neededUserIds))
      : [];
    // A project manager decides on what has been sent to them. Drafts are still being prepared, so they stay with their
    // authors (and accounting / delegated order drafters); a certificate the manager prepared themselves remains visible to them.
    const approverOnly = ctx.perms.canApprove && !ctx.perms.isAccounting && !["super_admin", "org_admin", "developer_admin"].includes(ctx.cu.user.role);
    const overviewWfMap = approverOnly
      ? await computeProjectsPayPerms(ctx, ctx.projects.filter((p) => ids.includes(p.id)))
      : null;
    const orders = approverOnly
      ? allOrders.filter((o) => o.status !== "draft" || o.createdBy === ctx.cu.user.id || Boolean(overviewWfMap?.get(o.projectId)?.orderDraft))
      : allOrders;
    const subCerts = approverOnly
      ? allSubCerts.filter((c) => c.status !== "draft" || c.createdBy === ctx.cu.user.id || Boolean(overviewWfMap?.get(c.projectId)?.subCertPrepare))
      : allSubCerts;
    const invoiceRows = bills.length
      ? await db.select().from(paymentInvoices).where(inArray(paymentInvoices.billRequestId, bills.map((b) => b.id))).orderBy(paymentInvoices.createdAt)
      : [];
    const invoicesByRequest = new Map<string, typeof invoiceRows>();
    for (const i of invoiceRows) invoicesByRequest.set(i.billRequestId, [...(invoicesByRequest.get(i.billRequestId) ?? []), i]);

    const projectName = new Map(ctx.projects.map((p) => [p.id, p.name]));
    const userName = new Map(userRows.map((u) => [u.id, u.name]));
    const decorate = <T extends { projectId: string }>(rows: T[]) =>
      rows.map((r) => ({ ...r, projectName: projectName.get(r.projectId) ?? "" }));

    res.json({
      billRequests: (await withAttachments("bill_request", decorate(bills))).map((b) => {
        const invoices = invoicesByRequest.get(b.id) ?? [];
        return {
          ...b,
          requestedByName: userName.get(b.requestedBy ?? "") ?? null,
          invoices,
          invoiceTotal: invoices.reduce((s, i) => s + n(i.amount), 0),
        };
      }),
      orders: (await withAttachments("payment_order", decorate(orders))).map((o) => ({
        ...o,
        createdByName: userName.get(o.createdBy ?? "") ?? null,
        approvedByName: userName.get(o.approvedBy ?? "") ?? null,
      })),
      subcontractorCertificates: (await withAttachments("subcontractor_certificate", decorate(subCerts))).map((c) => ({
        ...c,
        createdByName: userName.get(c.createdBy ?? "") ?? null,
        approvedByName: userName.get(c.approvedBy ?? "") ?? null,
      })),
      subcontractors: decorate(subcontractorRows),
      subcontractorContracts: await enrichContractsWithBoqStats(decorate(contractRows)),
      chargebacks: (await withAttachments("chargeback", decorate(chargebackRows))).map((c) => {
        const invoice = invoiceRows.find((i) => i.id === c.invoiceId);
        const bill = bills.find((b) => b.id === c.billRequestId);
        const cert = subCerts.find((sc) => sc.id === c.certificateId);
        return {
          ...c,
          invoiceNo: invoice?.invoiceNo ?? "",
          invoiceAmount: n(invoice?.amount),
          requestNo: bill?.requestNo ?? "",
          payeeName: bill?.payeeName ?? "",
          certificateNo: cert?.certNo ?? "",
          createdByName: userName.get(c.createdBy ?? "") ?? null,
          approvedByName: userName.get(c.approvedBy ?? "") ?? null,
        };
      }),
      // Licence and transaction fees (الرخص والمعاملات): what an order can be raised for, and the licence reports
      permits: decorate(permitRows).map((t): PermitFeeRow => ({
        id: t.id,
        projectId: t.projectId,
        projectName: t.projectName,
        transactionNo: t.transactionNo,
        title: t.title,
        authorityName: t.authorityName,
        kind: t.kind,
        status: t.status,
        dueDate: t.dueDate,
        expiryDate: t.expiryDate,
        feeAmount: t.feeAmount,
        feePaid: t.feePaid,
        renewalLeadDays: t.renewalLeadDays,
      })),
      fines: (await withAttachments("fine", decorate(fines))).map((f) => ({
        ...f,
        subcontractorName: subcontractorRows.find((s) => s.id === f.subcontractorId)?.name ?? null,
      })),
      ...(await (async () => {
        const openDiscrepancies = await fetchOpenDeliveryDiscrepancies(ids);
        return {
          purchaseOrders: await buildPoSummaries(ctx, ids, openDiscrepancies),
          openDiscrepancies,
        };
      })()),
      suppliers: supplierRows,
    });
  }));

  app.get(`${base}/activity`, route(async (req, res, ctx) => {
    const entityType = String(req.query.entityType || "");
    const entityId = String(req.query.entityId || "");
    if (!PAYMENT_ENTITY_TYPES.includes(entityType as PaymentEntityType) || !entityId) {
      return fail(400, "entityType and entityId are required");
    }
    const rows = await db
      .select({
        id: paymentActivity.id,
        projectId: paymentActivity.projectId,
        action: paymentActivity.action,
        fromStatus: paymentActivity.fromStatus,
        toStatus: paymentActivity.toStatus,
        note: paymentActivity.note,
        createdAt: paymentActivity.createdAt,
        userName: users.username,
      })
      .from(paymentActivity)
      .leftJoin(users, eq(users.id, paymentActivity.userId))
      .where(and(eq(paymentActivity.entityType, entityType), eq(paymentActivity.entityId, entityId)))
      .orderBy(desc(paymentActivity.createdAt));
    res.json(rows.filter((r) => ctx.projectIds.has(r.projectId)));
  }));

  // ---- Bill requests ----
  const loadBill = async (ctx: Ctx, id: string) => {
    const [row] = await db.select().from(paymentBillRequests).where(eq(paymentBillRequests.id, id));
    if (!row || !ctx.projectIds.has(row.projectId)) return fail(404, "Bill request not found");
    return row;
  };

  app.post(`${base}/bill-requests`, route(async (req, res, ctx) => {
    const data = billRequestSchema.parse(req.body);
    requireProject(ctx, data.projectId);
    await requirePayWorkflow(
      ctx,
      data.projectId,
      "pay_bill_request",
      ctx.perms.isAccounting,
      "This action is for the accounting department or delegated bill requester",
    );

    // The supplier a person picked wins; otherwise the purchase order's supplier
    let supplierId: string | null = null;
    if (data.supplierId) {
      const [s] = await db.select({ id: suppliers.id }).from(suppliers).where(and(eq(suppliers.id, data.supplierId), eq(suppliers.projectId, data.projectId)));
      if (!s) return fail(400, "Supplier does not belong to this project");
      supplierId = s.id;
    }
    if (data.purchaseOrderId) {
      const [po] = await db.select().from(purchaseOrders).where(and(eq(purchaseOrders.id, data.purchaseOrderId), eq(purchaseOrders.projectId, data.projectId)));
      if (!po) return fail(400, "Purchase order does not belong to this project");
      supplierId = supplierId ?? po.supplierId;
    }
    if (data.certificateId) {
      const [cert] = await db.select().from(progressPaymentCertificates).where(and(eq(progressPaymentCertificates.id, data.certificateId), eq(progressPaymentCertificates.projectId, data.projectId)));
      if (!cert) return fail(400, "Payment certificate does not belong to this project");
    }

    const created = await insertNumbered(paymentBillRequests, data.projectId, async (seq) => {
      const [row] = await db.insert(paymentBillRequests).values({
        projectId: data.projectId,
        seq,
        requestNo: pad("BR", seq),
        supplierId,
        purchaseOrderId: data.purchaseOrderId,
        certificateId: data.certificateId,
        payeeName: data.payeeName,
        description: data.description,
        amount: String(data.amount),
        dueDate: data.dueDate,
        notes: data.notes,
        sourceType: data.sourceType,
        sourceId: data.sourceId,
        requestedBy: ctx.cu.user.id,
      }).returning();
      return row;
    });
    await log(data.projectId, "bill_request", created.id, "created", ctx.cu.user.id, { to: "requested" });
    notifyWorkflowStage(
      ctx,
      data.projectId,
      "pay_bill_submit",
      null,
      translate("notifications", "payments.originals_required"),
      `${created.requestNo} · ${created.payeeName}`,
      "bills",
      created.id,
      "approval",
    );
    broadcast(data.projectId, ctx);
    res.status(201).json(created);
  }));

  // ---- Invoices listed on a bill request ----
  // The project side lists the invoices while it is gathering the originals; once accounting has
  // confirmed receipt the list is frozen, because a payment order is raised against it.
  const invoicesEditable = (status: string) => ["requested", "returned", "submitted"].includes(status);
  // Once submitted, the list is under accounting's review: only delegated bill receivers / accounting may still change it
  const requireInvoiceEditor = async (ctx: Ctx, projectId: string, status: string) => {
    if (status === "submitted") {
      await requirePayWorkflow(
        ctx,
        projectId,
        "pay_bill_receive",
        ctx.perms.isAccounting,
        "This request has been submitted; only accounting can change its invoices",
      );
    } else {
      await requirePayWorkflow(
        ctx,
        projectId,
        "pay_bill_submit",
        true,
        "You do not have permission to edit invoices on this request",
      );
    }
  };

  app.post(`${base}/bill-requests/:id/invoices`, route(async (req, res, ctx) => {
    const bill = await loadBill(ctx, req.params.id);
    if (!invoicesEditable(bill.status)) return fail(409, "Invoices can no longer be added to this request");
    await requireInvoiceEditor(ctx, bill.projectId, bill.status);
    const data = invoiceSchema.parse(req.body);

    // The same invoice must not be paid twice: refuse it if this payee already has it on another live request
    const [duplicate] = await db
      .select({ requestNo: paymentBillRequests.requestNo })
      .from(paymentInvoices)
      .innerJoin(paymentBillRequests, eq(paymentBillRequests.id, paymentInvoices.billRequestId))
      .where(and(
        eq(paymentInvoices.projectId, bill.projectId),
        sql`lower(trim(${paymentInvoices.invoiceNo})) = lower(${data.invoiceNo})`,
        sql`lower(trim(${paymentBillRequests.payeeName})) = lower(trim(${bill.payeeName}))`,
        sql`${paymentBillRequests.status} <> 'cancelled'`,
      ))
      .limit(1);
    if (duplicate) return fail(409, `Invoice ${data.invoiceNo} is already registered for this payee on ${duplicate.requestNo}`);

    const [row] = await db.insert(paymentInvoices).values({
      projectId: bill.projectId,
      billRequestId: bill.id,
      invoiceNo: data.invoiceNo,
      invoiceDate: data.invoiceDate,
      amount: String(data.amount),
      notes: data.notes,
      createdBy: ctx.cu.user.id,
    }).returning();
    await log(bill.projectId, "bill_request", bill.id, "invoice_added", ctx.cu.user.id, { note: `${data.invoiceNo} — ${data.amount}` });
    broadcast(bill.projectId, ctx);
    res.status(201).json(row);
  }));

  app.delete(`${base}/invoices/:id`, route(async (req, res, ctx) => {
    const [invoice] = await db.select().from(paymentInvoices).where(eq(paymentInvoices.id, req.params.id));
    if (!invoice || !ctx.projectIds.has(invoice.projectId)) return fail(404, "Invoice not found");
    const bill = await loadBill(ctx, invoice.billRequestId);
    if (!invoicesEditable(bill.status)) return fail(409, "Invoices can no longer be removed from this request");
    await requireInvoiceEditor(ctx, bill.projectId, bill.status);
    const canReceiveBill = (await checkPayWorkflow(ctx, bill.projectId, "pay_bill_receive", ctx.perms.isAccounting)).allowed;
    if (invoice.createdBy !== ctx.cu.user.id && !canReceiveBill) return fail(403, "You can only remove invoices you added");
    if ((await chargedOnInvoice(invoice.id)) > 0) return fail(409, "Part of this invoice is charged to a subcontractor; cancel the charge-back first");
    await db.delete(paymentInvoices).where(eq(paymentInvoices.id, invoice.id));
    await log(bill.projectId, "bill_request", bill.id, "invoice_removed", ctx.cu.user.id, { note: invoice.invoiceNo });
    broadcast(bill.projectId, ctx);
    res.status(204).send();
  }));

  app.post(`${base}/bill-requests/:id/transition`, route(async (req, res, ctx) => {
    const { action, note } = billTransitionSchema.parse(req.body);
    const bill = await loadBill(ctx, req.params.id);
    const from = bill.status;
    const now = new Date();
    let patch: Partial<typeof paymentBillRequests.$inferInsert>;

    switch (action) {
      case "submit": {
        await requirePayWorkflow(
          ctx,
          bill.projectId,
          "pay_bill_submit",
          true,
          "You do not have permission to submit original invoices",
        );
        if (!["requested", "returned"].includes(from)) return fail(409, "This request is not waiting for bills");
        const [{ count }] = await db
          .select({ count: sql<number>`count(*)` })
          .from(paymentAttachments)
          .where(and(eq(paymentAttachments.entityType, "bill_request"), eq(paymentAttachments.entityId, bill.id)));
        if (Number(count) === 0) return fail(400, "Attach the original bills before submitting");
        const [{ invoices }] = await db
          .select({ invoices: sql<number>`count(*)` })
          .from(paymentInvoices)
          .where(eq(paymentInvoices.billRequestId, bill.id));
        if (Number(invoices) === 0) return fail(400, "List the invoices (number and amount) before submitting");
        patch = { status: "submitted", submittedBy: ctx.cu.user.id, submittedAt: now };
        break;
      }
      case "receive":
        await requirePayWorkflow(
          ctx,
          bill.projectId,
          "pay_bill_receive",
          ctx.perms.isAccounting,
          "This action is for the accounting department or delegated bill receiver",
        );
        if (from !== "submitted") return fail(409, "Only submitted bills can be confirmed as received");
        patch = { status: "received", receivedBy: ctx.cu.user.id, receivedAt: now };
        break;
      case "return":
        await requirePayWorkflow(
          ctx,
          bill.projectId,
          "pay_bill_receive",
          ctx.perms.isAccounting,
          "This action is for the accounting department or delegated bill receiver",
        );
        if (from !== "submitted") return fail(409, "Only submitted bills can be returned");
        if (!note) return fail(400, "Say what must be corrected");
        patch = { status: "returned" };
        break;
      case "cancel": {
        const [reqAccess, recAccess] = await Promise.all([
          checkPayWorkflow(ctx, bill.projectId, "pay_bill_request", ctx.perms.isAccounting),
          checkPayWorkflow(ctx, bill.projectId, "pay_bill_receive", ctx.perms.isAccounting),
        ]);
        if (!reqAccess.allowed && !recAccess.allowed) {
          if (reqAccess.viaDelegation) {
            const names = reqAccess.assignedNames.join(", ");
            fail(403, `This action is restricted by Workflow Control to: ${names || "No members assigned"}`);
          }
          fail(403, "This action is for the accounting department or delegated bill requester");
        }
        if (["received", "cancelled"].includes(from)) return fail(409, "This request can no longer be cancelled");
        patch = { status: "cancelled" };
        break;
      }
    }
    await db.update(paymentBillRequests).set({ ...patch, updatedAt: now }).where(eq(paymentBillRequests.id, bill.id));
    await log(bill.projectId, "bill_request", bill.id, action, ctx.cu.user.id, { from, to: patch.status as string, note });
    if (action === "submit") {
      notifyWorkflowStage(ctx, bill.projectId, "pay_bill_receive", "accounting", translate("notifications", "payments.bills_review"), `${bill.payeeName} · ${bill.requestNo}`, "bills", bill.id, "approval");
    }
    if (action === "receive") notify(ctx, bill.projectId, [bill.submittedBy], translate("notifications", "payments.bills_received"), `${bill.payeeName} · ${bill.requestNo}`, "bills", bill.id, "success");
    if (action === "return") {
      notify(ctx, bill.projectId, [bill.submittedBy, bill.requestedBy], translate("notifications", "payments.bills_returned"), `${bill.payeeName} · ${bill.requestNo}${note ? ` — ${note}` : ""}`, "bills", bill.id, "warning");
      notifyWorkflowStage(ctx, bill.projectId, "pay_bill_submit", null, translate("notifications", "payments.bills_returned"), `${bill.payeeName} · ${bill.requestNo}${note ? ` — ${note}` : ""}`, "bills", bill.id, "warning");
    }
    broadcast(bill.projectId, ctx);
    res.json({ ok: true, status: patch.status });
  }));

  // ---- Payment orders ----
  // Paying an order pays what it was raised for: the fine's balance, the licence/transaction fee, the certificate
  const settlePaidSources = async (
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
    order: typeof paymentOrders.$inferSelect,
    now: Date,
  ) => {
    if (order.fineId) {
      const [fine] = await tx.select().from(paymentFines).where(eq(paymentFines.id, order.fineId));
      if (fine) {
        const paid = n(fine.paidAmount) + n(order.amount);
        await tx.update(paymentFines).set({
          paidAmount: String(paid),
          status: paid + 0.001 >= n(fine.amount) ? "paid" : "open",
          updatedAt: now,
        }).where(eq(paymentFines.id, fine.id));
      }
    }
    if (order.permitTransactionId) await permitsService.markFeePaid(tx, order, now);
    if (order.subcontractorCertificateId) {
      await tx.update(paymentSubcontractorCertificates).set({ status: "paid", updatedAt: now }).where(eq(paymentSubcontractorCertificates.id, order.subcontractorCertificateId));
    }
  };

  const loadOrder = async (ctx: Ctx, id: string) => {
    const [row] = await db.select().from(paymentOrders).where(eq(paymentOrders.id, id));
    if (!row || !ctx.projectIds.has(row.projectId)) return fail(404, "Payment order not found");
    return row;
  };

  type PaymentsDbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
  type PaymentsDbExec = typeof db | PaymentsDbTx;

  // Finds any non-cancelled payment order (including transfer requests & rejected orders) occupying an IPC.
  const findStandingSubCertOrder = async (executor: PaymentsDbExec, certId: string, exceptOrderId?: string) => {
    const rows = await executor
      .select({ id: paymentOrders.id, orderNo: paymentOrders.orderNo, status: paymentOrders.status })
      .from(paymentOrders)
      .where(
        and(
          eq(paymentOrders.subcontractorCertificateId, certId),
          inArray(paymentOrders.status, [...STANDING_IPC_ORDER_STATUSES]),
        ),
      );
    return rows.find((r) => r.id !== exceptOrderId) ?? null;
  };

  // A source (bill / fine / licence fee / IPC) can back only one live payment order at a time.
  // For subcontractor certificates (IPCs), any non-cancelled order (including transfer requests
  // and rejected orders that can still be resubmitted) occupies the IPC.
  const hasLiveOrder = async (column: "billRequestId" | "fineId" | "permitTransactionId" | "subcontractorCertificateId", id: string, exceptOrderId?: string) => {
    if (column === "subcontractorCertificateId") {
      return Boolean(await findStandingSubCertOrder(db, id, exceptOrderId));
    }
    const rows = await db
      .select({ id: paymentOrders.id })
      .from(paymentOrders)
      .where(and(eq(paymentOrders[column], id), inArray(paymentOrders.status, [...OPEN_PAYMENT_ORDER, "paid"])));
    return rows.some((r) => r.id !== exceptOrderId);
  };

  // Locks the IPC row FOR UPDATE inside a transaction so concurrent requests cannot create 2 orders for 1 IPC.
  const lockAndValidateSubCertForOrder = async (
    tx: PaymentsDbTx,
    projectId: string,
    certId: string,
    amount: number,
  ) => {
    const [cert] = await tx
      .select()
      .from(paymentSubcontractorCertificates)
      .where(and(eq(paymentSubcontractorCertificates.id, certId), eq(paymentSubcontractorCertificates.projectId, projectId)))
      .for("update");
    if (!cert) return fail(400, "Subcontractor certificate not found in this project");
    if (cert.status !== "approved") return fail(409, "The certificate must be approved before a payment order is raised");
    const existing = await findStandingSubCertOrder(tx, cert.id);
    if (existing) {
      return fail(409, `This certificate already has a payment order (${existing.orderNo}); only one payment order is allowed per IPC`);
    }
    // One order pays the certificate in full, so the amount is the certificate's net payable
    if (Math.abs(amount - n(cert.netPayable)) > 0.005) {
      return fail(400, "The amount must equal the certificate's net payable");
    }
    return cert;
  };

  // Allocates the next project payment order number inside an open transaction without risking aborting it.
  async function insertOrderNumberedInTx(
    tx: PaymentsDbTx,
    projectId: string,
    make: (seq: number) => Promise<typeof paymentOrders.$inferSelect>,
  ): Promise<typeof paymentOrders.$inferSelect> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`payment_orders:${projectId}`}))`);
    const [row] = await tx
      .select({ next: sql<number>`COALESCE(MAX(${paymentOrders.seq}), 0) + 1` })
      .from(paymentOrders)
      .where(eq(paymentOrders.projectId, projectId));
    try {
      return await make(Number(row.next));
    } catch (error: any) {
      if (error?.code === "23505" && String(error?.constraint ?? "").includes("payment_orders_one_active_per_sub_cert_uq")) {
        return fail(409, "This certificate already has a payment order; only one payment order is allowed per IPC");
      }
      throw error;
    }
  }

  // A licence / transaction fee can be paid once: one standing order (a transfer request included) at a time
  const requirePayablePermit = async (projectId: string, permitTransactionId: string) => {
    const [permit] = await db.select().from(permitTransactions).where(and(eq(permitTransactions.id, permitTransactionId), eq(permitTransactions.projectId, projectId)));
    if (!permit) return fail(400, "Licence / transaction not found in this project");
    if (n(permit.feeAmount) <= 0) return fail(409, "This transaction has no fee to pay");
    if (permit.feePaid) return fail(409, "This transaction's fee is already paid");
    if (["cancelled", "rejected"].includes(permit.status)) return fail(409, "This transaction is closed");
    const standing = await db.select({ id: paymentOrders.id }).from(paymentOrders)
      .where(and(eq(paymentOrders.permitTransactionId, permit.id), sql`${paymentOrders.status} NOT IN ('rejected', 'cancelled')`));
    if (standing.length) return fail(409, "This transaction's fee already has a payment order");
    return permit;
  };

  app.post(`${base}/orders`, route(async (req, res, ctx) => {
    const data = orderSchema.parse(req.body);
    requireProject(ctx, data.projectId);
    if (data.subcontractorCertificateId) {
      const wfPerms = await storage.getProjectWorkflowPermissions(ctx.cu.user.id, data.projectId);
      if (wfPerms.sub_cert_payment?.hasConfig) {
        await requireSubWorkflow(
          ctx,
          data.projectId,
          "sub_cert_payment",
          ctx.perms.isAccounting,
          "This action is for the accounting department or delegated payment issuer",
        );
      } else {
        await requirePayWorkflow(
          ctx,
          data.projectId,
          "pay_order_draft",
          ctx.perms.isAccounting,
          "This action is for the accounting department or delegated payment order drafter",
        );
      }
    } else {
      await requirePayWorkflow(
        ctx,
        data.projectId,
        "pay_order_draft",
        ctx.perms.isAccounting,
        "This action is for the accounting department or delegated payment order drafter",
      );
    }

    const sources = [data.billRequestId, data.fineId, data.permitTransactionId, data.subcontractorCertificateId].filter(Boolean);
    if (sources.length > 1) return fail(400, "A payment order can have only one source");
    if (sources.length === 0 && !data.reason) return fail(400, "State what this payment is for");

    // An order raised from a bill request belongs to that request's purchase order unless one is chosen
    let purchaseOrderId = data.purchaseOrderId;
    let supplierId = data.supplierId;
    if (supplierId) {
      const [s] = await db.select({ id: suppliers.id }).from(suppliers).where(and(eq(suppliers.id, supplierId), eq(suppliers.projectId, data.projectId)));
      if (!s) return fail(400, "Supplier does not belong to this project");
    }
    if (data.billRequestId) {
      const [bill] = await db.select().from(paymentBillRequests).where(and(eq(paymentBillRequests.id, data.billRequestId), eq(paymentBillRequests.projectId, data.projectId)));
      if (!bill) return fail(400, "Bill request not found in this project");
      // A request raised after the fact only collects the original invoice; the payment is already made
      if (bill.paymentOrderId) return fail(409, "This request is for an order that has already been paid; no new payment order is needed");
      purchaseOrderId = purchaseOrderId ?? bill.purchaseOrderId;
      supplierId = supplierId ?? bill.supplierId;
      if (bill.status !== "received") return fail(409, "The original bills must be received before a payment order is raised");
      // An order pays the invoices listed on the request: it can pay less (deductions), never more
      const listed = await db.select({ amount: paymentInvoices.amount }).from(paymentInvoices).where(eq(paymentInvoices.billRequestId, bill.id));
      const invoiced = listed.reduce((s, i) => s + n(i.amount), 0);
      if (listed.length > 0 && data.amount > invoiced + 0.005) return fail(400, "Amount exceeds the total of the invoices on this request");
      if (await hasLiveOrder("billRequestId", bill.id)) return fail(409, "This bill request already has a payment order");
    }
    if (data.fineId) {
      const [fine] = await db.select().from(paymentFines).where(and(eq(paymentFines.id, data.fineId), eq(paymentFines.projectId, data.projectId)));
      if (!fine) return fail(400, "Fine not found in this project");
      if (!["open", "under_appeal"].includes(fine.status)) return fail(409, "This fine is not payable");
      if (fine.deductedCertificateId) return fail(409, "This deduction is reserved on a subcontractor certificate");
      if (await hasLiveOrder("fineId", fine.id)) return fail(409, "This fine already has a payment order");
      if (data.amount > n(fine.amount) - n(fine.paidAmount) + 0.001) return fail(400, "Amount exceeds the fine's outstanding balance");
    }
    if (data.permitTransactionId) await requirePayablePermit(data.projectId, data.permitTransactionId);
    if (purchaseOrderId) {
      const [po] = await db.select({ id: purchaseOrders.id, supplierId: purchaseOrders.supplierId }).from(purchaseOrders).where(and(eq(purchaseOrders.id, purchaseOrderId), eq(purchaseOrders.projectId, data.projectId)));
      if (!po) return fail(400, "Purchase order does not belong to this project");
      supplierId = supplierId ?? po.supplierId;
    }
    if (data.certificateId) {
      const [cert] = await db.select({ id: progressPaymentCertificates.id }).from(progressPaymentCertificates).where(and(eq(progressPaymentCertificates.id, data.certificateId), eq(progressPaymentCertificates.projectId, data.projectId)));
      if (!cert) return fail(400, "Payment certificate does not belong to this project");
    }

    const buildOrderValues = (seq: number, subCert: typeof paymentSubcontractorCertificates.$inferSelect | null) => ({
      projectId: data.projectId,
      seq,
      orderNo: pad("PAY", seq),
      billRequestId: data.billRequestId,
      fineId: data.fineId,
      permitTransactionId: data.permitTransactionId,
      subcontractorId: data.subcontractorId ?? (subCert?.subcontractorId ?? null),
      subcontractorContractId: data.subcontractorContractId ?? (subCert?.contractId ?? null),
      subcontractorCertificateId: data.subcontractorCertificateId,
      supplierId,
      purchaseOrderId,
      certificateId: data.certificateId,
      payeeName: data.payeeName,
      purpose: data.billRequestId ? "bill" : data.fineId ? "fine" : data.permitTransactionId ? "clearance" : (data.subcontractorCertificateId || data.subcontractorId) ? "subcontractor" : data.purpose ?? "other",
      reason: data.reason,
      amount: String(data.amount),
      sourceType: data.sourceType ?? ((data.subcontractorId || data.subcontractorCertificateId) ? "subcontractor" : null),
      sourceId: data.sourceId ?? data.subcontractorId ?? data.subcontractorCertificateId ?? null,
      createdBy: ctx.cu.user.id,
    });

    const created = data.subcontractorCertificateId
      ? await db.transaction(async (tx) => {
          const subCert = await lockAndValidateSubCertForOrder(tx, data.projectId, data.subcontractorCertificateId!, data.amount);
          return insertOrderNumberedInTx(tx, data.projectId, async (seq) => {
            const [row] = await tx.insert(paymentOrders).values(buildOrderValues(seq, subCert)).returning();
            return row;
          });
        })
      : await insertNumbered(paymentOrders, data.projectId, async (seq) => {
          const [row] = await db.insert(paymentOrders).values(buildOrderValues(seq, null)).returning();
          return row;
        });
    await log(data.projectId, "payment_order", created.id, "created", ctx.cu.user.id, { to: "draft" });
    void permitsService.afterOrderEvent(created, "requested", ctx.cu.user.id);
    broadcast(data.projectId, ctx);
    res.status(201).json(created);
  }));

  // ---- Transfer requests from the project side ----
  // Anyone on the project (the owner's and the contractor's people, not the consultant's) can ask for a
  // transfer (or delegated members via Workflow Control). The request waits for approval first, then for accounting/drafters,
  // and only then becomes a draft payment order that follows the ordinary approval and payment steps.
  app.post(`${base}/orders/request`, route(async (req, res, ctx) => {
    const data = transferRequestSchema.parse(req.body);
    const project = requireProject(ctx, data.projectId);
    await requirePayWorkflow(
      ctx,
      data.projectId,
      "pay_transfer_request",
      canRequestTransfer(ctx, project),
      "The consultant's team cannot request transfers",
    );

    let supplierId = data.supplierId;
    if (supplierId) {
      const [s] = await db.select({ id: suppliers.id }).from(suppliers).where(and(eq(suppliers.id, supplierId), eq(suppliers.projectId, data.projectId)));
      if (!s) return fail(400, "Supplier does not belong to this project");
    }
    if (data.purchaseOrderId) {
      const [po] = await db.select({ supplierId: purchaseOrders.supplierId }).from(purchaseOrders).where(and(eq(purchaseOrders.id, data.purchaseOrderId), eq(purchaseOrders.projectId, data.projectId)));
      if (!po) return fail(400, "Purchase order does not belong to this project");
      supplierId = supplierId ?? po.supplierId;
    }

    if (data.permitTransactionId && data.subcontractorCertificateId) {
      return fail(400, "A payment order can have only one source");
    }
    if (data.permitTransactionId) await requirePayablePermit(data.projectId, data.permitTransactionId);

    if (data.subcontractorId) {
      const [sub] = await db.select({ id: projectSubcontractors.id }).from(projectSubcontractors).where(and(eq(projectSubcontractors.id, data.subcontractorId), eq(projectSubcontractors.projectId, data.projectId)));
      if (!sub) return fail(400, "Subcontractor does not belong to this project");
    }
    if (data.subcontractorContractId) {
      const [cnt] = await db.select({ id: subcontractorContracts.id }).from(subcontractorContracts).where(and(eq(subcontractorContracts.id, data.subcontractorContractId), eq(subcontractorContracts.projectId, data.projectId)));
      if (!cnt) return fail(400, "Subcontractor contract does not belong to this project");
    }

    // A delegated approver's / project manager's own request has already had an approver's eyes on it
    const canApproveOrder = (await checkPayWorkflow(ctx, data.projectId, "pay_order_approve", ctx.perms.canApprove)).allowed;
    const status = canApproveOrder ? "request_approved" : "requested";
    const buildRequestValues = (seq: number, subCert: typeof paymentSubcontractorCertificates.$inferSelect | null) => ({
      projectId: data.projectId,
      seq,
      orderNo: pad("PAY", seq),
      supplierId,
      purchaseOrderId: data.purchaseOrderId,
      subcontractorId: data.subcontractorId ?? (subCert?.subcontractorId ?? null),
      subcontractorContractId: data.subcontractorContractId ?? (subCert?.contractId ?? null),
      subcontractorCertificateId: data.subcontractorCertificateId,
      payeeName: data.payeeName,
      purpose: data.permitTransactionId
        ? "clearance"
        : (data.subcontractorId || data.subcontractorCertificateId)
          ? "subcontractor"
          : data.purpose,
      permitTransactionId: data.permitTransactionId,
      reason: data.reason,
      amount: String(data.amount),
      status,
      sourceType: data.sourceType ?? ((data.subcontractorId || data.subcontractorCertificateId) ? "subcontractor" : null),
      sourceId: data.sourceId ?? data.subcontractorId ?? subCert?.subcontractorId ?? data.subcontractorCertificateId,
      createdBy: ctx.cu.user.id,
    });

    const created = data.subcontractorCertificateId
      ? await db.transaction(async (tx) => {
          const subCert = await lockAndValidateSubCertForOrder(tx, data.projectId, data.subcontractorCertificateId!, data.amount);
          return insertOrderNumberedInTx(tx, data.projectId, async (seq) => {
            const [row] = await tx.insert(paymentOrders).values(buildRequestValues(seq, subCert)).returning();
            return row;
          });
        })
      : await insertNumbered(paymentOrders, data.projectId, async (seq) => {
          const [row] = await db.insert(paymentOrders).values(buildRequestValues(seq, null)).returning();
          return row;
        });
    await log(data.projectId, "payment_order", created.id, "requested", ctx.cu.user.id, { to: status, note: data.reason });
    void permitsService.afterOrderEvent(created, "requested", ctx.cu.user.id);
    if (status === "requested") {
      notifyWorkflowStage(ctx, data.projectId, "pay_order_approve", "approvers", "طلب تحويل بانتظار اعتمادك", `${data.payeeName} · ${amountText(data.amount)} · ${created.orderNo}`, "orders", created.id);
    } else {
      notifyWorkflowStage(ctx, data.projectId, "pay_order_draft", "accounting", "طلب تحويل بانتظار المحاسبة", `${data.payeeName} · ${amountText(data.amount)} · ${created.orderNo}`, "orders", created.id);
    }
    broadcast(data.projectId, ctx);
    res.status(201).json(created);
  }));

  app.patch(`${base}/orders/:id`, route(async (req, res, ctx) => {
    const order = await loadOrder(ctx, req.params.id);
    await requirePayWorkflow(
      ctx,
      order.projectId,
      "pay_order_draft",
      ctx.perms.isAccounting,
      "This action is for the accounting department or delegated payment order drafter",
    );
    // accounting may also correct a request the project manager has approved, before accepting it
    if (!["draft", "rejected", "request_approved"].includes(order.status)) return fail(409, "Only a draft, rejected or approved-request order can be edited");
    const data = orderUpdateSchema.parse(req.body);
    const values: Partial<typeof paymentOrders.$inferInsert> = { updatedAt: new Date() };
    if (data.payeeName !== undefined) values.payeeName = data.payeeName;
    if (data.reason !== undefined) values.reason = data.reason;
    if (data.amount !== undefined) {
      if (order.subcontractorCertificateId) {
        const [cert] = await db
          .select({ netPayable: paymentSubcontractorCertificates.netPayable })
          .from(paymentSubcontractorCertificates)
          .where(eq(paymentSubcontractorCertificates.id, order.subcontractorCertificateId));
        if (cert && Math.abs(data.amount - n(cert.netPayable)) > 0.005) {
          return fail(400, "The amount must equal the certificate's net payable");
        }
      }
      values.amount = String(data.amount);
    }
    await db.update(paymentOrders).set(values).where(eq(paymentOrders.id, order.id));
    await log(order.projectId, "payment_order", order.id, "edited", ctx.cu.user.id);
    broadcast(order.projectId, ctx);
    res.json({ ok: true });
  }));

  app.post(`${base}/orders/:id/transition`, route(async (req, res, ctx) => {
    const input = orderTransitionSchema.parse(req.body);
    const order = await loadOrder(ctx, req.params.id);
    const from = order.status;
    const now = new Date();
    let patch: Partial<typeof paymentOrders.$inferInsert>;

    switch (input.action) {
      // ---- A project member's transfer request: project manager / approver, then accounting / drafter ----
      case "approve_request":
        await requirePayWorkflow(
          ctx,
          order.projectId,
          "pay_order_approve",
          ctx.perms.canApprove,
          "Only a project manager or administrator can approve a transfer request",
        );
        if (from !== "requested") return fail(409, "This request is not waiting for the project manager");
        if (order.createdBy === ctx.cu.user.id && ctx.cu.user.role !== "super_admin") return fail(403, "You cannot approve a request you made");
        patch = { status: "request_approved" };
        break;
      case "decline_request":
        // the project manager / approver declines at their step, accounting / drafter at theirs
        if (from === "requested") {
          await requirePayWorkflow(
            ctx,
            order.projectId,
            "pay_order_approve",
            ctx.perms.canApprove,
            "You cannot decline this request now",
          );
        } else if (from === "request_approved") {
          await requirePayWorkflow(
            ctx,
            order.projectId,
            "pay_order_draft",
            ctx.perms.isAccounting,
            "You cannot decline this request now",
          );
        } else {
          return fail(409, "You cannot decline this request now");
        }
        if (!input.note) return fail(400, "Give a reason for declining the request");
        patch = { status: "cancelled", rejectReason: input.note };
        break;
      case "accept_request":
        await requirePayWorkflow(
          ctx,
          order.projectId,
          "pay_order_draft",
          ctx.perms.isAccounting,
          "This action is for the accounting department or delegated payment order drafter",
        );
        if (from !== "request_approved") return fail(409, "The project manager has not approved this request yet");
        // From here it is an ordinary draft order. Whoever asked stays its creator, so they cannot approve it later.
        patch = { status: "draft" };
        break;
      case "withdraw_request":
        if (!["requested", "request_approved"].includes(from)) return fail(409, "This request can no longer be withdrawn");
        // Accounting turns a request down with decline_request; withdrawing is the requester's own step
        if (order.createdBy !== ctx.cu.user.id) return fail(403, "Only the person who made the request can withdraw it");
        patch = { status: "cancelled" };
        break;
      case "submit": {
        await requirePayWorkflow(
          ctx,
          order.projectId,
          "pay_order_draft",
          ctx.perms.isAccounting,
          "This action is for the accounting department or delegated payment order drafter",
        );
        if (!["draft", "rejected"].includes(from)) return fail(409, "Only a draft or rejected order can be submitted");
        if (order.billRequestId) {
          const [bill] = await db.select().from(paymentBillRequests).where(eq(paymentBillRequests.id, order.billRequestId));
          if (!bill || bill.status !== "received") return fail(409, "The linked bill request is no longer in the received state");
        }
        patch = { status: "pending_approval", submittedAt: now, rejectReason: null };
        break;
      }
      case "approve": {
        await requirePayWorkflow(
          ctx,
          order.projectId,
          "pay_order_approve",
          ctx.perms.canApprove,
          "Only a project manager or administrator can approve payment orders",
        );
        if (from !== "pending_approval") return fail(409, "This order is not waiting for approval");
        // Whoever raised an order does not approve it (a super admin is the escape hatch)
        if (order.createdBy === ctx.cu.user.id && ctx.cu.user.role !== "super_admin") {
          return fail(403, "You cannot approve a payment order you created");
        }
        patch = { status: "approved", approvedBy: ctx.cu.user.id, approvedAt: now };
        break;
      }
      case "reject": {
        await requirePayWorkflow(
          ctx,
          order.projectId,
          "pay_order_approve",
          ctx.perms.canApprove,
          "Only a project manager or administrator can reject payment orders",
        );
        if (from !== "pending_approval") return fail(409, "This order is not waiting for approval");
        if (!input.note) return fail(400, "Give a reason for the rejection");
        patch = { status: "rejected", rejectReason: input.note };
        break;
      }
      case "pay": {
        const wfPerms = await storage.getProjectWorkflowPermissions(ctx.cu.user.id, order.projectId);
        if (wfPerms.pay_order_pay?.hasConfig) {
          await requirePayWorkflow(
            ctx,
            order.projectId,
            "pay_order_pay",
            ctx.perms.isAccounting,
            "This action is for the accounting department or delegated payer",
          );
        } else if (order.subcontractorCertificateId && wfPerms.sub_cert_payment?.hasConfig) {
          await requireSubWorkflow(
            ctx,
            order.projectId,
            "sub_cert_payment",
            ctx.perms.isAccounting,
            "This action is for the accounting department or delegated payment issuer",
          );
        } else {
          requireAccounting(ctx);
        }
        if (from !== "approved") return fail(409, "Only an approved order can be paid");
        if (!input.paymentMethod) return fail(400, "Choose the payment method");
        patch = {
          status: "paid",
          paymentMethod: input.paymentMethod,
          paymentReference: input.paymentReference,
          paidDate: input.paidDate ?? today(),
          paidBy: ctx.cu.user.id,
          paidAt: now,
        };
        break;
      }
      case "cancel": {
        await requirePayWorkflow(
          ctx,
          order.projectId,
          "pay_order_draft",
          ctx.perms.isAccounting,
          "This action is for the accounting department or delegated payment order drafter",
        );
        if (!["draft", "pending_approval", "approved", "rejected"].includes(from)) return fail(409, "This order can no longer be cancelled");
        patch = { status: "cancelled" };
        break;
      }
    }

    await db.transaction(async (tx) => {
      if (order.subcontractorCertificateId && ["accept_request", "submit", "approve", "pay"].includes(input.action)) {
        const [cert] = await tx
          .select()
          .from(paymentSubcontractorCertificates)
          .where(eq(paymentSubcontractorCertificates.id, order.subcontractorCertificateId))
          .for("update");
        if (!cert || cert.status !== "approved") {
          return fail(409, "The linked subcontractor certificate is no longer in the approved state");
        }
        const duplicate = await findStandingSubCertOrder(tx, order.subcontractorCertificateId, order.id);
        if (duplicate) {
          return fail(409, `This certificate already has another active payment order (${duplicate.orderNo}); cancel one before proceeding`);
        }
      }
      await tx.update(paymentOrders).set({ ...patch, updatedAt: now }).where(eq(paymentOrders.id, order.id));
      // Keep the fine this order pays for in step with it (a licence fee follows in permitsService.afterOrderEvent)
      if (order.fineId) {
        const [fine] = await tx.select().from(paymentFines).where(eq(paymentFines.id, order.fineId));
        if (fine) {
          if (input.action === "submit") {
            await tx.update(paymentFines).set({ status: "payment_requested", updatedAt: now }).where(eq(paymentFines.id, fine.id));
          } else if (["reject", "cancel"].includes(input.action) && fine.status === "payment_requested") {
            await tx.update(paymentFines).set({ status: "open", updatedAt: now }).where(eq(paymentFines.id, fine.id));
          }
        }
      }
      if (input.action === "pay") await settlePaidSources(tx, order, now);
    });

    await log(order.projectId, "payment_order", order.id, input.action, ctx.cu.user.id, { from, to: patch.status as string, note: input.note });
    if (order.permitTransactionId) {
      if (input.action === "pay") void permitsService.afterOrderEvent({ ...order, paidBy: ctx.cu.user.id }, "paid", ctx.cu.user.id);
      else if (["rejected", "cancelled"].includes(patch.status as string)) void permitsService.afterOrderEvent(order, "reverted", ctx.cu.user.id);
    }
    const orderText = `${order.payeeName} · ${amountText(order.amount)} · ${order.orderNo}`;
    switch (input.action) {
      case "approve_request":
        notifyWorkflowStage(ctx, order.projectId, "pay_order_draft", "accounting", translate("notifications", "payments.request_pm_approved"), orderText, "orders", order.id, "info");
        notify(ctx, order.projectId, [order.createdBy], translate("notifications", "payments.request_approved_for_creator"), orderText, "orders", order.id, "success");
        break;
      case "decline_request":
        notify(ctx, order.projectId, [order.createdBy], translate("notifications", "payments.request_rejected"), `${orderText}${input.note ? ` — ${input.note}` : ""}`, "orders", order.id, "warning");
        break;
      case "submit":
        notifyWorkflowStage(ctx, order.projectId, "pay_order_approve", "approvers", translate("notifications", "payments.order_awaiting_approval"), orderText, "orders", order.id, "approval");
        break;
      case "approve":
        notify(ctx, order.projectId, [order.createdBy], translate("notifications", "payments.order_approved"), orderText, "orders", order.id, "success");
        notifyWorkflowStage(ctx, order.projectId, "pay_order_pay", "accounting", translate("notifications", "payments.order_approved"), orderText, "orders", order.id, "approval");
        break;
      case "pay":
        notifyOrderOwners(ctx, order, translate("notifications", "payments.order_paid"), orderText, "orders", order.id, "success");
        break;
      case "reject":
        notify(ctx, order.projectId, [order.createdBy], translate("notifications", "payments.order_rejected"), `${orderText}${input.note ? ` — ${input.note}` : ""}`, "orders", order.id, "warning");
        break;
    }
    broadcast(order.projectId, ctx);
    res.json({ ok: true, status: patch.status });
  }));

  // After a payment has gone out, accounting (or delegated bill requester) can ask the project side for the original invoice behind it.
  // That is an ordinary bill request (it appears under أصول الفواتير) that remembers which order it is for.
  app.post(`${base}/orders/:id/request-originals`, route(async (req, res, ctx) => {
    const order = await loadOrder(ctx, req.params.id);
    await requirePayWorkflow(
      ctx,
      order.projectId,
      "pay_bill_request",
      ctx.perms.isAccounting,
      "This action is for the accounting department or delegated bill requester",
    );
    if (order.status !== "paid") return fail(409, "The original invoice can be requested once the order is paid");
    // An order raised from a bill request already went through collecting the originals
    if (order.billRequestId) return fail(409, "The originals for this order were collected before payment");
    const input = z.object({ dueDate: optDate, notes: optText() }).parse(req.body ?? {});

    const [existing] = await db
      .select({ requestNo: paymentBillRequests.requestNo })
      .from(paymentBillRequests)
      .where(and(eq(paymentBillRequests.paymentOrderId, order.id), sql`${paymentBillRequests.status} <> 'cancelled'`))
      .limit(1);
    if (existing) return fail(409, `The originals for this order have already been requested on ${existing.requestNo}`);

    let supplierId: string | null = order.supplierId;
    if (!supplierId && order.purchaseOrderId) {
      const [po] = await db.select({ supplierId: purchaseOrders.supplierId }).from(purchaseOrders).where(eq(purchaseOrders.id, order.purchaseOrderId));
      supplierId = po?.supplierId ?? null;
    }
    const created = await insertNumbered(paymentBillRequests, order.projectId, async (seq) => {
      const [row] = await db.insert(paymentBillRequests).values({
        projectId: order.projectId,
        seq,
        requestNo: pad("BR", seq),
        supplierId,
        purchaseOrderId: order.purchaseOrderId,
        certificateId: order.certificateId,
        paymentOrderId: order.id,
        payeeName: order.payeeName,
        description: translate("notifications", "payments.bill_request_desc", { orderNo: order.orderNo, reason: order.reason ? ` — ${order.reason}` : "" }),
        amount: order.amount,
        dueDate: input.dueDate,
        notes: input.notes,
        requestedBy: ctx.cu.user.id,
      }).returning();
      return row;
    });
    await log(order.projectId, "bill_request", created.id, "created", ctx.cu.user.id, { to: "requested", note: `For payment order ${order.orderNo}` });
    await log(order.projectId, "payment_order", order.id, "originals_requested", ctx.cu.user.id, { note: created.requestNo });
    notifyOrderOwners(ctx, order, translate("notifications", "payments.originals_required"), `${created.requestNo} · ${order.orderNo} · ${order.payeeName}`, "bills", created.id, "approval");
    notifyWorkflowStage(ctx, order.projectId, "pay_bill_submit", null, translate("notifications", "payments.originals_required"), `${created.requestNo} · ${order.orderNo} · ${order.payeeName}`, "bills", created.id, "approval");
    broadcast(order.projectId, ctx);
    res.status(201).json(created);
  }));

  // ---- Subcontractor certificates (مستخلصات مقاولي الباطن) ----
  const loadSubCert = async (ctx: Ctx, id: string) => {
    const [row] = await db.select().from(paymentSubcontractorCertificates).where(eq(paymentSubcontractorCertificates.id, id));
    if (!row || !ctx.projectIds.has(row.projectId)) return fail(404, "Subcontractor certificate not found");
    return row;
  };

  // A subcontractor is picked from the project's register, never typed into a record
  const resolveSubcontractor = async (projectId: string, id: string) => {
    const [s] = await db.select().from(projectSubcontractors).where(and(eq(projectSubcontractors.id, id), eq(projectSubcontractors.projectId, projectId)));
    return s ?? fail(400, "Subcontractor does not belong to this project");
  };

  app.get(`${base}/subcontractors`, route(async (req, res, ctx) => {
    const ids = scopedIds(ctx, req.query.projectId);
    if (ids.length === 0) return res.json([]);
    res.json(await db.select().from(projectSubcontractors).where(inArray(projectSubcontractors.projectId, ids)).orderBy(projectSubcontractors.name));
  }));

  app.post(`${base}/subcontractors`, route(async (req, res, ctx) => {
    const { projectId } = z.object({ projectId: z.string().min(1) }).parse(req.body);
    requireProject(ctx, projectId);
    await requireSubWorkflow(
      ctx,
      projectId,
      "sub_contract_manage",
      !isProjectConsultant(ctx, projectId),
      "You do not have permission to add subcontractors on this project",
    );
    const data = subcontractorSchema.parse(req.body);
    try {
      const [row] = await db.insert(projectSubcontractors).values({ projectId, ...data, createdBy: ctx.cu.user.id }).returning();
      broadcast(projectId, ctx);
      res.status(201).json(row);
    } catch (error: any) {
      if (error?.code === "23505") return fail(409, "A subcontractor with this name already exists in the project");
      throw error;
    }
  }));

  const loadSubcontractor = async (ctx: Ctx, id: string) => {
    const [row] = await db.select().from(projectSubcontractors).where(eq(projectSubcontractors.id, id));
    if (!row || !ctx.projectIds.has(row.projectId)) return fail(404, "Subcontractor not found");
    return row;
  };

  app.patch(`${base}/subcontractors/:id`, route(async (req, res, ctx) => {
    const row = await loadSubcontractor(ctx, req.params.id);
    await requireSubWorkflow(
      ctx,
      row.projectId,
      "sub_contract_manage",
      row.createdBy === ctx.cu.user.id || ctx.perms.isAccounting || ctx.perms.canApprove,
      "Only the person who added it, accounting or a project manager can edit a subcontractor",
    );
    const data = subcontractorSchema.parse(req.body);
    try {
      await db.update(projectSubcontractors).set(data).where(eq(projectSubcontractors.id, row.id));
    } catch (error: any) {
      if (error?.code === "23505") return fail(409, "A subcontractor with this name already exists in the project");
      throw error;
    }
    // Certificates and charge-backs keep the name as it was written; a rename brings them along
    if (data.name !== row.name) {
      await db.update(paymentSubcontractorCertificates).set({ subcontractorName: data.name }).where(eq(paymentSubcontractorCertificates.subcontractorId, row.id));
      await db.update(paymentChargebacks).set({ subcontractorName: data.name }).where(eq(paymentChargebacks.subcontractorId, row.id));
      await db.update(subcontractorContracts).set({ subcontractorName: data.name }).where(eq(subcontractorContracts.subcontractorId, row.id));
    }
    broadcast(row.projectId, ctx);
    res.json({ ok: true });
  }));

  app.delete(`${base}/subcontractors/:id`, route(async (req, res, ctx) => {
    const row = await loadSubcontractor(ctx, req.params.id);
    await requireSubWorkflow(
      ctx,
      row.projectId,
      "sub_settlement_chargeback",
      ctx.perms.isAccounting || ctx.perms.canApprove,
      "Only accounting or a project manager can delete a subcontractor",
    );
    const [cert] = await db.select({ id: paymentSubcontractorCertificates.id }).from(paymentSubcontractorCertificates).where(eq(paymentSubcontractorCertificates.subcontractorId, row.id)).limit(1);
    const [cb] = await db.select({ id: paymentChargebacks.id }).from(paymentChargebacks).where(eq(paymentChargebacks.subcontractorId, row.id)).limit(1);
    const [fine] = await db.select({ id: paymentFines.id }).from(paymentFines).where(eq(paymentFines.subcontractorId, row.id)).limit(1);
    const [cnt] = await db.select({ id: subcontractorContracts.id }).from(subcontractorContracts).where(eq(subcontractorContracts.subcontractorId, row.id)).limit(1);
    if (cert || cb || fine || cnt) return fail(409, "This subcontractor has contracts, certificates, charge-backs or deductions and cannot be deleted");
    await db.delete(projectSubcontractors).where(eq(projectSubcontractors.id, row.id));
    broadcast(row.projectId, ctx);
    res.status(204).send();
  }));

  // ---- Subcontractor Contracts & BOQ (عقود مقاولي الباطن وجداول الكميات) ----
  const enrichContractsWithBoqStats = async <T extends { id: string }>(rows: T[]) => {
    if (rows.length === 0) {
      return [] as (T & {
        boqItemCount: number;
        boqOriginalTotal: number;
        boqVariationsTotal: number;
        pendingVoCount: number;
        attachments: (typeof paymentAttachments.$inferSelect)[];
        settlementAttachments: (typeof paymentAttachments.$inferSelect)[];
      })[];
    }
    const contractIds = rows.map((r) => r.id);
    const [boqRows, attachmentRows] = await Promise.all([
      db
        .select({
          contractId: subcontractorContractBoqItems.contractId,
          contractAmount: subcontractorContractBoqItems.contractAmount,
          isVariation: subcontractorContractBoqItems.isVariation,
          voStatus: subcontractorContractBoqItems.voStatus,
        })
        .from(subcontractorContractBoqItems)
        .where(inArray(subcontractorContractBoqItems.contractId, contractIds))
        .catch(() => []),
      db
        .select()
        .from(paymentAttachments)
        .where(
          and(
            inArray(paymentAttachments.entityType, ["subcontractor_contract", "subcontractor_contract_settlement"]),
            inArray(paymentAttachments.entityId, contractIds),
          ),
        )
        .orderBy(paymentAttachments.createdAt)
        .catch(() => []),
    ]);
    const statsByContract = new Map<string, { count: number; orig: number; vo: number; pendingVo: number }>();
    for (const b of boqRows) {
      const cur = statsByContract.get(b.contractId) ?? { count: 0, orig: 0, vo: 0, pendingVo: 0 };
      cur.count += 1;
      if (b.isVariation) {
        if ((b.voStatus ?? "approved") === "pending_approval") cur.pendingVo += 1;
        if ((b.voStatus ?? "approved") === "approved") cur.vo += n(b.contractAmount);
      } else {
        cur.orig += n(b.contractAmount);
      }
      statsByContract.set(b.contractId, cur);
    }
    const contractFilesByContract = new Map<string, (typeof paymentAttachments.$inferSelect)[]>();
    const settlementFilesByContract = new Map<string, (typeof paymentAttachments.$inferSelect)[]>();
    for (const f of attachmentRows) {
      if (f.entityType === "subcontractor_contract_settlement") {
        settlementFilesByContract.set(f.entityId, [...(settlementFilesByContract.get(f.entityId) ?? []), f]);
      } else {
        contractFilesByContract.set(f.entityId, [...(contractFilesByContract.get(f.entityId) ?? []), f]);
      }
    }
    return rows.map((r) => {
      const s = statsByContract.get(r.id);
      return {
        ...r,
        boqItemCount: s?.count ?? 0,
        boqOriginalTotal: roundMoney(s?.orig ?? 0),
        boqVariationsTotal: roundMoney(s?.vo ?? 0),
        pendingVoCount: s?.pendingVo ?? 0,
        attachments: contractFilesByContract.get(r.id) ?? [],
        settlementAttachments: settlementFilesByContract.get(r.id) ?? [],
      };
    });
  };

  // Certified totals per contract BOQ item aggregated from all approved & paid certificates on the contract
  const getCertifiedBoqAggregates = async (contractId: string, excludeCertId?: string) => {
    const certConds = [
      eq(paymentSubcontractorCertificates.contractId, contractId),
      inArray(paymentSubcontractorCertificates.status, ["approved", "paid"]),
    ];
    if (excludeCertId) certConds.push(ne(paymentSubcontractorCertificates.id, excludeCertId));
    const approvedCerts = await db
      .select({ id: paymentSubcontractorCertificates.id })
      .from(paymentSubcontractorCertificates)
      .where(and(...certConds));
    const map = new Map<
      string,
      { previousQty: number; previousPercent: number; previousAmount: number; certIds: Set<string> }
    >();
    if (approvedCerts.length === 0) return map;

    const lines = await db
      .select()
      .from(subcontractorCertificateBoqLines)
      .where(
        inArray(
          subcontractorCertificateBoqLines.certificateId,
          approvedCerts.map((c) => c.id),
        ),
      );

    for (const l of lines) {
      if (!l.contractBoqItemId) continue;
      const cur = map.get(l.contractBoqItemId) ?? {
        previousQty: 0,
        previousPercent: 0,
        previousAmount: 0,
        certIds: new Set<string>(),
      };
      cur.previousQty = roundQty(cur.previousQty + n(l.currentQty));
      cur.previousPercent = roundPct(cur.previousPercent + n(l.currentPercent));
      cur.previousAmount = roundMoney(cur.previousAmount + n(l.currentAmount));
      cur.certIds.add(l.certificateId);
      map.set(l.contractBoqItemId, cur);
    }
    return map;
  };

  const findOpenContractCert = async (contractId: string, excludeCertId?: string) => {
    const conds = [
      eq(paymentSubcontractorCertificates.contractId, contractId),
      inArray(paymentSubcontractorCertificates.status, ["draft", "submitted", "rejected"]),
    ];
    if (excludeCertId) conds.push(ne(paymentSubcontractorCertificates.id, excludeCertId));
    const [open] = await db
      .select({
        id: paymentSubcontractorCertificates.id,
        certNo: paymentSubcontractorCertificates.certNo,
        status: paymentSubcontractorCertificates.status,
      })
      .from(paymentSubcontractorCertificates)
      .where(and(...conds))
      .orderBy(desc(paymentSubcontractorCertificates.createdAt))
      .limit(1);
    return open ?? null;
  };

  const serializeBoqLineRow = (l: typeof subcontractorCertificateBoqLines.$inferSelect): CertificateBoqLineDto => ({
    id: l.id,
    contractBoqItemId: l.contractBoqItemId ?? null,
    sortOrder: l.sortOrder,
    section: l.section,
    itemCode: l.itemCode,
    costCode: l.costCode,
    description: l.description,
    unit: l.unit,
    billingMode: (l.billingMode === "progress" ? "progress" : "qty") as BoqBillingMode,
    isVariation: Boolean(l.isVariation),
    variationRef: l.variationRef,
    contractQty: n(l.contractQty),
    unitRate: n(l.unitRate),
    contractAmount: n(l.contractAmount),
    previousQty: n(l.previousQty),
    currentQty: n(l.currentQty),
    cumulativeQty: n(l.cumulativeQty),
    previousPercent: n(l.previousPercent),
    currentPercent: n(l.currentPercent),
    cumulativePercent: n(l.cumulativePercent),
    previousAmount: n(l.previousAmount),
    currentAmount: n(l.currentAmount),
    cumulativeAmount: n(l.cumulativeAmount),
    notes: l.notes,
  });

  const buildCertBoqLinesFromContract = async (
    contractId: string,
    inputs: z.infer<typeof certBoqLineInputSchema>[] | undefined,
    excludeCertId?: string,
  ) => {
    const rawBoqItems = await db
      .select()
      .from(subcontractorContractBoqItems)
      .where(eq(subcontractorContractBoqItems.contractId, contractId))
      .orderBy(asc(subcontractorContractBoqItems.sortOrder), asc(subcontractorContractBoqItems.createdAt));

    // Only approved BOQ items (original scope + approved VOs) are billable on IPC certificates
    const boqItems = rawBoqItems.filter((it) => !it.isVariation || (it.voStatus ?? "approved") === "approved");

    if (boqItems.length === 0) {
      return { hasBoq: false as const, lines: [] as CertificateBoqLineDto[], summary: null };
    }

    const prevAgg = await getCertifiedBoqAggregates(contractId, excludeCertId);
    const inputByItemId = new Map((inputs ?? []).map((i) => [i.contractBoqItemId, i]));

    const lines: CertificateBoqLineDto[] = boqItems.map((item, idx) => {
      const mode: BoqBillingMode = item.billingMode === "progress" ? "progress" : "qty";
      const contractQty = n(item.contractQty);
      const unitRate = n(item.unitRate);
      const contractAmount = n(item.contractAmount) || computeBoqContractAmount(contractQty, unitRate);
      const prev = prevAgg.get(item.id);
      const prevQty = prev?.previousQty ?? 0;
      const prevPct = prev?.previousPercent ?? 0;
      const prevAmt = prev?.previousAmount ?? 0;
      const inp = inputByItemId.get(item.id);

      const computed = computeBoqLine({
        billingMode: mode,
        contractQty,
        unitRate,
        contractAmount,
        previousQty: prevQty,
        previousPercent: prevPct,
        previousAmount: prevAmt,
        source: inp?.source,
        currentQty: inp?.currentQty,
        cumulativeQty: inp?.cumulativeQty,
        currentPercent: inp?.currentPercent,
        cumulativePercent: inp?.cumulativePercent,
      });

      const errs = validateCertificateBoqLine({
        billingMode: mode,
        cumulativeQty: computed.cumulativeQty,
        cumulativePercent: computed.cumulativePercent,
      });
      if (errs.includes("cumulative_below_zero")) {
        fail(400, `BOQ item ${item.itemCode}: cumulative value cannot be negative`);
      }
      if (errs.includes("progress_exceeds_100")) {
        fail(400, `BOQ item ${item.itemCode}: progress percentage cannot exceed 100%`);
      }

      return {
        contractBoqItemId: item.id,
        sortOrder: idx,
        section: item.section,
        itemCode: item.itemCode,
        costCode: item.costCode,
        description: item.description,
        unit: item.unit,
        billingMode: mode,
        isVariation: Boolean(item.isVariation),
        variationRef: item.variationRef,
        contractQty,
        unitRate,
        contractAmount: computed.contractAmount,
        previousQty: computed.previousQty,
        currentQty: computed.currentQty,
        cumulativeQty: computed.cumulativeQty,
        previousPercent: computed.previousPercent,
        currentPercent: computed.currentPercent,
        cumulativePercent: computed.cumulativePercent,
        previousAmount: computed.previousAmount,
        currentAmount: computed.currentAmount,
        cumulativeAmount: computed.cumulativeAmount,
        notes: inp?.notes ?? null,
      };
    });

    return { hasBoq: true as const, lines, summary: summarizeBoqLines(lines) };
  };

  const loadSubContract = async (ctx: Ctx, id: string) => {
    const [row] = await db.select().from(subcontractorContracts).where(eq(subcontractorContracts.id, id));
    if (!row || !ctx.projectIds.has(row.projectId)) return fail(404, "Subcontractor contract not found");
    return row;
  };

  app.get(`${base}/subcontractor-contracts`, route(async (req, res, ctx) => {
    const ids = scopedIds(ctx, req.query.projectId);
    if (ids.length === 0) return res.json([]);
    const rows = await db
      .select()
      .from(subcontractorContracts)
      .where(inArray(subcontractorContracts.projectId, ids))
      .orderBy(desc(subcontractorContracts.createdAt));
    res.json(await enrichContractsWithBoqStats(rows));
  }));

  app.post(`${base}/subcontractor-contracts`, route(async (req, res, ctx) => {
    const data = subContractCreateSchema.parse(req.body);
    requireProject(ctx, data.projectId);
    await requireSubWorkflow(
      ctx,
      data.projectId,
      "sub_contract_manage",
      !isProjectConsultant(ctx, data.projectId),
      "You do not have permission to create subcontractor contracts",
    );
    const { projectId, ...rest } = data;
    const sub = await resolveSubcontractor(projectId, rest.subcontractorId);
    const created = await insertNumbered(subcontractorContracts, projectId, async (seq) => {
      const [row] = await db.insert(subcontractorContracts).values({
        projectId,
        seq,
        contractNo: pad("CNT", seq),
        subcontractorId: sub.id,
        subcontractorName: sub.name,
        title: rest.title,
        scope: rest.scope,
        contractValue: String(rest.contractValue),
        retentionPercent: String(rest.retentionPercent),
        vatPercent: String(rest.vatPercent),
        defaultBillingMode: rest.defaultBillingMode,
        startDate: rest.startDate,
        endDate: rest.endDate,
        workLocationIds: rest.workLocationIds ?? [],
        notes: rest.notes,
        status: "active",
        createdBy: ctx.cu.user.id,
      }).returning();
      return row;
    });
    await log(projectId, "subcontractor_contract", created.id, "created", ctx.cu.user.id, { to: "active", note: `${created.contractNo} — ${created.title}` });
    broadcast(projectId, ctx);
    res.status(201).json({ ...created, boqItemCount: 0, boqOriginalTotal: 0, boqVariationsTotal: 0, pendingVoCount: 0, attachments: [], settlementAttachments: [] });
  }));

  app.patch(`${base}/subcontractor-contracts/:id`, route(async (req, res, ctx) => {
    const row = await loadSubContract(ctx, req.params.id);
    if (row.status !== "active") return fail(409, "A settled or terminated contract cannot be edited");
    await requireSubWorkflow(
      ctx,
      row.projectId,
      "sub_contract_manage",
      !isProjectConsultant(ctx, row.projectId),
      "You do not have permission to edit subcontractor contracts",
    );
    const d = subContractUpdateSchema.parse(req.body);
    const sub = await resolveSubcontractor(row.projectId, d.subcontractorId);
    // If contract has BOQ items, keep contractValue synced to the approved BOQ revised total
    const existingBoq = await db
      .select({
        contractAmount: subcontractorContractBoqItems.contractAmount,
        isVariation: subcontractorContractBoqItems.isVariation,
        voStatus: subcontractorContractBoqItems.voStatus,
      })
      .from(subcontractorContractBoqItems)
      .where(eq(subcontractorContractBoqItems.contractId, row.id));
    const approvedBoq = existingBoq.filter((x) => !x.isVariation || (x.voStatus ?? "approved") === "approved");
    const effectiveContractValue =
      approvedBoq.length > 0
        ? roundMoney(approvedBoq.reduce((s, x) => s + n(x.contractAmount), 0))
        : d.contractValue;
    await db.update(subcontractorContracts).set({
      subcontractorId: sub.id,
      subcontractorName: sub.name,
      title: d.title,
      scope: d.scope,
      contractValue: String(effectiveContractValue),
      retentionPercent: String(d.retentionPercent),
      vatPercent: String(d.vatPercent),
      defaultBillingMode: d.defaultBillingMode,
      startDate: d.startDate,
      endDate: d.endDate,
      workLocationIds: d.workLocationIds ?? [],
      notes: d.notes,
      updatedAt: new Date(),
    }).where(eq(subcontractorContracts.id, row.id));
    await log(row.projectId, "subcontractor_contract", row.id, "edited", ctx.cu.user.id, { note: `${row.contractNo} — ${d.title}` });
    broadcast(row.projectId, ctx);
    res.json({ ok: true });
  }));

  // ---- Contract BOQ Management Endpoints ----
  app.get(`${base}/subcontractor-contracts/:id/boq`, route(async (req, res, ctx) => {
    const contract = await loadSubContract(ctx, req.params.id);
    const [boqRows, prevAgg, openCert, voThresholdPercent, voApproveAccess, userRows] = await Promise.all([
      db
        .select()
        .from(subcontractorContractBoqItems)
        .where(eq(subcontractorContractBoqItems.contractId, contract.id))
        .orderBy(asc(subcontractorContractBoqItems.sortOrder), asc(subcontractorContractBoqItems.createdAt)),
      getCertifiedBoqAggregates(contract.id),
      findOpenContractCert(contract.id),
      getProjectVoThreshold(contract.projectId),
      checkSubWorkflow(ctx, contract.projectId, "sub_vo_approve", ctx.perms.canApprove),
      db.select({ id: users.id, name: users.username }).from(users),
    ]);
    const userMap = new Map(userRows.map((u) => [u.id, u.name]));

    let originalTotal = 0;
    let variationsTotal = 0;
    let pendingVoTotal = 0;
    let pendingVoCount = 0;
    let certifiedTotal = 0;

    const items = boqRows.map((item) => {
      const mode: BoqBillingMode = item.billingMode === "progress" ? "progress" : "qty";
      const contractQty = n(item.contractQty);
      const unitRate = n(item.unitRate);
      const contractAmount = n(item.contractAmount) || computeBoqContractAmount(contractQty, unitRate);
      const agg = prevAgg.get(item.id);
      const certifiedQty = agg?.previousQty ?? 0;
      const certifiedAmount = agg?.previousAmount ?? 0;
      const certifiedPercent =
        mode === "progress"
          ? agg?.previousPercent ?? 0
          : contractQty > 0
            ? roundPct((certifiedQty / contractQty) * 100)
            : 0;
      const certifiedCertCount = agg?.certIds.size ?? 0;
      const voStatus = (item.isVariation ? item.voStatus || "approved" : "approved") as "approved" | "pending_approval" | "rejected";

      if (item.isVariation) {
        if (voStatus === "approved") variationsTotal += contractAmount;
        else if (voStatus === "pending_approval") {
          pendingVoTotal += contractAmount;
          pendingVoCount += 1;
        }
      } else {
        originalTotal += contractAmount;
      }
      certifiedTotal += certifiedAmount;

      return {
        id: item.id,
        projectBoqItemId: item.projectBoqItemId,
        sortOrder: item.sortOrder,
        section: item.section,
        itemCode: item.itemCode,
        costCode: item.costCode,
        description: item.description,
        unit: item.unit,
        billingMode: mode,
        contractQty,
        unitRate,
        contractAmount,
        isVariation: Boolean(item.isVariation),
        variationRef: item.variationRef,
        voStatus,
        voApprovedByName: item.voApprovedBy ? userMap.get(item.voApprovedBy) ?? null : null,
        voApprovedAt: item.voApprovedAt ? item.voApprovedAt.toISOString() : null,
        voRejectReason: item.voRejectReason ?? null,
        notes: item.notes,
        certifiedQty,
        certifiedPercent,
        certifiedAmount,
        certifiedCertCount,
        isLocked: certifiedCertCount > 0,
      };
    });

    originalTotal = roundMoney(originalTotal);
    variationsTotal = roundMoney(variationsTotal);
    pendingVoTotal = roundMoney(pendingVoTotal);
    const revisedTotal = roundMoney(originalTotal + variationsTotal);
    certifiedTotal = roundMoney(certifiedTotal);

    res.json({
      contract: {
        id: contract.id,
        contractNo: contract.contractNo,
        title: contract.title,
        subcontractorName: contract.subcontractorName,
        status: contract.status,
        defaultBillingMode: contract.defaultBillingMode || "qty",
        contractValue: n(contract.contractValue),
      },
      items,
      summary: {
        itemCount: items.length,
        originalTotal,
        variationsTotal,
        pendingVoCount,
        pendingVoTotal,
        revisedTotal,
        certifiedTotal,
        remainingTotal: roundMoney(revisedTotal - certifiedTotal),
        progressPercent: revisedTotal > 0 ? roundMoney((certifiedTotal / revisedTotal) * 100) : 0,
      },
      policy: {
        voApprovalThresholdPercent: voThresholdPercent,
        canApproveVo: voApproveAccess.allowed,
      },
      openCertificate: openCert,
    });
  }));

  app.put(`${base}/subcontractor-contracts/:id/boq`, route(async (req, res, ctx) => {
    const contract = await loadSubContract(ctx, req.params.id);
    if (contract.status !== "active") return fail(409, "A settled or terminated contract BOQ cannot be edited");
    await requireSubWorkflow(
      ctx,
      contract.projectId,
      "sub_contract_manage",
      !isProjectConsultant(ctx, contract.projectId),
      "You do not have permission to edit the contract BOQ",
    );
    const { items } = contractBoqBulkSaveSchema.parse(req.body);

    const [existingRows, prevAgg, voThresholdPercent, voApproveAccess] = await Promise.all([
      db
        .select()
        .from(subcontractorContractBoqItems)
        .where(eq(subcontractorContractBoqItems.contractId, contract.id)),
      getCertifiedBoqAggregates(contract.id),
      getProjectVoThreshold(contract.projectId),
      checkSubWorkflow(ctx, contract.projectId, "sub_vo_approve", ctx.perms.canApprove),
    ]);

    const existingById = new Map(existingRows.map((r) => [r.id, r]));
    const incomingIds = new Set(items.map((i) => i.id).filter(Boolean) as string[]);

    // Commercial integrity guard: certified BOQ items cannot be deleted or have billingMode/unitRate mutated
    for (const ex of existingRows) {
      const isCertified = (prevAgg.get(ex.id)?.certIds.size ?? 0) > 0;
      if (!isCertified) continue;
      if (!incomingIds.has(ex.id)) {
        return fail(409, `BOQ item "${ex.itemCode}" is already certified on an approved/paid certificate and cannot be deleted.`);
      }
      const next = items.find((i) => i.id === ex.id);
      if (next) {
        if (next.billingMode !== ex.billingMode) {
          return fail(409, `BOQ item "${ex.itemCode}" is already certified; its billing mode cannot be changed. Add a Variation (VO) item instead.`);
        }
        if (Math.abs(roundMoney(next.unitRate) - roundMoney(n(ex.unitRate))) > 0.005) {
          return fail(409, `BOQ item "${ex.itemCode}" is already certified; its unit rate cannot be altered. Add a Variation (VO) item instead.`);
        }
      }
    }

    // Evaluate Major VO threshold across incoming items
    let incomingOriginalTotal = 0;
    let incomingVoTotal = 0;
    for (const it of items) {
      const amt = computeBoqContractAmount(roundQty(it.contractQty), roundMoney(it.unitRate));
      if (it.isVariation) incomingVoTotal += amt;
      else incomingOriginalTotal += amt;
    }
    const voNeedsApproval = isVoApprovalRequired(incomingOriginalTotal, incomingVoTotal, voThresholdPercent);

    const now = new Date();
    let approvedRevisedTotal = 0;
    let newlyPendingVoCount = 0;

    await db.transaction(async (tx) => {
      // Delete uncertified removed items
      const toDelete = existingRows.filter((ex) => !incomingIds.has(ex.id)).map((ex) => ex.id);
      if (toDelete.length > 0) {
        await tx
          .delete(subcontractorContractBoqItems)
          .where(and(eq(subcontractorContractBoqItems.contractId, contract.id), inArray(subcontractorContractBoqItems.id, toDelete)));
      }

      for (let idx = 0; idx < items.length; idx++) {
        const it = items[idx];
        const qty = roundQty(it.contractQty);
        const rate = roundMoney(it.unitRate);
        const amt = computeBoqContractAmount(qty, rate);
        const existing = it.id ? existingById.get(it.id) : undefined;

        let voStatus: "approved" | "pending_approval" | "rejected" = "approved";
        let voApprovedBy: string | null = existing?.voApprovedBy ?? null;
        let voApprovedAt: Date | null = existing?.voApprovedAt ?? null;
        let voRejectReason: string | null = existing?.voRejectReason ?? null;

        if (it.isVariation) {
          const financialChanged =
            !existing ||
            !existing.isVariation ||
            Math.abs(qty - n(existing.contractQty)) > 0.0001 ||
            Math.abs(rate - n(existing.unitRate)) > 0.005 ||
            it.billingMode !== existing.billingMode;

          if (!financialChanged && existing?.voStatus === "approved") {
            voStatus = "approved";
          } else if (voApproveAccess.allowed || !voNeedsApproval) {
            voStatus = "approved";
            voApprovedBy = voApproveAccess.allowed ? ctx.cu.user.id : voApprovedBy;
            voApprovedAt = voApproveAccess.allowed ? now : voApprovedAt;
            voRejectReason = null;
          } else {
            voStatus = "pending_approval";
            voApprovedBy = null;
            voApprovedAt = null;
            voRejectReason = null;
            newlyPendingVoCount += 1;
          }
        } else {
          voStatus = "approved";
          voRejectReason = null;
        }

        if (!it.isVariation || voStatus === "approved") {
          approvedRevisedTotal += amt;
        }

        if (existing) {
          await tx
            .update(subcontractorContractBoqItems)
            .set({
              projectBoqItemId: it.projectBoqItemId ?? null,
              sortOrder: idx,
              section: it.section ?? null,
              itemCode: it.itemCode,
              costCode: it.costCode ?? null,
              description: it.description,
              unit: it.unit,
              billingMode: it.billingMode,
              contractQty: String(qty),
              unitRate: String(rate),
              contractAmount: String(amt),
              isVariation: it.isVariation,
              variationRef: it.isVariation ? it.variationRef ?? null : null,
              voStatus,
              voApprovedBy,
              voApprovedAt,
              voRejectReason,
              notes: it.notes ?? null,
              updatedAt: now,
            })
            .where(eq(subcontractorContractBoqItems.id, existing.id));
        } else {
          await tx.insert(subcontractorContractBoqItems).values({
            projectId: contract.projectId,
            contractId: contract.id,
            projectBoqItemId: it.projectBoqItemId ?? null,
            sortOrder: idx,
            section: it.section ?? null,
            itemCode: it.itemCode,
            costCode: it.costCode ?? null,
            description: it.description,
            unit: it.unit,
            billingMode: it.billingMode,
            contractQty: String(qty),
            unitRate: String(rate),
            contractAmount: String(amt),
            isVariation: it.isVariation,
            variationRef: it.isVariation ? it.variationRef ?? null : null,
            voStatus,
            voApprovedBy,
            voApprovedAt,
            voRejectReason,
            notes: it.notes ?? null,
            createdBy: ctx.cu.user.id,
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      // Auto-sync contractValue from approved BOQ items whenever BOQ has >= 1 item
      if (items.length > 0) {
        await tx
          .update(subcontractorContracts)
          .set({ contractValue: String(roundMoney(approvedRevisedTotal)), updatedAt: now })
          .where(eq(subcontractorContracts.id, contract.id));
      }
    });

    await log(contract.projectId, "subcontractor_contract", contract.id, "boq_saved", ctx.cu.user.id, {
      note: `${contract.contractNo}: ${items.length} items · Approved Total ${amountText(approvedRevisedTotal)}${newlyPendingVoCount > 0 ? ` · ${newlyPendingVoCount} VO pending approval` : ""}`,
    });
    if (newlyPendingVoCount > 0) {
      notifyWorkflowStage(
        ctx,
        contract.projectId,
        "sub_vo_approve",
        "approvers",
        "Major Variation Order awaiting approval",
        `${contract.contractNo} (${contract.subcontractorName}) · ${newlyPendingVoCount} VO item(s) exceed ${voThresholdPercent}% threshold`,
        "subcontractors",
        contract.id,
        "approval",
      );
    }
    broadcast(contract.projectId, ctx);
    res.json({
      ok: true,
      itemCount: items.length,
      revisedTotal: roundMoney(approvedRevisedTotal),
      pendingVoCount: newlyPendingVoCount,
      voApprovalThresholdPercent: voThresholdPercent,
    });
  }));

  // Approve or Reject pending Major Variation Orders (VO) on a contract BOQ
  const voDecisionSchema = z.object({
    itemIds: z.array(z.string().min(1)).min(1),
    action: z.enum(["approve", "reject"]),
    reason: optText(1000),
  });

  app.post(`${base}/subcontractor-contracts/:id/boq/vo-decision`, route(async (req, res, ctx) => {
    const contract = await loadSubContract(ctx, req.params.id);
    if (contract.status !== "active") return fail(409, "Cannot decide VOs on a settled or terminated contract");
    await requireSubWorkflow(
      ctx,
      contract.projectId,
      "sub_vo_approve",
      ctx.perms.canApprove,
      "Only a project manager, administrator, or delegated VO approver can approve or reject Major Variation Orders",
    );
    const { itemIds, action, reason } = voDecisionSchema.parse(req.body);
    if (action === "reject" && !reason) return fail(400, "Provide a reason when rejecting a Variation Order");

    const now = new Date();
    const targetStatus = action === "approve" ? "approved" : "rejected";
    let approvedRevisedTotal = 0;

    await db.transaction(async (tx) => {
      await tx
        .update(subcontractorContractBoqItems)
        .set({
          voStatus: targetStatus,
          voApprovedBy: ctx.cu.user.id,
          voApprovedAt: now,
          voRejectReason: action === "reject" ? reason ?? null : null,
          updatedAt: now,
        })
        .where(
          and(
            eq(subcontractorContractBoqItems.contractId, contract.id),
            eq(subcontractorContractBoqItems.isVariation, true),
            inArray(subcontractorContractBoqItems.id, itemIds),
          ),
        );

      const allItems = await tx
        .select({
          contractAmount: subcontractorContractBoqItems.contractAmount,
          isVariation: subcontractorContractBoqItems.isVariation,
          voStatus: subcontractorContractBoqItems.voStatus,
        })
        .from(subcontractorContractBoqItems)
        .where(eq(subcontractorContractBoqItems.contractId, contract.id));

      approvedRevisedTotal = roundMoney(
        allItems
          .filter((x) => !x.isVariation || (x.voStatus ?? "approved") === "approved")
          .reduce((s, x) => s + n(x.contractAmount), 0),
      );

      if (allItems.length > 0) {
        await tx
          .update(subcontractorContracts)
          .set({ contractValue: String(approvedRevisedTotal), updatedAt: now })
          .where(eq(subcontractorContracts.id, contract.id));
      }
    });

    await log(contract.projectId, "subcontractor_contract", contract.id, action === "approve" ? "vo_approved" : "vo_rejected", ctx.cu.user.id, {
      note: `${contract.contractNo}: ${itemIds.length} VO item(s) ${targetStatus}${reason ? ` — ${reason}` : ""}`,
    });
    if (contract.createdBy) {
      notify(
        ctx,
        contract.projectId,
        [contract.createdBy],
        action === "approve" ? "Variation Order approved" : "Variation Order rejected",
        `${contract.contractNo} (${contract.subcontractorName})${reason ? ` — ${reason}` : ""}`,
        "subcontractors",
        contract.id,
        action === "approve" ? "success" : "warning",
      );
    }
    broadcast(contract.projectId, ctx);
    res.json({ ok: true, status: targetStatus, revisedTotal: approvedRevisedTotal });
  }));

  // Preview ready-to-fill Certificate BOQ lines (with authoritative Previous from approved/paid certs) + Strict Sequential check
  app.get(`${base}/subcontractor-contracts/:id/boq-preview`, route(async (req, res, ctx) => {
    const contract = await loadSubContract(ctx, req.params.id);
    const excludeCertId = typeof req.query.excludeCertId === "string" && req.query.excludeCertId ? req.query.excludeCertId : undefined;
    const [openCert, built] = await Promise.all([
      findOpenContractCert(contract.id, excludeCertId),
      buildCertBoqLinesFromContract(contract.id, undefined, excludeCertId),
    ]);
    res.json({
      contractId: contract.id,
      contractNo: contract.contractNo,
      defaultBillingMode: contract.defaultBillingMode || "qty",
      hasBoq: built.hasBoq,
      lines: built.lines,
      summary: built.summary,
      openCertificate: openCert,
    });
  }));

  app.post(`${base}/subcontractor-contracts/:id/transition`, route(async (req, res, ctx) => {
    const { action, settlementDate, note } = subContractTransitionSchema.parse(req.body);
    const row = await loadSubContract(ctx, req.params.id);
    await requireSubWorkflow(
      ctx,
      row.projectId,
      "sub_settlement_chargeback",
      ctx.perms.canApprove || (action === "reopen" && ctx.perms.isAccounting),
      "Only a project manager, administrator, or delegated settlement approver can settle, terminate, or reopen a contract",
    );
    const now = new Date();
    if (action === "settle" || action === "terminate") {
      if (row.status !== "active") return fail(409, "Only an active contract can be settled or terminated");
      // Mandatory settlement / termination document check
      const [{ count: settlementDocCount }] = await db
        .select({ count: sql<number>`count(*)` })
        .from(paymentAttachments)
        .where(
          and(
            eq(paymentAttachments.entityType, "subcontractor_contract_settlement"),
            eq(paymentAttachments.entityId, row.id),
          ),
        );
      if (Number(settlementDocCount) === 0) {
        return fail(
          400,
          action === "settle"
            ? "يجب إرفاق مستند المخالصة النهائية قبل إقفال العقد"
            : "يجب إرفاق خطاب أو مستند سحب العمل قبل إنهاء العقد",
        );
      }
      const nextStatus = action === "settle" ? "settled" : "terminated";
      await db.update(subcontractorContracts).set({
        status: nextStatus,
        settlementDate: settlementDate || today(),
        settlementNote: note ?? null,
        settledBy: ctx.cu.user.id,
        settledAt: now,
        updatedAt: now,
      }).where(eq(subcontractorContracts.id, row.id));
      await log(row.projectId, "subcontractor_contract", row.id, action, ctx.cu.user.id, { from: row.status, to: nextStatus, note });
      void setContractDocumentsLockState(row.projectId, row.id, true);
      broadcast(row.projectId, ctx);
      return res.json({ ok: true, status: nextStatus });
    }
    if (action === "reopen") {
      await db.update(subcontractorContracts).set({
        status: "active",
        settlementDate: null,
        settlementNote: null,
        settledBy: null,
        settledAt: null,
        updatedAt: now,
      }).where(eq(subcontractorContracts.id, row.id));
      await log(row.projectId, "subcontractor_contract", row.id, "reopen", ctx.cu.user.id, { from: row.status, to: "active", note });
      void setContractDocumentsLockState(row.projectId, row.id, false);
      broadcast(row.projectId, ctx);
      return res.json({ ok: true, status: "active" });
    }
  }));

  app.delete(`${base}/subcontractor-contracts/:id`, route(async (req, res, ctx) => {
    const row = await loadSubContract(ctx, req.params.id);
    await requireSubWorkflow(
      ctx,
      row.projectId,
      "sub_settlement_chargeback",
      ctx.perms.isAccounting || ctx.perms.canApprove,
      "Only accounting, a project manager, or delegated settlement approver can delete a contract",
    );
    const [cert] = await db.select({ id: paymentSubcontractorCertificates.id }).from(paymentSubcontractorCertificates).where(eq(paymentSubcontractorCertificates.contractId, row.id)).limit(1);
    const [issue] = await db.select({ id: materialIssues.id }).from(materialIssues).where(eq(materialIssues.contractId, row.id)).limit(1);
    if (cert || issue) return fail(409, "This contract has certificates or material issues linked to it and cannot be deleted");
    const removedContractAtts = await db
      .delete(paymentAttachments)
      .where(
        and(
          inArray(paymentAttachments.entityType, ["subcontractor_contract", "subcontractor_contract_settlement"]),
          eq(paymentAttachments.entityId, row.id),
        ),
      )
      .returning({ id: paymentAttachments.id });
    for (const ra of removedContractAtts) {
      void removeUsageFromProjectStorage(row.projectId, { sourceTable: "payment_attachments", sourceId: ra.id });
    }
    await db.delete(subcontractorContracts).where(eq(subcontractorContracts.id, row.id));
    await log(row.projectId, "subcontractor_contract", row.id, "deleted", ctx.cu.user.id, { note: `${row.contractNo} — ${row.title}` });
    broadcast(row.projectId, ctx);
    res.status(204).send();
  }));

  // Stored figures are always recomputed from the inputs here; the client's preview is only a preview
  const subCertFigures = (d: z.infer<typeof subCertUpdateSchema>, chargebackDeductions = 0) => {
    const f = computeSubCert({ ...d, chargebackDeductions });
    return {
      grossAmount: String(d.grossAmount),
      retentionPercent: String(d.retentionPercent),
      retentionAmount: String(f.retentionAmount),
      advanceRecovery: String(d.advanceRecovery),
      otherDeductions: String(d.otherDeductions),
      chargebackDeductions: String(chargebackDeductions),
      vatPercent: String(d.vatPercent),
      vatAmount: String(f.vatAmount),
      netPayable: String(f.netPayable),
    };
  };

  // The inputs a certificate's figures are computed from
  const subCertInputOf = (c: typeof paymentSubcontractorCertificates.$inferSelect) => ({
    subcontractorId: c.subcontractorId ?? "",
    contractId: c.contractId ?? null,
    workLocationIds: c.workLocationIds ?? [],
    scope: c.scope, contractValue: n(c.contractValue), periodFrom: c.periodFrom, periodTo: c.periodTo,
    grossAmount: n(c.grossAmount), retentionPercent: n(c.retentionPercent), advanceRecovery: n(c.advanceRecovery),
    otherDeductions: n(c.otherDeductions), deductionsNote: c.deductionsNote, vatPercent: n(c.vatPercent), notes: c.notes,
  }) as z.infer<typeof subCertUpdateSchema>;

  // The person who raised it, or accounting, may change it while it is still theirs to change
  const requireSubCertOwner = (ctx: Ctx, row: { createdBy: string | null }) => {
    if (row.createdBy !== ctx.cu.user.id && !ctx.perms.isAccounting) {
      fail(403, "Only the person who created this certificate, or accounting, can do this");
    }
  };

  app.post(`${base}/subcontractor-certificates`, route(async (req, res, ctx) => {
    const data = subCertCreateSchema.parse(req.body);
    requireProject(ctx, data.projectId);
    await requireSubWorkflow(
      ctx,
      data.projectId,
      "sub_cert_prepare",
      !isProjectConsultant(ctx, data.projectId),
      "You do not have permission to prepare subcontractor certificates",
    );
    const { projectId, ...rest } = data;
    const sub = await resolveSubcontractor(projectId, rest.subcontractorId);
    let contractId: string | null = null;
    if (rest.contractId) {
      const [cnt] = await db.select().from(subcontractorContracts).where(eq(subcontractorContracts.id, rest.contractId));
      if (!cnt || cnt.projectId !== projectId || cnt.subcontractorId !== sub.id) {
        return fail(400, "Selected contract does not belong to this subcontractor");
      }
      if (cnt.status !== "active") {
        return fail(409, "Cannot raise a new certificate on a settled or terminated contract");
      }
      // Strict Sequential Guard: only one open (draft/submitted/rejected) certificate allowed per contract
      const openCert = await findOpenContractCert(cnt.id);
      if (openCert) {
        return fail(
          409,
          `An open certificate (${openCert.certNo}) already exists for this contract. Approve or cancel it before creating a new certificate.`,
          { code: "OPEN_CERTIFICATE_EXISTS", openCertificateId: openCert.id, openCertNo: openCert.certNo, openStatus: openCert.status },
        );
      }
      contractId = cnt.id;
    }

    // If linked contract has a BOQ, compute lines & Work Value (grossAmount) authoritatively on the server
    const boqResult = contractId
      ? await buildCertBoqLinesFromContract(contractId, rest.boqLines)
      : { hasBoq: false as const, lines: [] as CertificateBoqLineDto[], summary: null };

    const effectiveRest = boqResult.hasBoq && boqResult.summary
      ? { ...rest, contractValue: boqResult.summary.revisedContractTotal, grossAmount: boqResult.summary.currentTotal }
      : rest;

    const created = await insertNumbered(paymentSubcontractorCertificates, projectId, async (seq) => {
      const [row] = await db.insert(paymentSubcontractorCertificates).values({
        projectId,
        seq,
        certNo: pad("SC", seq),
        subcontractorId: sub.id,
        subcontractorName: sub.name,
        contractId,
        workLocationIds: effectiveRest.workLocationIds ?? [],
        scope: effectiveRest.scope,
        contractValue: String(effectiveRest.contractValue),
        boqMode: boqResult.hasBoq ? "boq" : "manual",
        periodFrom: effectiveRest.periodFrom,
        periodTo: effectiveRest.periodTo,
        deductionsNote: effectiveRest.deductionsNote,
        notes: effectiveRest.notes,
        ...subCertFigures(effectiveRest),
        createdBy: ctx.cu.user.id,
      }).returning();
      return row;
    });

    if (boqResult.hasBoq && boqResult.lines.length > 0) {
      await db.insert(subcontractorCertificateBoqLines).values(
        boqResult.lines.map((l, idx) => ({
          projectId,
          certificateId: created.id,
          contractBoqItemId: l.contractBoqItemId,
          sortOrder: idx,
          section: l.section ?? null,
          itemCode: l.itemCode,
          costCode: l.costCode ?? null,
          description: l.description,
          unit: l.unit,
          billingMode: l.billingMode,
          isVariation: l.isVariation,
          variationRef: l.variationRef ?? null,
          contractQty: String(l.contractQty),
          unitRate: String(l.unitRate),
          contractAmount: String(l.contractAmount),
          previousQty: String(l.previousQty),
          currentQty: String(l.currentQty),
          cumulativeQty: String(l.cumulativeQty),
          previousPercent: String(l.previousPercent),
          currentPercent: String(l.currentPercent),
          cumulativePercent: String(l.cumulativePercent),
          previousAmount: String(l.previousAmount),
          currentAmount: String(l.currentAmount),
          cumulativeAmount: String(l.cumulativeAmount),
          notes: l.notes ?? null,
        })),
      );
    }

    await log(projectId, "subcontractor_certificate", created.id, "created", ctx.cu.user.id, { to: "draft" });
    broadcast(projectId, ctx);
    res.status(201).json({ ...created, boqLines: boqResult.lines });
  }));

  app.get(`${base}/subcontractor-certificates/:id`, route(async (req, res, ctx) => {
    const row = await loadSubCert(ctx, req.params.id);
    const [withAtt] = await withAttachments("subcontractor_certificate", [row]);
    const [[user], [approver], boqLineRows, contractBoqInfo] = await Promise.all([
      row.createdBy ? db.select({ name: users.username }).from(users).where(eq(users.id, row.createdBy)) : Promise.resolve([null]),
      row.approvedBy ? db.select({ name: users.username }).from(users).where(eq(users.id, row.approvedBy)) : Promise.resolve([null]),
      db
        .select()
        .from(subcontractorCertificateBoqLines)
        .where(eq(subcontractorCertificateBoqLines.certificateId, row.id))
        .orderBy(asc(subcontractorCertificateBoqLines.sortOrder), asc(subcontractorCertificateBoqLines.createdAt))
        .catch(() => []),
      row.contractId
        ? db
            .select({ count: sql<number>`COUNT(*)::int` })
            .from(subcontractorContractBoqItems)
            .where(eq(subcontractorContractBoqItems.contractId, row.contractId))
            .catch(() => [{ count: 0 }])
        : Promise.resolve([{ count: 0 }]),
    ]);
    const project = ctx.projects.find((p) => p.id === row.projectId);
    res.json({
      ...withAtt,
      projectName: project?.name ?? "",
      createdByName: user?.name ?? null,
      approvedByName: approver?.name ?? null,
      boqLines: boqLineRows.map(serializeBoqLineRow),
      contractBoqCount: Number(contractBoqInfo[0]?.count ?? 0),
    });
  }));

  app.patch(`${base}/subcontractor-certificates/:id`, route(async (req, res, ctx) => {
    const row = await loadSubCert(ctx, req.params.id);
    await requireSubWorkflow(
      ctx,
      row.projectId,
      "sub_cert_prepare",
      row.createdBy === ctx.cu.user.id || ctx.perms.isAccounting,
      "Only the person who created this certificate, accounting, or a delegated IPC preparer can edit it",
    );
    if (!["draft", "rejected"].includes(row.status)) return fail(409, "Only a draft or rejected certificate can be edited");
    if (row.contractId) {
      const [existingCnt] = await db.select({ status: subcontractorContracts.status }).from(subcontractorContracts).where(eq(subcontractorContracts.id, row.contractId));
      if (existingCnt && existingCnt.status !== "active") {
        return fail(409, "Cannot edit a certificate on a settled or terminated contract");
      }
    }
    const d = subCertUpdateSchema.parse(req.body);
    const sub = await resolveSubcontractor(row.projectId, d.subcontractorId);
    if (sub.id !== row.subcontractorId && n(row.chargebackDeductions) > 0) return fail(409, "Remove the invoice charge-backs deducted on this certificate before changing the subcontractor");
    let contractId: string | null = null;
    if (d.contractId) {
      const [cnt] = await db.select().from(subcontractorContracts).where(eq(subcontractorContracts.id, d.contractId));
      if (!cnt || cnt.projectId !== row.projectId || cnt.subcontractorId !== sub.id) {
        return fail(400, "Selected contract does not belong to this subcontractor");
      }
      if (cnt.status !== "active") {
        return fail(409, "Cannot edit or link a certificate on a settled or terminated contract");
      }
      // Strict Sequential Guard when switching or saving against a contract
      const openCert = await findOpenContractCert(cnt.id, row.id);
      if (openCert) {
        return fail(
          409,
          `An open certificate (${openCert.certNo}) already exists for this contract. Approve or cancel it before editing another certificate on this contract.`,
          { code: "OPEN_CERTIFICATE_EXISTS", openCertificateId: openCert.id, openCertNo: openCert.certNo, openStatus: openCert.status },
        );
      }
      contractId = cnt.id;
    }

    // If caller omitted boqLines on a legacy PATCH, reuse existing saved line inputs so nothing is zeroed out
    let effectiveLineInputs = d.boqLines;
    if (contractId && effectiveLineInputs === undefined) {
      const savedLines = await db
        .select()
        .from(subcontractorCertificateBoqLines)
        .where(eq(subcontractorCertificateBoqLines.certificateId, row.id));
      if (savedLines.length > 0) {
        effectiveLineInputs = savedLines
          .filter((sl) => Boolean(sl.contractBoqItemId))
          .map((sl) => ({
            contractBoqItemId: sl.contractBoqItemId as string,
            source: "current" as const,
            currentQty: n(sl.currentQty),
            currentPercent: n(sl.currentPercent),
            notes: sl.notes,
          }));
      }
    }

    const boqResult = contractId
      ? await buildCertBoqLinesFromContract(contractId, effectiveLineInputs, row.id)
      : { hasBoq: false as const, lines: [] as CertificateBoqLineDto[], summary: null };

    const effectiveD = boqResult.hasBoq && boqResult.summary
      ? { ...d, contractValue: boqResult.summary.revisedContractTotal, grossAmount: boqResult.summary.currentTotal }
      : d;

    const now = new Date();
    await db.transaction(async (tx) => {
      await tx.update(paymentSubcontractorCertificates).set({
        subcontractorId: sub.id,
        subcontractorName: sub.name,
        contractId,
        workLocationIds: effectiveD.workLocationIds ?? [],
        scope: effectiveD.scope,
        contractValue: String(effectiveD.contractValue),
        boqMode: boqResult.hasBoq ? "boq" : "manual",
        periodFrom: effectiveD.periodFrom,
        periodTo: effectiveD.periodTo,
        deductionsNote: effectiveD.deductionsNote,
        notes: effectiveD.notes,
        ...subCertFigures(effectiveD, n(row.chargebackDeductions)),
        updatedAt: now,
      }).where(eq(paymentSubcontractorCertificates.id, row.id));

      await tx.delete(subcontractorCertificateBoqLines).where(eq(subcontractorCertificateBoqLines.certificateId, row.id));
      if (boqResult.hasBoq && boqResult.lines.length > 0) {
        await tx.insert(subcontractorCertificateBoqLines).values(
          boqResult.lines.map((l, idx) => ({
            projectId: row.projectId,
            certificateId: row.id,
            contractBoqItemId: l.contractBoqItemId,
            sortOrder: idx,
            section: l.section ?? null,
            itemCode: l.itemCode,
            costCode: l.costCode ?? null,
            description: l.description,
            unit: l.unit,
            billingMode: l.billingMode,
            isVariation: l.isVariation,
            variationRef: l.variationRef ?? null,
            contractQty: String(l.contractQty),
            unitRate: String(l.unitRate),
            contractAmount: String(l.contractAmount),
            previousQty: String(l.previousQty),
            currentQty: String(l.currentQty),
            cumulativeQty: String(l.cumulativeQty),
            previousPercent: String(l.previousPercent),
            currentPercent: String(l.currentPercent),
            cumulativePercent: String(l.cumulativePercent),
            previousAmount: String(l.previousAmount),
            currentAmount: String(l.currentAmount),
            cumulativeAmount: String(l.cumulativeAmount),
            notes: l.notes ?? null,
            createdAt: now,
            updatedAt: now,
          })),
        );
      }
    });

    await log(row.projectId, "subcontractor_certificate", row.id, "edited", ctx.cu.user.id);
    broadcast(row.projectId, ctx);
    res.json({ ok: true, boqMode: boqResult.hasBoq ? "boq" : "manual", grossAmount: effectiveD.grossAmount });
  }));

  app.post(`${base}/subcontractor-certificates/:id/transition`, route(async (req, res, ctx) => {
    const { action, note } = subCertTransitionSchema.parse(req.body);
    const cert = await loadSubCert(ctx, req.params.id);
    const from = cert.status;
    const now = new Date();
    let patch: Partial<typeof paymentSubcontractorCertificates.$inferInsert>;

    switch (action) {
      case "submit":
        await requireSubWorkflow(
          ctx,
          cert.projectId,
          "sub_cert_prepare",
          cert.createdBy === ctx.cu.user.id || ctx.perms.isAccounting,
          "Only the certificate preparer or accounting can submit this certificate",
        );
        if (!["draft", "rejected"].includes(from)) return fail(409, "Only a draft or rejected certificate can be submitted");
        if (cert.contractId) {
          const [cnt] = await db.select({ status: subcontractorContracts.status }).from(subcontractorContracts).where(eq(subcontractorContracts.id, cert.contractId));
          if (cnt && cnt.status !== "active") {
            return fail(409, "Cannot submit a certificate on a settled or terminated contract");
          }
        }
        if (!(n(cert.grossAmount) > 0)) return fail(400, "Enter the value of work for this period");
        if (!(n(cert.netPayable) > 0)) return fail(400, "The deductions exceed the amount of the certificate");
        patch = { status: "submitted", submittedAt: now, rejectReason: null };
        break;
      case "approve":
        await requireSubWorkflow(
          ctx,
          cert.projectId,
          "sub_cert_approve",
          ctx.perms.canApprove,
          "Only a project manager, administrator, or delegated IPC approver can approve certificates",
        );
        if (from !== "submitted") return fail(409, "This certificate is not waiting for approval");
        // Whoever prepared it does not approve it (a super admin is the escape hatch)
        if (cert.createdBy === ctx.cu.user.id && ctx.cu.user.role !== "super_admin") {
          return fail(403, "You cannot approve a certificate you created");
        }
        patch = { status: "approved", approvedBy: ctx.cu.user.id, approvedAt: now };
        break;
      case "reject":
        await requireSubWorkflow(
          ctx,
          cert.projectId,
          "sub_cert_approve",
          ctx.perms.canApprove,
          "Only a project manager, administrator, or delegated IPC approver can reject certificates",
        );
        if (from !== "submitted") return fail(409, "This certificate is not waiting for approval");
        if (!note) return fail(400, "Give a reason for the rejection");
        patch = { status: "rejected", rejectReason: note };
        break;
      case "cancel":
        await requireSubWorkflow(
          ctx,
          cert.projectId,
          "sub_cert_prepare",
          cert.createdBy === ctx.cu.user.id || ctx.perms.isAccounting,
          "Only the certificate preparer or accounting can cancel this certificate",
        );
        if (!["draft", "submitted", "rejected", "approved"].includes(from)) return fail(409, "This certificate can no longer be cancelled");
        if (await hasLiveOrder("subcontractorCertificateId", cert.id)) return fail(409, "A payment order exists for this certificate; cancel it first");
        // What was taken off it goes back: the figures return to what they were before any deduction was applied,
        // reserved deductions reopen, and invoice charges wait for the next certificate
        patch = { status: "cancelled", ...subCertFigures(subCertInputOf(cert), 0) };
        // (including deductions an approval already recovered through it: cancelling the certificate reopens them)
        await db.update(paymentFines).set({ status: "open", deductedCertificateId: null, recoveredAt: null, recoveredBy: null, recoveredNote: null, updatedAt: now }).where(and(eq(paymentFines.deductedCertificateId, cert.id), inArray(paymentFines.status, ["open", "recovered"])));
        if (n(cert.chargebackDeductions) > 0) await log(cert.projectId, "subcontractor_certificate", cert.id, "chargebacks_changed", ctx.cu.user.id, { note: `Cancelled deductions applied to it (${amountText(cert.chargebackDeductions)})` });
        // The invoice charges deducted on it go back to waiting for the next certificate
        await db.update(paymentChargebacks).set({ status: "approved", certificateId: null, updatedAt: now })
          .where(and(eq(paymentChargebacks.certificateId, cert.id), eq(paymentChargebacks.status, "applied")));
        break;
    }
    await db.update(paymentSubcontractorCertificates).set({ ...patch, updatedAt: now }).where(eq(paymentSubcontractorCertificates.id, cert.id));
    await log(cert.projectId, "subcontractor_certificate", cert.id, action, ctx.cu.user.id, { from, to: patch.status as string, note });
    if (action === "approve") {
      // Approval is what takes the reserved deductions off the subcontractor's account
      const taken = await db.update(paymentFines).set({ status: "recovered", recoveredAt: now, recoveredBy: ctx.cu.user.id, recoveredNote: `Recovered from cert ${cert.certNo}`, updatedAt: now })
        .where(and(eq(paymentFines.deductedCertificateId, cert.id), eq(paymentFines.status, "open"))).returning({ id: paymentFines.id });
      for (const f of taken) await log(cert.projectId, "fine", f.id, "recover", ctx.cu.user.id, { from: "open", to: "recovered", note: cert.certNo });
    }
    if (action === "submit") {
      notifyWorkflowStage(
        ctx,
        cert.projectId,
        "sub_cert_approve",
        "approvers",
        translate("notifications", "payments.sub_cert_awaiting_approval"),
        `${cert.subcontractorName} · ${amountText(cert.netPayable)} · ${cert.certNo}`,
        "subcontractors",
        cert.id,
        "approval",
      );
    }
    if (action === "approve") {
      notify(ctx, cert.projectId, [cert.createdBy], translate("notifications", "payments.cert_approved"), `${cert.subcontractorName} · ${cert.certNo}${note ? ` — ${note}` : ""}`, "subcontractors", cert.id, "success");
      notifyWorkflowStage(
        ctx,
        cert.projectId,
        "sub_cert_payment",
        "accounting",
        translate("notifications", "payments.cert_approved"),
        `${cert.subcontractorName} · ${amountText(cert.netPayable)} · ${cert.certNo}`,
        "subcontractors",
        cert.id,
        "info",
      );
    }
    if (action === "reject") {
      notify(ctx, cert.projectId, [cert.createdBy], translate("notifications", "payments.cert_rejected"), `${cert.subcontractorName} · ${cert.certNo}${note ? ` — ${note}` : ""}`, "subcontractors", cert.id, "warning");
    }
    broadcast(cert.projectId, ctx);
    res.json({ ok: true, status: patch.status });
  }));

  // ---- Invoice charge-backs (تحميل فاتورة على مقاول باطن) ----
  // Part or all of an invoice charged to a subcontractor. The invoice and its bill request keep their own
  // workflow; the charge is a separate record that becomes a deduction on a subcontractor certificate.
  const loadChargeback = async (ctx: Ctx, id: string) => {
    const [row] = await db.select().from(paymentChargebacks).where(eq(paymentChargebacks.id, id));
    if (!row || !ctx.projectIds.has(row.projectId)) return fail(404, "Charge-back not found");
    return row;
  };
  const chargedOnInvoice = async (invoiceId: string, exceptId?: string) => {
    const rows = await db.select({ id: paymentChargebacks.id, amount: paymentChargebacks.amount })
      .from(paymentChargebacks)
      .where(and(eq(paymentChargebacks.invoiceId, invoiceId), sql`${paymentChargebacks.status} <> 'cancelled'`));
    return rows.filter((r) => r.id !== exceptId).reduce((s, r) => s + n(r.amount), 0);
  };

  app.post(`${base}/chargebacks`, route(async (req, res, ctx) => {
    const data = chargebackCreateSchema.parse(req.body);
    const [invoice] = await db.select().from(paymentInvoices).where(eq(paymentInvoices.id, data.invoiceId));
    if (!invoice || !ctx.projectIds.has(invoice.projectId)) return fail(404, "Invoice not found");
    const bill = await loadBill(ctx, invoice.billRequestId);
    if (bill.status === "cancelled") return fail(409, "This bill request was cancelled");
    const sub = await resolveSubcontractor(bill.projectId, data.subcontractorId);
    const remaining = n(invoice.amount) - (await chargedOnInvoice(invoice.id));
    if (data.amount > remaining + 0.005) return fail(400, `Only ${remaining.toFixed(2)} of this invoice is left to charge`);
    // A designated chargeback approver's own proposal needs no second pair of eyes
    const cbApproveAccess = await checkSubWorkflow(ctx, bill.projectId, "sub_settlement_chargeback", ctx.perms.canApprove);
    const approvedNow = cbApproveAccess.allowed;
    const now = new Date();
    const created = await insertNumbered(paymentChargebacks, bill.projectId, async (seq) => {
      const [row] = await db.insert(paymentChargebacks).values({
        projectId: bill.projectId,
        seq,
        chargeNo: pad("CB", seq),
        invoiceId: invoice.id,
        billRequestId: bill.id,
        subcontractorId: sub.id,
        subcontractorName: sub.name,
        amount: String(data.amount),
        isFull: Math.abs(data.amount - n(invoice.amount)) < 0.005,
        reason: data.reason,
        status: approvedNow ? "approved" : "proposed",
        approvedBy: approvedNow ? ctx.cu.user.id : null,
        approvedAt: approvedNow ? now : null,
        createdBy: ctx.cu.user.id,
      }).returning();
      return row;
    });
    await log(bill.projectId, "chargeback", created.id, "created", ctx.cu.user.id, { to: created.status, note: `${invoice.invoiceNo} → ${sub.name}` });
    // The invoice's own history shows that part of it was charged, without changing its status
    await log(bill.projectId, "bill_request", bill.id, "chargeback_created", ctx.cu.user.id, { note: `${created.chargeNo}: ${invoice.invoiceNo} — ${data.amount} → ${sub.name}` });
    if (created.status === "proposed") {
      notifyWorkflowStage(
        ctx,
        bill.projectId,
        "sub_settlement_chargeback",
        "approvers",
        "Subcontractor chargeback awaiting approval",
        `${sub.name} · ${amountText(created.amount)} · ${created.chargeNo}`,
        "subcontractors",
        created.id,
        "approval",
      );
    }
    broadcast(bill.projectId, ctx);
    res.status(201).json(created);
  }));

  app.post(`${base}/chargebacks/:id/transition`, route(async (req, res, ctx) => {
    const { action, note } = chargebackTransitionSchema.parse(req.body);
    const cb = await loadChargeback(ctx, req.params.id);
    const from = cb.status;
    const now = new Date();
    let patch: Partial<typeof paymentChargebacks.$inferInsert>;

    switch (action) {
      case "approve":
        await requireSubWorkflow(
          ctx,
          cb.projectId,
          "sub_settlement_chargeback",
          ctx.perms.canApprove,
          "Only a project manager, administrator, or delegated chargeback approver can approve charge-backs",
        );
        if (from !== "proposed") return fail(409, "This charge-back is not waiting for approval");
        if (cb.createdBy === ctx.cu.user.id && ctx.cu.user.role !== "super_admin") return fail(403, "You cannot approve a charge-back you proposed");
        patch = { status: "approved", approvedBy: ctx.cu.user.id, approvedAt: now, rejectReason: null };
        break;
      case "reject":
        await requireSubWorkflow(
          ctx,
          cb.projectId,
          "sub_settlement_chargeback",
          ctx.perms.canApprove,
          "Only a project manager, administrator, or delegated chargeback approver can reject charge-backs",
        );
        if (from !== "proposed") return fail(409, "This charge-back is not waiting for approval");
        if (!note) return fail(400, "Give a reason for the rejection");
        patch = { status: "cancelled", rejectReason: note };
        break;
      case "withdraw":
        if (!["proposed", "approved"].includes(from)) return fail(409, "This charge-back can no longer be withdrawn");
        await requireSubWorkflow(
          ctx,
          cb.projectId,
          "sub_settlement_chargeback",
          cb.createdBy === ctx.cu.user.id || ctx.perms.isAccounting || ctx.perms.canApprove,
          "Only the person who proposed it, accounting or a project manager can withdraw it",
        );
        patch = { status: "cancelled", rejectReason: note ?? null };
        break;
      case "convert": {
        // No certificate to deduct it on: it becomes an ordinary deduction against the subcontractor
        await requireSubWorkflow(
          ctx,
          cb.projectId,
          "sub_settlement_chargeback",
          ctx.perms.isAccounting || ctx.perms.canApprove,
          "Only accounting, a project manager, or a delegated approver can convert a charge-back",
        );
        if (from !== "approved") return fail(409, "Only an approved charge-back can be converted to a deduction");
        const [invoice] = await db.select().from(paymentInvoices).where(eq(paymentInvoices.id, cb.invoiceId));
        const [fine] = await db.insert(paymentFines).values({
          projectId: cb.projectId,
          title: translate("notifications", "payments.cb_fine_title", { invoiceNo: invoice?.invoiceNo ?? "", subcontractorName: cb.subcontractorName }),
          reason: cb.reason,
          liableParty: "subcontractor",
          subcontractorId: cb.subcontractorId,
          amount: String(n(cb.amount)),
          referenceNo: cb.chargeNo,
          sourceType: "invoice",
          sourceId: cb.invoiceId,
          status: "open",
          createdBy: ctx.cu.user.id,
        }).returning();
        patch = { status: "converted", fineId: fine.id };
        await log(cb.projectId, "fine", fine.id, "created", ctx.cu.user.id, { to: "open", note: `From ${cb.chargeNo}` });
        break;
      }
    }
    await db.update(paymentChargebacks).set({ ...patch, updatedAt: now }).where(eq(paymentChargebacks.id, cb.id));
    await log(cb.projectId, "chargeback", cb.id, action, ctx.cu.user.id, { from, to: patch.status as string, note });
    if (action === "approve" || action === "reject") notify(ctx, cb.projectId, [cb.createdBy], action === "approve" ? translate("notifications", "payments.cb_approved") : translate("notifications", "payments.cb_rejected"), `${cb.chargeNo} · ${cb.subcontractorName}${note ? ` — ${note}` : ""}`, "subcontractors", cb.id, action === "approve" ? "success" : "warning");
    broadcast(cb.projectId, ctx);
    res.json({ ok: true, status: patch.status });
  }));

  // Choose which approved charge-backs and open deductions a draft certificate takes off; the net is recomputed from the
  // result. A deduction picked here is only reserved: it becomes "recovered" when the certificate is approved.
  app.post(`${base}/subcontractor-certificates/:id/chargebacks`, route(async (req, res, ctx) => {
    const { ids, fineIds } = chargebackApplySchema.parse(req.body);
    const cert = await loadSubCert(ctx, req.params.id);
    requireSubCertOwner(ctx, cert);
    if (!["draft", "rejected"].includes(cert.status)) return fail(409, "Charge-backs can only be changed on a draft or rejected certificate");
    const candidates = await db.select().from(paymentChargebacks).where(and(
      eq(paymentChargebacks.projectId, cert.projectId),
      inArray(paymentChargebacks.status, ["approved", "applied"]),
    ));
    const picked = new Set(ids);
    for (const id of ids) {
      const c = candidates.find((x) => x.id === id);
      if (!c) return fail(400, "A selected charge-back is not available");
      if (c.status === "applied" && c.certificateId !== cert.id) return fail(409, `${c.chargeNo} is already deducted on another certificate`);
      if (c.subcontractorId !== cert.subcontractorId) return fail(400, `${c.chargeNo} is charged to a different subcontractor`);
    }

    // Open deductions on this subcontractor: only touched when the caller sends fineIds
    const reservedHere = await db.select().from(paymentFines).where(and(eq(paymentFines.deductedCertificateId, cert.id), eq(paymentFines.status, "open")));
    let fineTake: (typeof reservedHere) = [];
    let fineRelease: (typeof reservedHere) = [];
    let fineKept = reservedHere;
    if (fineIds !== undefined) {
      const wanted = new Set(fineIds);
      fineTake = [];
      for (const id of fineIds) {
        const [f] = await db.select().from(paymentFines).where(eq(paymentFines.id, id));
        if (!f || f.projectId !== cert.projectId) return fail(400, "A selected deduction is not available");
        if (f.status !== "open") return fail(409, "Only an open deduction can be taken off a certificate");
        if (!cert.subcontractorId || f.subcontractorId !== cert.subcontractorId) return fail(400, "A selected deduction is charged to a different subcontractor");
        if (f.deductedCertificateId && f.deductedCertificateId !== cert.id) return fail(409, `The deduction ${f.referenceNo ?? f.title} is already reserved on another certificate`);
        if (await hasLiveOrder("fineId", f.id)) return fail(409, `A payment order exists for the deduction ${f.referenceNo ?? f.title}`);
        if (f.deductedCertificateId !== cert.id) fineTake.push(f);
      }
      fineRelease = reservedHere.filter((f) => !wanted.has(f.id));
      fineKept = reservedHere.filter((f) => wanted.has(f.id));
    }

    const now = new Date();
    const release = candidates.filter((c) => c.certificateId === cert.id && c.status === "applied" && !picked.has(c.id));
    const take = candidates.filter((c) => picked.has(c.id) && !(c.status === "applied" && c.certificateId === cert.id));
    if (release.length) await db.update(paymentChargebacks).set({ status: "approved", certificateId: null, updatedAt: now }).where(inArray(paymentChargebacks.id, release.map((c) => c.id)));
    if (take.length) await db.update(paymentChargebacks).set({ status: "applied", certificateId: cert.id, updatedAt: now }).where(inArray(paymentChargebacks.id, take.map((c) => c.id)));
    if (fineRelease.length) await db.update(paymentFines).set({ deductedCertificateId: null, updatedAt: now }).where(inArray(paymentFines.id, fineRelease.map((f) => f.id)));
    if (fineTake.length) await db.update(paymentFines).set({ deductedCertificateId: cert.id, updatedAt: now }).where(inArray(paymentFines.id, fineTake.map((f) => f.id)));

    const fineAmount = (f: { amount: unknown; paidAmount: unknown }) => Math.max(0, n(f.amount) - n(f.paidAmount));
    const chargebackTotal = candidates.filter((c) => picked.has(c.id)).reduce((s, c) => s + n(c.amount), 0);
    const fineTotal = [...fineKept, ...fineTake].reduce((s, f) => s + fineAmount(f), 0);
    const total = chargebackTotal + fineTotal;
    const figures = subCertFigures(subCertInputOf(cert), total);
    await db.update(paymentSubcontractorCertificates).set({ ...figures, updatedAt: now }).where(eq(paymentSubcontractorCertificates.id, cert.id));
    for (const c of take) await log(cert.projectId, "chargeback", c.id, "applied", ctx.cu.user.id, { from: c.status, to: "applied", note: cert.certNo });
    for (const c of release) await log(cert.projectId, "chargeback", c.id, "released", ctx.cu.user.id, { from: "applied", to: "approved", note: cert.certNo });
    for (const f of fineTake) await log(cert.projectId, "fine", f.id, "reserved", ctx.cu.user.id, { note: cert.certNo });
    for (const f of fineRelease) await log(cert.projectId, "fine", f.id, "released", ctx.cu.user.id, { note: cert.certNo });
    if (take.length || release.length || fineTake.length || fineRelease.length) await log(cert.projectId, "subcontractor_certificate", cert.id, "chargebacks_changed", ctx.cu.user.id, { note: String(total) });
    broadcast(cert.projectId, ctx);
    res.json({ ok: true, chargebackDeductions: total, netPayable: Number(figures.netPayable) });
  }));

  // ---- Fines ----
  const loadFine = async (ctx: Ctx, id: string) => {
    const [row] = await db.select().from(paymentFines).where(eq(paymentFines.id, id));
    if (!row || !ctx.projectIds.has(row.projectId)) return fail(404, "Fine not found");
    return row;
  };

  app.post(`${base}/fines`, route(async (req, res, ctx) => {
    const data = fineCreateSchema.parse(req.body);
    requireProject(ctx, data.projectId);
    if (data.liableParty === "subcontractor") {
      if (!data.subcontractorId) return fail(400, "Choose the subcontractor the deduction is charged to");
      await resolveSubcontractor(data.projectId, data.subcontractorId);
    } else data.subcontractorId = null;
    const [row] = await db.insert(paymentFines).values({
      ...data,
      amount: String(data.amount),
      createdBy: ctx.cu.user.id,
    }).returning();
    await log(data.projectId, "fine", row.id, "created", ctx.cu.user.id, { to: row.status });
    broadcast(data.projectId, ctx);
    res.status(201).json(row);
  }));

  app.patch(`${base}/fines/:id`, route(async (req, res, ctx) => {
    const row = await loadFine(ctx, req.params.id);
    const data = fineUpdateSchema.parse(req.body);
    if (["payment_requested", "paid", "waiver_requested", "waived", "recovered"].includes(row.status)) {
      return fail(409, "This fine is in payment, waiver or recovery handling and can no longer be edited");
    }
    if (row.deductedCertificateId) return fail(409, "This deduction is reserved on a subcontractor certificate; release it there first");
    if (data.amount !== undefined && data.amount < n(row.paidAmount)) return fail(400, "Amount cannot be below what has already been paid");
    const party = data.liableParty ?? row.liableParty;
    let subId = data.subcontractorId !== undefined ? data.subcontractorId : row.subcontractorId;
    if (party === "subcontractor") {
      if (!subId) return fail(400, "Choose the subcontractor the deduction is charged to");
      await resolveSubcontractor(row.projectId, subId);
    } else subId = null;
    const { amount, ...rest } = data;
    await db.update(paymentFines).set({
      ...rest,
      subcontractorId: subId,
      ...(amount !== undefined ? { amount: String(amount) } : {}),
      updatedAt: new Date(),
    }).where(eq(paymentFines.id, row.id));
    const statusChanged = data.status && data.status !== row.status;
    await log(row.projectId, "fine", row.id, statusChanged ? "status_changed" : "edited", ctx.cu.user.id, statusChanged ? { from: row.status, to: data.status } : {});
    broadcast(row.projectId, ctx);
    res.json({ ok: true });
  }));

  // A deduction charged to a subcontractor is recovered when it is taken off one of their certificates (done by the
  // certificate's approval) or settled some other way, which accounting or a project manager records here.
  app.post(`${base}/fines/:id/recover`, route(async (req, res, ctx) => {
    if (!ctx.perms.isAccounting && !ctx.perms.canApprove) return fail(403, "Only accounting or a project manager can record a recovery");
    const { note } = z.object({ note: z.string().trim().min(1, "Say how the deduction was recovered").max(1000) }).parse(req.body);
    const fine = await loadFine(ctx, req.params.id);
    if (!["open", "under_appeal"].includes(fine.status)) return fail(409, "Only an open deduction can be recovered");
    if (!fine.subcontractorId) return fail(409, "Only a deduction charged to a subcontractor can be recovered");
    if (fine.deductedCertificateId) return fail(409, "This deduction is reserved on a subcontractor certificate; it is recovered when that certificate is approved");
    if (await hasLiveOrder("fineId", fine.id)) return fail(409, "A payment order exists for this deduction");
    const now = new Date();
    await db.update(paymentFines).set({ status: "recovered", recoveredAt: now, recoveredBy: ctx.cu.user.id, recoveredNote: note, updatedAt: now }).where(eq(paymentFines.id, fine.id));
    await log(fine.projectId, "fine", fine.id, "recover", ctx.cu.user.id, { from: fine.status, to: "recovered", note });
    broadcast(fine.projectId, ctx);
    res.json({ ok: true, status: "recovered" });
  }));

  // A fine is never waived directly: someone on the project asks, a project manager decides.
  app.post(`${base}/fines/:id/waiver`, route(async (req, res, ctx) => {
    const { action, note } = waiverSchema.parse(req.body);
    const fine = await loadFine(ctx, req.params.id);
    const from = fine.status;
    const now = new Date();
    let patch: Partial<typeof paymentFines.$inferInsert>;

    switch (action) {
      case "request":
        if (!["open", "under_appeal"].includes(from)) return fail(409, "A waiver can only be requested for an open fine");
        if (!note) return fail(400, "Explain why the fine should be waived");
        if (await hasLiveOrder("fineId", fine.id)) return fail(409, "A payment order exists for this fine");
        if (fine.deductedCertificateId) return fail(409, "This deduction is reserved on a subcontractor certificate");
        patch = { status: "waiver_requested", waiverReason: note, waiverRequestedBy: ctx.cu.user.id, waiverDecidedBy: null };
        break;
      case "withdraw":
        if (from !== "waiver_requested") return fail(409, "There is no waiver request to withdraw");
        if (fine.waiverRequestedBy !== ctx.cu.user.id && !ctx.perms.canApprove) return fail(403, "Only the requester can withdraw this request");
        patch = { status: "open" };
        break;
      case "approve":
      case "reject":
        if (!ctx.perms.canApprove) return fail(403, "Only a project manager can decide on a waiver");
        if (from !== "waiver_requested") return fail(409, "There is no waiver request to decide on");
        // The person asking does not also approve (a super admin is the escape hatch)
        if (action === "approve" && fine.waiverRequestedBy === ctx.cu.user.id && ctx.cu.user.role !== "super_admin") {
          return fail(403, "You cannot approve a waiver you requested");
        }
        if (action === "reject" && !note) return fail(400, "Give a reason for rejecting the waiver");
        patch = { status: action === "approve" ? "waived" : "open", waiverDecidedBy: ctx.cu.user.id };
        break;
    }
    await db.update(paymentFines).set({ ...patch, updatedAt: now }).where(eq(paymentFines.id, fine.id));
    await log(fine.projectId, "fine", fine.id, `waiver_${action}`, ctx.cu.user.id, { from, to: patch.status as string, note });
    if (action === "request") notify(ctx, fine.projectId, "approvers", translate("notifications", "payments.fine_waiver_requested"), `${fine.title} · ${amountText(fine.amount)}`, "fines", fine.id, "approval");
    if (action === "approve" || action === "reject") notify(ctx, fine.projectId, [fine.waiverRequestedBy], action === "approve" ? translate("notifications", "payments.fine_waiver_approved") : translate("notifications", "payments.fine_waiver_rejected"), `${fine.title}${note ? ` — ${note}` : ""}`, "fines", fine.id, action === "approve" ? "success" : "warning");
    broadcast(fine.projectId, ctx);
    res.json({ ok: true, status: patch.status });
  }));

  app.delete(`${base}/fines/:id`, route(async (req, res, ctx) => {
    requireAccounting(ctx);
    const row = await loadFine(ctx, req.params.id);
    if (await hasLiveOrder("fineId", row.id)) return fail(409, "A payment order exists for this fine");
    if (row.deductedCertificateId || row.status === "recovered") return fail(409, "This deduction is tied to a subcontractor certificate and cannot be deleted");
    await db.delete(paymentFines).where(eq(paymentFines.id, row.id));
    await db.delete(paymentAttachments).where(and(eq(paymentAttachments.entityType, "fine"), eq(paymentAttachments.entityId, row.id)));
    broadcast(row.projectId, ctx);
    res.status(204).send();
  }));

  // ---- Attachments ----
  const entityProject = async (ctx: Ctx, type: AttachmentEntityType, id: string): Promise<{ projectId: string; status: string }> => {
    switch (type) {
      case "bill_request": return loadBill(ctx, id);
      case "payment_order": return loadOrder(ctx, id);
      case "fine": return loadFine(ctx, id);
      case "subcontractor_certificate": return loadSubCert(ctx, id);
      case "subcontractor_contract":
      case "subcontractor_contract_settlement":
        return loadSubContract(ctx, id);
      case "chargeback": return loadChargeback(ctx, id);
    }
  };

  app.post(`${base}/attachments`, route(async (req, res, ctx) => {
    const data = attachmentSchema.parse(req.body);
    const type = data.entityType as AttachmentEntityType;
    const entity = await entityProject(ctx, type, data.entityId);
    // Files must be ones this project uploaded through the payments folder, not an arbitrary URL
    if (!data.objectPath.startsWith(`/projects/${entity.projectId}/payments/`) || data.objectPath.includes("..")) {
      return fail(400, "Invalid file location");
    }
    if ((type === "bill_request" && ["received", "cancelled"].includes(entity.status)) || (type === "subcontractor_certificate" && ["paid", "cancelled"].includes(entity.status))) {
      return fail(409, "Bills can no longer be added to this request");
    }
    if (type === "subcontractor_contract") {
      if (entity.status !== "active") {
        return fail(409, "لا يمكن إضافة مرفقات عقد لعقد تمت مخالصته أو إنهاؤه");
      }
      await requireSubWorkflow(
        ctx,
        entity.projectId,
        "sub_contract_manage",
        !isProjectConsultant(ctx, entity.projectId),
        "You do not have permission to attach files to this contract",
      );
    }
    if (type === "subcontractor_contract_settlement") {
      await requireSubWorkflow(
        ctx,
        entity.projectId,
        "sub_settlement_chargeback",
        ctx.perms.canApprove || ctx.perms.isAccounting,
        "Only a project manager, administrator, or delegated settlement approver can attach settlement documents",
      );
    }
    if (type === "bill_request") {
      if (entity.status === "submitted") {
        await requirePayWorkflow(
          ctx,
          entity.projectId,
          "pay_bill_receive",
          ctx.perms.isAccounting,
          "This request has been submitted; only accounting can attach files now",
        );
      } else {
        await requirePayWorkflow(
          ctx,
          entity.projectId,
          "pay_bill_submit",
          true,
          "You do not have permission to attach files to this bill request",
        );
      }
    }
    const [row] = await db.insert(paymentAttachments).values({
      projectId: entity.projectId,
      entityType: type,
      entityId: data.entityId,
      fileName: data.fileName,
      objectPath: data.objectPath,
      contentType: data.contentType ?? null,
      size: data.size ?? null,
      uploadedBy: ctx.cu.user.id,
    }).returning();
    const logEntityType: PaymentEntityType = type === "subcontractor_contract_settlement" ? "subcontractor_contract" : type;
    const logNote = type === "subcontractor_contract_settlement" ? `[مخالصة/إقفال] ${data.fileName}` : data.fileName;
    await log(entity.projectId, logEntityType, data.entityId, "file_added", ctx.cu.user.id, { note: logNote });

    // Auto-archive into unified Project Storage with bilingual folders + origin/usages metadata
    void (async () => {
      try {
        let docType: DocumentTypeKey = "general";
        let entityRef: string | null = null;
        let partyType: DocumentUsageRef["partyType"] = null;
        let partyId: string | null = null;
        let partyName: string | null = null;
        let linkUrl: string | null = `/payments?project=${entity.projectId}`;
        let locked = false;

        if (type === "subcontractor_contract" || type === "subcontractor_contract_settlement") {
          const [cnt] = await db.select().from(subcontractorContracts).where(eq(subcontractorContracts.id, data.entityId));
          docType = type === "subcontractor_contract_settlement" ? "subcontractor_settlement" : "subcontractor_contract";
          entityRef = cnt?.contractNo ?? null;
          partyType = "subcontractor";
          partyId = cnt?.subcontractorId ?? null;
          partyName = cnt?.subcontractorName ?? null;
          linkUrl = `/projects/${entity.projectId}/subcontractors`;
          locked = Boolean(cnt && cnt.status !== "active");
        } else if (type === "subcontractor_certificate") {
          const [cert] = await db.select().from(paymentSubcontractorCertificates).where(eq(paymentSubcontractorCertificates.id, data.entityId));
          docType = "subcontractor_ipc";
          entityRef = cert?.certNo ?? null;
          partyType = "subcontractor";
          partyId = cert?.subcontractorId ?? null;
          partyName = cert?.subcontractorName ?? null;
          linkUrl = `/payments/certificates/${data.entityId}`;
          locked = cert?.status === "paid";
        } else if (type === "bill_request") {
          const [bill] = await db.select().from(paymentBillRequests).where(eq(paymentBillRequests.id, data.entityId));
          docType = "bill_invoice";
          entityRef = bill?.requestNo ?? null;
          partyType = bill?.supplierId ? "supplier" : null;
          partyId = bill?.supplierId ?? null;
          partyName = bill?.payeeName ?? null;
          linkUrl = `/payments?tab=bills&project=${entity.projectId}&focus=${data.entityId}`;
        } else if (type === "payment_order") {
          const [ord] = await db.select().from(paymentOrders).where(eq(paymentOrders.id, data.entityId));
          docType = "payment_order";
          entityRef = ord?.orderNo ?? null;
          partyType = ord?.subcontractorId ? "subcontractor" : ord?.supplierId ? "supplier" : null;
          partyId = ord?.subcontractorId ?? ord?.supplierId ?? null;
          partyName = ord?.payeeName ?? null;
          linkUrl = `/payments?tab=orders&project=${entity.projectId}&focus=${data.entityId}`;
        } else if (type === "fine") {
          const [f] = await db.select().from(paymentFines).where(eq(paymentFines.id, data.entityId));
          docType = "fine_chargeback";
          entityRef = f?.title ?? null;
          partyType = f?.subcontractorId ? "subcontractor" : null;
          partyId = f?.subcontractorId ?? null;
          if (f?.subcontractorId) {
            const [s] = await db.select({ name: projectSubcontractors.name }).from(projectSubcontractors).where(eq(projectSubcontractors.id, f.subcontractorId));
            partyName = s?.name ?? null;
          }
          linkUrl = `/payments?tab=fines&project=${entity.projectId}&focus=${data.entityId}`;
        } else if (type === "chargeback") {
          const [cb] = await db.select().from(paymentChargebacks).where(eq(paymentChargebacks.id, data.entityId));
          docType = "fine_chargeback";
          entityRef = cb?.chargeNo ?? null;
          partyType = "subcontractor";
          partyId = cb?.subcontractorId ?? null;
          partyName = cb?.subcontractorName ?? null;
          linkUrl = `/payments?tab=subcontractors&project=${entity.projectId}`;
        }

        await archiveAttachmentToProjectStorage({
          projectId: entity.projectId,
          docType,
          fileName: data.fileName,
          objectPath: data.objectPath,
          contentType: data.contentType ?? null,
          size: data.size ?? null,
          uploadedBy: ctx.cu.user.id,
          usage: {
            entityType: type,
            entityId: data.entityId,
            entityRef,
            partyType,
            partyId,
            partyName,
            sourceTable: "payment_attachments",
            sourceId: row.id,
            linkUrl,
            locked,
          },
        });
      } catch (err) {
        console.error("[Payments] Project Storage archive sync failed:", err);
      }
    })();

    broadcast(entity.projectId, ctx);
    res.status(201).json(row);
  }));

  app.delete(`${base}/attachments/:id`, route(async (req, res, ctx) => {
    const [file] = await db.select().from(paymentAttachments).where(eq(paymentAttachments.id, req.params.id));
    if (!file || !ctx.projectIds.has(file.projectId)) return fail(404, "File not found");
    const type = file.entityType as AttachmentEntityType;
    if (file.uploadedBy !== ctx.cu.user.id && !ctx.perms.isAccounting) {
      let delegatedCanRemove = false;
      if (type === "bill_request") {
        delegatedCanRemove = (await checkPayWorkflow(ctx, file.projectId, "pay_bill_receive", ctx.perms.isAccounting)).allowed;
      } else if (type === "payment_order") {
        const [d, p] = await Promise.all([
          checkPayWorkflow(ctx, file.projectId, "pay_order_draft", ctx.perms.isAccounting),
          checkPayWorkflow(ctx, file.projectId, "pay_order_pay", ctx.perms.isAccounting),
        ]);
        delegatedCanRemove = d.allowed || p.allowed;
      } else if (type === "subcontractor_contract") {
        delegatedCanRemove = (await checkSubWorkflow(ctx, file.projectId, "sub_contract_manage", !isProjectConsultant(ctx, file.projectId))).allowed;
      } else if (type === "subcontractor_contract_settlement") {
        delegatedCanRemove = (await checkSubWorkflow(ctx, file.projectId, "sub_settlement_chargeback", ctx.perms.canApprove || ctx.perms.isAccounting)).allowed;
      }
      if (!delegatedCanRemove) return fail(403, "You can only remove files you uploaded");
    }
    const entity = await entityProject(ctx, type, file.entityId);
    if ((type === "bill_request" && ["received", "cancelled"].includes(entity.status)) || (type === "subcontractor_certificate" && ["paid", "cancelled"].includes(entity.status))) {
      return fail(409, "Files can no longer be removed from this request");
    }
    if (type === "subcontractor_contract" && entity.status !== "active") {
      return fail(409, "لا يمكن حذف مرفقات العقد بعد اعتماد المخالصة أو الإنهاء");
    }
    if (type === "subcontractor_contract_settlement" && entity.status !== "active") {
      const [{ count }] = await db
        .select({ count: sql<number>`count(*)` })
        .from(paymentAttachments)
        .where(
          and(
            eq(paymentAttachments.entityType, "subcontractor_contract_settlement"),
            eq(paymentAttachments.entityId, file.entityId),
          ),
        );
      if (Number(count) <= 1) {
        return fail(409, "لا يمكن حذف آخر مرفق للمخالصة/الإقفال بعد إقفال العقد");
      }
    }
    await db.delete(paymentAttachments).where(eq(paymentAttachments.id, file.id));
    void removeUsageFromProjectStorage(file.projectId, { sourceTable: "payment_attachments", sourceId: file.id });
    const logEntityType: PaymentEntityType = type === "subcontractor_contract_settlement" ? "subcontractor_contract" : type;
    const logNote = type === "subcontractor_contract_settlement" ? `[مخالصة/إقفال] ${file.fileName}` : file.fileName;
    await log(file.projectId, logEntityType, file.entityId, "file_removed", ctx.cu.user.id, { note: logNote });
    broadcast(file.projectId, ctx);
    res.status(204).send();
  }));

  // ---- Lightweight summary for Project Detail page cards (Payments + Subcontractors) ----
  app.get(`${base}/project-card-summary`, async (req, res) => {
    try {
      const projectId = typeof req.query.projectId === "string" ? req.query.projectId.trim() : "";
      if (!projectId) return res.status(400).json({ error: "projectId is required" });

      const [cu, project] = await Promise.all([
        deps.getCurrentUserWithOrg(req),
        storage.getProject(projectId),
      ]);
      if (!cu) return res.status(401).json({ error: "Authentication required" });
      if (!project || !ProjectPermissions.canView(cu.user, projectRef(project), cu.orgId)) {
        return res.status(404).json({ error: "Project not found" });
      }

      const [openBillsRow, linkedBills, actionableOrders, submittedSubCerts, waiverFines] = await Promise.all([
        db
          .select({ count: sql<number>`cast(count(${paymentBillRequests.id}) as integer)` })
          .from(paymentBillRequests)
          .where(and(eq(paymentBillRequests.projectId, projectId), inArray(paymentBillRequests.status, [...OPEN_BILL_REQUEST]))),
        db
          .select({ paymentOrderId: paymentBillRequests.paymentOrderId, status: paymentBillRequests.status })
          .from(paymentBillRequests)
          .where(and(eq(paymentBillRequests.projectId, projectId), isNotNull(paymentBillRequests.paymentOrderId), ne(paymentBillRequests.status, "cancelled"))),
        db
          .select({
            id: paymentOrders.id,
            status: paymentOrders.status,
            submittedAt: paymentOrders.submittedAt,
            createdAt: paymentOrders.createdAt,
            updatedAt: paymentOrders.updatedAt,
          })
          .from(paymentOrders)
          .where(
            and(
              eq(paymentOrders.projectId, projectId),
              or(
                inArray(paymentOrders.status, ["pending_approval", "requested", "request_approved"]),
                and(
                  eq(paymentOrders.status, "paid"),
                  isNull(paymentOrders.billRequestId),
                  isNull(paymentOrders.fineId),
                  isNull(paymentOrders.permitTransactionId),
                ),
              ),
            ),
          ),
        db
          .select({ submittedAt: paymentSubcontractorCertificates.submittedAt })
          .from(paymentSubcontractorCertificates)
          .where(and(eq(paymentSubcontractorCertificates.projectId, projectId), eq(paymentSubcontractorCertificates.status, "submitted"))),
        db
          .select({ updatedAt: paymentFines.updatedAt })
          .from(paymentFines)
          .where(and(eq(paymentFines.projectId, projectId), eq(paymentFines.status, "waiver_requested"))),
      ]);

      const nowMs = Date.now();
      const dayMs = 86_400_000;
      const ageOf = (d: Date | string | null | undefined) =>
        d ? Math.max(0, Math.floor((nowMs - new Date(d).getTime()) / dayMs)) : 0;
      const late = DECISION_OVERDUE_DAYS;

      const openBillRequests = openBillsRow[0]?.count ?? 0;
      let ordersPendingApproval = 0;
      let delayedOrdersAndRequests = 0;
      const liveRequestForOrder = new Map(
        linkedBills.map((b) => [b.paymentOrderId as string, b.status]),
      );
      let notRequestedCount = 0;
      let requestedPendingCount = 0;

      for (const o of actionableOrders) {
        if (o.status === "pending_approval") {
          ordersPendingApproval += 1;
          if (ageOf(o.submittedAt) > late) delayedOrdersAndRequests += 1;
        } else if (o.status === "requested" || o.status === "request_approved") {
          if (ageOf(o.status === "requested" ? o.createdAt : o.updatedAt) > late) {
            delayedOrdersAndRequests += 1;
          }
        } else if (o.status === "paid") {
          const reqStatus = liveRequestForOrder.get(o.id);
          if (reqStatus !== "received") {
            if (!reqStatus) notRequestedCount += 1;
            else requestedPendingCount += 1;
          }
        }
      }

      const subCertsPendingCount = submittedSubCerts.length;
      const delayedCerts = submittedSubCerts.filter((c) => ageOf(c.submittedAt) > late).length;
      const delayedWaivers = waiverFines.filter((f) => ageOf(f.updatedAt) > late).length;
      const delayedDecisionsTotal = delayedOrdersAndRequests + delayedCerts + delayedWaivers;

      res.json({
        totals: {
          openBillRequests,
          ordersPendingApproval,
          subCertsPendingCount,
        },
        monitoring: {
          delayedDecisions: { total: delayedDecisionsTotal },
          paymentsWithoutOriginals: {
            notRequested: { count: notRequestedCount },
            requestedPending: { count: requestedPendingCount },
          },
        },
      });
    } catch (error) {
      console.error("[Payments] project-card-summary error:", error);
      deps.handleError(res, error);
    }
  });

  // ---- Reports for managers ----
  app.get(`${base}/reports`, route(async (req, res, ctx) => {
    const ids = scopedIds(ctx, req.query.projectId);
    const scope = ctx.projects.filter((p) => ids.includes(p.id));
    const name = new Map(scope.map((p) => [p.id, p.name]));
    const empty = ids.length === 0;

    const poSummaries = await buildPoSummaries(ctx, ids);
    const [bills, orders, clearances, fines, subCerts, chargebacks] = empty
      ? [[], [], [], [], [], []] as [typeof paymentBillRequests.$inferSelect[], typeof paymentOrders.$inferSelect[], typeof permitTransactions.$inferSelect[], typeof paymentFines.$inferSelect[], typeof paymentSubcontractorCertificates.$inferSelect[], typeof paymentChargebacks.$inferSelect[]]
      : await Promise.all([
          db.select().from(paymentBillRequests).where(inArray(paymentBillRequests.projectId, ids)),
          db.select().from(paymentOrders).where(inArray(paymentOrders.projectId, ids)),
          db.select().from(permitTransactions).where(inArray(permitTransactions.projectId, ids)),
          db.select().from(paymentFines).where(inArray(paymentFines.projectId, ids)),
          db.select().from(paymentSubcontractorCertificates).where(inArray(paymentSubcontractorCertificates.projectId, ids)),
          db.select().from(paymentChargebacks).where(inArray(paymentChargebacks.projectId, ids)),
        ]);

    // Per subcontractor: certified work counts once a certificate is approved; cancelled/draft/rejected ones don't
    const subMap = new Map<string, PaymentsReport["subcontractors"][number]>();
    for (const c of subCerts) {
      if (c.status === "cancelled") continue;
      const key = `${c.projectId}|${c.subcontractorId ?? c.subcontractorName.trim().toLowerCase()}`;
      const row = subMap.get(key) ?? { projectName: name.get(c.projectId) ?? "", subcontractorName: c.subcontractorName, contractValue: 0, certifiedGross: 0, retentionHeld: 0, paidNet: 0, payableNet: 0, certificates: 0 };
      row.certificates += 1;
      row.contractValue = Math.max(row.contractValue, n(c.contractValue));
      if (c.status === "approved" || c.status === "paid") {
        row.certifiedGross += n(c.grossAmount);
        row.retentionHeld += n(c.retentionAmount);
      }
      if (c.status === "paid") row.paidNet += n(c.netPayable);
      if (c.status === "approved") row.payableNet += n(c.netPayable);
      subMap.set(key, row);
    }

    const now = new Date();
    const todayIso = today();
    const monthKey = todayIso.slice(0, 7);
    const isOpen = <T extends readonly string[]>(set: T, status: string) => (set as readonly string[]).includes(status);

    const billOverdue = (b: typeof bills[number]) => isOpen(OPEN_BILL_REQUEST, b.status) && !!b.dueDate && b.dueDate < todayIso;
    // Why a licence or transaction (الرخص والمعاملات) needs a manager's eye, if it does
    const attention = (c: typeof clearances[number]): "expired" | "expiring" | "overdue" | null => {
      const why = permitAttention(c, todayIso);
      return why === "awaiting_payment" ? null : why;
    };

    const byProject = scope.map((p) => {
      const pb = bills.filter((b) => b.projectId === p.id);
      const po = orders.filter((o) => o.projectId === p.id);
      const pc = clearances.filter((c) => c.projectId === p.id);
      const pf = fines.filter((f) => f.projectId === p.id);
      const openFines = pf.filter((f) => isOpen(OPEN_FINE, f.status));
      return {
        projectId: p.id,
        projectName: p.name,
        openBillRequests: pb.filter((b) => isOpen(OPEN_BILL_REQUEST, b.status)).length,
        overdueBillRequests: pb.filter(billOverdue).length,
        pendingOrdersAmount: po.filter((o) => o.status === "pending_approval").reduce((s, o) => s + n(o.amount), 0),
        approvedUnpaidAmount: po.filter((o) => o.status === "approved").reduce((s, o) => s + n(o.amount), 0),
        paidAmount: po.filter((o) => o.status === "paid").reduce((s, o) => s + n(o.amount), 0),
        openClearances: pc.filter((c) => isOpen(OPEN_PERMIT, c.status)).length,
        clearancesAttention: pc.filter((c) => attention(c)).length,
        openFinesAmount: openFines.reduce((s, f) => s + Math.max(0, n(f.amount) - n(f.paidAmount)), 0),
        openFinesCount: openFines.length,
      };
    }).sort((a, b) => a.projectName.localeCompare(b.projectName));

    const paid = orders.filter((o) => o.status === "paid");
    const months: string[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
    }

    // ---- Control cards for the follow-up dashboard ----
    const dayMs = 86_400_000;
    const ageOf = (d: Date | string | null | undefined) => (d ? Math.max(0, Math.floor((now.getTime() - new Date(d).getTime()) / dayMs)) : 0);
    const avg = (values: number[]) => (values.length ? Math.round((values.reduce((s, v) => s + v, 0) / values.length) * 10) / 10 : null);

    // Orders already paid whose original invoice has not arrived (or was never asked for)
    const liveRequestForOrder = new Map(bills.filter((b) => b.paymentOrderId && b.status !== "cancelled").map((b) => [b.paymentOrderId as string, b]));
    const noOriginals = orders
      .filter((o) => o.status === "paid" && !o.billRequestId && !o.fineId && !o.permitTransactionId)
      .map((o) => ({ o, req: liveRequestForOrder.get(o.id) }))
      .filter(({ req }) => req?.status !== "received");
    const sumAmount = (list: { o: typeof orders[number] }[]) => list.reduce((s, x) => s + n(x.o.amount), 0);
    const notRequested = noOriginals.filter((x) => !x.req);
    const requestedPending = noOriginals.filter((x) => x.req);
    const advancesOpen = noOriginals.filter((x) => x.o.purpose === "advance");

    // Decisions waiting on a manager for longer than the threshold
    const late = DECISION_OVERDUE_DAYS;
    const lateRows: PaymentsMonitoring["delayedDecisions"]["rows"] = [
      ...orders.filter((o) => o.status === "pending_approval" && ageOf(o.submittedAt) > late).map((o) => ({
        id: o.id, projectId: o.projectId, projectName: name.get(o.projectId) ?? "", kind: "order" as const, ref: o.orderNo, title: o.payeeName, amount: n(o.amount), ageDays: ageOf(o.submittedAt),
      })),
      // transfer requests waiting on a project manager (from creation) or on accounting (from approval)
      ...orders.filter((o) => ["requested", "request_approved"].includes(o.status) && ageOf(o.status === "requested" ? o.createdAt : o.updatedAt) > late).map((o) => ({
        id: o.id, projectId: o.projectId, projectName: name.get(o.projectId) ?? "", kind: "request" as const, ref: o.orderNo, title: `${o.payeeName} — ${o.status === "requested" ? "بانتظار مدير المشروع" : "بانتظار المحاسبة"}`, amount: n(o.amount), ageDays: ageOf(o.status === "requested" ? o.createdAt : o.updatedAt),
      })),
      ...subCerts.filter((c) => c.status === "submitted" && ageOf(c.submittedAt) > late).map((c) => ({
        id: c.id, projectId: c.projectId, projectName: name.get(c.projectId) ?? "", kind: "certificate" as const, ref: c.certNo, title: c.subcontractorName, amount: n(c.netPayable), ageDays: ageOf(c.submittedAt),
      })),
      // a waiver request locks the fine, so its last update is when it was asked
      ...fines.filter((f) => f.status === "waiver_requested" && ageOf(f.updatedAt) > late).map((f) => ({
        id: f.id, projectId: f.projectId, projectName: name.get(f.projectId) ?? "", kind: "waiver" as const, ref: f.referenceNo ?? "", title: f.title, amount: Math.max(0, n(f.amount) - n(f.paidAmount)), ageDays: ageOf(f.updatedAt),
      })),
    ].sort((a, b) => b.ageDays - a.ageDays);

    // Invoices received but not paid: what is owed
    const receivedBills = bills.filter((b) => b.status === "received" && !b.paymentOrderId);
    const receivedIds = receivedBills.map((b) => b.id);
    const receivedInvoices = receivedIds.length
      ? await db.select().from(paymentInvoices).where(inArray(paymentInvoices.billRequestId, receivedIds))
      : [];
    const owedOf = (b: typeof bills[number]) => {
      const mine = receivedInvoices.filter((i) => i.billRequestId === b.id);
      return mine.length ? mine.reduce((s, i) => s + n(i.amount), 0) : n(b.amount);
    };
    const unpaidBills = receivedBills.filter((b) => !orders.some((o) => o.billRequestId === b.id && o.status === "paid"));
    const inPaymentBills = unpaidBills.filter((b) => orders.some((o) => o.billRequestId === b.id && (OPEN_PAYMENT_ORDER as readonly string[]).includes(o.status)));
    const noOrderBills = unpaidBills.filter((b) => !inPaymentBills.includes(b));

    // Invoice amounts charged to a subcontractor that no certificate or deduction has taken up yet
    const unappliedCb = chargebacks.filter((c) => c.status === "proposed" || c.status === "approved");

    const monitoring: PaymentsMonitoring = {
      unappliedChargebacks: {
        count: unappliedCb.length,
        amount: unappliedCb.reduce((s, c) => s + n(c.amount), 0),
        oldestDays: unappliedCb.reduce((m, c) => Math.max(m, ageOf(c.createdAt)), 0),
      },
      paymentsWithoutOriginals: {
        notRequested: { count: notRequested.length, amount: sumAmount(notRequested) },
        requestedPending: { count: requestedPending.length, amount: sumAmount(requestedPending) },
        advances: { count: advancesOpen.length, amount: sumAmount(advancesOpen) },
        rows: noOriginals
          .map(({ o, req }) => ({
            id: o.id,
            projectId: o.projectId,
            projectName: name.get(o.projectId) ?? "",
            orderNo: o.orderNo,
            payeeName: o.payeeName,
            purpose: o.purpose ?? "other",
            amount: n(o.amount),
            paidDate: o.paidDate,
            ageDays: ageOf(o.paidAt ?? o.paidDate),
            state: (req ? "pending" : "not_requested") as "pending" | "not_requested",
            requestNo: req?.requestNo ?? null,
          }))
          .sort((a, b) => b.ageDays - a.ageDays)
          .slice(0, 20),
      },
      delayedDecisions: {
        thresholdDays: late,
        orders: lateRows.filter((r) => r.kind === "order").length,
        requests: lateRows.filter((r) => r.kind === "request").length,
        certificates: lateRows.filter((r) => r.kind === "certificate").length,
        waivers: lateRows.filter((r) => r.kind === "waiver").length,
        total: lateRows.length,
        oldestDays: lateRows[0]?.ageDays ?? 0,
        rows: lateRows.slice(0, 20),
      },
      unpaidInvoices: {
        requests: unpaidBills.length,
        amount: unpaidBills.reduce((s, b) => s + owedOf(b), 0),
        withoutOrder: { requests: noOrderBills.length, amount: noOrderBills.reduce((s, b) => s + owedOf(b), 0) },
        inPayment: { requests: inPaymentBills.length, amount: inPaymentBills.reduce((s, b) => s + owedOf(b), 0) },
      },
      goodsReceivedNotInvoiced: {
        count: poSummaries.filter((p) => p.goodsNotInvoiced > 0.005).length,
        amount: poSummaries.reduce((s, p) => s + p.goodsNotInvoiced, 0),
        rows: poSummaries
          .filter((p) => p.goodsNotInvoiced > 0.005)
          .map((p) => ({ projectName: p.projectName, poNumber: p.poNumber, supplierName: p.supplierName, received: p.receivedValue, invoiced: p.invoiced, amount: p.goodsNotInvoiced }))
          .sort((a, b) => b.amount - a.amount)
          .slice(0, 15),
      },
      poNoActivity: {
        count: poSummaries.filter((p) => p.noActivity).length,
        value: poSummaries.filter((p) => p.noActivity).reduce((s, p) => s + p.value, 0),
      },
      cycleTimes: (() => {
        const toReceipt = bills.filter((b) => b.status === "received" && b.receivedAt).map((b) => (b.receivedAt as Date).getTime() - b.createdAt.getTime());
        const toPayment = orders.filter((o) => o.status === "paid" && o.approvedAt && o.paidAt).map((o) => (o.paidAt as Date).getTime() - (o.approvedAt as Date).getTime());
        return {
          requestToReceiptDays: avg(toReceipt.map((ms) => ms / dayMs)),
          requestToReceiptSamples: toReceipt.length,
          approvalToPaymentDays: avg(toPayment.map((ms) => ms / dayMs)),
          approvalToPaymentSamples: toPayment.length,
        };
      })(),
    };

    // ---- Each project's contract against what is committed and paid ----
    // Committed = purchase orders approved or beyond (drafts and cancelled ones are not commitments)
    // + the value of each subcontract (the largest contract value entered on that subcontractor's certificates).
    const COMMITTED_PO = ["approved", "issued", "partially_received", "completed"];
    const subContracts = new Map<string, number>(); // project|subcontractor -> contract value
    for (const c of subCerts) {
      if (c.status === "cancelled") continue;
      const key = `${c.projectId}|${c.subcontractorId ?? c.subcontractorName.trim().toLowerCase()}`;
      subContracts.set(key, Math.max(subContracts.get(key) ?? 0, n(c.contractValue)));
    }
    const projectBudgets: ProjectBudgetRow[] = scope.map((p) => {
      const committedPo = poSummaries.filter((x) => x.projectId === p.id && COMMITTED_PO.includes(x.status)).reduce((s, x) => s + x.value, 0);
      const committedSub = Array.from(subContracts.entries()).filter(([k]) => k.startsWith(`${p.id}|`)).reduce((s, [, v]) => s + v, 0);
      const committed = committedPo + committedSub;
      const estimatedCost = n(p.estimatedCost);
      return {
        projectId: p.id,
        projectName: p.name,
        contractValue: n(p.contractValue),
        estimatedCost,
        actualCost: n(p.actualCost),
        committedPo,
        committedSub,
        committed,
        paid: orders.filter((o) => o.projectId === p.id && o.status === "paid").reduce((s, o) => s + n(o.amount), 0),
        remainingBudget: estimatedCost - committed,
        expectedMargin: n(p.contractValue) - committed,
        over: estimatedCost > 0 && committed > estimatedCost + 0.005,
      };
    }).sort((a, b) => a.projectName.localeCompare(b.projectName));

    const report: PaymentsReport = {
      generatedAt: now.toISOString(),
      totals: {
        openBillRequests: byProject.reduce((s, p) => s + p.openBillRequests, 0),
        overdueBillRequests: byProject.reduce((s, p) => s + p.overdueBillRequests, 0),
        ordersPendingApproval: orders.filter((o) => o.status === "pending_approval").length,
        ordersPendingApprovalAmount: byProject.reduce((s, p) => s + p.pendingOrdersAmount, 0),
        ordersApprovedUnpaidAmount: byProject.reduce((s, p) => s + p.approvedUnpaidAmount, 0),
        paidThisMonthAmount: paid.filter((o) => (o.paidDate ?? "").startsWith(monthKey)).reduce((s, o) => s + n(o.amount), 0),
        paidTotalAmount: paid.reduce((s, o) => s + n(o.amount), 0),
        openClearances: byProject.reduce((s, p) => s + p.openClearances, 0),
        clearancesAttention: byProject.reduce((s, p) => s + p.clearancesAttention, 0),
        openFinesCount: byProject.reduce((s, p) => s + p.openFinesCount, 0),
        openFinesAmount: byProject.reduce((s, p) => s + p.openFinesAmount, 0),
        paidFinesAmount: fines.reduce((s, f) => s + n(f.paidAmount), 0),
        subCertsPendingCount: subCerts.filter((c) => c.status === "submitted").length,
        subCertsPendingAmount: subCerts.filter((c) => c.status === "submitted").reduce((s, c) => s + n(c.netPayable), 0),
        subCertsApprovedUnpaidAmount: subCerts.filter((c) => c.status === "approved").reduce((s, c) => s + n(c.netPayable), 0),
        subRetentionHeld: subCerts.filter((c) => c.status === "approved" || c.status === "paid").reduce((s, c) => s + n(c.retentionAmount), 0),
        poOverCount: poSummaries.filter((p) => p.over).length,
      },
      purchaseOrders: poSummaries,
      projectBudgets,
      monitoring,
      subcontractors: Array.from(subMap.values()).sort((a, b) => a.projectName.localeCompare(b.projectName) || a.subcontractorName.localeCompare(b.subcontractorName)),
      byProject,
      monthlyPaid: months.map((m) => ({
        month: m,
        amount: paid.filter((o) => (o.paidDate ?? "").startsWith(m)).reduce((s, o) => s + n(o.amount), 0),
      })),
      billRequestAging: bills
        .filter((b) => isOpen(OPEN_BILL_REQUEST, b.status))
        .map((b) => ({
          id: b.id,
          projectId: b.projectId,
          projectName: name.get(b.projectId) ?? "",
          requestNo: b.requestNo,
          payeeName: b.payeeName,
          status: b.status,
          ageDays: daysBetween(b.createdAt.toISOString(), now),
          dueDate: b.dueDate,
          overdue: billOverdue(b),
        }))
        .sort((a, b) => b.ageDays - a.ageDays),
      clearancesAttention: clearances.flatMap((c) => {
        const reason = attention(c);
        return reason ? [{
          projectName: name.get(c.projectId) ?? "",
          title: `${c.transactionNo} · ${c.title}`,
          authority: c.authorityName,
          status: c.status,
          expiryDate: c.expiryDate,
          dueDate: c.dueDate,
          reason,
        }] : [];
      }),
      openFines: fines
        .filter((f) => isOpen(OPEN_FINE, f.status))
        .map((f) => ({
          id: f.id,
          projectId: f.projectId,
          projectName: name.get(f.projectId) ?? "",
          title: f.title,
          authority: f.authority,
          liableParty: f.liableParty,
          status: f.status,
          amount: Math.max(0, n(f.amount) - n(f.paidAmount)),
          dueDate: f.dueDate,
        }))
        .sort((a, b) => b.amount - a.amount),
    };
    res.json(report);
  }));

  // ---- Approvals performance: who decided what, how fast, and why things were rejected ----
  // Built from the activity trail, so it covers decisions made since each record started being tracked.
  app.get(`${base}/reports/approvals`, route(async (req, res, ctx) => {
    const ids = scopedIds(ctx, req.query.projectId);
    const empty: ApprovalsReport = { approvers: [], rejectionReasons: [], totals: { approvals: 0, rejections: 0, avgDecisionHours: null } };
    if (ids.length === 0) return res.json(empty);

    const rows = await db
      .select({
        entityType: paymentActivity.entityType,
        entityId: paymentActivity.entityId,
        action: paymentActivity.action,
        note: paymentActivity.note,
        createdAt: paymentActivity.createdAt,
        userId: paymentActivity.userId,
        userName: users.username,
      })
      .from(paymentActivity)
      .leftJoin(users, eq(users.id, paymentActivity.userId))
      .where(and(
        inArray(paymentActivity.projectId, ids),
        inArray(paymentActivity.entityType, ["payment_order", "subcontractor_certificate", "fine"]),
        inArray(paymentActivity.action, ["submit", "approve", "reject", "waiver_request", "waiver_approve", "waiver_reject"]),
      ))
      .orderBy(paymentActivity.createdAt);

    const SUBMITS = new Set(["submit", "waiver_request"]);
    const lastSubmit = new Map<string, Date>(); // entity -> when it was last put forward
    const perUser = new Map<string, { name: string; approvals: number; rejections: number; hours: number[] }>();
    const reasons = new Map<string, number>();
    const allHours: number[] = [];

    for (const r of rows) {
      const key = `${r.entityType}:${r.entityId}`;
      if (SUBMITS.has(r.action)) { lastSubmit.set(key, r.createdAt); continue; }
      const approved = r.action === "approve" || r.action === "waiver_approve";
      const who = perUser.get(r.userId ?? "") ?? { name: r.userName ?? "—", approvals: 0, rejections: 0, hours: [] };
      if (approved) who.approvals += 1; else who.rejections += 1;
      const since = lastSubmit.get(key);
      if (since) {
        const hours = (r.createdAt.getTime() - since.getTime()) / 3_600_000;
        who.hours.push(hours);
        allHours.push(hours);
      }
      perUser.set(r.userId ?? "", who);
      if (!approved && r.note) {
        const reason = r.note.trim();
        reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
      }
    }

    const avgHours = (v: number[]) => (v.length ? Math.round((v.reduce((s, x) => s + x, 0) / v.length) * 10) / 10 : null);
    const result: ApprovalsReport = {
      approvers: Array.from(perUser.values())
        .map((u) => ({ name: u.name, approvals: u.approvals, rejections: u.rejections, avgDecisionHours: avgHours(u.hours) }))
        .sort((a, b) => b.approvals + b.rejections - (a.approvals + a.rejections)),
      rejectionReasons: Array.from(reasons.entries()).map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 10),
      totals: {
        approvals: Array.from(perUser.values()).reduce((s, u) => s + u.approvals, 0),
        rejections: Array.from(perUser.values()).reduce((s, u) => s + u.rejections, 0),
        avgDecisionHours: avgHours(allHours),
      },
    };
    res.json(result);
  }));

  // ---- Payment confirmed in the ERP (ERPNext Payment Entry) ----
  // Follows the same rules as the "pay" action: the order must already be approved here, so the
  // approval chain is never skipped, and the amount must match.
  // Accepts either the internal UUID (order.id) or the visible order number (e.g. PAY-0001).
  async function markOrderPaidFromErp(
    orderRef: string,
    orgProjectIds: Set<string>,
    details: { paymentMethod: PaymentMethod; paymentReference: string | null; paidDate: string | null; amount: number; source: string; partyName?: string | null },
  ): Promise<{ ok: true; orderNo: string; orderId: string; projectId: string } | { ok: false; error: string; alreadyPaid?: boolean; orderId?: string; projectId?: string; orderNo?: string }> {
    const cleanRef = orderRef.trim();
    const projList = Array.from(orgProjectIds);
    if (!cleanRef || projList.length === 0) {
      return { ok: false, error: "Payment order not found in this organization's projects" };
    }

    // 1. Try direct ID match first
    let candidates = await db
      .select()
      .from(paymentOrders)
      .where(and(inArray(paymentOrders.projectId, projList), eq(paymentOrders.id, cleanRef)));

    // 2. Try matching by visible orderNo (e.g. "PAY-0001" or "0001" -> "PAY-0001")
    if (candidates.length === 0) {
      const normalizedNo = /^\d+$/.test(cleanRef)
        ? `PAY-${cleanRef.padStart(4, "0")}`
        : cleanRef.toUpperCase();
      candidates = await db
        .select()
        .from(paymentOrders)
        .where(
          and(
            inArray(paymentOrders.projectId, projList),
            sql`UPPER(${paymentOrders.orderNo}) = ${normalizedNo}`,
          ),
        );
    }

    if (candidates.length === 0) {
      return { ok: false, error: `Payment order "${cleanRef}" not found in this organization's projects` };
    }

    // If multiple projects have the same orderNo (e.g. PAY-0001), disambiguate by status='approved', matching amount, and payeeName
    let order = candidates[0];
    if (candidates.length > 1) {
      const approved = candidates.filter((o) => o.status === "approved");
      const pool = approved.length > 0 ? approved : candidates;
      const amountMatched = pool.filter((o) => Math.abs(details.amount - n(o.amount)) <= 0.005);
      const pool2 = amountMatched.length > 0 ? amountMatched : pool;
      if (details.partyName) {
        const partyLower = details.partyName.trim().toLowerCase();
        const partyMatched = pool2.filter((o) => o.payeeName.trim().toLowerCase().includes(partyLower) || partyLower.includes(o.payeeName.trim().toLowerCase()));
        order = partyMatched[0] ?? pool2[0];
      } else {
        order = pool2[0];
      }
    }

    if (!order || !orgProjectIds.has(order.projectId)) return { ok: false, error: "Payment order not found in this organization's projects" };
    if (order.status === "paid") return { ok: false, error: `${order.orderNo} is already paid`, alreadyPaid: true, orderId: order.id, projectId: order.projectId, orderNo: order.orderNo };
    if (order.status !== "approved") return { ok: false, error: `${order.orderNo} is "${order.status}"; only an approved order can be paid` };
    if (Math.abs(details.amount - n(order.amount)) > 0.005) {
      return { ok: false, error: `Paid amount ${details.amount} does not match ${order.orderNo}'s amount ${n(order.amount)}` };
    }
    const now = new Date();
    await db.transaction(async (tx) => {
      await tx.update(paymentOrders).set({
        status: "paid",
        paymentMethod: details.paymentMethod,
        paymentReference: details.paymentReference,
        paidDate: details.paidDate ?? today(),
        paidAt: now,
        updatedAt: now,
      }).where(eq(paymentOrders.id, order.id));
      await settlePaidSources(tx, order, now);
    });
    await log(order.projectId, "payment_order", order.id, "pay", null, { from: "approved", to: "paid", note: details.source });
    if (order.permitTransactionId) void permitsService.afterOrderEvent(order, "paid", null);

    // The ERP is not a user here: everyone who would normally hear about it does
    const [project] = await db.select().from(projects).where(eq(projects.id, order.projectId));
    const erpCtx: Ctx = {
      cu: { user: { id: "erp", role: "user" } as PermissionUser, orgId: null, teamMemberIds: [] },
      perms: { isAccounting: true, canApprove: false },
      projects: project ? [project] : [],
      projectIds: new Set([order.projectId]),
    };
    notifyOrderOwners(erpCtx, order, translate("notifications", "payments.order_paid_erp"), `${order.payeeName} · ${amountText(order.amount)} · ${order.orderNo}`, "orders", order.id);
    notificationWss.broadcastPaymentsUpdate(order.projectId, "erp");
    return { ok: true, orderNo: order.orderNo, orderId: order.id, projectId: order.projectId };
  }

  return { markOrderPaidFromErp };
}
