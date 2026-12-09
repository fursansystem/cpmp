import type { Express, Request, Response, NextFunction } from "express";
import { db, executeReadOnlySql } from "./db";
import {
  auditEvents,
  auditEntityLinks,
  projects,
  organizations,
  subcontractorContracts,
  users,
} from "@shared/schema";
import { and, desc, eq, gte, lte, or, sql, inArray } from "drizzle-orm";
import {
  ensureAuditTablesAndBackfill,
  getAuditContext,
  recordAuditEvent,
} from "./audit-service";

// ============================================================================
// TIER-1 API ROUTE TAXONOMY CLASSIFIER (P1 - 1.4)
// Automatically maps platform endpoints to standardized enterprise event codes
// ============================================================================

interface RouteClassification {
  module: string;
  entityType: string;
  actionType: string;
  eventCategory: string;
  eventCode: string;
  riskLevel: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  descriptionAr: string;
  descriptionEn: string;
}

export function classifyApiMutation(
  method: string,
  path: string,
  body: Record<string, any> | undefined,
  statusCode: number
): RouteClassification | null {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return null;
  // Skip internal non-mutation polling or audit query routes
  if (path.startsWith("/api/audit-events")) return null;

  const isDenied = statusCode === 401 || statusCode === 403;
  const isFailed = statusCode >= 400;

  // 1. Authentication & Identity
  if (path === "/api/login" || path === "/api/auth/login") {
    return {
      module: "USERS_ROLES",
      entityType: "USER_SESSION",
      actionType: isFailed ? "AUTH_CHALLENGE" : "LOGIN",
      eventCategory: isFailed ? "SECURITY" : "USER",
      eventCode: isFailed ? "IDENTITY.USER.LOGIN_FAILED" : "IDENTITY.USER.LOGIN_SUCCESS",
      riskLevel: isFailed ? "HIGH" : "LOW",
      descriptionAr: isFailed
        ? `محاولة تسجيل دخول فاشلة للحساب (${body?.username || "غير معروف"})`
        : `تسجيل دخول ناجح للمستخدم (${body?.username || ""})`,
      descriptionEn: isFailed
        ? `Failed login attempt for username (${body?.username || "unknown"})`
        : `Successful user login (${body?.username || ""})`,
    };
  }

  if (path === "/api/logout" || path === "/api/auth/logout") {
    return {
      module: "USERS_ROLES",
      entityType: "USER_SESSION",
      actionType: "LOGOUT",
      eventCategory: "USER",
      eventCode: "IDENTITY.USER.LOGOUT",
      riskLevel: "LOW",
      descriptionAr: "تسجيل خروج المستخدم من المنصة",
      descriptionEn: "User logged out of platform",
    };
  }

  if (path.includes("/password")) {
    return {
      module: "USERS_ROLES",
      entityType: "USER",
      actionType: "UPDATE",
      eventCategory: "SECURITY",
      eventCode: "IDENTITY.USER.PASSWORD_CHANGED",
      riskLevel: "HIGH",
      descriptionAr: "تغيير كلمة المرور للحساب",
      descriptionEn: "User password changed",
    };
  }

  // 2. Users & Roles & Permissions
  if (path.startsWith("/api/users") || path.includes("/permissions")) {
    const act = m === "POST" ? "CREATE" : m === "DELETE" ? "DELETE" : "UPDATE";
    const isPerm = path.includes("/permissions") || body?.role !== undefined || body?.isAdmin !== undefined;
    return {
      module: "USERS_ROLES",
      entityType: isPerm ? "ROLE_PERMISSION" : "USER",
      actionType: act,
      eventCategory: isPerm ? "SECURITY" : "USER",
      eventCode: isPerm ? `IDENTITY.ROLE.${act}D` : `IDENTITY.USER.${act}D`,
      riskLevel: isPerm || act === "DELETE" ? "CRITICAL" : "HIGH",
      descriptionAr: isPerm
        ? `تعديل صلاحيات وأدوار المستخدم (${body?.fullNameArabic || body?.username || ""})`
        : `${act === "CREATE" ? "إنشاء" : act === "DELETE" ? "حذف" : "تحديث"} حساب مستخدم (${body?.fullNameArabic || body?.fullName || body?.username || ""})`,
      descriptionEn: `${act} user/role record`,
    };
  }

  // 3. Companies & Organizations
  if (path.startsWith("/api/organizations")) {
    const act = m === "POST" ? "CREATE" : m === "DELETE" ? "DELETE" : "UPDATE";
    return {
      module: "COMPANIES_ORGANIZATIONS",
      entityType: "ORGANIZATION",
      actionType: act,
      eventCategory: "USER",
      eventCode: `ORG.COMPANY.${act}D`,
      riskLevel: "HIGH",
      descriptionAr: `${act === "CREATE" ? "تسجيل شركة/منظمة جديدة" : "تحديث بيانات الشركة"} (${body?.nameArabic || body?.name || ""})`,
      descriptionEn: `${act} organization (${body?.name || ""})`,
    };
  }

  // 4. Master BOQs & Subcontractor Contract BOQs & Variations (VOs)
  if (path.includes("/boq")) {
    const isBulk = path.includes("/import") || path.includes("/bulk") || Array.isArray(body?.items);
    const isMaster = path.includes("/master-boq") || path.includes("/project-boq");
    const isVariation = Boolean(body?.isVariation) || path.includes("/vo") || body?.voStatus !== undefined;

    if (isVariation) {
      const voAction =
        body?.voStatus === "approved"
          ? "APPROVE"
          : body?.voStatus === "rejected"
          ? "REJECT"
          : m === "POST"
          ? "CREATE"
          : "UPDATE";
      return {
        module: "VARIATIONS_VO",
        entityType: "VARIATION_ORDER_ITEM",
        actionType: voAction,
        eventCategory: "VARIATION",
        eventCode:
          voAction === "APPROVE"
            ? "VARIATION.ORDER.APPROVED"
            : voAction === "REJECT"
            ? "VARIATION.ORDER.REJECTED"
            : `VARIATION.ITEM.${voAction}D`,
        riskLevel: voAction === "APPROVE" || voAction === "REJECT" ? "CRITICAL" : "HIGH",
        descriptionAr:
          voAction === "APPROVE"
            ? `اعتماد بند أمر تغييري (${body?.variationRef || body?.itemCode || ""})`
            : voAction === "REJECT"
            ? `رفض بند أمر تغييري (${body?.variationRef || body?.itemCode || ""})`
            : `تحديث/إضافة بند أمر تغييري (${body?.variationRef || body?.itemCode || ""}) — ${body?.description || ""}`,
        descriptionEn: `Variation Order item ${voAction}`,
      };
    }

    const act = isBulk ? "IMPORT" : m === "POST" ? "CREATE" : m === "DELETE" ? "DELETE" : "UPDATE";
    const rateChanged = body?.unitRate !== undefined;
    const qtyChanged = body?.contractQty !== undefined;

    return {
      module: isMaster ? "MASTER_BOQ" : "SUBCONTRACTOR_BOQ",
      entityType: isMaster ? "MASTER_BOQ_ITEM" : "CONTRACT_BOQ_ITEM",
      actionType: act,
      eventCategory: "BOQ",
      eventCode: isBulk
        ? "BOQ.MASTER.IMPORTED"
        : rateChanged && m !== "POST"
        ? "BOQ.ITEM.UNIT_RATE_MODIFIED"
        : qtyChanged && m !== "POST"
        ? "BOQ.ITEM.QUANTITY_REVISED"
        : `BOQ.ITEM.${act}D`,
      riskLevel: rateChanged || act === "DELETE" || isBulk ? "CRITICAL" : "HIGH",
      descriptionAr: isBulk
        ? `استيراد/تحديث جماعي لجدول الكميات (${Array.isArray(body?.items) ? body.items.length + " بند" : ""})`
        : `${act === "CREATE" ? "إضافة بند جدول كميات" : act === "DELETE" ? "حذف بند جدول كميات" : "تعديل كمية/سعر بند جدول كميات"} (${body?.itemCode || ""}) ${body?.description || ""}`,
      descriptionEn: `BOQ item ${act}`,
    };
  }

  // 5. Subcontractor Contracts
  if (path.includes("/subcontractor-contracts") || path.includes("/contracts")) {
    const isSettle = path.includes("/settle") || body?.status === "settled";
    const isTerminate = path.includes("/terminate") || body?.status === "terminated";
    const act = isSettle
      ? "LOCK"
      : isTerminate
      ? "VOID"
      : m === "POST"
      ? "CREATE"
      : m === "DELETE"
      ? "DELETE"
      : "UPDATE";
    return {
      module: "CONTRACTS",
      entityType: "CONTRACT",
      actionType: act,
      eventCategory: "CONTRACT",
      eventCode: isSettle
        ? "CONTRACT.STATUS.FINAL_ACCOUNT_CLOSED"
        : isTerminate
        ? "CONTRACT.STATUS.TERMINATED"
        : m === "POST"
        ? "CONTRACT.AGREEMENT.AWARDED"
        : "CONTRACT.AGREEMENT.VALUE_AMENDED",
      riskLevel: "CRITICAL",
      descriptionAr: isSettle
        ? `تسوية وإقفال الحساب الختامي للعقد (${body?.contractNo || ""})`
        : isTerminate
        ? `إنهاء/فسخ العقد (${body?.contractNo || ""})`
        : m === "POST"
        ? `إنشاء وترسية عقد مقاول باطن جديد (${body?.title || body?.subcontractorName || ""})`
        : `تعديل بنود/قيمة العقد (${body?.title || body?.contractNo || ""})`,
      descriptionEn: `Contract ${act}`,
    };
  }

  // 6. Interim Payment Certificates (IPCs) & Progress Certificates
  if (path.includes("/subcontractor-certificates") || path.includes("/certificates")) {
    const isApprove = path.endsWith("/approve") || body?.status === "approved";
    const isReject = path.endsWith("/reject") || body?.status === "rejected";
    const isSubmit = path.endsWith("/submit") || body?.status === "submitted";
    const isPay = path.endsWith("/pay") || body?.status === "paid";

    const act = isApprove
      ? "CERTIFY"
      : isReject
      ? "REJECT"
      : isSubmit
      ? "SUBMIT"
      : isPay
      ? "APPROVE"
      : m === "POST"
      ? "CREATE"
      : m === "DELETE"
      ? "DELETE"
      : "UPDATE";

    return {
      module: "INTERIM_PAYMENT_CERTIFICATES",
      entityType: "IPC_CERTIFICATE",
      actionType: act,
      eventCategory: "CERTIFICATE",
      eventCode: isApprove
        ? "IPC.CERTIFICATE.CERTIFIED_BY_CONSULTANT"
        : isReject
        ? "IPC.CERTIFICATE.REJECTED"
        : isSubmit
        ? "PAYMENT_APP.CONTRACTOR.SUBMITTED"
        : isPay
        ? "IPC.CERTIFICATE.PAID"
        : `PROGRESS.VALUATION.${act}D`,
      riskLevel: isApprove || isPay || isReject ? "CRITICAL" : "HIGH",
      descriptionAr: isApprove
        ? "تصديق واعتماد المستخلص الجاري (IPC)"
        : isReject
        ? `رفض المستخلص الجاري (${body?.rejectReason || ""})`
        : isSubmit
        ? "تقديم المستخلص الجاري للمراجعة والتصديق"
        : isPay
        ? "تأكيد صرف المستخلص المعتمد"
        : `${act === "CREATE" ? "إنشاء مسودة مستخلص جديد" : "تحديث بيانات وحصر المستخلص"}`,
      descriptionEn: `Payment Certificate ${act}`,
    };
  }

  // 7. Payment Orders, Bill Requests, Invoices, Chargebacks & Fines
  if (
    path.includes("/payment-orders") ||
    path.includes("/bill-requests") ||
    path.includes("/invoices") ||
    path.includes("/chargebacks") ||
    path.includes("/fines")
  ) {
    const isOrder = path.includes("/payment-orders");
    const isInvoice = path.includes("/invoices") || path.includes("/bill-requests");
    const isChargeback = path.includes("/chargebacks");
    const isApprove = path.endsWith("/approve");
    const isPay = path.endsWith("/pay");
    const isReject = path.endsWith("/reject") || path.endsWith("/cancel");

    const act = isPay
      ? "APPROVE"
      : isApprove
      ? "APPROVE"
      : isReject
      ? "REJECT"
      : m === "POST"
      ? "CREATE"
      : m === "DELETE"
      ? "DELETE"
      : "UPDATE";

    return {
      module: isOrder ? "PAYMENT_APPLICATIONS" : isInvoice ? "INVOICES" : "FINANCIAL_PAYMENTS",
      entityType: isOrder
        ? "PAYMENT_ORDER"
        : isInvoice
        ? "INVOICE_BILL_REQUEST"
        : isChargeback
        ? "SUBCONTRACTOR_CHARGEBACK"
        : "PAYMENT_FINE",
      actionType: act,
      eventCategory: "FINANCIAL",
      eventCode: isPay
        ? "INVOICE.PAYMENT.DISBURSED"
        : isApprove
        ? "INVOICE.PAYMENT.APPROVED"
        : isReject
        ? "INVOICE.PAYMENT.VOIDED"
        : `FINANCIAL.RECORD.${act}D`,
      riskLevel: isPay || isApprove ? "CRITICAL" : "HIGH",
      descriptionAr: isPay
        ? `صرف دفعة مالية (${body?.paymentReference || body?.payeeName || ""})`
        : isApprove
        ? `اعتماد أمر دفع / مطالبة مالية (${body?.payeeName || ""})`
        : `عملية مالية (${act}) في وحدة المدفوعات والفواتير`,
      descriptionEn: `Financial transaction ${act}`,
    };
  }

  // 8. Progress Matrix & WBS
  if (path.includes("/progress-matrix")) {
    return {
      module: "PROGRESS_CERTIFICATES",
      entityType: "PROGRESS_WBS_MATRIX",
      actionType: m === "POST" ? "CREATE" : m === "DELETE" ? "DELETE" : "UPDATE",
      eventCategory: "CERTIFICATE",
      eventCode: "PROGRESS.MEASUREMENT.SITE_INSPECTED",
      riskLevel: "MEDIUM",
      descriptionAr: "تحديث مصفوفة نسب الإنجاز الميداني وهيكل تجزئة العمل (WBS)",
      descriptionEn: "Progress Matrix / WBS valuation updated",
    };
  }

  // 9. Procurement, Purchase Orders, RFQs & Vendors
  if (
    path.includes("/purchase-orders") ||
    path.includes("/rfqs") ||
    path.includes("/quotations") ||
    path.includes("/suppliers") ||
    path.includes("/subcontractors")
  ) {
    const isVendor = path.includes("/suppliers") || path.includes("/subcontractors");
    const isPo = path.includes("/purchase-orders");
    const act = path.endsWith("/approve")
      ? "APPROVE"
      : m === "POST"
      ? "CREATE"
      : m === "DELETE"
      ? "DELETE"
      : "UPDATE";
    return {
      module: isVendor ? "VENDORS" : isPo ? "PURCHASE_ORDERS" : "PROCUREMENT",
      entityType: isVendor ? "VENDOR" : isPo ? "PURCHASE_ORDER" : "TENDER_RFQ",
      actionType: act,
      eventCategory: isPo ? "FINANCIAL" : "CONTRACT",
      eventCode: isVendor
        ? `VENDOR.MASTER.${act}D`
        : isPo
        ? `PO.COMMITMENT.${act}D`
        : `CONTRACT.TENDER.${act}D`,
      riskLevel: act === "APPROVE" || isPo ? "HIGH" : "MEDIUM",
      descriptionAr: isVendor
        ? `${act === "CREATE" ? "إضافة مورد/مقاول باطن" : "تحديث سجل مورد/مقاول باطن"} (${body?.name || ""})`
        : isPo
        ? `عملية على أمر شراء (${act})`
        : `عملية في المشتريات وطلبات عروض الأسعار (${act})`,
      descriptionEn: `Procurement / PO / Vendor ${act}`,
    };
  }

  // 10. Workflow Requests, RFIs, Submittals, Inspection Requests (MIR/WIR)
  if (path.startsWith("/api/requests") || path.includes("/revisions")) {
    const isStatusChange = path.includes("/status") || body?.status !== undefined;
    const act = isStatusChange
      ? body?.status === "approved"
        ? "APPROVE"
        : body?.status === "rejected"
        ? "REJECT"
        : "UPDATE"
      : m === "POST"
      ? "CREATE"
      : m === "DELETE"
      ? "DELETE"
      : "UPDATE";
    return {
      module: "WORKFLOWS_APPROVALS",
      entityType: "WORKFLOW_REQUEST",
      actionType: act,
      eventCategory: "WORKFLOW",
      eventCode:
        act === "APPROVE"
          ? "WORKFLOW.STEP.APPROVED"
          : act === "REJECT"
          ? "WORKFLOW.STEP.REJECTED"
          : `WORKFLOW.INSTANCE.${act}D`,
      riskLevel: act === "APPROVE" || act === "REJECT" ? "HIGH" : "MEDIUM",
      descriptionAr:
        act === "APPROVE"
          ? `اعتماد طلب فني/تعاقدي في سير العمل (${body?.remarks || ""})`
          : act === "REJECT"
          ? `رفض طلب فني/تعاقدي في سير العمل (${body?.remarks || ""})`
          : `${act === "CREATE" ? "تقديم طلب جديد في سير العمل" : "تحديث طلب سير العمل"} (${body?.title || ""})`,
      descriptionEn: `Workflow Request ${act}`,
    };
  }

  // 11. Documents & Folders
  if (path.startsWith("/api/documents") || path.includes("/folders")) {
    const act = m === "POST" ? "CREATE" : m === "DELETE" ? "DELETE" : "UPDATE";
    return {
      module: "DOCUMENTS",
      entityType: "DOCUMENT",
      actionType: act,
      eventCategory: "TECHNICAL",
      eventCode: `DOCUMENT.DRAWING.${act === "CREATE" ? "UPLOADED" : act + "D"}`,
      riskLevel: act === "DELETE" ? "HIGH" : "MEDIUM",
      descriptionAr: `${act === "CREATE" ? "رفع وثيقة/مخطط هندسي" : act === "DELETE" ? "حذف وثيقة" : "تحديث وثيقة"} (${body?.name || body?.fileName || ""})`,
      descriptionEn: `Document ${act}`,
    };
  }

  // 12. Projects
  if (path.startsWith("/api/projects")) {
    const act = m === "POST" ? "CREATE" : m === "DELETE" ? "DELETE" : "UPDATE";
    return {
      module: "PROJECTS",
      entityType: "PROJECT",
      actionType: act,
      eventCategory: isDenied ? "SECURITY" : "PROJECT",
      eventCode: `PROJECT.RECORD.${act}D`,
      riskLevel: act === "DELETE" || act === "CREATE" ? "HIGH" : "MEDIUM",
      descriptionAr: `${act === "CREATE" ? "إنشاء مشروع جديد" : act === "DELETE" ? "حذف مشروع" : "تحديث بيانات المشروع"} (${body?.name || ""})`,
      descriptionEn: `Project ${act}`,
    };
  }

  // 13. Webhooks & ERP Integrations
  if (path.includes("/webhooks") || path.includes("/erp")) {
    const act = m === "POST" ? "CREATE" : m === "DELETE" ? "DELETE" : "CONFIG_CHANGE";
    return {
      module: "API_INTEGRATIONS",
      entityType: "ERP_WEBHOOK_INTEGRATION",
      actionType: act,
      eventCategory: "SYSTEM",
      eventCode: `SYSTEM.ERP_SYNC.${act}`,
      riskLevel: "HIGH",
      descriptionAr: `عملية تكامل أو تهيئة ربط خارجي ERP/Webhook (${path})`,
      descriptionEn: `ERP / Webhook integration ${act}`,
    };
  }

  // 14. My Space (Tasks, Planner Buckets, Delegations, and SHA-256 Approvals)
  if (path.startsWith("/api/my-space")) {
    if (path.includes("/approvals/decide")) {
      const dec = body?.decision === "reject" ? "REJECT" : "APPROVE";
      return {
        module: "MY_SPACE_APPROVALS",
        entityType: String(body?.entityType || "APPROVAL_DECISION").toUpperCase(),
        actionType: isDenied ? "ACCESS_DENIED" : dec,
        eventCategory: isDenied ? "SECURITY" : "WORKFLOW",
        eventCode: isDenied
          ? "SECURITY.APPROVAL.DENIED"
          : dec === "APPROVE"
          ? "WORKFLOW.APPROVAL.SIGNED_SHA256"
          : "WORKFLOW.APPROVAL.RETURNED",
        riskLevel: isDenied ? "CRITICAL" : "HIGH",
        descriptionAr: isDenied
          ? `محاولة اعتماد مرفوضة أمنياً (SoD / توقيع مفقود) على (${body?.entityType || ""})`
          : dec === "APPROVE"
          ? `اعتماد وتوقيع رقمي من مكتب الاعتمادات (${body?.entityType || ""})`
          : `رفض / إعادة معاملة من مكتب الاعتمادات (${body?.entityType || ""})`,
        descriptionEn: `My Space Approval ${dec}`,
      };
    }
    if (path.includes("/delegations")) {
      const act = path.includes("/recall") ? "VOID" : m === "POST" ? "CREATE" : "UPDATE";
      return {
        module: "MY_SPACE_GOVERNANCE",
        entityType: "WORK_DELEGATION",
        actionType: isDenied ? "ACCESS_DENIED" : act,
        eventCategory: isDenied ? "SECURITY" : "WORKFLOW",
        eventCode: isDenied ? "SECURITY.DELEGATION.DENIED" : `WORKFLOW.DELEGATION.${act}D`,
        riskLevel: "HIGH",
        descriptionAr: `إجراء تفويض / مراجعة فنية في مساحتي (${path})`,
        descriptionEn: `My Space Delegation ${act}`,
      };
    }
    const act = m === "POST" ? "CREATE" : m === "DELETE" ? "DELETE" : "UPDATE";
    return {
      module: "MY_SPACE_WORKSPACE",
      entityType: path.includes("/buckets") ? "WORK_BUCKET" : path.includes("/overlays") ? "WORK_OVERLAY" : "TASK",
      actionType: isDenied ? "ACCESS_DENIED" : act,
      eventCategory: isDenied ? "SECURITY" : "WORKFLOW",
      eventCode: `MY_SPACE.ITEM.${act}D`,
      riskLevel: "LOW",
      descriptionAr: `تحديث عنصر في مساحتي (${body?.title || body?.nameAr || path})`,
      descriptionEn: `My Space ${act}`,
    };
  }

  // Fallback for any other state-mutating API call
  const defaultAct = m === "POST" ? "CREATE" : m === "DELETE" ? "DELETE" : "UPDATE";
  return {
    module: "SETTINGS_CONFIGURATION",
    entityType: "SYSTEM_RECORD",
    actionType: isDenied ? "ACCESS_DENIED" : defaultAct,
    eventCategory: isDenied ? "SECURITY" : "SYSTEM",
    eventCode: isDenied
      ? "SECURITY.ACCESS.UNAUTHORIZED_ENTITY_ATTEMPT"
      : `SYSTEM.RECORD.${defaultAct}D`,
    riskLevel: isDenied ? "CRITICAL" : "LOW",
    descriptionAr: isDenied
      ? `محاولة وصول غير مصرح بها إلى (${path})`
      : `عملية نظام (${defaultAct}) على المسار (${path})`,
    descriptionEn: `${defaultAct} on ${path}`,
  };
}

// Express middleware that automatically audits Tier-1 HTTP mutations
export function automaticTier1AuditMiddleware(req: Request, res: Response, next: NextFunction) {
  if (!req.path.startsWith("/api") || req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
    return next();
  }
  if (req.path.startsWith("/api/audit-events") || req.path.startsWith("/api/activities")) {
    return next();
  }

  let responsePayload: any = null;
  const origJson = res.json;
  res.json = function (body?: any) {
    responsePayload = body;
    return origJson.call(res, body);
  };

  res.on("finish", () => {
    const ctx = getAuditContext();
    if (ctx?.explicitEventRecorded) return;

    const classification = classifyApiMutation(req.method, req.path, req.body, res.statusCode);
    if (!classification) return;

    const user = req.user as any;

    const isSuccess = res.statusCode >= 200 && res.statusCode < 400;
    const isDenied = res.statusCode === 401 || res.statusCode === 403;
    const outcomeStatus: "SUCCESS" | "FAILURE" | "DENIED" = isDenied
      ? "DENIED"
      : isSuccess
      ? "SUCCESS"
      : "FAILURE";

    // Extract projectId, contractId, entityId from URL params, body, or response
    const projectMatch = req.path.match(/\/projects\/([^/]+)/);
    const contractMatch = req.path.match(/\/(?:subcontractor-)?contracts\/([^/]+)/);
    const segments = req.path.split("/").filter(Boolean);
    const lastSeg = segments[segments.length - 1];
    const secondLastSeg = segments[segments.length - 2];

    const projectId =
      (projectMatch && projectMatch[1]) ||
      req.body?.projectId ||
      responsePayload?.projectId ||
      (classification.entityType === "PROJECT" ? responsePayload?.id : null) ||
      null;

    const contractId =
      (contractMatch && contractMatch[1]) ||
      req.body?.contractId ||
      req.body?.subcontractorContractId ||
      responsePayload?.contractId ||
      (classification.entityType === "CONTRACT" ? responsePayload?.id : null) ||
      null;

    const entityId =
      responsePayload?.id ||
      req.body?.id ||
      (!["approve", "reject", "submit", "pay", "settle", "terminate", "login", "logout"].includes(lastSeg)
        ? lastSeg
        : secondLastSeg) ||
      "system";

    const displayRef =
      responsePayload?.contractNo ||
      responsePayload?.certNo ||
      responsePayload?.orderNo ||
      responsePayload?.requestNo ||
      responsePayload?.chargeNo ||
      responsePayload?.transactionNo ||
      responsePayload?.handoverNo ||
      responsePayload?.itemCode ||
      responsePayload?.variationRef ||
      responsePayload?.title ||
      responsePayload?.name ||
      req.body?.itemCode ||
      req.body?.title ||
      req.body?.name ||
      req.body?.username ||
      String(entityId);

    const afterState =
      isSuccess && responsePayload && typeof responsePayload === "object" && !Array.isArray(responsePayload)
        ? responsePayload
        : req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? req.body
        : null;

    const effectiveDate =
      responsePayload?.periodTo ||
      responsePayload?.paidDate ||
      responsePayload?.invoiceDate ||
      req.body?.periodTo ||
      req.body?.paidDate ||
      null;

    const errorDetails = !isSuccess
      ? {
          httpStatus: res.statusCode,
          message: responsePayload?.error || responsePayload?.message || "Request failed",
          path: req.path,
          method: req.method,
        }
      : null;

    void recordAuditEvent({
      userId: user?.id || ctx?.userId || (req.body?.username ? `user:${req.body.username}` : "anonymous"),
      userName:
        user?.fullNameArabic ||
        user?.fullName ||
        user?.username ||
        ctx?.userName ||
        req.body?.username ||
        "Anonymous",
      projectId,
      contractId,
      module: classification.module,
      entityType: classification.entityType,
      entityId: String(entityId),
      entityDisplayRef: String(displayRef),
      actionType: classification.actionType,
      eventCategory: classification.eventCategory,
      eventCode: classification.eventCode,
      description: `${classification.descriptionAr} — [${displayRef}]`,
      beforeState: null,
      afterState,
      effectiveBusinessDate: effectiveDate,
      workflowStage: responsePayload?.status || req.body?.status || null,
      approvalStatus:
        classification.actionType === "APPROVE" || classification.actionType === "CERTIFY"
          ? "APPROVED"
          : classification.actionType === "REJECT"
          ? "REJECTED"
          : classification.actionType === "SUBMIT"
          ? "SUBMITTED"
          : responsePayload?.status || null,
      riskLevel: isDenied ? "CRITICAL" : classification.riskLevel,
      outcomeStatus,
      errorDetails,
      isAutoFallback: true,
    });
  });

  next();
}

// ============================================================================
// 18-DIMENSION AUDIT QUERY & FACETS REST ENDPOINTS (P1 - 1.5)
// ============================================================================

export function registerAuditRoutes(app: Express) {
  // Ensure schema and backfill run once
  void ensureAuditTablesAndBackfill();

  // 1. Get Facets / Filter Dropdown Options
  app.get("/api/audit-events/facets", async (_req: Request, res: Response) => {
    try {
      const [projectList, orgList, contractList, userList, distinctFacets] = await Promise.all([
        db.select({ id: projects.id, name: projects.name }).from(projects).limit(200),
        db
          .select({
            id: organizations.id,
            name: organizations.name,
            nameArabic: organizations.nameArabic,
          })
          .from(organizations)
          .limit(200),
        db
          .select({
            id: subcontractorContracts.id,
            contractNo: subcontractorContracts.contractNo,
            title: subcontractorContracts.title,
            subcontractorName: subcontractorContracts.subcontractorName,
            projectId: subcontractorContracts.projectId,
          })
          .from(subcontractorContracts)
          .limit(300),
        db
          .select({
            id: users.id,
            username: users.username,
            fullName: users.fullName,
            fullNameArabic: users.fullNameArabic,
            role: users.role,
          })
          .from(users)
          .limit(300),
        executeReadOnlySql(sql`
          SELECT
            ARRAY(SELECT DISTINCT module FROM audit_events WHERE module IS NOT NULL ORDER BY module) AS modules,
            ARRAY(SELECT DISTINCT event_category FROM audit_events WHERE event_category IS NOT NULL ORDER BY event_category) AS categories,
            ARRAY(SELECT DISTINCT event_code FROM audit_events WHERE event_code IS NOT NULL ORDER BY event_code) AS event_codes,
            ARRAY(SELECT DISTINCT entity_type FROM audit_events WHERE entity_type IS NOT NULL ORDER BY entity_type) AS entity_types,
            ARRAY(SELECT DISTINCT action_type FROM audit_events WHERE action_type IS NOT NULL ORDER BY action_type) AS action_types,
            ARRAY(SELECT DISTINCT workflow_stage FROM audit_events WHERE workflow_stage IS NOT NULL ORDER BY workflow_stage) AS workflow_stages,
            ARRAY(SELECT DISTINCT approval_status FROM audit_events WHERE approval_status IS NOT NULL ORDER BY approval_status) AS approval_statuses
        `),
      ]);

      const row = ((distinctFacets as any).rows?.[0] || {}) as Record<string, string[]>;

      res.json({
        projects: projectList,
        companies: orgList.map((o) => ({
          id: o.id,
          name: o.nameArabic || o.name,
          nameEn: o.name,
        })),
        contracts: contractList.map((c) => ({
          id: c.id,
          label: `${c.contractNo} - ${c.title} (${c.subcontractorName})`,
          projectId: c.projectId,
        })),
        users: userList.map((u) => ({
          id: u.id,
          name: u.fullNameArabic || u.fullName || u.username,
          role: u.role,
        })),
        modules: row.modules || [],
        eventCategories: row.categories || [],
        eventCodes: row.event_codes || [],
        entityTypes: row.entity_types || [],
        actionTypes: row.action_types || [],
        workflowStages: row.workflow_stages || [],
        approvalStatuses: row.approval_statuses || [],
      });
    } catch (error: any) {
      console.error("[AuditRoutes] Error fetching facets:", error);
      res.status(500).json({ error: error.message || "Failed to load audit facets" });
    }
  });

  // 2. Main 18-Dimension Query Endpoint
  app.get("/api/audit-events", async (req: Request, res: Response) => {
    try {
      await ensureAuditTablesAndBackfill();
      const {
        from,
        to,
        dateMode = "timestamp", // timestamp | effective | backdated
        projectId,
        contractId,
        includeContractChildren = "true",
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
        onlyApiEvents,
        onlyFinancialEvents,
        minFinancialDelta,
        onlySecurityEvents,
        onlyBulkOperations,
        search,
        page = "1",
        pageSize = "50",
      } = req.query as Record<string, string | undefined>;

      const conditions = [];

      // 1. Date Range & Backdated Mode
      const dateCol =
        dateMode === "effective" ? auditEvents.effectiveBusinessDate : auditEvents.timestampUtc;
      if (from) {
        const fromDate = new Date(from);
        if (!Number.isNaN(fromDate.getTime())) {
          conditions.push(gte(dateCol, fromDate));
        }
      }
      if (to) {
        const toDate = new Date(to);
        if (!Number.isNaN(toDate.getTime())) {
          // If date-only string (YYYY-MM-DD), include full day
          if (to.length <= 10) toDate.setUTCHours(23, 59, 59, 999);
          conditions.push(lte(dateCol, toDate));
        }
      }
      if (dateMode === "backdated") {
        conditions.push(
          sql`${auditEvents.effectiveBusinessDate} IS NOT NULL AND (${auditEvents.timestampUtc} - ${auditEvents.effectiveBusinessDate}) > INTERVAL '48 hours'`
        );
      }

      // 2. Project
      if (projectId && projectId !== "all") {
        conditions.push(eq(auditEvents.projectId, projectId));
      }

      // 3. Contract (with Transitive 360° Children expansion across Contract, BOQs, VOs, IPCs, Payment Orders, Chargebacks & Fines)
      if (contractId && contractId !== "all") {
        const directContractMatch = or(
          eq(auditEvents.contractId, contractId),
          eq(auditEvents.entityId, contractId),
          sql`EXISTS (
            SELECT 1 FROM audit_entity_links ael
            WHERE ael.event_id = ${auditEvents.id}
              AND ael.linked_entity_id = ${contractId}
          )`,
          sql`EXISTS (
            SELECT 1 FROM subcontractor_contracts sc
            WHERE sc.id = ${contractId}
              AND ${auditEvents.projectId} = sc.project_id
              AND (
                ${auditEvents.description} ILIKE '%' || sc.contract_no || '%'
                OR ${auditEvents.entityDisplayRef} ILIKE '%' || sc.contract_no || '%'
              )
          )`
        )!;

        if (includeContractChildren === "true") {
          conditions.push(
            or(
              directContractMatch,
              // Child BOQ & Variation items of this contract
              sql`EXISTS (
                SELECT 1 FROM subcontractor_contract_boq_items boq
                WHERE boq.id = ${auditEvents.entityId}
                  AND boq.contract_id = ${contractId}
              )`,
              // Child Subcontractor Certificates (IPCs) of this contract (linked by contract_id or same project+subcontractor)
              sql`EXISTS (
                SELECT 1 FROM payment_subcontractor_certificates cert
                JOIN subcontractor_contracts sc ON sc.id = ${contractId}
                WHERE cert.id = ${auditEvents.entityId}
                  AND (
                    cert.contract_id = sc.id
                    OR (cert.contract_id IS NULL AND cert.project_id = sc.project_id AND cert.subcontractor_id = sc.subcontractor_id)
                  )
              )`,
              // Child Payment Orders linked to this contract, its certificates, or its subcontractor in this project
              sql`EXISTS (
                SELECT 1 FROM payment_orders po
                JOIN subcontractor_contracts sc ON sc.id = ${contractId}
                LEFT JOIN payment_subcontractor_certificates cert ON cert.id = po.subcontractor_certificate_id
                WHERE po.id = ${auditEvents.entityId}
                  AND (
                    po.subcontractor_contract_id = sc.id
                    OR cert.contract_id = sc.id
                    OR (po.project_id = sc.project_id AND po.subcontractor_id = sc.subcontractor_id)
                  )
              )`,
              // Child Chargebacks & Fines linked to this contract's subcontractor in this project
              sql`EXISTS (
                SELECT 1 FROM payment_chargebacks cb
                JOIN subcontractor_contracts sc ON sc.id = ${contractId}
                WHERE cb.id = ${auditEvents.entityId}
                  AND cb.project_id = sc.project_id
                  AND cb.subcontractor_id = sc.subcontractor_id
              )`,
              sql`EXISTS (
                SELECT 1 FROM payment_fines fn
                JOIN subcontractor_contracts sc ON sc.id = ${contractId}
                WHERE fn.id = ${auditEvents.entityId}
                  AND fn.project_id = sc.project_id
                  AND fn.subcontractor_id = sc.subcontractor_id
              )`
            )!
          );
        } else {
          conditions.push(directContractMatch);
        }
      }

      // 4. Module
      if (module && module !== "all") {
        conditions.push(eq(auditEvents.module, module));
      }

      // 5. User (Actor or Delegated Principal)
      if (userId && userId !== "all") {
        conditions.push(
          or(
            eq(auditEvents.userId, userId),
            eq(auditEvents.actingOnBehalfOfUserId, userId),
            sql`${auditEvents.userName} ILIKE ${"%" + userId + "%"}`
          )!
        );
      }

      // 6. Role (searches inside historical user_role_snapshot)
      if (role && role !== "all") {
        conditions.push(
          sql`${auditEvents.userRoleSnapshot}::text ILIKE ${"%" + role + "%"}`
        );
      }

      // 7. Company / Organization
      if (companyId && companyId !== "all") {
        conditions.push(
          or(
            eq(auditEvents.companyId, companyId),
            eq(auditEvents.organizationId, companyId)
          )!
        );
      }

      // 8. Event Category (Semantic & Backfill-Resilient Matching)
      if (eventCategory && eventCategory !== "all") {
        if (
          eventCategory === "CONTRACT" &&
          contractId &&
          contractId !== "all" &&
          includeContractChildren === "true"
        ) {
          // When viewing a specific Contract 360° with "Include Children" checked, include all contractual lifecycle categories
          conditions.push(
            or(
              inArray(auditEvents.eventCategory, [
                "CONTRACT",
                "BOQ",
                "VARIATION",
                "CERTIFICATE",
                "FINANCIAL",
              ]),
              inArray(auditEvents.entityType, ["CONTRACT", "SUBCONTRACTOR_CONTRACT"])
            )!
          );
        } else if (eventCategory === "CONTRACT") {
          conditions.push(
            or(
              eq(auditEvents.eventCategory, "CONTRACT"),
              inArray(auditEvents.entityType, [
                "CONTRACT",
                "SUBCONTRACTOR_CONTRACT",
                "PURCHASE_ORDER",
                "TENDER_RFQ",
                "VENDOR",
              ]),
              inArray(auditEvents.module, [
                "CONTRACTS",
                "PROCUREMENT",
                "PURCHASE_ORDERS",
                "VENDORS",
              ])
            )!
          );
        } else if (eventCategory === "BOQ") {
          conditions.push(
            or(
              eq(auditEvents.eventCategory, "BOQ"),
              inArray(auditEvents.module, ["MASTER_BOQ", "SUBCONTRACTOR_BOQ"]),
              sql`${auditEvents.eventCode} ILIKE '%BOQ%'`
            )!
          );
        } else if (eventCategory === "VARIATION") {
          conditions.push(
            or(
              eq(auditEvents.eventCategory, "VARIATION"),
              eq(auditEvents.module, "VARIATIONS_VO"),
              sql`${auditEvents.eventCode} ILIKE '%VO_%'`,
              sql`${auditEvents.eventCode} ILIKE '%VARIATION%'`
            )!
          );
        } else {
          conditions.push(eq(auditEvents.eventCategory, eventCategory));
        }
      }

      // 9. Event Type / Code
      if (eventCode && eventCode !== "all") {
        conditions.push(sql`${auditEvents.eventCode} ILIKE ${eventCode + "%"}`);
      }

      // 10. Action Type (Matches canonical action_type + legacy backfilled verb synonyms + event_code patterns)
      if (actionType && actionType !== "all") {
        const act = actionType.trim().toUpperCase();
        const ACTION_SYNONYMS: Record<string, string[]> = {
          CREATE: ["CREATE", "CREATED", "ADD", "ADDED", "FILE_ADDED", "INVOICE_ADDED", "CHARGEBACK_CREATED", "UPLOAD", "UPLOADED"],
          UPDATE: ["UPDATE", "UPDATED", "EDIT", "EDITED", "STATUS_CHANGED", "CHARGEBACKS_CHANGED", "APPLIED", "RELEASED", "RESERVED", "RECOVER", "RECOVERED", "REOPEN", "RECEIVE", "RECEIVED", "CONVERT", "CONVERTED"],
          DELETE: ["DELETE", "DELETED", "REMOVE", "REMOVED", "FILE_REMOVED", "INVOICE_REMOVED"],
          APPROVE: ["APPROVE", "APPROVED", "VO_APPROVED", "APPROVE_REQUEST", "ACCEPT_REQUEST", "PAY", "PAID", "WAIVER_APPROVE", "CERTIFY", "CERTIFIED"],
          CERTIFY: ["CERTIFY", "CERTIFIED"],
          REJECT: ["REJECT", "REJECTED", "VO_REJECTED", "DECLINE_REQUEST", "RETURN", "RETURNED", "WAIVER_REJECT"],
          SUBMIT: ["SUBMIT", "SUBMITTED", "REQUEST", "REQUESTED", "ORIGINALS_REQUESTED", "WAIVER_REQUEST"],
          IMPORT: ["IMPORT", "IMPORTED", "BOQ_SAVED", "BULK_IMPORT"],
          EXPORT: ["EXPORT", "EXPORTED"],
          LOCK: ["LOCK", "LOCKED", "SETTLE", "SETTLED", "CLOSE", "CLOSED"],
          VOID: ["VOID", "VOIDED", "CANCEL", "CANCELLED", "TERMINATE", "TERMINATED", "WITHDRAW", "WITHDRAWN", "WITHDRAW_REQUEST", "WAIVER_WITHDRAW"],
          LOGIN: ["LOGIN", "LOGIN_SUCCESS"],
          LOGOUT: ["LOGOUT"],
          AUTH_CHALLENGE: ["AUTH_CHALLENGE", "LOGIN_FAILED"],
          ACCESS_DENIED: ["ACCESS_DENIED", "DENIED", "FORBIDDEN"],
          CONFIG_CHANGE: ["CONFIG_CHANGE", "SETTINGS_CHANGED"],
        };

        const synonyms = ACTION_SYNONYMS[act] || [act];
        if (act === "CERTIFY") {
          conditions.push(
            or(
              inArray(auditEvents.actionType, ["CERTIFY", "CERTIFIED"]),
              and(
                inArray(auditEvents.actionType, ["APPROVE", "APPROVED"]),
                or(
                  eq(auditEvents.eventCategory, "CERTIFICATE"),
                  eq(auditEvents.module, "INTERIM_PAYMENT_CERTIFICATES"),
                  sql`${auditEvents.eventCode} ILIKE '%CERTIF%'`
                )!
              )!
            )!
          );
        } else if (act === "IMPORT") {
          conditions.push(
            or(
              inArray(auditEvents.actionType, synonyms),
              eq(auditEvents.source, "BULK_EXCEL_IMPORT"),
              sql`${auditEvents.eventCode} ILIKE '%IMPORT%'`
            )!
          );
        } else if (act === "ACCESS_DENIED") {
          conditions.push(
            or(
              inArray(auditEvents.actionType, synonyms),
              eq(auditEvents.outcomeStatus, "DENIED")
            )!
          );
        } else {
          conditions.push(
            or(
              inArray(auditEvents.actionType, synonyms),
              sql`UPPER(${auditEvents.actionType}) = ${act}`
            )!
          );
        }
      }

      // 11. Risk Level
      if (riskLevel && riskLevel !== "all") {
        conditions.push(eq(auditEvents.riskLevel, riskLevel));
      }

      // 12. Entity Type
      if (entityType && entityType !== "all") {
        conditions.push(eq(auditEvents.entityType, entityType));
      }

      // 13. Entity ID / Display Reference
      if (entityId && entityId.trim() !== "") {
        const q = "%" + entityId.trim() + "%";
        conditions.push(
          or(
            sql`${auditEvents.entityId} ILIKE ${q}`,
            sql`${auditEvents.entityDisplayRef} ILIKE ${q}`,
            sql`${auditEvents.contractRef} ILIKE ${q}`
          )!
        );
      }

      // 14. Success / Failure / Denied Outcome
      if (outcomeStatus && outcomeStatus !== "all") {
        conditions.push(eq(auditEvents.outcomeStatus, outcomeStatus));
      }

      // 15. Workflow State
      if (workflowState && workflowState !== "all") {
        conditions.push(
          or(
            eq(auditEvents.approvalStatus, workflowState),
            eq(auditEvents.workflowStage, workflowState)
          )!
        );
      }

      // 16. API Events Only
      if (onlyApiEvents === "true") {
        conditions.push(
          or(
            inArray(auditEvents.source, ["PUBLIC_REST_API", "WEBHOOK_INGEST"]),
            sql`${auditEvents.apiKeyId} IS NOT NULL`,
            eq(auditEvents.module, "API_INTEGRATIONS")
          )!
        );
      }

      // 17. Financial Events Only (+ optional minimum financial delta)
      if (onlyFinancialEvents === "true") {
        conditions.push(
          or(
            sql`${auditEvents.financialDelta} IS NOT NULL`,
            inArray(auditEvents.eventCategory, ["FINANCIAL", "CERTIFICATE", "CONTRACT", "BOQ", "VARIATION"])
          )!
        );
      }
      if (minFinancialDelta && !Number.isNaN(Number(minFinancialDelta)) && Number(minFinancialDelta) > 0) {
        const minVal = Number(minFinancialDelta);
        conditions.push(
          sql`ABS(COALESCE((${auditEvents.financialDelta}->>'netDelta')::numeric, (${auditEvents.financialDelta}->>'newAmount')::numeric, 0)) >= ${minVal}`
        );
      }

      // 18. Security Events Only
      if (onlySecurityEvents === "true") {
        conditions.push(
          or(
            eq(auditEvents.eventCategory, "SECURITY"),
            inArray(auditEvents.outcomeStatus, ["FAILURE", "DENIED"]),
            eq(auditEvents.riskLevel, "CRITICAL")
          )!
        );
      }

      // 19. Bulk Operations Only
      if (onlyBulkOperations === "true") {
        conditions.push(
          or(
            eq(auditEvents.source, "BULK_EXCEL_IMPORT"),
            inArray(auditEvents.actionType, ["IMPORT", "EXPORT"])
          )!
        );
      }

      // 20. Free-Text Investigator Search
      if (search && search.trim() !== "") {
        const term = "%" + search.trim() + "%";
        conditions.push(
          or(
            sql`${auditEvents.description} ILIKE ${term}`,
            sql`${auditEvents.entityDisplayRef} ILIKE ${term}`,
            sql`${auditEvents.eventCode} ILIKE ${term}`,
            sql`${auditEvents.userName} ILIKE ${term}`,
            sql`${auditEvents.projectName} ILIKE ${term}`,
            sql`${auditEvents.contractRef} ILIKE ${term}`,
            sql`${auditEvents.ipAddress} ILIKE ${term}`,
            sql`${auditEvents.correlationId} ILIKE ${term}`,
            sql`${auditEvents.changedFields}::text ILIKE ${term}`
          )!
        );
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const pageNum = Math.max(1, parseInt(page || "1", 10) || 1);
      const limitNum = Math.min(250, Math.max(10, parseInt(pageSize || "50", 10) || 50));
      const offsetNum = (pageNum - 1) * limitNum;

      const [items, statsRes] = await Promise.all([
        db
          .select()
          .from(auditEvents)
          .where(whereClause)
          .orderBy(desc(auditEvents.timestampUtc), desc(auditEvents.chainSequence))
          .limit(limitNum)
          .offset(offsetNum),
        db
          .select({
            totalCount: sql<number>`COUNT(*)::int`,
            criticalCount: sql<number>`COUNT(*) FILTER (WHERE ${auditEvents.riskLevel} = 'CRITICAL')::int`,
            highRiskCount: sql<number>`COUNT(*) FILTER (WHERE ${auditEvents.riskLevel} = 'HIGH')::int`,
            failedOrDeniedCount: sql<number>`COUNT(*) FILTER (WHERE ${auditEvents.outcomeStatus} IN ('FAILURE', 'DENIED'))::int`,
            financialEventsCount: sql<number>`COUNT(*) FILTER (WHERE ${auditEvents.financialDelta} IS NOT NULL OR ${auditEvents.eventCategory} IN ('FINANCIAL', 'CERTIFICATE', 'CONTRACT'))::int`,
          })
          .from(auditEvents)
          .where(whereClause),
      ]);

      const stats = statsRes[0] || {
        totalCount: 0,
        criticalCount: 0,
        highRiskCount: 0,
        failedOrDeniedCount: 0,
        financialEventsCount: 0,
      };

      res.json({
        items,
        pagination: {
          page: pageNum,
          pageSize: limitNum,
          totalCount: stats.totalCount,
          totalPages: Math.max(1, Math.ceil(stats.totalCount / limitNum)),
        },
        stats,
      });
    } catch (error: any) {
      console.error("[AuditRoutes] Error querying audit events:", error);
      res.status(500).json({ error: error.message || "Failed to query audit events" });
    }
  });

  // 3. Get Single Audit Event + Full Correlation Transaction Chain
  app.get("/api/audit-events/:id", async (req: Request, res: Response) => {
    try {
      const [event] = await db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.id, req.params.id))
        .limit(1);

      if (!event) {
        return res.status(404).json({ error: "Audit event not found" });
      }

      const correlatedEvents = await db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.correlationId, event.correlationId))
        .orderBy(auditEvents.timestampUtc);

      res.json({
        event,
        correlatedEvents,
      });
    } catch (error: any) {
      res.status(500).json({ error: error.message || "Failed to fetch audit event" });
    }
  });
}
