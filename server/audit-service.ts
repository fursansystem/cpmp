import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { db } from "./db";
import {
  auditEvents,
  auditEntityLinks,
  organizations,
  projects,
  subcontractorContracts,
  teamMembers,
  userTeamMembers,
  type AuditChangedField,
  type AuditFinancialDelta,
  type AuditRelatedRecord,
  type AuditEvent,
  type User,
} from "@shared/schema";
import { eq, sql } from "drizzle-orm";

// ============================================================================
// 1. ASYNCLOCALSTORAGE EXECUTION CONTEXT (P1 - 1.2)
// ============================================================================

export interface AuditExecutionContext {
  correlationId: string;
  causationId?: string | null;
  userId: string;
  userName: string;
  actingOnBehalfOfUserId?: string | null;
  userRoleSnapshot: Record<string, unknown>;
  companyId?: string | null;
  companyName?: string | null;
  organizationId?: string | null;
  ipAddress?: string | null;
  device?: string | null;
  browser?: string | null;
  deviceContext: Record<string, unknown>;
  sessionId?: string | null;
  source: string;
  apiKeyId?: string | null;
  requestPath?: string;
  requestMethod?: string;
  explicitEventRecorded?: boolean;
}

export const auditContextStorage = new AsyncLocalStorage<AuditExecutionContext>();

export function getAuditContext(): AuditExecutionContext | undefined {
  return auditContextStorage.getStore();
}

// Short-TTL cache for user -> organization/company lookup to avoid per-request DB overhead
const userOrgCache = new Map<
  string,
  { companyId: string | null; companyName: string | null; organizationId: string | null; position: string | null; expiresAt: number }
>();

async function resolveUserOrgSnapshot(userId: string) {
  const cached = userOrgCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }
  try {
    const utmRows = await db
      .select({
        teamMemberId: userTeamMembers.teamMemberId,
        position: teamMembers.position,
        organizationId: teamMembers.organizationId,
        orgName: organizations.name,
        orgNameAr: organizations.nameArabic,
        company: organizations.company,
      })
      .from(userTeamMembers)
      .innerJoin(teamMembers, eq(userTeamMembers.teamMemberId, teamMembers.id))
      .leftJoin(organizations, eq(teamMembers.organizationId, organizations.id))
      .where(eq(userTeamMembers.userId, userId))
      .limit(1);

    const first = utmRows[0];
    const entry = {
      companyId: first?.organizationId ?? null,
      companyName: first?.orgNameAr || first?.orgName || first?.company || null,
      organizationId: first?.organizationId ?? null,
      position: first?.position ?? null,
      expiresAt: Date.now() + 60_000,
    };
    userOrgCache.set(userId, entry);
    return entry;
  } catch {
    return { companyId: null, companyName: null, organizationId: null, position: null, expiresAt: Date.now() + 15_000 };
  }
}

export function parseUserAgent(uaRaw?: string | null): { device: string; browser: string } {
  if (!uaRaw) return { device: "Server / API Client", browser: "N/A" };
  const ua = uaRaw.toLowerCase();

  let os = "Unknown OS";
  if (ua.includes("windows nt 10") || ua.includes("windows nt 11")) os = "Windows 10/11";
  else if (ua.includes("windows")) os = "Windows";
  else if (ua.includes("iphone")) os = "iPhone (iOS)";
  else if (ua.includes("ipad")) os = "iPad (iPadOS)";
  else if (ua.includes("android")) os = "Android Mobile";
  else if (ua.includes("mac os x") || ua.includes("macintosh")) os = "macOS";
  else if (ua.includes("linux")) os = "Linux";

  const isMobile = ua.includes("mobile") || ua.includes("iphone") || ua.includes("android");
  const deviceType = isMobile ? "Mobile" : "Desktop";

  let browser = "Browser";
  const edgMatch = uaRaw.match(/Edg\/([\d.]+)/);
  const chromeMatch = uaRaw.match(/Chrome\/([\d.]+)/);
  const firefoxMatch = uaRaw.match(/Firefox\/([\d.]+)/);
  const safariMatch = uaRaw.match(/Version\/([\d.]+).*Safari/);

  if (edgMatch) browser = `Edge ${edgMatch[1].split(".")[0]}`;
  else if (chromeMatch) browser = `Chrome ${chromeMatch[1].split(".")[0]}`;
  else if (firefoxMatch) browser = `Firefox ${firefoxMatch[1].split(".")[0]}`;
  else if (safariMatch) browser = `Safari ${safariMatch[1].split(".")[0]}`;
  else if (ua.includes("postman")) browser = "Postman API Client";
  else if (ua.includes("curl")) browser = "cURL CLI";

  return { device: `${deviceType} (${os})`, browser };
}

export function extractClientIp(req: Request): string {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim().length > 0) {
    return xff.split(",")[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || "127.0.0.1";
}

export function hashSessionId(rawSessionId?: string | null): string | null {
  if (!rawSessionId) return null;
  return "sess_" + crypto.createHash("sha256").update(rawSessionId).digest("hex").slice(0, 24);
}

export function auditContextMiddleware(req: Request, res: Response, next: NextFunction) {
  const correlationHeader = req.headers["x-correlation-id"];
  const correlationId =
    typeof correlationHeader === "string" && correlationHeader.trim().length > 0
      ? correlationHeader.trim()
      : crypto.randomUUID();

  res.setHeader("X-Correlation-ID", correlationId);

  const ua = req.headers["user-agent"] || "";
  const { device, browser } = parseUserAgent(ua);
  const ipAddress = extractClientIp(req);
  const sessionId = hashSessionId((req as any).sessionID);

  const apiKeyHeader = req.headers["x-api-key"] || req.headers["x-erp-signature"];
  const apiKeyId =
    typeof apiKeyHeader === "string" && apiKeyHeader.length >= 6
      ? `ak_${apiKeyHeader.slice(0, 6)}****`
      : null;

  let source = "WEB_UI";
  if (req.path.includes("/erp/") || req.path.includes("/webhooks/")) source = "WEBHOOK_INGEST";
  else if (apiKeyId) source = "PUBLIC_REST_API";
  else if (req.path.includes("/import") || req.path.includes("/bulk")) source = "BULK_EXCEL_IMPORT";
  else if (ua.toLowerCase().includes("mobile")) source = "MOBILE_FIELD_APP";

  const user = req.user as User | undefined;
  const actingOnBehalf =
    typeof req.headers["x-acting-on-behalf-of"] === "string"
      ? req.headers["x-acting-on-behalf-of"]
      : null;

  const initialContext: AuditExecutionContext = {
    correlationId,
    userId: user?.id || "anonymous",
    userName: user?.fullNameArabic || user?.fullName || user?.username || "Anonymous",
    actingOnBehalfOfUserId: actingOnBehalf,
    userRoleSnapshot: user
      ? {
          role: user.role,
          isAdmin: user.isAdmin,
          username: user.username,
          email: user.email,
        }
      : { role: "guest" },
    companyId: null,
    companyName: null,
    organizationId: null,
    ipAddress,
    device,
    browser,
    deviceContext: {
      method: req.method,
      path: req.path,
      acceptLanguage: req.headers["accept-language"] || null,
    },
    sessionId,
    source,
    apiKeyId,
    requestPath: req.path,
    requestMethod: req.method,
  };

  auditContextStorage.run(initialContext, async () => {
    if (user?.id) {
      const orgSnap = await resolveUserOrgSnapshot(user.id);
      initialContext.companyId = orgSnap.companyId;
      initialContext.companyName = orgSnap.companyName;
      initialContext.organizationId = orgSnap.organizationId;
      if (orgSnap.position) {
        initialContext.userRoleSnapshot.position = orgSnap.position;
      }
    }
    next();
  });
}

// ============================================================================
// 2. CANONICAL JSON DIFF ENGINE & FINANCIAL DELTA CALCULATOR (P1 - 1.3)
// ============================================================================

const REDACTED_KEYS = new Set([
  "password",
  "passwordhash",
  "newpassword",
  " currentpassword",
  "secret",
  "webhooksecret",
  "apisecret",
  "apikey",
  "token",
  "resettoken",
  "filedata",
  "signature",
]);

const SYSTEM_DERIVED_KEYS = new Set([
  "id",
  "createdat",
  "updatedat",
  "created_at",
  "updated_at",
  "totalamount",
  "total_amount",
  "netpayable",
  "net_payable",
  "retentionamount",
  "retention_amount",
  "vatamount",
  "vat_amount",
  "cumulativeqty",
  "cumulative_qty",
  "cumulativepercent",
  "cumulative_percent",
  "cumulativeamount",
  "cumulative_amount",
  "currentamount",
  "current_amount",
  "contractamount",
  "contract_amount",
  "chargebackdeductions",
  "chargeback_deductions",
]);

const INTERNAL_VISIBILITY_KEYS = new Set([
  "notes",
  "internalnotes",
  "settlementnote",
  "deductionsnote",
  "costcode",
  "estimatedcost",
]);

const FINANCIAL_VALUE_KEYS = [
  "netPayable",
  "totalAmount",
  "contractValue",
  "contractAmount",
  "amount",
  "grossAmount",
  "currentAmount",
  "feeAmount",
  "paidAmount",
  "actualCost",
  "estimatedCost",
  "unitValue",
];

const FIELD_LABELS: Record<string, string> = {
  status: "الحالة (Status)",
  voStatus: "حالة الأمر التغييري (VO Status)",
  title: "العنوان (Title)",
  name: "الاسم (Name)",
  nameArabic: "الاسم بالعربية (Arabic Name)",
  description: "الوصف (Description)",
  contractValue: "قيمة العقد (Contract Value)",
  estimatedCost: "التكلفة التقديرية (Estimated Cost)",
  actualCost: "التكلفة الفعلية (Actual Cost)",
  totalAmount: "المبلغ الإجمالي (Total Amount)",
  grossAmount: "إجمالي الأعمال (Gross Amount)",
  netPayable: "صافي المستحق للصرف (Net Payable)",
  amount: "المبلغ (Amount)",
  paidAmount: "المبلغ المدفوع (Paid Amount)",
  feeAmount: "مبلغ الرسوم (Fee Amount)",
  contractQty: "الكمية التعاقدية (Contract Qty)",
  currentQty: "الكمية الحالية (Current Qty)",
  cumulativeQty: "الكمية التراكمية (Cumulative Qty)",
  unitRate: "سعر الوحدة (Unit Rate)",
  contractAmount: "إجمالي البند (Item Total)",
  retentionPercent: "نسبة الاستبقاء % (Retention %)",
  retentionAmount: "مبلغ الاستبقاء (Retention Amount)",
  vatPercent: "نسبة الضريبة % (VAT %)",
  vatAmount: "مبلغ الضريبة (VAT Amount)",
  advanceRecovery: "استرداد الدفعة المقدمة (Advance Recovery)",
  otherDeductions: "خصومات أخرى (Other Deductions)",
  chargebackDeductions: "خصومات محملة (Chargebacks)",
  percent: "نسبة الإنجاز % (Progress %)",
  progress: "نسبة التقدم % (Progress %)",
  isVariation: "بند أمر تغييري (Is Variation)",
  variationRef: "مرجع الأمر التغييري (VO Ref)",
  rejectReason: "سبب الرفض (Reject Reason)",
  voRejectReason: "سبب رفض الأمر التغييري (VO Reject Reason)",
  paymentMethod: "طريقة الدفع (Payment Method)",
  paymentReference: "مرجع الدفع (Payment Reference)",
  role: "الدور الوظيفي (Role)",
  isAdmin: "صلاحية مدير نظام (Admin)",
  isActive: "حالة الحساب نشط (Active)",
  startDate: "تاريخ البداية (Start Date)",
  endDate: "تاريخ النهاية (End Date)",
  dueDate: "تاريخ الاستحقاق (Due Date)",
  periodFrom: "بداية الفترة (Period From)",
  periodTo: "نهاية الفترة (Period To)",
};

export function sanitizeAuditState(
  raw: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object") return null;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    const lower = key.toLowerCase();
    if (REDACTED_KEYS.has(lower)) {
      result[key] = "[REDACTED]";
      continue;
    }
    if (typeof value === "string" && value.length > 1500) {
      result[key] = value.slice(0, 1500) + `... [truncated ${value.length} chars]`;
      continue;
    }
    if (value instanceof Date) {
      result[key] = value.toISOString();
      continue;
    }
    result[key] = value;
  }
  return result;
}

function normalizeComparable(val: unknown): string {
  if (val === undefined || val === null) return "";
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "number" || (typeof val === "string" && /^-?\d+(\.\d+)?$/.test(val.trim()))) {
    const num = Number(val);
    if (!Number.isNaN(num)) return num.toString();
  }
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}

export function computeAuditDiff(
  beforeRaw?: Record<string, unknown> | null,
  afterRaw?: Record<string, unknown> | null,
  explicitFinancialDelta?: AuditFinancialDelta | null
): {
  beforeState: Record<string, unknown> | null;
  afterState: Record<string, unknown> | null;
  changedFields: AuditChangedField[];
  financialDelta: AuditFinancialDelta | null;
} {
  const beforeState = sanitizeAuditState(beforeRaw);
  const afterState = sanitizeAuditState(afterRaw);
  const changedFields: AuditChangedField[] = [];

  const allKeys = Array.from(
    new Set<string>([
      ...Object.keys(beforeState || {}),
      ...Object.keys(afterState || {}),
    ])
  );

  for (const key of allKeys) {
    if (key === "updatedAt" || key === "updated_at") continue;
    const oldVal = beforeState ? beforeState[key] : null;
    const newVal = afterState ? afterState[key] : null;

    // On CREATE (no beforeState), only include non-null/non-empty meaningful fields
    if (!beforeState && (newVal === null || newVal === undefined || newVal === "")) {
      continue;
    }

    if (normalizeComparable(oldVal) !== normalizeComparable(newVal)) {
      const lower = key.toLowerCase();
      changedFields.push({
        path: key,
        label: FIELD_LABELS[key] || key,
        old: oldVal ?? null,
        new: newVal ?? null,
        origin: SYSTEM_DERIVED_KEYS.has(lower) ? "SYSTEM_DERIVED" : "USER_INPUT",
        visibility: INTERNAL_VISIBILITY_KEYS.has(lower) ? "COMPANY_INTERNAL" : "PUBLIC_CONTRACTUAL",
      });
    }
  }

  let financialDelta: AuditFinancialDelta | null = explicitFinancialDelta ?? null;
  if (!financialDelta && (beforeState || afterState)) {
    for (const fKey of FINANCIAL_VALUE_KEYS) {
      const hasBefore = beforeState && beforeState[fKey] !== undefined && beforeState[fKey] !== null;
      const hasAfter = afterState && afterState[fKey] !== undefined && afterState[fKey] !== null;
      if (hasBefore || hasAfter) {
        const prevNum = hasBefore ? Number(beforeState![fKey]) : 0;
        const newNum = hasAfter ? Number(afterState![fKey]) : 0;
        if (!Number.isNaN(prevNum) && !Number.isNaN(newNum) && (prevNum !== 0 || newNum !== 0)) {
          financialDelta = {
            currency: "SAR",
            previousAmount: Number(prevNum.toFixed(2)),
            newAmount: Number(newNum.toFixed(2)),
            netDelta: Number((newNum - prevNum).toFixed(2)),
          };
          break;
        }
      }
    }
  }

  return { beforeState, afterState, changedFields, financialDelta };
}

// ============================================================================
// 3. CORE AUDIT RECORDING ENGINE (P1 - 1.1 & 1.4)
// ============================================================================

export interface RecordAuditEventInput {
  correlationId?: string;
  causationId?: string | null;
  timestampUtc?: Date;
  effectiveBusinessDate?: Date | string | null;
  userId?: string;
  userName?: string;
  actingOnBehalfOfUserId?: string | null;
  userRoleSnapshot?: Record<string, unknown>;
  companyId?: string | null;
  companyName?: string | null;
  organizationId?: string | null;
  projectId?: string | null;
  projectName?: string | null;
  contractId?: string | null;
  contractRef?: string | null;
  module: string;
  entityType: string;
  entityId: string;
  entityDisplayRef?: string | null;
  actionType: string;
  eventCategory: string;
  eventCode: string;
  description: string;
  beforeState?: Record<string, unknown> | null;
  afterState?: Record<string, unknown> | null;
  changedFields?: AuditChangedField[];
  financialDelta?: AuditFinancialDelta | null;
  workflowStage?: string | null;
  approvalStatus?: string | null;
  ipAddress?: string | null;
  device?: string | null;
  browser?: string | null;
  deviceContext?: Record<string, unknown>;
  sessionId?: string | null;
  source?: string;
  apiKeyId?: string | null;
  riskLevel?: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  outcomeStatus?: "SUCCESS" | "FAILURE" | "DENIED";
  errorDetails?: Record<string, unknown> | null;
  relatedRecords?: AuditRelatedRecord[];
  evidenceAttachments?: Record<string, unknown>[];
  isAutoFallback?: boolean;
}

// Cache for project names and contract refs
const projectMetaCache = new Map<string, { name: string; orgId: string | null }>();
const contractMetaCache = new Map<string, { contractNo: string; title: string; projectId: string }>();

async function resolveProjectMeta(projectId?: string | null) {
  if (!projectId) return null;
  if (projectMetaCache.has(projectId)) return projectMetaCache.get(projectId)!;
  try {
    const [row] = await db
      .select({ name: projects.name, orgId: projects.organizationId })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (row) {
      projectMetaCache.set(projectId, row);
      return row;
    }
  } catch {
    // ignore
  }
  return null;
}

async function resolveContractMeta(contractId?: string | null) {
  if (!contractId) return null;
  if (contractMetaCache.has(contractId)) return contractMetaCache.get(contractId)!;
  try {
    const [row] = await db
      .select({
        contractNo: subcontractorContracts.contractNo,
        title: subcontractorContracts.title,
        projectId: subcontractorContracts.projectId,
      })
      .from(subcontractorContracts)
      .where(eq(subcontractorContracts.id, contractId))
      .limit(1);
    if (row) {
      contractMetaCache.set(contractId, row);
      return row;
    }
  } catch {
    // ignore
  }
  return null;
}

export function buildDomainAuditDescription(
  entityType: string,
  action: string,
  extra: { from?: string | null; to?: string | null; note?: string | null } = {}
): string {
  const ent = (entityType || "").toLowerCase();
  const act = (action || "").toLowerCase();

  const ENTITY_AR: Record<string, string> = {
    subcontractor_contract: "عقد مقاول باطن",
    contract: "عقد",
    subcontractor_certificate: "مستخلص مقاول باطن (IPC)",
    ipc_certificate: "مستخلص جاري (IPC)",
    payment_order: "أمر دفع مالي",
    bill_request: "طلب فاتورة / مستند صرف",
    chargeback: "خصم محمّل على مقاول باطن",
    fine: "غرامة / حسم مالي",
    purchase_order: "أمر شراء (PO)",
    master_boq_item: "بند جدول كميات رئيسي",
    contract_boq_item: "بند جدول كميات العقد",
    variation_order_item: "بند أمر تغييري (VO)",
  };

  const ACTION_AR: Record<string, string> = {
    created: "إنشاء",
    create: "إنشاء",
    edited: "تعديل بيانات",
    update: "تحديث",
    updated: "تحديث",
    deleted: "حذف",
    delete: "حذف",
    boq_saved: "حفظ وتحديث جدول كميات",
    vo_approved: "اعتماد أمر تغييري (VO) على",
    vo_rejected: "رفض أمر تغييري (VO) على",
    approve: "اعتماد",
    approved: "اعتماد",
    approve_request: "اعتماد طلب",
    accept_request: "قبول واعتماد طلب",
    certify: "تصديق واعتماد",
    reject: "رفض",
    rejected: "رفض",
    decline_request: "رفض طلب",
    submit: "تقديم للمراجعة والاعتماد:",
    submitted: "تقديم",
    request: "تقديم طلب",
    requested: "تقديم طلب",
    originals_requested: "طلب أصول الفواتير لـ",
    pay: "صرف الدفعة المالية لـ",
    paid: "صرف الدفعة المالية لـ",
    receive: "تأكيد استلام",
    received: "تأكيد استلام",
    return: "إعادة للمراجعة:",
    returned: "إعادة للمراجعة:",
    cancel: "إلغاء",
    cancelled: "إلغاء",
    settle: "تسوية وإقفال الحساب الختامي لـ",
    terminate: "إنهاء/فسخ",
    reopen: "إعادة فتح",
    file_added: "إرفاق مستند على",
    file_removed: "حذف مرفق من",
    invoice_added: "إضافة فاتورة إلى",
    invoice_removed: "حذف فاتورة من",
    chargeback_created: "تسجيل خصم محمّل من",
    chargebacks_changed: "تحديث الخصومات المحمّلة على",
    status_changed: "تغيير حالة",
    applied: "تطبيق خصم على مستخلص:",
    released: "إلغاء تحميل خصم من مستخلص:",
    reserved: "حجز غرامة للحسم على مستخلص:",
    recover: "تحصيل/استرداد",
    waiver_request: "طلب إعفاء من",
    waiver_approve: "اعتماد الإعفاء من",
    waiver_reject: "رفض الإعفاء من",
    waiver_withdraw: "سحب طلب الإعفاء من",
    withdraw: "سحب",
    withdraw_request: "سحب طلب",
    convert: "تحويل",
  };

  const STATUS_AR: Record<string, string> = {
    draft: "مسودة",
    active: "نشط",
    requested: "مطلوب",
    request_approved: "معتمد مبدئياً",
    submitted: "مقدم للاعتماد",
    pending_approval: "بانتظار الاعتماد",
    received: "مستلم",
    approved: "معتمد",
    paid: "مدفوع",
    rejected: "مرفوض",
    returned: "معاد للمراجعة",
    cancelled: "ملغى",
    settled: "مسوّى / مقفل",
    terminated: "منتهي / مفسوخ",
    proposed: "مقترح",
    applied: "مطبّق",
    open: "مفتوح",
    recovered: "محصّل",
    waived: "معفى",
  };

  const entLabel = ENTITY_AR[ent] || entityType;
  const actLabel = ACTION_AR[act] || action;

  let statusTransition = "";
  if (extra.from || extra.to) {
    const fromLabel = extra.from ? STATUS_AR[extra.from.toLowerCase()] || extra.from : "—";
    const toLabel = extra.to ? STATUS_AR[extra.to.toLowerCase()] || extra.to : "—";
    statusTransition = extra.from
      ? ` [${fromLabel} ← ${toLabel}]`
      : ` [${toLabel}]`;
  }

  return `${actLabel} ${entLabel}${statusTransition}${extra.note ? ` — ${extra.note}` : ""}`;
}

export function normalizeCanonicalActionType(rawAction?: string | null, entityType?: string | null): string {
  const a = (rawAction || "UPDATE").trim().toUpperCase();
  const ent = (entityType || "").trim().toUpperCase();

  if (["CREATE", "CREATED", "ADD", "ADDED", "FILE_ADDED", "INVOICE_ADDED", "CHARGEBACK_CREATED", "UPLOAD", "UPLOADED"].includes(a)) {
    return "CREATE";
  }
  if (["DELETE", "DELETED", "REMOVE", "REMOVED", "FILE_REMOVED", "INVOICE_REMOVED"].includes(a)) {
    return "DELETE";
  }
  if (["IMPORT", "IMPORTED", "BOQ_SAVED", "BULK_IMPORT"].includes(a)) {
    return "IMPORT";
  }
  if (["EXPORT", "EXPORTED"].includes(a)) {
    return "EXPORT";
  }
  if (["CERTIFY", "CERTIFIED"].includes(a)) {
    return "CERTIFY";
  }
  if (["APPROVE", "APPROVED", "VO_APPROVED", "APPROVE_REQUEST", "ACCEPT_REQUEST", "PAY", "PAID", "WAIVER_APPROVE"].includes(a)) {
    if (ent.includes("CERTIFICATE") && (a === "APPROVE" || a === "APPROVED")) {
      return "CERTIFY";
    }
    return "APPROVE";
  }
  if (["REJECT", "REJECTED", "VO_REJECTED", "DECLINE_REQUEST", "RETURN", "RETURNED", "WAIVER_REJECT"].includes(a)) {
    return "REJECT";
  }
  if (["SUBMIT", "SUBMITTED", "REQUEST", "REQUESTED", "ORIGINALS_REQUESTED", "WAIVER_REQUEST"].includes(a)) {
    return "SUBMIT";
  }
  if (["LOCK", "LOCKED", "SETTLE", "SETTLED", "CLOSE", "CLOSED"].includes(a)) {
    return "LOCK";
  }
  if (["VOID", "VOIDED", "CANCEL", "CANCELLED", "TERMINATE", "TERMINATED", "WITHDRAW", "WITHDRAWN", "WITHDRAW_REQUEST", "WAIVER_WITHDRAW"].includes(a)) {
    return "VOID";
  }
  if (["LOGIN", "LOGIN_SUCCESS"].includes(a)) {
    return "LOGIN";
  }
  if (["LOGOUT"].includes(a)) {
    return "LOGOUT";
  }
  if (["AUTH_CHALLENGE", "LOGIN_FAILED"].includes(a)) {
    return "AUTH_CHALLENGE";
  }
  if (["ACCESS_DENIED", "DENIED", "FORBIDDEN"].includes(a)) {
    return "ACCESS_DENIED";
  }
  if (["CONFIG_CHANGE", "SETTINGS_CHANGED"].includes(a)) {
    return "CONFIG_CHANGE";
  }
  if (["UPDATE", "UPDATED", "EDIT", "EDITED", "STATUS_CHANGED", "CHARGEBACKS_CHANGED", "APPLIED", "RELEASED", "RESERVED", "RECOVER", "RECOVERED", "REOPEN", "RECEIVE", "RECEIVED", "CONVERT", "CONVERTED"].includes(a)) {
    return "UPDATE";
  }
  return a;
}

export async function recordAuditEvent(input: RecordAuditEventInput): Promise<AuditEvent | null> {
  try {
    const ctx = getAuditContext();
    if (ctx && !input.isAutoFallback) {
      ctx.explicitEventRecorded = true;
    }
    const diff = computeAuditDiff(input.beforeState, input.afterState, input.financialDelta);

    let projectId = input.projectId ?? null;
    let projectName = input.projectName ?? null;
    let contractId = input.contractId ?? null;
    let contractRef = input.contractRef ?? null;

    const entUpper = (input.entityType || "").toUpperCase();
    if (!contractId && (entUpper === "CONTRACT" || entUpper === "SUBCONTRACTOR_CONTRACT")) {
      contractId = String(input.entityId);
    }

    if (contractId && (!contractRef || !projectId)) {
      const cMeta = await resolveContractMeta(contractId);
      if (cMeta) {
        contractRef = contractRef || `${cMeta.contractNo} - ${cMeta.title}`;
        projectId = projectId || cMeta.projectId;
      }
    }

    let orgId = input.organizationId ?? ctx?.organizationId ?? null;
    if (projectId && !projectName) {
      const pMeta = await resolveProjectMeta(projectId);
      if (pMeta) {
        projectName = pMeta.name;
        orgId = orgId || pMeta.orgId;
      }
    }

    const effectiveDate =
      input.effectiveBusinessDate instanceof Date
        ? input.effectiveBusinessDate
        : typeof input.effectiveBusinessDate === "string" && input.effectiveBusinessDate
        ? new Date(input.effectiveBusinessDate)
        : null;

    const timestampUtc = input.timestampUtc || new Date();
    const relatedRecords: AuditRelatedRecord[] = [...(input.relatedRecords || [])];

    if (projectId && !relatedRecords.some((r) => r.entityType === "PROJECT" && r.entityId === projectId)) {
      relatedRecords.push({
        entityType: "PROJECT",
        entityId: projectId,
        ref: projectName || projectId,
        role: "PARENT_PROJECT",
      });
    }

    if (contractId && !relatedRecords.some((r) => r.entityType === "CONTRACT" && r.entityId === contractId)) {
      relatedRecords.push({
        entityType: "CONTRACT",
        entityId: contractId,
        ref: contractRef || contractId,
        role: "PARENT_CONTRACT",
      });
    }

    const [inserted] = await db
      .insert(auditEvents)
      .values({
        correlationId: input.correlationId || ctx?.correlationId || crypto.randomUUID(),
        causationId: input.causationId ?? ctx?.causationId ?? null,
        timestampUtc,
        effectiveBusinessDate: effectiveDate && !Number.isNaN(effectiveDate.getTime()) ? effectiveDate : null,
        userId: input.userId || ctx?.userId || "system_service",
        userName: input.userName || ctx?.userName || "System Service",
        actingOnBehalfOfUserId: input.actingOnBehalfOfUserId ?? ctx?.actingOnBehalfOfUserId ?? null,
        userRoleSnapshot: input.userRoleSnapshot || ctx?.userRoleSnapshot || {},
        companyId: input.companyId ?? ctx?.companyId ?? orgId ?? null,
        companyName: input.companyName ?? ctx?.companyName ?? null,
        organizationId: orgId,
        projectId,
        projectName,
        contractId,
        contractRef,
        module: input.module,
        entityType: input.entityType,
        entityId: String(input.entityId),
        entityDisplayRef: input.entityDisplayRef || contractRef || String(input.entityId),
        actionType: normalizeCanonicalActionType(input.actionType, input.entityType),
        eventCategory: input.eventCategory,
        eventCode: input.eventCode,
        description: input.description,
        beforeState: diff.beforeState,
        afterState: diff.afterState,
        changedFields: input.changedFields && input.changedFields.length > 0 ? input.changedFields : diff.changedFields,
        financialDelta: diff.financialDelta,
        workflowStage: input.workflowStage ?? null,
        approvalStatus: input.approvalStatus ?? null,
        ipAddress: input.ipAddress ?? ctx?.ipAddress ?? null,
        device: input.device ?? ctx?.device ?? null,
        browser: input.browser ?? ctx?.browser ?? null,
        deviceContext: input.deviceContext || ctx?.deviceContext || {},
        sessionId: input.sessionId ?? ctx?.sessionId ?? null,
        source: input.source || ctx?.source || "WEB_UI",
        apiKeyId: input.apiKeyId ?? ctx?.apiKeyId ?? null,
        riskLevel: input.riskLevel || "LOW",
        outcomeStatus: input.outcomeStatus || "SUCCESS",
        errorDetails: input.errorDetails ?? null,
        relatedRecords,
        evidenceAttachments: input.evidenceAttachments || [],
      })
      .returning();

    if (inserted) {
      const linksToInsert = [
        {
          eventId: inserted.id,
          timestampUtc: inserted.timestampUtc,
          companyId: inserted.companyId,
          projectId: inserted.projectId,
          contractId: inserted.contractId,
          linkedEntityType: inserted.entityType,
          linkedEntityId: inserted.entityId,
          linkedEntityRef: inserted.entityDisplayRef,
          relationshipRole: "PRIMARY",
          eventCategory: inserted.eventCategory,
          eventCode: inserted.eventCode,
          riskLevel: inserted.riskLevel,
        },
        ...relatedRecords
          .filter((r) => !(r.entityType === inserted.entityType && r.entityId === inserted.entityId))
          .map((r) => ({
            eventId: inserted.id,
            timestampUtc: inserted.timestampUtc,
            companyId: inserted.companyId,
            projectId: inserted.projectId,
            contractId: inserted.contractId,
            linkedEntityType: r.entityType,
            linkedEntityId: String(r.entityId),
            linkedEntityRef: r.ref || String(r.entityId),
            relationshipRole: r.role || "RELATED",
            eventCategory: inserted.eventCategory,
            eventCode: inserted.eventCode,
            riskLevel: inserted.riskLevel,
          })),
      ];

      if (linksToInsert.length > 0) {
        await db.insert(auditEntityLinks).values(linksToInsert);
      }
    }

    return inserted ?? null;
  } catch (err) {
    console.error("[AuditService] Failed to record audit event:", err);
    return null;
  }
}

// ============================================================================
// 4. AUTOMATIC SCHEMA & HISTORICAL BACKFILL INITIALIZER (P1 - 1.1 & 1.4)
// ============================================================================

let initialized = false;

export async function ensureAuditTablesAndBackfill(): Promise<void> {
  if (initialized) return;
  initialized = true;
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS audit_events (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        chain_sequence SERIAL,
        correlation_id VARCHAR(64) NOT NULL,
        causation_id VARCHAR(64),
        timestamp_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        effective_business_date TIMESTAMPTZ,
        user_id VARCHAR(64) NOT NULL,
        user_name TEXT NOT NULL,
        acting_on_behalf_of_user_id VARCHAR(64),
        user_role_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
        company_id VARCHAR(64),
        company_name TEXT,
        organization_id VARCHAR(64),
        project_id VARCHAR(64),
        project_name TEXT,
        contract_id VARCHAR(64),
        contract_ref TEXT,
        module VARCHAR(64) NOT NULL,
        entity_type VARCHAR(64) NOT NULL,
        entity_id VARCHAR(128) NOT NULL,
        entity_display_ref TEXT,
        action_type VARCHAR(32) NOT NULL,
        event_category VARCHAR(32) NOT NULL,
        event_code VARCHAR(128) NOT NULL,
        description TEXT NOT NULL,
        before_state JSONB,
        after_state JSONB,
        changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
        financial_delta JSONB,
        workflow_stage VARCHAR(64),
        approval_status VARCHAR(32),
        ip_address VARCHAR(64),
        device VARCHAR(128),
        browser VARCHAR(128),
        device_context JSONB NOT NULL DEFAULT '{}'::jsonb,
        session_id VARCHAR(128),
        source VARCHAR(32) NOT NULL DEFAULT 'WEB_UI',
        api_key_id VARCHAR(64),
        risk_level VARCHAR(16) NOT NULL DEFAULT 'LOW',
        outcome_status VARCHAR(16) NOT NULL DEFAULT 'SUCCESS',
        error_details JSONB,
        related_records JSONB NOT NULL DEFAULT '[]'::jsonb,
        evidence_attachments JSONB NOT NULL DEFAULT '[]'::jsonb
      );
    `);

    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS audit_entity_links (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id VARCHAR(64) NOT NULL,
        timestamp_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        company_id VARCHAR(64),
        project_id VARCHAR(64),
        contract_id VARCHAR(64),
        linked_entity_type VARCHAR(64) NOT NULL,
        linked_entity_id VARCHAR(128) NOT NULL,
        linked_entity_ref TEXT,
        relationship_role VARCHAR(32) NOT NULL,
        event_category VARCHAR(32) NOT NULL,
        event_code VARCHAR(128) NOT NULL,
        risk_level VARCHAR(16) NOT NULL DEFAULT 'LOW'
      );
    `);

    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_audit_events_project_time ON audit_events (project_id, timestamp_utc DESC);`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_audit_events_contract_time ON audit_events (contract_id, timestamp_utc DESC);`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_audit_events_user_time ON audit_events (user_id, timestamp_utc DESC);`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_audit_events_entity_time ON audit_events (entity_type, entity_id, timestamp_utc DESC);`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_audit_events_correlation ON audit_events (correlation_id);`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_audit_events_category_risk ON audit_events (event_category, risk_level, timestamp_utc DESC);`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_audit_events_module_time ON audit_events (module, timestamp_utc DESC);`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_audit_entity_links_lookup ON audit_entity_links (linked_entity_type, linked_entity_id, timestamp_utc DESC);`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_audit_entity_links_event ON audit_entity_links (event_id);`);

    // Backfill historical records from legacy tables if audit_events is empty
    const countRes = await db.execute(sql`SELECT COUNT(*)::int AS cnt FROM audit_events;`);
    const existingCount = Number((countRes as any).rows?.[0]?.cnt ?? 0);

    if (existingCount === 0) {
      console.log("[AuditService] Backfilling historical records into audit_events...");

      // 1. Backfill from activities
      await db.execute(sql`
        INSERT INTO audit_events (
          id, correlation_id, timestamp_utc, user_id, user_name,
          project_id, project_name, organization_id, company_id, company_name,
          module, entity_type, entity_id, entity_display_ref,
          action_type, event_category, event_code, description,
          source, risk_level, outcome_status
        )
        SELECT
          'act_' || a.id,
          gen_random_uuid()::text,
          COALESCE(a.created_at::timestamptz, NOW()),
          COALESCE(a.user_id, 'system'),
          COALESCE(a.user_name, 'System'),
          a.project_id,
          p.name,
          p.organization_id,
          p.organization_id,
          COALESCE(o.name_arabic, o.name),
          CASE
            WHEN a.type = 'document_added' THEN 'DOCUMENTS'
            WHEN a.type IN ('approval_request', 'status_changed', 'inspection_request') THEN 'WORKFLOWS_APPROVALS'
            WHEN a.type = 'progress_updated' THEN 'PROGRESS_CERTIFICATES'
            ELSE 'PROJECTS'
          END,
          CASE
            WHEN a.request_id IS NOT NULL THEN 'WORKFLOW_REQUEST'
            WHEN a.type = 'document_added' THEN 'DOCUMENT'
            ELSE 'PROJECT_ACTIVITY'
          END,
          COALESCE(a.request_id, a.id),
          COALESCE(a.activity_code, a.title),
          CASE
            WHEN a.type = 'document_added' THEN 'CREATE'
            WHEN a.type = 'approval_request' THEN 'APPROVE'
            WHEN a.type = 'status_changed' THEN 'UPDATE'
            ELSE 'CREATE'
          END,
          CASE
            WHEN a.type = 'document_added' THEN 'TECHNICAL'
            WHEN a.type IN ('approval_request', 'status_changed', 'inspection_request') THEN 'WORKFLOW'
            WHEN a.type = 'progress_updated' THEN 'CERTIFICATE'
            ELSE 'PROJECT'
          END,
          'LEGACY.ACTIVITY.' || UPPER(REPLACE(COALESCE(a.type, 'GENERAL'), ' ', '_')),
          COALESCE(a.title || COALESCE(' — ' || a.description, ''), 'System Event'),
          'LEGACY_MIGRATION',
          CASE
            WHEN a.type IN ('approval_request', 'status_changed') THEN 'MEDIUM'
            ELSE 'LOW'
          END,
          'SUCCESS'
        FROM activities a
        LEFT JOIN projects p ON p.id = a.project_id
        LEFT JOIN organizations o ON o.id = p.organization_id
        ON CONFLICT (id) DO NOTHING;
      `);

      // 2. Backfill from payment_activity
      await db.execute(sql`
        INSERT INTO audit_events (
          id, correlation_id, timestamp_utc, user_id, user_name,
          project_id, project_name, organization_id, company_id, company_name,
          module, entity_type, entity_id, entity_display_ref,
          action_type, event_category, event_code, description,
          before_state, after_state, changed_fields, approval_status,
          source, risk_level, outcome_status
        )
        SELECT
          'payact_' || pa.id,
          gen_random_uuid()::text,
          COALESCE(pa.created_at::timestamptz, NOW()),
          COALESCE(pa.user_id, 'system'),
          COALESCE(u.full_name_arabic, u.full_name, 'System'),
          pa.project_id,
          p.name,
          p.organization_id,
          p.organization_id,
          COALESCE(o.name_arabic, o.name),
          CASE
            WHEN pa.entity_type = 'subcontractor_certificate' THEN 'INTERIM_PAYMENT_CERTIFICATES'
            WHEN pa.entity_type = 'payment_order' THEN 'PAYMENT_APPLICATIONS'
            WHEN pa.entity_type = 'bill_request' THEN 'INVOICES'
            ELSE 'FINANCIAL_PAYMENTS'
          END,
          UPPER(pa.entity_type),
          pa.entity_id,
          UPPER(pa.entity_type) || ' #' || SUBSTRING(pa.entity_id FROM 1 FOR 8),
          UPPER(pa.action),
          CASE
            WHEN pa.entity_type = 'subcontractor_certificate' THEN 'CERTIFICATE'
            ELSE 'FINANCIAL'
          END,
          'FINANCIAL.' || UPPER(pa.entity_type) || '.' || UPPER(pa.action),
          'عملية مالية (' || pa.action || ') على ' || pa.entity_type || COALESCE(' — ' || pa.note, ''),
          CASE WHEN pa.from_status IS NOT NULL THEN jsonb_build_object('status', pa.from_status) ELSE NULL END,
          CASE WHEN pa.to_status IS NOT NULL THEN jsonb_build_object('status', pa.to_status) ELSE NULL END,
          CASE
            WHEN pa.from_status IS NOT NULL OR pa.to_status IS NOT NULL THEN
              jsonb_build_array(jsonb_build_object(
                'path', 'status',
                'label', 'الحالة (Status)',
                'old', pa.from_status,
                'new', pa.to_status,
                'origin', 'USER_INPUT',
                'visibility', 'PUBLIC_CONTRACTUAL'
              ))
            ELSE '[]'::jsonb
          END,
          UPPER(COALESCE(pa.to_status, pa.action)),
          'LEGACY_MIGRATION',
          CASE
            WHEN pa.action IN ('approve', 'pay', 'reject') THEN 'CRITICAL'
            ELSE 'HIGH'
          END,
          'SUCCESS'
        FROM payment_activity pa
        LEFT JOIN users u ON u.id = pa.user_id
        LEFT JOIN projects p ON p.id = pa.project_id
        LEFT JOIN organizations o ON o.id = p.organization_id
        ON CONFLICT (id) DO NOTHING;
      `);

      // 3. Backfill from progress_cell_logs
      await db.execute(sql`
        INSERT INTO audit_events (
          id, correlation_id, timestamp_utc, user_id, user_name,
          project_id, project_name, organization_id, company_id, company_name,
          module, entity_type, entity_id, entity_display_ref,
          action_type, event_category, event_code, description,
          before_state, after_state, changed_fields,
          source, risk_level, outcome_status
        )
        SELECT
          'pcell_' || pcl.id,
          gen_random_uuid()::text,
          COALESCE(pcl.changed_at::timestamptz, NOW()),
          COALESCE(pcl.changed_by, 'system'),
          COALESCE(u.full_name_arabic, u.full_name, 'System'),
          pcl.project_id,
          p.name,
          p.organization_id,
          p.organization_id,
          COALESCE(o.name_arabic, o.name),
          'PROGRESS_CERTIFICATES',
          'PROGRESS_WBS_CELL',
          COALESCE(pcl.node_id, pcl.id),
          COALESCE('WBS ' || pcl.node_code, 'Progress Cell'),
          'UPDATE',
          'CERTIFICATE',
          'PROGRESS.MEASUREMENT.PERCENT_UPDATED',
          'تحديث نسبة الإنجاز للبند ' || COALESCE(pcl.node_code, '') || ' من ' || COALESCE(pcl.old_percent::text, '0') || '% إلى ' || COALESCE(pcl.new_percent::text, '0') || '%' || COALESCE(' (' || pcl.reason || ')', ''),
          jsonb_build_object('percent', pcl.old_percent, 'source', pcl.source),
          jsonb_build_object('percent', pcl.new_percent, 'source', pcl.source, 'requestNumber', pcl.request_number),
          jsonb_build_array(jsonb_build_object(
            'path', 'percent',
            'label', 'نسبة الإنجاز % (Progress %)',
            'old', pcl.old_percent,
            'new', pcl.new_percent,
            'origin', 'USER_INPUT',
            'visibility', 'PUBLIC_CONTRACTUAL'
          )),
          'LEGACY_MIGRATION',
          'MEDIUM',
          'SUCCESS'
        FROM progress_cell_logs pcl
        LEFT JOIN users u ON u.id = pcl.changed_by
        LEFT JOIN projects p ON p.id = pcl.project_id
        LEFT JOIN organizations o ON o.id = p.organization_id
        ON CONFLICT (id) DO NOTHING;
      `);

      // 4. Populate audit_entity_links for backfilled rows
      await db.execute(sql`
        INSERT INTO audit_entity_links (
          event_id, timestamp_utc, company_id, project_id, contract_id,
          linked_entity_type, linked_entity_id, linked_entity_ref,
          relationship_role, event_category, event_code, risk_level
        )
        SELECT
          id, timestamp_utc, company_id, project_id, contract_id,
          entity_type, entity_id, entity_display_ref,
          'PRIMARY', event_category, event_code, risk_level
        FROM audit_events
        ON CONFLICT DO NOTHING;
      `);

      console.log("[AuditService] Backfill complete.");
    }

    // Always normalize any legacy non-canonical action_type values in audit_events
    await db.execute(sql`
      UPDATE audit_events
      SET action_type = CASE
        WHEN action_type IN ('CREATED', 'FILE_ADDED', 'INVOICE_ADDED', 'CHARGEBACK_CREATED', 'ADDED', 'UPLOADED') THEN 'CREATE'
        WHEN action_type IN ('DELETED', 'FILE_REMOVED', 'INVOICE_REMOVED', 'REMOVED') THEN 'DELETE'
        WHEN action_type IN ('BOQ_SAVED', 'IMPORTED') THEN 'IMPORT'
        WHEN action_type IN ('EXPORTED') THEN 'EXPORT'
        WHEN action_type IN ('APPROVE', 'APPROVED') AND (entity_type ILIKE '%CERTIFICATE%' OR event_category = 'CERTIFICATE') THEN 'CERTIFY'
        WHEN action_type IN ('APPROVED', 'VO_APPROVED', 'APPROVE_REQUEST', 'ACCEPT_REQUEST', 'PAY', 'PAID', 'WAIVER_APPROVE') THEN 'APPROVE'
        WHEN action_type IN ('REJECTED', 'VO_REJECTED', 'DECLINE_REQUEST', 'RETURN', 'RETURNED', 'WAIVER_REJECT') THEN 'REJECT'
        WHEN action_type IN ('SUBMITTED', 'REQUEST', 'REQUESTED', 'ORIGINALS_REQUESTED', 'WAIVER_REQUEST') THEN 'SUBMIT'
        WHEN action_type IN ('SETTLE', 'SETTLED', 'LOCKED', 'CLOSED') THEN 'LOCK'
        WHEN action_type IN ('TERMINATE', 'TERMINATED', 'CANCEL', 'CANCELLED', 'WITHDRAW', 'WITHDRAWN', 'WITHDRAW_REQUEST', 'WAIVER_WITHDRAW', 'VOIDED') THEN 'VOID'
        WHEN action_type IN ('EDITED', 'UPDATED', 'STATUS_CHANGED', 'CHARGEBACKS_CHANGED', 'APPLIED', 'RELEASED', 'RESERVED', 'RECOVER', 'RECOVERED', 'REOPEN', 'RECEIVE', 'RECEIVED', 'CONVERT', 'CONVERTED') THEN 'UPDATE'
        ELSE action_type
      END
      WHERE action_type NOT IN (
        'CREATE', 'UPDATE', 'DELETE', 'APPROVE', 'CERTIFY', 'REJECT', 'SUBMIT',
        'IMPORT', 'EXPORT', 'LOCK', 'VOID', 'LOGIN', 'LOGOUT',
        'AUTH_CHALLENGE', 'ACCESS_DENIED', 'CONFIG_CHANGE'
      );
    `);

    // Backfill contract_id and contract_ref on existing audit_events where missing
    await db.execute(sql`
      -- 1. Direct contract records (entity_type = SUBCONTRACTOR_CONTRACT or CONTRACT)
      UPDATE audit_events ae
      SET
        contract_id = sc.id,
        contract_ref = sc.contract_no || ' - ' || sc.title,
        module = CASE
          WHEN ae.event_code ILIKE '%BOQ_SAVED%' THEN 'SUBCONTRACTOR_BOQ'
          WHEN ae.event_code ILIKE '%VO_%' THEN 'VARIATIONS_VO'
          ELSE 'CONTRACTS'
        END,
        event_category = CASE
          WHEN ae.event_code ILIKE '%BOQ_SAVED%' THEN 'BOQ'
          WHEN ae.event_code ILIKE '%VO_%' THEN 'VARIATION'
          ELSE 'CONTRACT'
        END
      FROM subcontractor_contracts sc
      WHERE ae.contract_id IS NULL
        AND (ae.entity_id = sc.id OR ae.entity_type IN ('CONTRACT', 'SUBCONTRACTOR_CONTRACT') AND ae.entity_id = sc.id);
    `);

    await db.execute(sql`
      -- 2. Subcontractor certificates linked to a contract (directly or via single subcontractor contract in same project)
      UPDATE audit_events ae
      SET
        contract_id = sc.id,
        contract_ref = sc.contract_no || ' - ' || sc.title
      FROM payment_subcontractor_certificates cert
      JOIN subcontractor_contracts sc
        ON sc.id = cert.contract_id
        OR (cert.contract_id IS NULL AND sc.project_id = cert.project_id AND sc.subcontractor_id = cert.subcontractor_id)
      WHERE ae.contract_id IS NULL
        AND ae.entity_id = cert.id;
    `);

    await db.execute(sql`
      -- 3. Payment orders linked to a subcontractor contract or certificate
      UPDATE audit_events ae
      SET
        contract_id = sc.id,
        contract_ref = sc.contract_no || ' - ' || sc.title
      FROM payment_orders po
      LEFT JOIN payment_subcontractor_certificates cert ON cert.id = po.subcontractor_certificate_id
      JOIN subcontractor_contracts sc
        ON sc.id = po.subcontractor_contract_id
        OR sc.id = cert.contract_id
        OR (po.subcontractor_contract_id IS NULL AND po.subcontractor_id IS NOT NULL AND sc.project_id = po.project_id AND sc.subcontractor_id = po.subcontractor_id)
      WHERE ae.contract_id IS NULL
        AND ae.entity_id = po.id;
    `);

    await db.execute(sql`
      -- 4. Subcontractor BOQ / Variation items linked to a contract
      UPDATE audit_events ae
      SET
        contract_id = sc.id,
        contract_ref = sc.contract_no || ' - ' || sc.title
      FROM subcontractor_contract_boq_items boq
      JOIN subcontractor_contracts sc ON sc.id = boq.contract_id
      WHERE ae.contract_id IS NULL
        AND ae.entity_id = boq.id;
    `);

    // 5. Replace legacy static 'عملية مالية (...) على ...' descriptions with translated domain descriptions
    await db.execute(sql`
      UPDATE audit_events
      SET description =
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
          description,
          'عملية مالية (created) على', 'إنشاء'
        ), 'عملية مالية (edited) على', 'تعديل بيانات'
        ), 'عملية مالية (deleted) على', 'حذف'
        ), 'عملية مالية (boq_saved) على', 'حفظ وتحديث جدول كميات'
        ), 'عملية مالية (vo_approved) على', 'اعتماد أمر تغييري (VO) على'
        ), 'عملية مالية (vo_rejected) على', 'رفض أمر تغييري (VO) على'
        ), 'عملية مالية (approve) على', 'اعتماد'
        ), 'عملية مالية (approve_request) على', 'اعتماد طلب'
        ), 'عملية مالية (accept_request) على', 'قبول واعتماد طلب'
        ), 'عملية مالية (reject) على', 'رفض'
        ), 'عملية مالية (decline_request) على', 'رفض طلب'
        ), 'عملية مالية (submit) على', 'تقديم للمراجعة والاعتماد:'
        ), 'عملية مالية (requested) على', 'تقديم طلب'
        ), 'عملية مالية (pay) على', 'صرف الدفعة المالية لـ'
        ), 'عملية مالية (settle) على', 'تسوية وإقفال الحساب الختامي لـ'
        ), 'عملية مالية (terminate) على', 'إنهاء/فسخ'
        ), 'عملية مالية (reopen) على', 'إعادة فتح'
        ), 'عملية مالية (file_added) على', 'إرفاق مستند على'
        ), 'عملية مالية (file_removed) على', 'حذف مرفق من'
        ), 'عملية مالية (invoice_added) على', 'إضافة فاتورة إلى'
        )
      WHERE description LIKE 'عملية مالية (%';
    `);

    await db.execute(sql`
      UPDATE audit_events
      SET description =
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
        REPLACE(
          description,
          'subcontractor_contract', 'عقد مقاول باطن'
        ), 'subcontractor_certificate', 'مستخلص مقاول باطن (IPC)'
        ), 'payment_order', 'أمر دفع مالي'
        ), 'bill_request', 'طلب فاتورة / مستند صرف'
        ), 'chargeback', 'خصم محمّل على مقاول باطن'
        ), 'fine', 'غرامة / حسم مالي'
        )
      WHERE description ~ '(subcontractor_contract|subcontractor_certificate|payment_order|bill_request|chargeback|fine)';
    `);
  } catch (err) {
    console.error("[AuditService] Error ensuring audit tables:", err);
  }
}
