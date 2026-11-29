// Standard Payments & Finance Workflow definitions
// Shared between Workflow Control & Delegation Center (UI), server/routes.ts, server/storage.ts, and server/payments-routes.ts.

export const PAYMENTS_WORKFLOW_STAGE_KEYS = [
  "pay_bill_request",
  "pay_bill_submit",
  "pay_bill_receive",
  "pay_transfer_request",
  "pay_order_draft",
  "pay_order_approve",
  "pay_order_pay",
] as const;

export type PaymentsWorkflowStageKey = (typeof PAYMENTS_WORKFLOW_STAGE_KEYS)[number];

export interface ProjectPaymentsPermissions {
  billRequest: boolean;
  billSubmit: boolean;
  billReceive: boolean;
  transferRequest: boolean;
  orderDraft: boolean;
  orderApprove: boolean;
  orderPay: boolean;
  subCertPrepare: boolean;
  subCertApprove: boolean;
  subCertPayment: boolean;
}

export interface PaymentsStageMeta {
  key: PaymentsWorkflowStageKey;
  module: "payments";
  titleAr: string;
  titleEn: string;
  descriptionAr: string;
  descriptionEn: string;
  defaultRuleAr: string;
  defaultRuleEn: string;
}

export const PAYMENTS_WORKFLOW_STAGES: PaymentsStageMeta[] = [
  {
    key: "pay_bill_request",
    module: "payments",
    titleAr: "1. طلب أصل الفاتورة والمستندات (Request Invoice Originals)",
    titleEn: "1. Request Invoice Originals",
    descriptionAr:
      "العضو المخوّل بطلب أصول الفواتير الضريبية والمستندات المؤيدة من فريق المشروع (سواءً قبل إصدار أمر الدفع أو بعد الصرف المباشر) وإلغاء الطلبات.",
    descriptionEn:
      "Authorized to request original tax invoices and supporting documents from the project side (before or after payment) and cancel bill requests.",
    defaultRuleAr: "الوضع الافتراضي: المحاسب (Accountant) أو مدير النظام.",
    defaultRuleEn: "Default: Accountant or System Admin.",
  },
  {
    key: "pay_bill_submit",
    module: "payments",
    titleAr: "2. رفع وتسليم أصول الفواتير للمراجعة (Submit Original Invoices)",
    titleEn: "2. Upload & Submit Original Invoices",
    descriptionAr:
      "المسؤول عن إدخال بيانات الفواتير (الرقم، التاريخ، المبلغ)، إرفاق أصول الفواتير وإذن الاستلام (GRN)، وتقديمها للمراجعة المالية.",
    descriptionEn:
      "Responsible for entering invoice details, attaching original invoices & delivery notes (GRN), and submitting them for accounting review.",
    defaultRuleAr: "الوضع الافتراضي: أي عضو مشارك في المشروع (مهندسو المشروع، المشتريات، المحاسب، أو مدير المشروع).",
    defaultRuleEn: "Default: Any project member (Project Engineers, Procurement, Accountant, or Project Manager).",
  },
  {
    key: "pay_bill_receive",
    module: "payments",
    titleAr: "3. مراجعة واعتماد استلام أصول الفواتير (Verify & Confirm Receipt)",
    titleEn: "3. Verify & Confirm Receipt of Originals",
    descriptionAr:
      "صاحب صلاحية فحص ومطابقة أصول الفواتير المرفوعة، وتأكيد استلامها رسمياً (Receive) أو إعادتها للتصحيح (Return).",
    descriptionEn:
      "Authority to review submitted original invoices, confirm official receipt, edit during review, or return them for correction.",
    defaultRuleAr: "الوضع الافتراضي: المحاسب (Accountant) أو مدير النظام.",
    defaultRuleEn: "Default: Accountant or System Admin.",
  },
  {
    key: "pay_transfer_request",
    module: "payments",
    titleAr: "4. رفع طلب تحويل / صرف دفعة (Request Transfer)",
    titleEn: "4. Request Payment / Bank Transfer",
    descriptionAr:
      "العضو المخوّل برفع طلبات التحويل والصرف من جانب المشروع (دفعات مقدمة، موردين، مقاولين، أو مصروفات) لتحويلها للاعتماد والمحاسبة.",
    descriptionEn:
      "Authorized to initiate transfer/payment requests from the project side (advances, suppliers, subcontractors, or expenses).",
    defaultRuleAr: "الوضع الافتراضي: جميع أعضاء المشروع من جهة المالك والمقاول (باستثناء الاستشاري).",
    defaultRuleEn: "Default: All Owner & Contractor project members (excluding Consultant).",
  },
  {
    key: "pay_order_draft",
    module: "payments",
    titleAr: "5. إعداد وإرسال مسودة أمر الدفع (Create & Submit Payment Order)",
    titleEn: "5. Create, Accept & Submit Payment Orders",
    descriptionAr:
      "المسؤول عن إنشاء مسودات أوامر الدفع، قبول طلبات التحويل المعتمدة وتحويلها لأمر دفع، تعديل المسودة، إرسالها للاعتماد، أو إلغائها.",
    descriptionEn:
      "Authorized to draft payment orders, accept approved transfer requests into draft orders, edit drafts, submit for approval, or cancel.",
    defaultRuleAr: "الوضع الافتراضي: المحاسب (Accountant) أو مدير النظام.",
    defaultRuleEn: "Default: Accountant or System Admin.",
  },
  {
    key: "pay_order_approve",
    module: "payments",
    titleAr: "6. مراجعة واعتماد أوامر الدفع وطلبات التحويل (Approve Payment Orders)",
    titleEn: "6. Approve / Reject Payment Orders & Transfer Requests",
    descriptionAr:
      "صاحب الصلاحية الإدارية والمالية لاعتماد أو رفض طلبات التحويل وأوامر الدفع قبل الصرف (مع تطبيق مبدأ فصل المهام: لا يعتمد الشخص طلبه).",
    descriptionEn:
      "Management authority to approve or reject transfer requests and payment orders prior to disbursement (separation of duties enforced).",
    defaultRuleAr: "الوضع الافتراضي: مدير المشروع (Project Manager) أو مدير المنظمة / النظام (Admin).",
    defaultRuleEn: "Default: Project Manager or Organization / System Admin.",
  },
  {
    key: "pay_order_pay",
    module: "payments",
    titleAr: "7. تنفيذ الصرف وتسجيل الحوالة البنكية (Record Disbursement)",
    titleEn: "7. Execute Payment & Record Bank Disbursement",
    descriptionAr:
      "المخوّل بتسجيل السداد الفعلي لأوامر الدفع المعتمدة، تحديد وسيلة الدفع ومرجع الحوالة البنكية أو ربط قيد الدفع (ERPNext).",
    descriptionEn:
      "Authorized to mark approved payment orders as paid, record payment method/reference, and link ERPNext payment entries.",
    defaultRuleAr: "الوضع الافتراضي: المحاسب (Accountant) أو مدير النظام.",
    defaultRuleEn: "Default: Accountant or System Admin.",
  },
];
