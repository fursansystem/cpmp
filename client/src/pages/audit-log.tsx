import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useLanguage } from "@/lib/language-provider";
import {
  ShieldAlert,
  Search,
  Filter,
  RotateCcw,
  Download,
  Eye,
  Clock,
  Building2,
  UserCheck,
  FileSpreadsheet,
  GitCompare,
  Network,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Globe,
  Laptop,
  DollarSign,
  Layers,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
  Link2,
  History,
  FileText,
  X,
  Minimize2,
  Maximize2,
  Sparkles,
} from "lucide-react";
import type { AuditEvent, AuditChangedField, AuditRelatedRecord } from "@shared/schema";

interface AuditFacetsResponse {
  projects: { id: string; name: string }[];
  companies: { id: string; name: string; nameEn: string }[];
  contracts: { id: string; label: string; projectId: string }[];
  users: { id: string; name: string; role: string }[];
  modules: string[];
  eventCategories: string[];
  eventCodes: string[];
  entityTypes: string[];
  actionTypes: string[];
  workflowStages: string[];
  approvalStatuses: string[];
}

interface AuditQueryResponse {
  items: AuditEvent[];
  pagination: {
    page: number;
    pageSize: number;
    totalCount: number;
    totalPages: number;
  };
  stats: {
    totalCount: number;
    criticalCount: number;
    highRiskCount: number;
    failedOrDeniedCount: number;
    financialEventsCount: number;
  };
}

interface SingleAuditEventResponse {
  event: AuditEvent;
  correlatedEvents: AuditEvent[];
}

const CATEGORY_LABELS_AR: Record<string, string> = {
  USER: "المستخدمون والهوية",
  PROJECT: "حوكمة المشاريع",
  CONTRACT: "العقود والمناقصات",
  BOQ: "جداول الكميات (BOQ)",
  VARIATION: "الأوامر التغييرية (VO)",
  CERTIFICATE: "المستخلصات وشهادات الإنجاز",
  FINANCIAL: "المالية والمدفوعات",
  WORKFLOW: "سير العمل والاعتمادات",
  TECHNICAL: "الوثائق والمراسلات الفنية",
  SECURITY: "الأمن والرقابة",
  SYSTEM: "النظام والتكامل",
};

const MODULE_LABELS_AR: Record<string, string> = {
  USERS_ROLES: "المستخدمون والأدوار",
  COMPANIES_ORGANIZATIONS: "الشركات والمنظمات",
  PROJECTS: "المشاريع",
  CONTRACTS: "العقود",
  MASTER_BOQ: "جدول الكميات الرئيسي (Master BOQ)",
  SUBCONTRACTOR_BOQ: "جدول كميات مقاولي الباطن",
  VARIATIONS_VO: "الأوامر التغييرية (Variations)",
  PROGRESS_CERTIFICATES: "شهادات الإنجاز ومصفوفة التقدم",
  INTERIM_PAYMENT_CERTIFICATES: "المستخلصات الجارية (IPCs)",
  PAYMENT_APPLICATIONS: "أوامر وطلبات الدفع",
  INVOICES: "الفواتير والمطالبات",
  FINANCIAL_PAYMENTS: "العمليات المالية والخصومات",
  PROCUREMENT: "المشتريات والعطاءات",
  PURCHASE_ORDERS: "أوامر الشراء (POs)",
  VENDORS: "الموردون ومقاولو الباطن",
  WORKFLOWS_APPROVALS: "مسارات العمل والاعتمادات",
  DOCUMENTS: "الوثائق والمخططات",
  API_INTEGRATIONS: "تكاملات ERP و Webhooks",
  SETTINGS_CONFIGURATION: "الإعدادات والتهيئة",
};

const ACTION_LABELS_AR: Record<string, string> = {
  CREATE: "إنشاء (CREATE)",
  UPDATE: "تعديل (UPDATE)",
  DELETE: "حذف (DELETE)",
  APPROVE: "اعتماد (APPROVE)",
  CERTIFY: "تصديق (CERTIFY)",
  REJECT: "رفض (REJECT)",
  SUBMIT: "تقديم (SUBMIT)",
  IMPORT: "استيراد جماعي (IMPORT)",
  EXPORT: "تصدير (EXPORT)",
  LOCK: "إقفال (LOCK)",
  VOID: "إلغاء (VOID)",
  LOGIN: "تسجيل دخول (LOGIN)",
  LOGOUT: "تسجيل خروج (LOGOUT)",
  AUTH_CHALLENGE: "فشل مصادقة (AUTH_CHALLENGE)",
  ACCESS_DENIED: "رفض وصول (ACCESS_DENIED)",
  CONFIG_CHANGE: "تغيير إعدادات (CONFIG_CHANGE)",
};

const ENTITY_TYPE_LABELS: Record<string, { ar: string; en: string }> = {
  SUBCONTRACTOR_CONTRACT: { ar: "عقد مقاول باطن", en: "Subcontractor Contract" },
  CONTRACT: { ar: "عقد", en: "Contract" },
  SUBCONTRACTOR_CERTIFICATE: { ar: "مستخلص مقاول باطن (IPC)", en: "Subcontractor Certificate (IPC)" },
  IPC_CERTIFICATE: { ar: "مستخلص جاري (IPC)", en: "Interim Payment Certificate (IPC)" },
  PAYMENT_ORDER: { ar: "أمر دفع مالي", en: "Payment Order" },
  BILL_REQUEST: { ar: "طلب فاتورة / مستند صرف", en: "Bill / Invoice Request" },
  INVOICE_BILL_REQUEST: { ar: "فاتورة / مطالبة مالية", en: "Invoice / Bill Request" },
  CHARGEBACK: { ar: "خصم محمّل على مقاول باطن", en: "Subcontractor Chargeback" },
  SUBCONTRACTOR_CHARGEBACK: { ar: "خصم محمّل على مقاول باطن", en: "Subcontractor Chargeback" },
  FINE: { ar: "غرامة / حسم مالي", en: "Fine / Financial Deduction" },
  PAYMENT_FINE: { ar: "غرامة / حسم مالي", en: "Fine / Financial Deduction" },
  MASTER_BOQ_ITEM: { ar: "بند جدول كميات رئيسي", en: "Master BOQ Item" },
  CONTRACT_BOQ_ITEM: { ar: "بند جدول كميات العقد", en: "Contract BOQ Item" },
  VARIATION_ORDER_ITEM: { ar: "بند أمر تغييري (VO)", en: "Variation Order (VO) Item" },
  PROGRESS_WBS_CELL: { ar: "خلية نسبة إنجاز (WBS)", en: "WBS Progress Cell" },
  PROGRESS_WBS_MATRIX: { ar: "مصفوفة نسب الإنجاز (WBS)", en: "WBS Progress Matrix" },
  PURCHASE_ORDER: { ar: "أمر شراء (PO)", en: "Purchase Order (PO)" },
  TENDER_RFQ: { ar: "طلب عرض أسعار (RFQ)", en: "Tender / RFQ" },
  VENDOR: { ar: "مورد / مقاول باطن", en: "Vendor / Subcontractor" },
  WORKFLOW_REQUEST: { ar: "طلب في مسار العمل", en: "Workflow Request" },
  REQUEST_REVISION: { ar: "مراجعة طلب اعتماد", en: "Request Revision" },
  DOCUMENT: { ar: "وثيقة / مخطط هندسي", en: "Document / Drawing" },
  PROJECT: { ar: "مشروع", en: "Project" },
  PROJECT_ACTIVITY: { ar: "نشاط مشروع", en: "Project Activity" },
  ORGANIZATION: { ar: "شركة / منظمة", en: "Company / Organization" },
  USER: { ar: "حساب مستخدم", en: "User Account" },
  USER_SESSION: { ar: "جلسة مصادقة", en: "User Session" },
  ROLE_PERMISSION: { ar: "دور وصلاحيات", en: "Role & Permissions" },
  ERP_WEBHOOK_INTEGRATION: { ar: "تكامل ERP / Webhook", en: "ERP / Webhook Integration" },
  SYSTEM_RECORD: { ar: "سجل نظام", en: "System Record" },
};

const RAW_ACTION_VERBS: Record<string, { ar: string; en: string }> = {
  CREATED: { ar: "إنشاء", en: "Created" },
  CREATE: { ar: "إنشاء", en: "Created" },
  EDITED: { ar: "تعديل بيانات", en: "Updated" },
  UPDATE: { ar: "تحديث", en: "Updated" },
  UPDATED: { ar: "تحديث", en: "Updated" },
  DELETED: { ar: "حذف", en: "Deleted" },
  DELETE: { ar: "حذف", en: "Deleted" },
  BOQ_SAVED: { ar: "حفظ وتحديث جدول كميات", en: "Saved & Updated BOQ for" },
  IMPORT: { ar: "استيراد وتحديث جماعي لـ", en: "Bulk Imported" },
  EXPORT: { ar: "تصدير بيانات", en: "Exported" },
  VO_APPROVED: { ar: "اعتماد أمر تغييري (VO) على", en: "Approved Variation Order (VO) on" },
  VO_REJECTED: { ar: "رفض أمر تغييري (VO) على", en: "Rejected Variation Order (VO) on" },
  APPROVE: { ar: "اعتماد", en: "Approved" },
  APPROVED: { ar: "اعتماد", en: "Approved" },
  APPROVE_REQUEST: { ar: "اعتماد طلب", en: "Approved Request for" },
  ACCEPT_REQUEST: { ar: "قبول واعتماد طلب", en: "Accepted & Approved Request for" },
  CERTIFY: { ar: "تصديق واعتماد", en: "Certified" },
  CERTIFIED_BY_CONSULTANT: { ar: "تصديق الاستشاري على", en: "Consultant Certified" },
  REJECT: { ar: "رفض", en: "Rejected" },
  REJECTED: { ar: "رفض", en: "Rejected" },
  DECLINE_REQUEST: { ar: "رفض طلب", en: "Declined Request for" },
  SUBMIT: { ar: "تقديم للمراجعة والاعتماد:", en: "Submitted for Approval:" },
  SUBMITTED: { ar: "تقديم", en: "Submitted" },
  REQUEST: { ar: "تقديم طلب", en: "Requested" },
  REQUESTED: { ar: "تقديم طلب", en: "Requested" },
  ORIGINALS_REQUESTED: { ar: "طلب أصول الفواتير لـ", en: "Requested Original Invoices for" },
  PAY: { ar: "صرف الدفعة المالية لـ", en: "Disbursed Payment for" },
  PAID: { ar: "صرف الدفعة المالية لـ", en: "Disbursed Payment for" },
  RECEIVE: { ar: "تأكيد استلام", en: "Received" },
  RECEIVED: { ar: "تأكيد استلام", en: "Received" },
  RETURN: { ar: "إعادة للمراجعة:", en: "Returned for Revision:" },
  RETURNED: { ar: "إعادة للمراجعة:", en: "Returned for Revision:" },
  CANCEL: { ar: "إلغاء", en: "Cancelled" },
  CANCELLED: { ar: "إلغاء", en: "Cancelled" },
  VOID: { ar: "إلغاء", en: "Voided" },
  SETTLE: { ar: "تسوية وإقفال الحساب الختامي لـ", en: "Settled & Closed Final Account for" },
  LOCK: { ar: "إقفال", en: "Locked / Closed" },
  TERMINATE: { ar: "إنهاء / فسخ", en: "Terminated" },
  REOPEN: { ar: "إعادة فتح", en: "Reopened" },
  FILE_ADDED: { ar: "إرفاق مستند على", en: "Attached Document to" },
  FILE_REMOVED: { ar: "حذف مرفق من", en: "Removed Attachment from" },
  INVOICE_ADDED: { ar: "إضافة فاتورة إلى", en: "Added Invoice to" },
  INVOICE_REMOVED: { ar: "حذف فاتورة من", en: "Removed Invoice from" },
  CHARGEBACK_CREATED: { ar: "تسجيل خصم محمّل من", en: "Created Subcontractor Chargeback from" },
  CHARGEBACKS_CHANGED: { ar: "تحديث الخصومات المحمّلة على", en: "Updated Chargeback Deductions on" },
  STATUS_CHANGED: { ar: "تغيير حالة", en: "Changed Status of" },
  PERCENT_UPDATED: { ar: "تحديث نسبة الإنجاز في", en: "Updated Progress Percentage in" },
  APPLIED: { ar: "تطبيق خصم على مستخلص:", en: "Applied Deduction to Certificate:" },
  RELEASED: { ar: "إلغاء تحميل خصم من مستخلص:", en: "Released Deduction from Certificate:" },
  RESERVED: { ar: "حجز غرامة للحسم على مستخلص:", en: "Reserved Fine on Certificate:" },
  RECOVER: { ar: "تحصيل / استرداد", en: "Recovered" },
  WAIVER_REQUEST: { ar: "طلب إعفاء من", en: "Requested Waiver for" },
  WAIVER_APPROVE: { ar: "اعتماد الإعفاء من", en: "Approved Waiver for" },
  WAIVER_REJECT: { ar: "رفض الإعفاء من", en: "Rejected Waiver for" },
  WAIVER_WITHDRAW: { ar: "سحب طلب الإعفاء من", en: "Withdrew Waiver Request for" },
  WITHDRAW: { ar: "سحب", en: "Withdrew" },
  WITHDRAW_REQUEST: { ar: "سحب طلب", en: "Withdrew Request for" },
  CONVERT: { ar: "تحويل", en: "Converted" },
  LOGIN: { ar: "تسجيل دخول ناجح", en: "User Logged In" },
  LOGOUT: { ar: "تسجيل خروج", en: "User Logged Out" },
  AUTH_CHALLENGE: { ar: "محاولة تسجيل دخول فاشلة", en: "Failed Login Attempt" },
  ACCESS_DENIED: { ar: "محاولة وصول مرفوضة أمنياً", en: "Unauthorized Access Attempt Blocked" },
  CONFIG_CHANGE: { ar: "تغيير إعدادات النظام", en: "Changed System Configuration" },
};

const STATUS_TRANSLATIONS: Record<string, { ar: string; en: string }> = {
  draft: { ar: "مسودة", en: "Draft" },
  active: { ar: "نشط", en: "Active" },
  requested: { ar: "مطلوب", en: "Requested" },
  request_approved: { ar: "معتمد مبدئياً", en: "Request Approved" },
  submitted: { ar: "مقدم للاعتماد", en: "Submitted" },
  pending_approval: { ar: "بانتظار الاعتماد", en: "Pending Approval" },
  received: { ar: "مستلم", en: "Received" },
  approved: { ar: "معتمد", en: "Approved" },
  paid: { ar: "مدفوع", en: "Paid" },
  rejected: { ar: "مرفوض", en: "Rejected" },
  returned: { ar: "معاد للمراجعة", en: "Returned" },
  cancelled: { ar: "ملغى", en: "Cancelled" },
  settled: { ar: "مسوّى / مقفل", en: "Settled" },
  terminated: { ar: "منتهي / مفسوخ", en: "Terminated" },
  proposed: { ar: "مقترح", en: "Proposed" },
  applied: { ar: "مطبّق", en: "Applied" },
  open: { ar: "مفتوح", en: "Open" },
  recovered: { ar: "محصّل", en: "Recovered" },
  waived: { ar: "معفى", en: "Waived" },
};

function localizeEntityType(entityType: string, isAr: boolean): string {
  const key = (entityType || "").toUpperCase();
  const entry = ENTITY_TYPE_LABELS[key];
  if (entry) return isAr ? entry.ar : entry.en;
  return entityType;
}

function localizeEntityRef(ev: AuditEvent, isAr: boolean): string {
  const ref = ev.entityDisplayRef || ev.contractRef || ev.entityId;
  if (!ref) return "";
  // Replace raw UPPER_SNAKE_CASE prefix like "SUBCONTRACTOR_CONTRACT #12345678" with localized entity name
  const match = ref.match(/^([A-Z_]+)\s+(#[0-9a-fA-F-]+)$/);
  if (match) {
    const [, rawType, shortId] = match;
    if (ev.contractRef && (rawType === "SUBCONTRACTOR_CONTRACT" || rawType === "CONTRACT")) {
      return ev.contractRef;
    }
    return `${localizeEntityType(rawType, isAr)} ${shortId}`;
  }
  return ref;
}

function localizeAuditDescription(ev: AuditEvent, isAr: boolean): string {
  const rawDesc = ev.description || "";
  const codeParts = (ev.eventCode || "").split(".");
  const rawVerbFromCode = codeParts[codeParts.length - 1] || ev.actionType || "UPDATE";

  // Extract trailing business note after " — " if present
  const dashIdx = rawDesc.indexOf(" — ");
  const noteSuffix = dashIdx !== -1 ? rawDesc.slice(dashIdx + 3).trim() : "";

  // Check if description matches legacy "عملية مالية (verb) على entity_type..."
  const legacyFinMatch = rawDesc.match(/^عملية مالية\s*\(([^)]+)\)\s*على\s*([a-zA-Z_]+)/);
  const effectiveVerbKey = (legacyFinMatch ? legacyFinMatch[1] : rawVerbFromCode).toUpperCase();
  const effectiveEntityKey = (legacyFinMatch ? legacyFinMatch[2] : ev.entityType || "").toUpperCase();

  const verbEntry =
    RAW_ACTION_VERBS[effectiveVerbKey] ||
    RAW_ACTION_VERBS[(ev.actionType || "").toUpperCase()] || {
      ar: ev.actionType,
      en: ev.actionType,
    };
  const entityEntry = ENTITY_TYPE_LABELS[effectiveEntityKey] || {
    ar: effectiveEntityKey,
    en: effectiveEntityKey,
  };

  // Extract before/after status if available
  const beforeSt = (ev.beforeState as any)?.status;
  const afterSt = (ev.afterState as any)?.status;
  let statusBadge = "";
  if (beforeSt || afterSt) {
    const bLoc = beforeSt
      ? STATUS_TRANSLATIONS[String(beforeSt).toLowerCase()]?.[isAr ? "ar" : "en"] || beforeSt
      : null;
    const aLoc = afterSt
      ? STATUS_TRANSLATIONS[String(afterSt).toLowerCase()]?.[isAr ? "ar" : "en"] || afterSt
      : null;
    if (bLoc && aLoc && bLoc !== aLoc) {
      statusBadge = isAr ? ` [${bLoc} ← ${aLoc}]` : ` [${bLoc} → ${aLoc}]`;
    } else if (aLoc) {
      statusBadge = ` [${aLoc}]`;
    }
  }

  // Progress Cell Percentage update
  if (ev.eventCode === "PROGRESS.MEASUREMENT.PERCENT_UPDATED") {
    const oldPct = (ev.beforeState as any)?.percent ?? "0";
    const newPct = (ev.afterState as any)?.percent ?? "0";
    if (!isAr) {
      return `Updated WBS Progress Cell (${ev.entityDisplayRef || ev.entityId}) from ${oldPct}% to ${newPct}%${
        noteSuffix ? ` — ${noteSuffix}` : ""
      }`;
    }
    return rawDesc;
  }

  // If English UI is active, always construct a clean English narrative
  if (!isAr) {
    const refText = ev.contractRef || ev.entityDisplayRef || "";
    const cleanNote =
      noteSuffix && noteSuffix !== refText
        ? ` — ${noteSuffix}`
        : refText
        ? ` — ${refText}`
        : "";
    return `${verbEntry.en} ${entityEntry.en}${statusBadge}${cleanNote}`;
  }

  // If Arabic UI is active:
  // If rawDesc still has "عملية مالية (...)" or raw English entity types like "subcontractor_contract", build clean Arabic
  if (
    legacyFinMatch ||
    /(subcontractor_contract|subcontractor_certificate|payment_order|bill_request|chargeback|fine)/i.test(
      rawDesc
    )
  ) {
    const refText = ev.contractRef || "";
    const cleanNote = noteSuffix
      ? ` — ${noteSuffix}`
      : refText
      ? ` — ${refText}`
      : "";
    return `${verbEntry.ar} ${entityEntry.ar}${statusBadge}${cleanNote}`;
  }

  return rawDesc;
}

// ============================================================================
// SEMANTIC DEPENDENCY & APPLICABILITY MATRICES
// Defines which child fields depend on or are applicable to parent selections
// ============================================================================

const CATEGORY_TO_MODULES: Record<string, string[]> = {
  USER: ["USERS_ROLES", "COMPANIES_ORGANIZATIONS"],
  PROJECT: ["PROJECTS"],
  CONTRACT: ["CONTRACTS", "PROCUREMENT", "PURCHASE_ORDERS", "VENDORS"],
  BOQ: ["MASTER_BOQ", "SUBCONTRACTOR_BOQ"],
  VARIATION: ["VARIATIONS_VO"],
  CERTIFICATE: ["INTERIM_PAYMENT_CERTIFICATES", "PROGRESS_CERTIFICATES"],
  FINANCIAL: ["PAYMENT_APPLICATIONS", "INVOICES", "FINANCIAL_PAYMENTS", "PURCHASE_ORDERS"],
  WORKFLOW: ["WORKFLOWS_APPROVALS"],
  TECHNICAL: ["DOCUMENTS", "WORKFLOWS_APPROVALS"],
  SECURITY: ["USERS_ROLES", "SETTINGS_CONFIGURATION", "API_INTEGRATIONS"],
  SYSTEM: ["API_INTEGRATIONS", "SETTINGS_CONFIGURATION"],
};

const CATEGORY_TO_ACTIONS: Record<string, string[]> = {
  USER: ["LOGIN", "LOGOUT", "AUTH_CHALLENGE", "CREATE", "UPDATE", "DELETE"],
  PROJECT: ["CREATE", "UPDATE", "DELETE", "LOCK"],
  CONTRACT: ["CREATE", "UPDATE", "APPROVE", "LOCK", "VOID", "DELETE"],
  BOQ: ["IMPORT", "CREATE", "UPDATE", "DELETE", "EXPORT"],
  VARIATION: ["CREATE", "UPDATE", "APPROVE", "REJECT", "DELETE"],
  CERTIFICATE: ["CREATE", "SUBMIT", "CERTIFY", "APPROVE", "REJECT", "UPDATE"],
  FINANCIAL: ["CREATE", "SUBMIT", "APPROVE", "REJECT", "VOID", "UPDATE"],
  WORKFLOW: ["CREATE", "SUBMIT", "APPROVE", "REJECT", "UPDATE"],
  TECHNICAL: ["CREATE", "UPDATE", "DELETE", "APPROVE"],
  SECURITY: ["AUTH_CHALLENGE", "ACCESS_DENIED", "UPDATE", "DELETE", "CONFIG_CHANGE"],
  SYSTEM: ["CONFIG_CHANGE", "CREATE", "UPDATE", "DELETE"],
};

// Categories where Contract filter does NOT apply logically
const NON_CONTRACTUAL_CATEGORIES = new Set(["USER", "SECURITY", "SYSTEM"]);

// Categories where Workflow Approval State applies
const WORKFLOW_APPLICABLE_CATEGORIES = new Set([
  "WORKFLOW",
  "CERTIFICATE",
  "VARIATION",
  "FINANCIAL",
  "CONTRACT",
]);

// Categories where Financial Impact (SAR) applies
const FINANCIAL_APPLICABLE_CATEGORIES = new Set([
  "FINANCIAL",
  "CERTIFICATE",
  "CONTRACT",
  "BOQ",
  "VARIATION",
]);

type DatePreset = "all" | "today" | "7d" | "30d" | "backdated" | "custom";

export default function AuditLog() {
  const { language } = useLanguage();
  const isAr = language === "ar";

  // Root Filters (Always visible in 1 compact row)
  const [search, setSearch] = useState("");
  const [datePreset, setDatePreset] = useState<DatePreset>("all");
  const [projectId, setProjectId] = useState("all");
  const [eventCategory, setEventCategory] = useState("all");

  // Dependent / Contextual Filters (Revealed progressively when applicable)
  const [dateMode, setDateMode] = useState<"timestamp" | "effective" | "backdated">("timestamp");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [contractId, setContractId] = useState("all");
  const [includeContractChildren, setIncludeContractChildren] = useState(true);
  const [module, setModule] = useState("all");
  const [userId, setUserId] = useState("all");
  const [role, setRole] = useState("all");
  const [companyId, setCompanyId] = useState("all");
  const [eventCode, setEventCode] = useState("");
  const [actionType, setActionType] = useState("all");
  const [riskLevel, setRiskLevel] = useState("all");
  const [entityType, setEntityType] = useState("all");
  const [entityId, setEntityId] = useState("");
  const [outcomeStatus, setOutcomeStatus] = useState("all");
  const [workflowState, setWorkflowState] = useState("all");
  const [minFinancialDelta, setMinFinancialDelta] = useState("");
  const [onlyApiEvents, setOnlyApiEvents] = useState(false);
  const [onlyFinancialEvents, setOnlyFinancialEvents] = useState(false);
  const [onlySecurityEvents, setOnlySecurityEvents] = useState(false);
  const [onlyBulkOperations, setOnlyBulkOperations] = useState(false);

  // Collapsible UI States (Collapsed by default to maximize screen space!)
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [showKpiStrip, setShowKpiStrip] = useState(true);
  const [compactRows, setCompactRows] = useState(true);
  const [expandedRowIds, setExpandedRowIds] = useState<Record<string, boolean>>({});
  const [activePreset, setActivePreset] = useState<string>("all");
  const [page, setPage] = useState(1);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);

  // Load Facets for Filter Dropdowns
  const { data: facets } = useQuery<AuditFacetsResponse>({
    queryKey: ["/api/audit-events/facets"],
  });

  // ============================================================================
  // CASCADING & CONDITIONAL APPLICABILITY RULES
  // ============================================================================

  // 1. Applicable Modules based on selected Event Category
  const applicableModules = useMemo(() => {
    const allModuleCodes = Object.keys(MODULE_LABELS_AR);
    if (eventCategory === "all") return allModuleCodes;
    return CATEGORY_TO_MODULES[eventCategory] || allModuleCodes;
  }, [eventCategory]);

  // If the selected category maps to exactly 1 module (e.g. PROJECT -> PROJECTS, VARIATION -> VARIATIONS_VO),
  // we don't even need to show the redundant Module dropdown!
  const isModuleRedundant = eventCategory !== "all" && applicableModules.length <= 1;

  // 2. Applicable Action Types based on selected Event Category
  const applicableActions = useMemo(() => {
    const allActionCodes = Object.keys(ACTION_LABELS_AR);
    if (eventCategory === "all") {
      const extraFromDb = (facets?.actionTypes || []).filter(
        (a) => a && !allActionCodes.includes(a)
      );
      return [...allActionCodes, ...extraFromDb];
    }
    return CATEGORY_TO_ACTIONS[eventCategory] || allActionCodes;
  }, [eventCategory, facets?.actionTypes]);

  // 3. Applicable Contracts:
  //    - Hidden completely if Event Category is USER, SECURITY, or SYSTEM
  //    - Filtered to projectId when a specific project is selected
  const isContractApplicable = !NON_CONTRACTUAL_CATEGORIES.has(eventCategory);

  const applicableContracts = useMemo(() => {
    const list = facets?.contracts || [];
    if (projectId === "all") return list;
    return list.filter((c) => c.projectId === projectId);
  }, [facets?.contracts, projectId]);

  // 4. Applicable Workflow State: only for approval-bearing categories or approval actions
  const isWorkflowApplicable =
    eventCategory === "all"
      ? ["APPROVE", "CERTIFY", "REJECT", "SUBMIT"].includes(actionType) || workflowState !== "all"
      : WORKFLOW_APPLICABLE_CATEGORIES.has(eventCategory);

  // 5. Applicable Minimum Financial Delta: only when financial toggle is active or financial category is chosen
  const isFinancialDeltaApplicable =
    onlyFinancialEvents ||
    FINANCIAL_APPLICABLE_CATEGORIES.has(eventCategory) ||
    minFinancialDelta.trim() !== "";

  // 6. Applicable Entity Type & Reference Input: only when category or module is narrowed down (or already active)
  const isEntityTargetingApplicable =
    eventCategory !== "all" ||
    module !== "all" ||
    entityType !== "all" ||
    entityId.trim() !== "";

  // Handlers that cascade-reset invalid child selections when a parent changes
  const handleProjectChange = (newProjectId: string) => {
    setProjectId(newProjectId);
    // Reset contract if it doesn't belong to the newly selected project
    if (newProjectId !== "all" && contractId !== "all") {
      const stillValid = (facets?.contracts || []).some(
        (c) => c.id === contractId && c.projectId === newProjectId
      );
      if (!stillValid) setContractId("all");
    }
    setPage(1);
  };

  const handleCategoryChange = (newCategory: string) => {
    setEventCategory(newCategory);
    setActivePreset("custom");
    // Reset module if not in new category's modules
    if (newCategory !== "all") {
      const allowedMods = CATEGORY_TO_MODULES[newCategory] || [];
      if (module !== "all" && !allowedMods.includes(module)) {
        setModule("all");
      }
      const allowedActs = CATEGORY_TO_ACTIONS[newCategory] || [];
      if (actionType !== "all" && !allowedActs.includes(actionType)) {
        setActionType("all");
      }
      // Reset contract if category is non-contractual
      if (NON_CONTRACTUAL_CATEGORIES.has(newCategory)) {
        setContractId("all");
      }
      // Reset workflowState if category doesn't support workflow
      if (!WORKFLOW_APPLICABLE_CATEGORIES.has(newCategory)) {
        setWorkflowState("all");
      }
      // Reset minFinancialDelta if category isn't financial and financial toggle is off
      if (!FINANCIAL_APPLICABLE_CATEGORIES.has(newCategory) && !onlyFinancialEvents) {
        setMinFinancialDelta("");
      }
    }
    setPage(1);
  };

  const handleDatePresetChange = (preset: DatePreset) => {
    setDatePreset(preset);
    const now = new Date();
    if (preset === "all") {
      setDateMode("timestamp");
      setFromDate("");
      setToDate("");
    } else if (preset === "today") {
      setDateMode("timestamp");
      setFromDate(now.toISOString().slice(0, 10));
      setToDate(now.toISOString().slice(0, 10));
    } else if (preset === "7d") {
      setDateMode("timestamp");
      const d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      setFromDate(d.toISOString().slice(0, 10));
      setToDate("");
    } else if (preset === "30d") {
      setDateMode("timestamp");
      const d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      setFromDate(d.toISOString().slice(0, 10));
      setToDate("");
    } else if (preset === "backdated") {
      setDateMode("backdated");
      setFromDate("");
      setToDate("");
    }
    // If "custom", keep existing fromDate/toDate and reveal custom inputs
    setPage(1);
  };

  // Build Query Params
  const queryParamsString = useMemo(() => {
    const params = new URLSearchParams();
    if (search.trim()) params.set("search", search.trim());
    params.set("dateMode", dateMode);
    if (fromDate) params.set("from", fromDate);
    if (toDate) params.set("to", toDate);
    if (projectId !== "all") params.set("projectId", projectId);
    if (contractId !== "all") {
      params.set("contractId", contractId);
      params.set("includeContractChildren", String(includeContractChildren));
    }
    if (module !== "all") params.set("module", module);
    if (userId !== "all") params.set("userId", userId);
    if (role !== "all") params.set("role", role);
    if (companyId !== "all") params.set("companyId", companyId);
    if (eventCategory !== "all") params.set("eventCategory", eventCategory);
    if (eventCode.trim()) params.set("eventCode", eventCode.trim());
    if (actionType !== "all") params.set("actionType", actionType);
    if (riskLevel !== "all") params.set("riskLevel", riskLevel);
    if (entityType !== "all") params.set("entityType", entityType);
    if (entityId.trim()) params.set("entityId", entityId.trim());
    if (outcomeStatus !== "all") params.set("outcomeStatus", outcomeStatus);
    if (workflowState !== "all") params.set("workflowState", workflowState);
    if (minFinancialDelta.trim()) params.set("minFinancialDelta", minFinancialDelta.trim());
    if (onlyApiEvents) params.set("onlyApiEvents", "true");
    if (onlyFinancialEvents) params.set("onlyFinancialEvents", "true");
    if (onlySecurityEvents) params.set("onlySecurityEvents", "true");
    if (onlyBulkOperations) params.set("onlyBulkOperations", "true");
    params.set("page", String(page));
    params.set("pageSize", "50");
    return params.toString();
  }, [
    search,
    dateMode,
    fromDate,
    toDate,
    projectId,
    contractId,
    includeContractChildren,
    module,
    userId,
    role,
    companyId,
    eventCategory,
    eventCode,
    actionType,
    riskLevel,
    entityType,
    entityId,
    outcomeStatus,
    workflowState,
    minFinancialDelta,
    onlyApiEvents,
    onlyFinancialEvents,
    onlySecurityEvents,
    onlyBulkOperations,
    page,
  ]);

  const { data: auditData, isLoading } = useQuery<AuditQueryResponse>({
    queryKey: [`/api/audit-events?${queryParamsString}`],
  });

  const { data: detailData, isLoading: isDetailLoading } = useQuery<SingleAuditEventResponse>({
    queryKey: [`/api/audit-events/${selectedEventId}`],
    enabled: Boolean(selectedEventId),
  });

  const resetAllFilters = () => {
    setSearch("");
    setDatePreset("all");
    setDateMode("timestamp");
    setFromDate("");
    setToDate("");
    setProjectId("all");
    setContractId("all");
    setIncludeContractChildren(true);
    setModule("all");
    setUserId("all");
    setRole("all");
    setCompanyId("all");
    setEventCategory("all");
    setEventCode("");
    setActionType("all");
    setRiskLevel("all");
    setEntityType("all");
    setEntityId("");
    setOutcomeStatus("all");
    setWorkflowState("all");
    setMinFinancialDelta("");
    setOnlyApiEvents(false);
    setOnlyFinancialEvents(false);
    setOnlySecurityEvents(false);
    setOnlyBulkOperations(false);
    setActivePreset("all");
    setPage(1);
  };

  const applyPreset = (preset: string) => {
    resetAllFilters();
    setActivePreset(preset);
    if (preset === "financial") {
      setOnlyFinancialEvents(true);
    } else if (preset === "boq_vo") {
      setEventCategory("BOQ");
    } else if (preset === "certificates") {
      setEventCategory("CERTIFICATE");
    } else if (preset === "security") {
      setOnlySecurityEvents(true);
    } else if (preset === "backdated") {
      setDatePreset("backdated");
      setDateMode("backdated");
    } else if (preset === "api") {
      setOnlyApiEvents(true);
    } else if (preset === "bulk") {
      setOnlyBulkOperations(true);
    }
  };

  // Compute Active Filter Chips so user sees active filters even when the drawer is collapsed
  const activeFilterChips = useMemo(() => {
    const chips: { key: string; label: string; onRemove: () => void }[] = [];

    if (search.trim()) {
      chips.push({
        key: "search",
        label: `${isAr ? "بحث" : "Search"}: "${search}"`,
        onRemove: () => setSearch(""),
      });
    }
    if (datePreset !== "all") {
      const presetMap: Record<DatePreset, string> = {
        all: "",
        today: isAr ? "اليوم" : "Today",
        "7d": isAr ? "آخر 7 أيام" : "Last 7 Days",
        "30d": isAr ? "آخر 30 يوماً" : "Last 30 Days",
        backdated: isAr ? "بأثر رجعي (>48 ساعة)" : "Backdated (>48h)",
        custom: `${fromDate || "..."} → ${toDate || "..."}`,
      };
      chips.push({
        key: "date",
        label: `${isAr ? "الفترة" : "Date"}: ${presetMap[datePreset]}`,
        onRemove: () => handleDatePresetChange("all"),
      });
    }
    if (projectId !== "all") {
      const pName = facets?.projects.find((p) => p.id === projectId)?.name || projectId;
      chips.push({
        key: "project",
        label: `${isAr ? "المشروع" : "Project"}: ${pName}`,
        onRemove: () => handleProjectChange("all"),
      });
    }
    if (contractId !== "all") {
      const cLabel = facets?.contracts.find((c) => c.id === contractId)?.label || contractId;
      chips.push({
        key: "contract",
        label: `${isAr ? "العقد" : "Contract"}: ${cLabel}`,
        onRemove: () => setContractId("all"),
      });
    }
    if (companyId !== "all") {
      const comp = facets?.companies.find((c) => c.id === companyId);
      chips.push({
        key: "company",
        label: `${isAr ? "الشركة" : "Company"}: ${comp?.name || companyId}`,
        onRemove: () => setCompanyId("all"),
      });
    }
    if (eventCategory !== "all") {
      chips.push({
        key: "category",
        label: `${isAr ? "الفئة" : "Category"}: ${
          isAr ? CATEGORY_LABELS_AR[eventCategory] || eventCategory : eventCategory
        }`,
        onRemove: () => handleCategoryChange("all"),
      });
    }
    if (module !== "all") {
      chips.push({
        key: "module",
        label: `${isAr ? "الوحدة" : "Module"}: ${
          isAr ? MODULE_LABELS_AR[module] || module : module
        }`,
        onRemove: () => setModule("all"),
      });
    }
    if (actionType !== "all") {
      chips.push({
        key: "action",
        label: `${isAr ? "العملية" : "Action"}: ${
          isAr ? ACTION_LABELS_AR[actionType] || actionType : actionType
        }`,
        onRemove: () => setActionType("all"),
      });
    }
    if (userId !== "all") {
      const uName = facets?.users.find((u) => u.id === userId)?.name || userId;
      chips.push({
        key: "user",
        label: `${isAr ? "المستخدم" : "User"}: ${uName}`,
        onRemove: () => setUserId("all"),
      });
    }
    if (role !== "all") {
      chips.push({
        key: "role",
        label: `${isAr ? "الدور" : "Role"}: ${role}`,
        onRemove: () => setRole("all"),
      });
    }
    if (riskLevel !== "all") {
      chips.push({
        key: "risk",
        label: `${isAr ? "الخطورة" : "Risk"}: ${riskLevel}`,
        onRemove: () => setRiskLevel("all"),
      });
    }
    if (outcomeStatus !== "all") {
      chips.push({
        key: "outcome",
        label: `${isAr ? "النتيجة" : "Outcome"}: ${outcomeStatus}`,
        onRemove: () => setOutcomeStatus("all"),
      });
    }
    if (workflowState !== "all") {
      chips.push({
        key: "workflow",
        label: `${isAr ? "سير العمل" : "Workflow"}: ${workflowState}`,
        onRemove: () => setWorkflowState("all"),
      });
    }
    if (entityType !== "all") {
      chips.push({
        key: "entityType",
        label: `${isAr ? "الكيان" : "Entity"}: ${entityType}`,
        onRemove: () => setEntityType("all"),
      });
    }
    if (entityId.trim()) {
      chips.push({
        key: "entityId",
        label: `${isAr ? "المرجع" : "Ref"}: ${entityId}`,
        onRemove: () => setEntityId(""),
      });
    }
    if (minFinancialDelta.trim()) {
      chips.push({
        key: "minFin",
        label: `${isAr ? "الأثر المالي ≥" : "Delta ≥"} ${Number(
          minFinancialDelta
        ).toLocaleString()} SAR`,
        onRemove: () => setMinFinancialDelta(""),
      });
    }
    if (onlyFinancialEvents) {
      chips.push({
        key: "onlyFin",
        label: isAr ? "الأحداث المالية فقط" : "Financial Only",
        onRemove: () => setOnlyFinancialEvents(false),
      });
    }
    if (onlySecurityEvents) {
      chips.push({
        key: "onlySec",
        label: isAr ? "الأحداث الأمنية فقط" : "Security Only",
        onRemove: () => setOnlySecurityEvents(false),
      });
    }
    if (onlyApiEvents) {
      chips.push({
        key: "onlyApi",
        label: isAr ? "أحداث API و ERP" : "API / ERP Only",
        onRemove: () => setOnlyApiEvents(false),
      });
    }
    if (onlyBulkOperations) {
      chips.push({
        key: "onlyBulk",
        label: isAr ? "العمليات الجماعية" : "Bulk Ops Only",
        onRemove: () => setOnlyBulkOperations(false),
      });
    }
    return chips;
  }, [
    search,
    datePreset,
    fromDate,
    toDate,
    projectId,
    contractId,
    companyId,
    eventCategory,
    module,
    actionType,
    userId,
    role,
    riskLevel,
    outcomeStatus,
    workflowState,
    entityType,
    entityId,
    minFinancialDelta,
    onlyFinancialEvents,
    onlySecurityEvents,
    onlyApiEvents,
    onlyBulkOperations,
    facets,
    isAr,
  ]);

  // Count how many secondary/advanced filters are active inside the drawer
  const activeAdvancedCount = useMemo(() => {
    let count = 0;
    if (companyId !== "all") count++;
    if (contractId !== "all") count++;
    if (module !== "all") count++;
    if (actionType !== "all") count++;
    if (userId !== "all") count++;
    if (role !== "all") count++;
    if (riskLevel !== "all") count++;
    if (outcomeStatus !== "all") count++;
    if (workflowState !== "all") count++;
    if (entityType !== "all") count++;
    if (entityId.trim()) count++;
    if (minFinancialDelta.trim()) count++;
    if (onlyFinancialEvents) count++;
    if (onlySecurityEvents) count++;
    if (onlyApiEvents) count++;
    if (onlyBulkOperations) count++;
    return count;
  }, [
    companyId,
    contractId,
    module,
    actionType,
    userId,
    role,
    riskLevel,
    outcomeStatus,
    workflowState,
    entityType,
    entityId,
    minFinancialDelta,
    onlyFinancialEvents,
    onlySecurityEvents,
    onlyApiEvents,
    onlyBulkOperations,
  ]);

  const toggleRowExpansion = (id: string) => {
    setExpandedRowIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleAllRows = () => {
    if (compactRows) {
      const allOpen: Record<string, boolean> = {};
      for (const item of auditData?.items || []) {
        allOpen[item.id] = true;
      }
      setExpandedRowIds(allOpen);
      setCompactRows(false);
    } else {
      setExpandedRowIds({});
      setCompactRows(true);
    }
  };

  const exportCsvDossier = () => {
    const items = auditData?.items || [];
    if (items.length === 0) return;

    const headers = [
      "Event ID",
      "Sequence",
      "Correlation ID",
      "Timestamp UTC",
      "Effective Business Date",
      "User ID",
      "User Name",
      "Company",
      "Project",
      "Contract",
      "Module",
      "Event Category",
      "Event Code",
      "Action Type",
      "Entity Type",
      "Entity ID",
      "Entity Ref",
      "Risk Level",
      "Outcome",
      "Net Financial Delta (SAR)",
      "Changed Fields Count",
      "IP Address",
      "Device",
      "Browser",
      "Source",
      "Description",
    ];

    const escapeCsv = (val: unknown) => {
      if (val === null || val === undefined) return '""';
      const s = String(val).replace(/"/g, '""');
      return `"${s}"`;
    };

    const rows = items.map((ev) => [
      ev.id,
      ev.chainSequence ?? "",
      ev.correlationId,
      ev.timestampUtc ? new Date(ev.timestampUtc).toISOString() : "",
      ev.effectiveBusinessDate ? new Date(ev.effectiveBusinessDate).toISOString() : "",
      ev.userId,
      ev.userName,
      ev.companyName || ev.companyId || "",
      ev.projectName || ev.projectId || "",
      ev.contractRef || ev.contractId || "",
      ev.module,
      ev.eventCategory,
      ev.eventCode,
      ev.actionType,
      ev.entityType,
      ev.entityId,
      ev.entityDisplayRef || "",
      ev.riskLevel,
      ev.outcomeStatus,
      ev.financialDelta?.netDelta ?? ev.financialDelta?.newAmount ?? "",
      Array.isArray(ev.changedFields) ? ev.changedFields.length : 0,
      ev.ipAddress || "",
      ev.device || "",
      ev.browser || "",
      ev.source,
      localizeAuditDescription(ev, isAr),
    ]);

    const csvContent =
      "\uFEFF" +
      [headers.map(escapeCsv).join(","), ...rows.map((r) => r.map(escapeCsv).join(","))].join("\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `audit-forensic-dossier-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const getRiskBadge = (risk: string, compact = false) => {
    switch (risk) {
      case "CRITICAL":
        return (
          <Badge className="bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200 border-red-300 font-semibold text-[11px] px-1.5 py-0">
            {compact ? "CRITICAL" : isAr ? "حرج" : "CRITICAL"}
          </Badge>
        );
      case "HIGH":
        return (
          <Badge className="bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-200 border-orange-300 text-[11px] px-1.5 py-0">
            {compact ? "HIGH" : isAr ? "عالي" : "HIGH"}
          </Badge>
        );
      case "MEDIUM":
        return (
          <Badge className="bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200 border-amber-300 text-[11px] px-1.5 py-0">
            {compact ? "MED" : isAr ? "متوسط" : "MEDIUM"}
          </Badge>
        );
      default:
        return (
          <Badge className="bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 text-[11px] px-1.5 py-0">
            {compact ? "LOW" : isAr ? "منخفض" : "LOW"}
          </Badge>
        );
    }
  };

  const getOutcomeBadge = (outcome: string) => {
    switch (outcome) {
      case "DENIED":
        return (
          <Badge variant="destructive" className="gap-1 text-[11px] px-1.5 py-0">
            <XCircle className="w-3 h-3" />
            {isAr ? "مرفوض" : "DENIED"}
          </Badge>
        );
      case "FAILURE":
        return (
          <Badge variant="destructive" className="gap-1 bg-rose-600 text-[11px] px-1.5 py-0">
            <AlertTriangle className="w-3 h-3" />
            {isAr ? "فشل" : "FAILURE"}
          </Badge>
        );
      default:
        return null; // In compact mode, only highlight abnormal outcomes to reduce visual clutter
    }
  };

  const formatUtcTimestamp = (ts?: string | Date | null) => {
    if (!ts) return "—";
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return String(ts);
    const isSameYear = d.getFullYear() === new Date().getFullYear();
    const options: Intl.DateTimeFormatOptions = {
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      ...(isSameYear ? {} : { year: "numeric" }),
    };
    return d.toLocaleString(isAr ? "ar-SA" : "en-GB", options);
  };

  const formatMoney = (amount?: number | null, currency = "SAR") => {
    if (amount === null || amount === undefined || Number.isNaN(Number(amount))) return null;
    const num = Number(amount);
    const sign = num > 0 ? "+" : "";
    return `${sign}${num.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} ${currency}`;
  };

  const items = auditData?.items || [];
  const stats = auditData?.stats || {
    totalCount: 0,
    criticalCount: 0,
    highRiskCount: 0,
    failedOrDeniedCount: 0,
    financialEventsCount: 0,
  };
  const pagination = auditData?.pagination || {
    page: 1,
    pageSize: 50,
    totalCount: 0,
    totalPages: 1,
  };

  return (
    <div className="p-4 lg:p-6 space-y-3.5 max-w-[1600px] mx-auto">
      {/* Compact Header & Controls */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <ShieldAlert className="w-6 h-6 text-primary shrink-0" />
          <div>
            <h1 className="text-xl lg:text-2xl font-bold font-display leading-tight">
              {isAr
                ? "سجل التدقيق المؤسسي والدفتر الجنائي"
                : "Enterprise Audit Log & Forensic Ledger"}
            </h1>
            <p className="text-xs text-muted-foreground">
              {isAr
                ? "تتبع فوري وموثق للعقود وجداول الكميات والمستخلصات والمدفوعات والأمن عبر كافة المشاريع"
                : "Single source of truth for contracts, BOQs, IPCs, payments, workflows, and security"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setShowKpiStrip((v) => !v)}
            className="h-8 text-xs gap-1"
          >
            {showKpiStrip ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            {isAr ? "المؤشرات" : "KPIs"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={toggleAllRows}
            className="h-8 text-xs gap-1.5"
          >
            {compactRows ? (
              <>
                <Maximize2 className="w-3.5 h-3.5" />
                {isAr ? "توسيع السجلات" : "Expand Rows"}
              </>
            ) : (
              <>
                <Minimize2 className="w-3.5 h-3.5" />
                {isAr ? "طي السجلات (مضغوط)" : "Collapse Rows"}
              </>
            )}
          </Button>
          <Button
            size="sm"
            onClick={exportCsvDossier}
            disabled={items.length === 0}
            className="h-8 text-xs gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            {isAr ? "تصدير CSV" : "Export CSV"}
          </Button>
        </div>
      </div>

      {/* Level 3 Collapsible & Interactive KPI Strip (Clicking any KPI filters directly!) */}
      {showKpiStrip && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5">
          <Card
            onClick={resetAllFilters}
            className={`p-2.5 border-l-4 border-l-primary cursor-pointer transition-colors hover:bg-muted/40 ${
              activeFilterChips.length === 0 ? "ring-1 ring-primary/40 bg-primary/5" : ""
            }`}
          >
            <div className="text-[11px] text-muted-foreground">
              {isAr ? "إجمالي الأحداث المطابقة" : "Total Matched Events"}
            </div>
            <div className="text-xl font-bold mt-0.5">{stats.totalCount.toLocaleString()}</div>
          </Card>

          <Card
            onClick={() => {
              setRiskLevel(riskLevel === "CRITICAL" ? "all" : "CRITICAL");
              setPage(1);
            }}
            className={`p-2.5 border-l-4 border-l-red-600 cursor-pointer transition-colors hover:bg-red-50/40 dark:hover:bg-red-950/20 ${
              riskLevel === "CRITICAL" ? "ring-1 ring-red-500 bg-red-50/50 dark:bg-red-950/30" : ""
            }`}
          >
            <div className="text-[11px] text-muted-foreground">
              {isAr ? "أحداث حرجة (انقر للفلترة)" : "Critical Risk (Click to filter)"}
            </div>
            <div className="text-xl font-bold text-red-600 mt-0.5">
              {stats.criticalCount.toLocaleString()}
            </div>
          </Card>

          <Card
            onClick={() => {
              setRiskLevel(riskLevel === "HIGH" ? "all" : "HIGH");
              setPage(1);
            }}
            className={`p-2.5 border-l-4 border-l-orange-500 cursor-pointer transition-colors hover:bg-orange-50/40 dark:hover:bg-orange-950/20 ${
              riskLevel === "HIGH" ? "ring-1 ring-orange-500 bg-orange-50/50 dark:bg-orange-950/30" : ""
            }`}
          >
            <div className="text-[11px] text-muted-foreground">
              {isAr ? "مخاطر عالية (انقر للفلترة)" : "High Risk (Click to filter)"}
            </div>
            <div className="text-xl font-bold text-orange-600 mt-0.5">
              {stats.highRiskCount.toLocaleString()}
            </div>
          </Card>

          <Card
            onClick={() => {
              setOnlyFinancialEvents((v) => !v);
              setPage(1);
            }}
            className={`p-2.5 border-l-4 border-l-emerald-600 cursor-pointer transition-colors hover:bg-emerald-50/40 dark:hover:bg-emerald-950/20 ${
              onlyFinancialEvents
                ? "ring-1 ring-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/30"
                : ""
            }`}
          >
            <div className="text-[11px] text-muted-foreground">
              {isAr ? "أحداث مالية وتعاقدية" : "Financial & Contract Events"}
            </div>
            <div className="text-xl font-bold text-emerald-600 mt-0.5">
              {stats.financialEventsCount.toLocaleString()}
            </div>
          </Card>

          <Card
            onClick={() => {
              setOnlySecurityEvents((v) => !v);
              setPage(1);
            }}
            className={`p-2.5 border-l-4 border-l-rose-500 cursor-pointer transition-colors hover:bg-rose-50/40 dark:hover:bg-rose-950/20 ${
              onlySecurityEvents ? "ring-1 ring-rose-500 bg-rose-50/50 dark:bg-rose-950/30" : ""
            }`}
          >
            <div className="text-[11px] text-muted-foreground">
              {isAr ? "محاولات مرفوضة أو فاشلة" : "Failed / Denied Attempts"}
            </div>
            <div className="text-xl font-bold text-rose-600 mt-0.5">
              {stats.failedOrDeniedCount.toLocaleString()}
            </div>
          </Card>
        </div>
      )}

      {/* Level 1: Sleek Primary Bar (4 Root Fields + Collapsible Drawer Trigger) */}
      <Card className="p-3 space-y-2.5 shadow-sm">
        {/* Quick Investigator Presets Strip */}
        <div className="flex items-center justify-between gap-2 flex-wrap pb-2 border-b">
          <div className="flex items-center gap-1.5 overflow-x-auto">
            {[
              { id: "all", labelAr: "الكل", labelEn: "All" },
              { id: "financial", labelAr: "💰 المالية والمدفوعات", labelEn: "💰 Financial" },
              { id: "certificates", labelAr: "📜 المستخلصات (IPCs)", labelEn: "📜 IPCs" },
              { id: "boq_vo", labelAr: "📐 الكميات (BOQ/VO)", labelEn: "📐 BOQ & VOs" },
              { id: "security", labelAr: "🛡️ الأمن والمرفوضة", labelEn: "🛡️ Security" },
              { id: "backdated", labelAr: "⏳ بأثر رجعي", labelEn: "⏳ Backdated" },
              { id: "api", labelAr: "🔌 تكامل API/ERP", labelEn: "🔌 API/ERP" },
              { id: "bulk", labelAr: "📦 استيراد جماعي", labelEn: "📦 Bulk Ops" },
            ].map((preset) => (
              <Button
                key={preset.id}
                variant={activePreset === preset.id ? "default" : "ghost"}
                size="sm"
                onClick={() => applyPreset(preset.id)}
                className="h-7 px-2.5 text-xs whitespace-nowrap"
              >
                {isAr ? preset.labelAr : preset.labelEn}
              </Button>
            ))}
          </div>

          {activeFilterChips.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={resetAllFilters}
              className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive gap-1"
            >
              <RotateCcw className="w-3 h-3" />
              {isAr ? "مسح الفلاتر" : "Clear All"}
            </Button>
          )}
        </div>

        {/* The 4 Root Fields Row + Collapsible Trigger */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
          {/* Root 1: Global Search (4 cols) */}
          <div className="md:col-span-4 relative">
            <Search className="w-4 h-4 absolute top-2.5 left-2.5 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder={
                isAr
                  ? "بحث سريع: رقم المستخلص، العقد، البند، المستخدم، IP..."
                  : "Quick search: IPC, contract, BOQ item, user, IP..."
              }
              className="pl-8 h-9 text-xs"
            />
          </div>

          {/* Root 2: Consolidated Quick Date Preset (2 cols) */}
          <div className="md:col-span-2">
            <Select value={datePreset} onValueChange={(v: DatePreset) => handleDatePresetChange(v)}>
              <SelectTrigger className="h-9 text-xs">
                <Clock className="w-3.5 h-3.5 text-muted-foreground shrink-0 me-1" />
                <SelectValue placeholder={isAr ? "الفترة الزمنية" : "Time Period"} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{isAr ? "كل الأوقات" : "All Time"}</SelectItem>
                <SelectItem value="today">{isAr ? "اليوم" : "Today"}</SelectItem>
                <SelectItem value="7d">{isAr ? "آخر 7 أيام" : "Last 7 Days"}</SelectItem>
                <SelectItem value="30d">{isAr ? "آخر 30 يوماً" : "Last 30 Days"}</SelectItem>
                <SelectItem value="backdated">
                  {isAr ? "⏳ مسجلة بأثر رجعي (>48 ساعة)" : "⏳ Backdated (>48h)"}
                </SelectItem>
                <SelectItem value="custom">
                  {isAr ? "📅 تحديد نطاق تاريخ مخصص..." : "📅 Custom Date Range..."}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Root 3: Project (2 cols) */}
          <div className="md:col-span-2">
            <Select value={projectId} onValueChange={handleProjectChange}>
              <SelectTrigger className="h-9 text-xs">
                <SelectValue placeholder={isAr ? "جميع المشاريع" : "All Projects"} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{isAr ? "جميع المشاريع" : "All Projects"}</SelectItem>
                {(facets?.projects || []).map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Root 4: Event Category (2 cols) */}
          <div className="md:col-span-2">
            <Select value={eventCategory} onValueChange={handleCategoryChange}>
              <SelectTrigger className="h-9 text-xs">
                <SelectValue placeholder={isAr ? "جميع الفئات" : "All Categories"} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{isAr ? "جميع فئات الأحداث" : "All Categories"}</SelectItem>
                {Object.entries(CATEGORY_LABELS_AR).map(([code, labelAr]) => (
                  <SelectItem key={code} value={code}>
                    {isAr ? labelAr : code}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Collapsible Advanced Filters Button (2 cols) */}
          <div className="md:col-span-2 flex justify-end">
            <Button
              variant={showAdvancedFilters || activeAdvancedCount > 0 ? "default" : "outline"}
              size="sm"
              onClick={() => setShowAdvancedFilters((v) => !v)}
              className="w-full h-9 text-xs gap-1.5 justify-between"
            >
              <span className="flex items-center gap-1.5">
                <SlidersHorizontal className="w-3.5 h-3.5" />
                {isAr ? "فلاتر متقدمة" : "More Filters"}
              </span>
              <span className="flex items-center gap-1">
                {activeAdvancedCount > 0 && (
                  <Badge
                    variant="secondary"
                    className="h-5 px-1.5 text-[10px] rounded-full font-bold"
                  >
                    {activeAdvancedCount}
                  </Badge>
                )}
                {showAdvancedFilters ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </span>
            </Button>
          </div>
        </div>

        {/* Conditional Child Row A: Custom Date Inputs (ONLY rendered when datePreset === 'custom') */}
        {datePreset === "custom" && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-2 border-t bg-muted/20 p-2.5 rounded-md">
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">
                {isAr ? "نوع مرجع التاريخ" : "Date Reference Type"}
              </Label>
              <Select
                value={dateMode}
                onValueChange={(v: any) => {
                  setDateMode(v);
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="timestamp">
                    {isAr ? "وقت الإدخال الفعلي للنظام (UTC)" : "System Commit Time (UTC)"}
                  </SelectItem>
                  <SelectItem value="effective">
                    {isAr ? "تاريخ الاستحقاق التجاري / الحصر" : "Effective Business Date"}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">
                {isAr ? "من تاريخ (From)" : "From Date"}
              </Label>
              <Input
                type="date"
                value={fromDate}
                onChange={(e) => {
                  setFromDate(e.target.value);
                  setPage(1);
                }}
                className="h-8 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">
                {isAr ? "إلى تاريخ (To)" : "To Date"}
              </Label>
              <Input
                type="date"
                value={toDate}
                onChange={(e) => {
                  setToDate(e.target.value);
                  setPage(1);
                }}
                className="h-8 text-xs"
              />
            </div>
          </div>
        )}

        {/* Active Filter Chips Strip (Visible whenever any filter is applied) */}
        {activeFilterChips.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap pt-1.5">
            <span className="text-[11px] text-muted-foreground flex items-center gap-1 me-1">
              <Filter className="w-3 h-3" />
              {isAr ? "الفلاتر النشطة:" : "Active:"}
            </span>
            {activeFilterChips.map((chip) => (
              <Badge
                key={chip.key}
                variant="secondary"
                className="text-[11px] py-0.5 px-2 gap-1 font-normal bg-primary/10 text-primary hover:bg-primary/15"
              >
                <span>{chip.label}</span>
                <button
                  type="button"
                  onClick={chip.onRemove}
                  className="hover:text-destructive rounded-full p-0.5"
                >
                  <X className="w-3 h-3" />
                </button>
              </Badge>
            ))}
          </div>
        )}

        {/* Collapsible Contextual Advanced Drawer (Only shows fields applicable to current root selections!) */}
        {showAdvancedFilters && (
          <div className="pt-3 border-t space-y-3 bg-muted/15 p-3 rounded-lg">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5 font-medium text-foreground">
                <Sparkles className="w-3.5 h-3.5 text-primary" />
                {isAr
                  ? "فلاتر سياقية ذكية (تظهر الحقول المتوافقة مع اختياراتك فقط)"
                  : "Context-Aware Filters (Showing only fields applicable to your selection)"}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              {/* 1. Company / Organization */}
              <div className="space-y-1">
                <Label className="text-[11px]">{isAr ? "الشركة / الطرف" : "Company"}</Label>
                <Select
                  value={companyId}
                  onValueChange={(v) => {
                    setCompanyId(v);
                    setPage(1);
                  }}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue placeholder={isAr ? "جميع الشركات" : "All Companies"} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{isAr ? "جميع الشركات" : "All Companies"}</SelectItem>
                    {(facets?.companies || []).map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {isAr ? c.name : c.nameEn || c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* 2. Contract (ONLY rendered when applicable & filtered by selected Project!) */}
              {isContractApplicable && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <Label className="text-[11px]">
                      {isAr
                        ? projectId !== "all"
                          ? "العقد (ضمن المشروع المختار)"
                          : "العقد (Contract 360°)"
                        : "Contract"}
                    </Label>
                    {contractId !== "all" && (
                      <label className="flex items-center gap-1 text-[10px] text-primary cursor-pointer">
                        <input
                          type="checkbox"
                          checked={includeContractChildren}
                          onChange={(e) => setIncludeContractChildren(e.target.checked)}
                        />
                        {isAr ? "شامل BOQ/VO/IPC" : "Include children"}
                      </label>
                    )}
                  </div>
                  <Select
                    value={contractId}
                    onValueChange={(v) => {
                      setContractId(v);
                      setPage(1);
                    }}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue placeholder={isAr ? "جميع العقود" : "All Contracts"} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{isAr ? "جميع العقود" : "All Contracts"}</SelectItem>
                      {applicableContracts.map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {c.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* 3. Module (Scoped to Event Category; hidden if Category maps to only 1 Module!) */}
              {!isModuleRedundant && (
                <div className="space-y-1">
                  <Label className="text-[11px]">
                    {isAr
                      ? eventCategory !== "all"
                        ? `الوحدة (ضمن ${CATEGORY_LABELS_AR[eventCategory]})`
                        : "الوحدة البرمجية (Module)"
                      : "Module"}
                  </Label>
                  <Select
                    value={module}
                    onValueChange={(v) => {
                      setModule(v);
                      setPage(1);
                    }}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue placeholder={isAr ? "جميع الوحدات" : "All Modules"} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{isAr ? "جميع الوحدات" : "All Modules"}</SelectItem>
                      {applicableModules.map((code) => (
                        <SelectItem key={code} value={code}>
                          {isAr ? MODULE_LABELS_AR[code] || code : code}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* 4. Action Type (Scoped to Event Category!) */}
              <div className="space-y-1">
                <Label className="text-[11px]">
                  {isAr ? "نوع العملية / القرار" : "Action Type"}
                </Label>
                <Select
                  value={actionType}
                  onValueChange={(v) => {
                    setActionType(v);
                    setPage(1);
                  }}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue placeholder={isAr ? "جميع العمليات" : "All Actions"} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{isAr ? "جميع العمليات" : "All Actions"}</SelectItem>
                    {applicableActions.map((code) => (
                      <SelectItem key={code} value={code}>
                        {isAr ? ACTION_LABELS_AR[code] || code : code}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* 5. User / Actor */}
              <div className="space-y-1">
                <Label className="text-[11px]">
                  {isAr ? "المستخدم / المعتمد" : "User / Actor"}
                </Label>
                <Select
                  value={userId}
                  onValueChange={(v) => {
                    setUserId(v);
                    setPage(1);
                  }}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue placeholder={isAr ? "جميع المستخدمين" : "All Users"} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{isAr ? "جميع المستخدمين" : "All Users"}</SelectItem>
                    {(facets?.users || []).map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        {u.name} ({u.role})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* 6. Historical Role (Only shown when User is 'all' or when filtering by role group) */}
              {userId === "all" && (
                <div className="space-y-1">
                  <Label className="text-[11px]">
                    {isAr ? "الدور الوظيفي وقت الحدث" : "Historical Role"}
                  </Label>
                  <Select
                    value={role}
                    onValueChange={(v) => {
                      setRole(v);
                      setPage(1);
                    }}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue placeholder={isAr ? "جميع الأدوار" : "All Roles"} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{isAr ? "جميع الأدوار" : "All Roles"}</SelectItem>
                      <SelectItem value="super_admin">Super Admin</SelectItem>
                      <SelectItem value="org_admin">Organization Admin</SelectItem>
                      <SelectItem value="developer_admin">Developer Admin</SelectItem>
                      <SelectItem value="user">Project User / Engineer</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* 7. Risk Level */}
              <div className="space-y-1">
                <Label className="text-[11px]">{isAr ? "مستوى الخطورة" : "Risk Level"}</Label>
                <Select
                  value={riskLevel}
                  onValueChange={(v) => {
                    setRiskLevel(v);
                    setPage(1);
                  }}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{isAr ? "جميع المستويات" : "All Risks"}</SelectItem>
                    <SelectItem value="CRITICAL">CRITICAL (حرج)</SelectItem>
                    <SelectItem value="HIGH">HIGH (عالي)</SelectItem>
                    <SelectItem value="MEDIUM">MEDIUM (متوسط)</SelectItem>
                    <SelectItem value="LOW">LOW (منخفض)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* 8. Outcome Status */}
              <div className="space-y-1">
                <Label className="text-[11px]">{isAr ? "نتيجة العملية" : "Outcome"}</Label>
                <Select
                  value={outcomeStatus}
                  onValueChange={(v) => {
                    setOutcomeStatus(v);
                    setPage(1);
                  }}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{isAr ? "جميع النتائج" : "All Outcomes"}</SelectItem>
                    <SelectItem value="SUCCESS">{isAr ? "ناجح (SUCCESS)" : "SUCCESS"}</SelectItem>
                    <SelectItem value="FAILURE">{isAr ? "فشل (FAILURE)" : "FAILURE"}</SelectItem>
                    <SelectItem value="DENIED">
                      {isAr ? "مرفوض أمنياً (DENIED)" : "DENIED"}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* 9. Workflow State (ONLY rendered when Event Category or Action involves Workflows/Approvals!) */}
              {isWorkflowApplicable && (
                <div className="space-y-1">
                  <Label className="text-[11px]">
                    {isAr ? "حالة الاعتماد وسير العمل" : "Approval / Workflow State"}
                  </Label>
                  <Select
                    value={workflowState}
                    onValueChange={(v) => {
                      setWorkflowState(v);
                      setPage(1);
                    }}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{isAr ? "جميع الحالات" : "All States"}</SelectItem>
                      <SelectItem value="APPROVED">APPROVED (معتمد)</SelectItem>
                      <SelectItem value="REJECTED">REJECTED (مرفوض)</SelectItem>
                      <SelectItem value="SUBMITTED">SUBMITTED (مقدم)</SelectItem>
                      {(facets?.approvalStatuses || []).map((st) => (
                        <SelectItem key={st} value={st}>
                          {st}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* 10. Minimum Financial Impact SAR (ONLY rendered in Financial/Commercial context!) */}
              {isFinancialDeltaApplicable && (
                <div className="space-y-1">
                  <Label className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
                    {isAr ? "الحد الأدنى للأثر المالي (ريال)" : "Min Financial Impact (SAR)"}
                  </Label>
                  <Input
                    type="number"
                    value={minFinancialDelta}
                    onChange={(e) => {
                      setMinFinancialDelta(e.target.value);
                      setPage(1);
                    }}
                    placeholder="مثال: 50000"
                    className="h-8 text-xs border-emerald-400/60"
                  />
                </div>
              )}

              {/* 11 & 12. Entity Type & Entity Ref (ONLY rendered when Category or Module is selected!) */}
              {isEntityTargetingApplicable && (
                <>
                  <div className="space-y-1">
                    <Label className="text-[11px]">
                      {isAr ? "نوع السجل المستهدف" : "Target Entity Type"}
                    </Label>
                    <Select
                      value={entityType}
                      onValueChange={(v) => {
                        setEntityType(v);
                        setPage(1);
                      }}
                    >
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">
                          {isAr ? "جميع أنواع السجلات" : "All Entity Types"}
                        </SelectItem>
                        {facets?.entityTypes.map((et) => (
                          <SelectItem key={et} value={et}>
                            {localizeEntityType(et, isAr)} ({et})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label className="text-[11px]">
                      {isAr ? "رقم المرجع (مثل CNT-0001 / SC-0002)" : "Reference Code / ID"}
                    </Label>
                    <Input
                      value={entityId}
                      onChange={(e) => {
                        setEntityId(e.target.value);
                        setPage(1);
                      }}
                      placeholder="CNT-0001 / IPC-01..."
                      className="h-8 text-xs"
                    />
                  </div>
                </>
              )}
            </div>

            {/* Compact Scope Toggle Pills (Replaces bulky 4-switch row) */}
            <div className="flex items-center gap-2 flex-wrap pt-2 border-t">
              <span className="text-[11px] text-muted-foreground me-1">
                {isAr ? "تخصيص سريع:" : "Quick Scopes:"}
              </span>
              {[
                {
                  active: onlyFinancialEvents,
                  toggle: () => {
                    setOnlyFinancialEvents((v) => !v);
                    setPage(1);
                  },
                  labelAr: "💰 ذات أثر مالي فقط",
                  labelEn: "💰 Financial Impact Only",
                },
                {
                  active: onlySecurityEvents,
                  toggle: () => {
                    setOnlySecurityEvents((v) => !v);
                    setPage(1);
                  },
                  labelAr: "🛡️ أحداث أمنية ومرفوضة",
                  labelEn: "🛡️ Security & Denials",
                },
                {
                  active: onlyApiEvents,
                  toggle: () => {
                    setOnlyApiEvents((v) => !v);
                    setPage(1);
                  },
                  labelAr: "🔌 تكامل API / Webhooks",
                  labelEn: "🔌 API / Webhooks",
                },
                {
                  active: onlyBulkOperations,
                  toggle: () => {
                    setOnlyBulkOperations((v) => !v);
                    setPage(1);
                  },
                  labelAr: "📦 عمليات استيراد جماعية",
                  labelEn: "📦 Bulk Imports",
                },
              ].map((pill, i) => (
                <Badge
                  key={i}
                  variant={pill.active ? "default" : "outline"}
                  onClick={pill.toggle}
                  className="cursor-pointer text-[11px] py-0.5 px-2.5 select-none transition-colors"
                >
                  {isAr ? pill.labelAr : pill.labelEn}
                </Badge>
              ))}
            </div>
          </div>
        )}
      </Card>

      {/* Level 2: Collapsible Audit Event Accordion Rows */}
      {isLoading ? (
        <div className="space-y-2">
          {[...Array(8)].map((_, i) => (
            <Card key={i} className="p-3">
              <Skeleton className="h-4 w-3/4" />
            </Card>
          ))}
        </div>
      ) : items.length === 0 ? (
        <Card className="p-10 text-center">
          <ShieldAlert className="w-10 h-10 text-muted-foreground mx-auto mb-2 opacity-50" />
          <h3 className="font-semibold text-base mb-1">
            {isAr ? "لا توجد سجلات تدقيق مطابقة لمعايير الفلترة" : "No matching audit records found"}
          </h3>
          <p className="text-xs text-muted-foreground mb-3">
            {isAr
              ? "جرّب إزالة بعض شارات الفلترة النشطة أو اضغط على إعادة الضبط"
              : "Try removing some active filter chips or click Reset"}
          </p>
          <Button variant="outline" size="sm" onClick={resetAllFilters}>
            {isAr ? "إعادة ضبط كافة الفلاتر" : "Reset All Filters"}
          </Button>
        </Card>
      ) : (
        <div className="space-y-1.5">
          {items.map((ev) => {
            const changedFields: AuditChangedField[] = Array.isArray(ev.changedFields)
              ? ev.changedFields
              : [];
            const changedCount = changedFields.length;
            const finDelta = ev.financialDelta;
            const roleSnap = (ev.userRoleSnapshot || {}) as Record<string, any>;
            const isExpanded = Boolean(expandedRowIds[ev.id]);

            return (
              <Card
                key={ev.id}
                className="overflow-hidden transition-colors border-l-4 hover:bg-muted/25"
                style={{
                  borderLeftColor:
                    ev.riskLevel === "CRITICAL"
                      ? "#dc2626"
                      : ev.riskLevel === "HIGH"
                      ? "#ea580c"
                      : ev.riskLevel === "MEDIUM"
                      ? "#d97706"
                      : "#64748b",
                }}
              >
                {/* Compact 1-Line Summary Header (Click to Expand / Collapse inline) */}
                <div
                  onClick={() => toggleRowExpansion(ev.id)}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-2.5 cursor-pointer select-none"
                >
                  <div className="flex items-center gap-2 flex-wrap min-w-0 flex-1">
                    {getOutcomeBadge(ev.outcomeStatus)}

                    <span className="text-[11px] font-mono text-muted-foreground shrink-0">
                      {formatUtcTimestamp(ev.timestampUtc)}
                    </span>

                    <Badge
                      variant="secondary"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActionType(actionType === ev.actionType ? "all" : ev.actionType);
                        setPage(1);
                      }}
                      className="text-[11px] px-1.5 py-0 font-semibold cursor-pointer hover:bg-primary/20"
                      title={isAr ? "انقر للفلترة بنوع العملية" : "Click to filter by Action Type"}
                    >
                      {isAr ? ACTION_LABELS_AR[ev.actionType] || ev.actionType : ev.actionType}
                    </Badge>

                    <Badge variant="outline" className="font-mono text-[11px] px-1.5 py-0 bg-background">
                      {ev.eventCode}
                    </Badge>

                    {ev.entityDisplayRef && (
                      <Badge
                        variant="outline"
                        className="text-[11px] px-1.5 py-0 font-semibold text-primary border-primary/40"
                      >
                        {localizeEntityRef(ev, isAr)}
                      </Badge>
                    )}

                    <span className="text-xs font-medium text-foreground truncate max-w-[460px]">
                      {localizeAuditDescription(ev, isAr)}
                    </span>

                    {finDelta && (finDelta.netDelta || finDelta.newAmount) && (
                      <Badge className="bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200 border-emerald-400 gap-0.5 font-mono text-[11px] px-1.5 py-0">
                        <DollarSign className="w-3 h-3" />
                        {formatMoney(
                          finDelta.netDelta !== undefined && finDelta.netDelta !== 0
                            ? finDelta.netDelta
                            : finDelta.newAmount,
                          finDelta.currency || "SAR"
                        )}
                      </Badge>
                    )}

                    {changedCount > 0 && (
                      <Badge variant="secondary" className="gap-1 text-[10px] px-1.5 py-0">
                        <GitCompare className="w-3 h-3 text-blue-600" />
                        {changedCount}
                      </Badge>
                    )}
                  </div>

                  {/* Right Side: Actor + Expand Chevron */}
                  <div className="flex items-center gap-2.5 shrink-0 text-xs">
                    <span className="hidden sm:flex items-center gap-1 text-muted-foreground font-medium">
                      <UserCheck className="w-3.5 h-3.5 text-primary" />
                      {ev.userName}
                    </span>

                    {isExpanded ? (
                      <ChevronUp className="w-4 h-4 text-muted-foreground" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-muted-foreground" />
                    )}
                  </div>
                </div>

                {/* Expanded Inline Details & Quick Field Diff Preview */}
                {isExpanded && (
                  <div className="px-4 pb-3.5 pt-2 border-t bg-muted/15 space-y-2.5 text-xs">
                    <div className="flex items-center gap-2 flex-wrap">
                      {getRiskBadge(ev.riskLevel)}
                      <div className="text-sm font-medium text-foreground">
                        {localizeAuditDescription(ev, isAr)}
                      </div>
                    </div>

                    <div className="flex items-center gap-4 flex-wrap text-muted-foreground">
                      <span className="flex items-center gap-1 font-medium text-foreground">
                        <UserCheck className="w-3.5 h-3.5 text-primary" />
                        {ev.userName}
                        {roleSnap.role ? ` (${roleSnap.role})` : ""}
                        {ev.actingOnBehalfOfUserId && (
                          <span className="text-amber-600 font-semibold">
                            {isAr
                              ? ` [بالإنابة عن: ${ev.actingOnBehalfOfUserId}]`
                              : ` [On behalf of: ${ev.actingOnBehalfOfUserId}]`}
                          </span>
                        )}
                      </span>

                      {ev.companyName && (
                        <span className="flex items-center gap-1">
                          <Building2 className="w-3.5 h-3.5" />
                          {ev.companyName}
                        </span>
                      )}

                      {ev.projectName && (
                        <span className="flex items-center gap-1 text-primary font-medium">
                          <Layers className="w-3.5 h-3.5" />
                          {ev.projectName}
                        </span>
                      )}

                      {ev.contractRef && (
                        <span className="flex items-center gap-1 text-indigo-600 dark:text-indigo-400 font-medium">
                          <FileSpreadsheet className="w-3.5 h-3.5" />
                          {ev.contractRef}
                        </span>
                      )}

                      {ev.ipAddress && (
                        <span className="flex items-center gap-1 font-mono">
                          <Globe className="w-3.5 h-3.5" />
                          {ev.ipAddress}
                        </span>
                      )}

                      {ev.device && (
                        <span className="flex items-center gap-1">
                          <Laptop className="w-3.5 h-3.5" />
                          {ev.device} {ev.browser && ev.browser !== "N/A" ? `• ${ev.browser}` : ""}
                        </span>
                      )}

                      <span className="font-mono text-[11px]">
                        Correlation: {ev.correlationId.slice(0, 12)}...
                      </span>
                    </div>

                    {/* Inline Mini-Diff Table for immediate inspection without opening modal */}
                    {changedCount > 0 && (
                      <div className="border rounded-md overflow-hidden bg-background">
                        <table className="w-full text-xs">
                          <thead className="bg-muted/50 text-[11px]">
                            <tr>
                              <th className="py-1.5 px-2.5 text-start">
                                {isAr ? "الحقل المعدل" : "Changed Field"}
                              </th>
                              <th className="py-1.5 px-2.5 text-start">
                                {isAr ? "قبل التعديل (Before)" : "Before"}
                              </th>
                              <th className="py-1.5 px-2.5 text-start">
                                {isAr ? "بعد التعديل (After)" : "After"}
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y">
                            {changedFields.slice(0, 5).map((cf, i) => (
                              <tr key={i}>
                                <td className="py-1.5 px-2.5 font-medium">{cf.label || cf.path}</td>
                                <td className="py-1.5 px-2.5 font-mono text-red-700 dark:text-red-300 bg-red-50/30 dark:bg-red-950/15">
                                  {cf.old === null || cf.old === undefined
                                    ? "—"
                                    : typeof cf.old === "object"
                                    ? JSON.stringify(cf.old)
                                    : String(cf.old)}
                                </td>
                                <td className="py-1.5 px-2.5 font-mono text-emerald-700 dark:text-emerald-300 bg-emerald-50/30 dark:bg-emerald-950/15">
                                  {cf.new === null || cf.new === undefined
                                    ? "—"
                                    : typeof cf.new === "object"
                                    ? JSON.stringify(cf.new)
                                    : String(cf.new)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {changedCount > 5 && (
                          <div className="px-2.5 py-1 bg-muted/30 text-[11px] text-muted-foreground">
                            {isAr
                              ? `+ ${changedCount - 5} حقول إضافية — افتح الفاحص الجنائي لعرضها بالكامل`
                              : `+ ${changedCount - 5} more fields — open Full Inspector to view all`}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="flex justify-end pt-1">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs gap-1.5"
                        onClick={() => setSelectedEventId(ev.id)}
                      >
                        <Eye className="w-3.5 h-3.5" />
                        {isAr
                          ? "فتح الفاحص الجنائي الكامل وسلسلة الترابط (Full Forensic Inspector)"
                          : "Open Full Forensic Inspector & Correlation Chain"}
                      </Button>
                    </div>
                  </div>
                )}
              </Card>
            );
          })}

          {/* Pagination Footer */}
          <div className="flex items-center justify-between pt-3">
            <div className="text-xs text-muted-foreground">
              {isAr
                ? `صفحة ${pagination.page} من ${pagination.totalPages} (إجمالي ${pagination.totalCount} سجل تدقيق)`
                : `Page ${pagination.page} of ${pagination.totalPages} (${pagination.totalCount} total records)`}
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={pagination.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronRight className="w-4 h-4" />
                {isAr ? "السابق" : "Previous"}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                {isAr ? "التالي" : "Next"}
                <ChevronLeft className="w-4 h-4" />
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Forensic Event Inspector & Side-by-Side Diff Viewer Modal */}
      <Dialog
        open={Boolean(selectedEventId)}
        onOpenChange={(open) => {
          if (!open) setSelectedEventId(null);
        }}
      >
        <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <ShieldAlert className="w-5 h-5 text-primary" />
              {isAr
                ? "فاحص سجل التدقيق الجنائي ومقارنة الحقول (Forensic Audit & Diff Inspector)"
                : "Forensic Audit Record & Side-by-Side Diff Inspector"}
            </DialogTitle>
            <DialogDescription>
              {detailData?.event
                ? `${detailData.event.eventCode} — ID: ${detailData.event.id}`
                : isAr
                ? "جارٍ تحميل تفاصيل السجل..."
                : "Loading audit event details..."}
            </DialogDescription>
          </DialogHeader>

          {isDetailLoading || !detailData?.event ? (
            <div className="space-y-3 py-6">
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-48 w-full" />
            </div>
          ) : (
            (() => {
              const ev = detailData.event;
              const correlated = detailData.correlatedEvents || [];
              const changedFields: AuditChangedField[] = Array.isArray(ev.changedFields)
                ? ev.changedFields
                : [];
              const relatedRecords: AuditRelatedRecord[] = Array.isArray(ev.relatedRecords)
                ? ev.relatedRecords
                : [];
              const fin = ev.financialDelta;

              return (
                <div className="space-y-5">
                  {/* Top Summary Banner */}
                  <div className="p-4 rounded-lg bg-muted/40 border space-y-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      {getRiskBadge(ev.riskLevel)}
                      {getOutcomeBadge(ev.outcomeStatus)}
                      <Badge variant="outline" className="font-mono">
                        {ev.eventCode}
                      </Badge>
                      <Badge variant="secondary">
                        {isAr ? MODULE_LABELS_AR[ev.module] || ev.module : ev.module}
                      </Badge>
                      {ev.chainSequence && (
                        <Badge variant="outline" className="font-mono">
                          Seq #{ev.chainSequence}
                        </Badge>
                      )}
                    </div>
                    <p className="text-sm font-semibold">{localizeAuditDescription(ev, isAr)}</p>
                  </div>

                  {/* Financial Impact Box (if present) */}
                  {fin && (
                    <div className="p-4 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-300 dark:border-emerald-800">
                      <div className="text-xs font-semibold text-emerald-800 dark:text-emerald-300 mb-2 flex items-center gap-1.5">
                        <DollarSign className="w-4 h-4" />
                        {isAr
                          ? "الأثر المالي للعملية (Commercial & Financial Delta)"
                          : "Commercial & Financial Impact"}
                      </div>
                      <div className="grid grid-cols-3 gap-4 text-sm">
                        <div>
                          <span className="text-xs text-muted-foreground block">
                            {isAr ? "القيمة السابقة (Before)" : "Previous Amount"}
                          </span>
                          <span className="font-mono font-semibold">
                            {formatMoney(fin.previousAmount ?? 0, fin.currency || "SAR")}
                          </span>
                        </div>
                        <div>
                          <span className="text-xs text-muted-foreground block">
                            {isAr ? "القيمة الجديدة (After)" : "New Amount"}
                          </span>
                          <span className="font-mono font-semibold">
                            {formatMoney(fin.newAmount ?? 0, fin.currency || "SAR")}
                          </span>
                        </div>
                        <div>
                          <span className="text-xs text-muted-foreground block">
                            {isAr ? "صافي الفارق المالي (Net Delta)" : "Net Financial Delta"}
                          </span>
                          <span className="font-mono font-bold text-emerald-700 dark:text-emerald-300">
                            {formatMoney(fin.netDelta ?? 0, fin.currency || "SAR")}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Tabs for Diffs, Metadata, JSON State, and Correlation Chain */}
                  <Tabs defaultValue="diff" className="w-full">
                    <TabsList className="grid grid-cols-4 w-full">
                      <TabsTrigger value="diff" className="gap-1.5 text-xs">
                        <GitCompare className="w-3.5 h-3.5" />
                        {isAr
                          ? `مقارنة الحقول (${changedFields.length})`
                          : `Field Diffs (${changedFields.length})`}
                      </TabsTrigger>
                      <TabsTrigger value="metadata" className="gap-1.5 text-xs">
                        <FileText className="w-3.5 h-3.5" />
                        {isAr ? "البيانات القياسية" : "Universal Schema"}
                      </TabsTrigger>
                      <TabsTrigger value="json" className="gap-1.5 text-xs">
                        <Layers className="w-3.5 h-3.5" />
                        {isAr ? "الحالة الكاملة (JSON)" : "Before / After JSON"}
                      </TabsTrigger>
                      <TabsTrigger value="chain" className="gap-1.5 text-xs">
                        <Network className="w-3.5 h-3.5" />
                        {isAr
                          ? `الترابط الشجري (${correlated.length})`
                          : `Correlation Chain (${correlated.length})`}
                      </TabsTrigger>
                    </TabsList>

                    {/* Tab 1: Side-by-Side Field Diff Table */}
                    <TabsContent value="diff" className="pt-3">
                      {changedFields.length === 0 ? (
                        <div className="p-8 text-center text-sm text-muted-foreground border rounded-lg">
                          {isAr
                            ? "لا توجد فروقات حقلية مسجلة لهذا الحدث (أو أنه حدث قراءة/دخول)."
                            : "No individual field diffs recorded for this event."}
                        </div>
                      ) : (
                        <div className="border rounded-lg overflow-hidden">
                          <table className="w-full text-sm">
                            <thead className="bg-muted/60 text-xs">
                              <tr>
                                <th className="p-2.5 text-start">
                                  {isAr ? "الحقل (Field)" : "Field"}
                                </th>
                                <th className="p-2.5 text-start">
                                  {isAr ? "القيمة السابقة (Before State)" : "Before State"}
                                </th>
                                <th className="p-2.5 text-start">
                                  {isAr ? "القيمة الجديدة (After State)" : "After State"}
                                </th>
                                <th className="p-2.5 text-start">
                                  {isAr ? "المصدر" : "Origin"}
                                </th>
                              </tr>
                            </thead>
                            <tbody className="divide-y">
                              {changedFields.map((cf, idx) => (
                                <tr key={idx} className="hover:bg-muted/20">
                                  <td className="p-2.5 font-medium">
                                    <div>{cf.label || cf.path}</div>
                                    <div className="text-[11px] font-mono text-muted-foreground">
                                      {cf.path}
                                    </div>
                                  </td>
                                  <td className="p-2.5 font-mono text-xs bg-red-50/40 dark:bg-red-950/20 text-red-700 dark:text-red-300 break-all">
                                    {cf.old === null || cf.old === undefined
                                      ? "—"
                                      : typeof cf.old === "object"
                                      ? JSON.stringify(cf.old)
                                      : String(cf.old)}
                                  </td>
                                  <td className="p-2.5 font-mono text-xs bg-emerald-50/40 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-300 break-all">
                                    {cf.new === null || cf.new === undefined
                                      ? "—"
                                      : typeof cf.new === "object"
                                      ? JSON.stringify(cf.new)
                                      : String(cf.new)}
                                  </td>
                                  <td className="p-2.5 text-xs">
                                    <Badge variant="outline" className="text-[10px]">
                                      {cf.origin === "SYSTEM_DERIVED"
                                        ? isAr
                                          ? "محسوب تلقائياً"
                                          : "SYSTEM_DERIVED"
                                        : isAr
                                        ? "إدخال مستخدم"
                                        : "USER_INPUT"}
                                    </Badge>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </TabsContent>

                    {/* Tab 2: Universal Audit Record Schema Metadata */}
                    <TabsContent value="metadata" className="pt-3">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs border rounded-lg p-4">
                        <div>
                          <span className="text-muted-foreground block">Event ID:</span>
                          <span className="font-mono font-medium">{ev.id}</span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block">Correlation ID:</span>
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-medium">{ev.correlationId}</span>
                            <Button
                              variant="link"
                              size="sm"
                              className="h-auto p-0 text-xs"
                              onClick={() => {
                                setSelectedEventId(null);
                                setSearch(ev.correlationId);
                              }}
                            >
                              {isAr ? "فلترة بهذه السلسلة" : "Filter by Correlation"}
                            </Button>
                          </div>
                        </div>
                        <div>
                          <span className="text-muted-foreground block">Timestamp UTC:</span>
                          <span className="font-mono">{formatUtcTimestamp(ev.timestampUtc)}</span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block">
                            Effective Business Date:
                          </span>
                          <span className="font-mono">
                            {ev.effectiveBusinessDate
                              ? formatUtcTimestamp(ev.effectiveBusinessDate)
                              : "—"}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block">User ID & Name:</span>
                          <span className="font-medium">
                            {ev.userName} ({ev.userId})
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block">
                            Acting On Behalf Of (Delegator):
                          </span>
                          <span>{ev.actingOnBehalfOfUserId || "—"}</span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block">Company / Organization:</span>
                          <span>
                            {ev.companyName || "—"} ({ev.companyId || ev.organizationId || "—"})
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block">Role Snapshot:</span>
                          <span className="font-mono">{JSON.stringify(ev.userRoleSnapshot)}</span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block">Project:</span>
                          <span>
                            {ev.projectName || "—"} ({ev.projectId || "—"})
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block">Contract:</span>
                          <span>
                            {ev.contractRef || "—"} ({ev.contractId || "—"})
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block">Entity Type & ID:</span>
                          <span className="font-mono">
                            {ev.entityType} / {ev.entityId} ({ev.entityDisplayRef || "—"})
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block">
                            Workflow Stage & Approval Status:
                          </span>
                          <span>
                            {ev.workflowStage || "—"} / {ev.approvalStatus || "—"}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block">IP Address & Session:</span>
                          <span className="font-mono">
                            {ev.ipAddress || "—"} / {ev.sessionId || "—"}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block">Device, Browser & Source:</span>
                          <span>
                            {ev.device || "—"} • {ev.browser || "—"} • [{ev.source}]
                            {ev.apiKeyId ? ` (API Key: ${ev.apiKeyId})` : ""}
                          </span>
                        </div>
                        {ev.errorDetails && (
                          <div className="md:col-span-2 p-2.5 bg-red-50 dark:bg-red-950/30 rounded border border-red-200">
                            <span className="text-red-700 font-semibold block">
                              Error / Policy Violation Details:
                            </span>
                            <pre className="font-mono text-[11px] whitespace-pre-wrap mt-1">
                              {JSON.stringify(ev.errorDetails, null, 2)}
                            </pre>
                          </div>
                        )}
                      </div>
                    </TabsContent>

                    {/* Tab 3: Raw Before State vs After State JSON */}
                    <TabsContent value="json" className="pt-3">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div className="border rounded-lg p-3 bg-muted/20">
                          <div className="text-xs font-semibold mb-2 text-red-700 dark:text-red-400">
                            {isAr ? "الحالة قبل التعديل (Before State)" : "Before State JSON"}
                          </div>
                          <pre className="text-xs font-mono whitespace-pre-wrap overflow-x-auto max-h-80">
                            {ev.beforeState
                              ? JSON.stringify(ev.beforeState, null, 2)
                              : isAr
                              ? "لا توجد حالة سابقة (سجل جديد)"
                              : "null (New Record / No prior state)"}
                          </pre>
                        </div>
                        <div className="border rounded-lg p-3 bg-muted/20">
                          <div className="text-xs font-semibold mb-2 text-emerald-700 dark:text-emerald-400">
                            {isAr ? "الحالة بعد التعديل (After State)" : "After State JSON"}
                          </div>
                          <pre className="text-xs font-mono whitespace-pre-wrap overflow-x-auto max-h-80">
                            {ev.afterState
                              ? JSON.stringify(ev.afterState, null, 2)
                              : isAr
                              ? "لا توجد حالة لاحقة"
                              : "null"}
                          </pre>
                        </div>
                      </div>
                    </TabsContent>

                    {/* Tab 4: Related Records & Correlated Transaction Chain */}
                    <TabsContent value="chain" className="pt-3 space-y-4">
                      {relatedRecords.length > 0 && (
                        <div className="space-y-2">
                          <div className="text-xs font-semibold flex items-center gap-1.5">
                            <Link2 className="w-4 h-4 text-primary" />
                            {isAr
                              ? "الكيانات التعاقدية المرتبطة بهذا الحدث (Related Business Entities)"
                              : "Related Business Entities"}
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {relatedRecords.map((rel, idx) => (
                              <Badge
                                key={idx}
                                variant="outline"
                                className="cursor-pointer hover:bg-primary/10 py-1 px-2.5 gap-1.5"
                                onClick={() => {
                                  setSelectedEventId(null);
                                  if (rel.entityType === "PROJECT") handleProjectChange(rel.entityId);
                                  else if (rel.entityType === "CONTRACT") setContractId(rel.entityId);
                                  else setEntityId(rel.entityId);
                                }}
                              >
                                <span className="font-semibold text-primary">{rel.entityType}:</span>
                                <span>{rel.ref || rel.entityId}</span>
                                <span className="text-[10px] text-muted-foreground">
                                  ({rel.role})
                                </span>
                              </Badge>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="space-y-2">
                        <div className="text-xs font-semibold flex items-center gap-1.5">
                          <History className="w-4 h-4 text-primary" />
                          {isAr
                            ? `سلسلة الأحداث المترابطة ضمن نفس المعاملة (Correlation ID: ${ev.correlationId})`
                            : `Correlated Events in Same Transaction (${ev.correlationId})`}
                        </div>
                        <div className="space-y-2">
                          {correlated.map((cev) => (
                            <div
                              key={cev.id}
                              onClick={() => setSelectedEventId(cev.id)}
                              className={`p-3 rounded border text-xs cursor-pointer transition-colors ${
                                cev.id === ev.id
                                  ? "bg-primary/10 border-primary"
                                  : "hover:bg-muted/40"
                              }`}
                            >
                              <div className="flex items-center justify-between">
                                <span className="font-mono font-semibold">{cev.eventCode}</span>
                                <span className="text-muted-foreground">
                                  {formatUtcTimestamp(cev.timestampUtc)}
                                </span>
                              </div>
                              <div className="mt-1">{localizeAuditDescription(cev, isAr)}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </TabsContent>
                  </Tabs>
                </div>
              );
            })()
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
