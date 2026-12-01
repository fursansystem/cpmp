// Unified Project Storage Document Metadata (origin + usages[])
// Shared between database schema, server archive/backfill service, and Project Storage UI.

export const DOCUMENT_MODULES = [
  "subcontractors",
  "payments",
  "procurement",
  "engineering",
  "permits",
  "handover",
  "general",
] as const;

export type DocumentModule = (typeof DOCUMENT_MODULES)[number];

export const DOCUMENT_TYPES = [
  "subcontractor_contract",
  "subcontractor_settlement",
  "subcontractor_ipc",
  "bill_invoice",
  "payment_order",
  "fine_chargeback",
  "supplier_doc",
  "material_doc",
  "quotation",
  "delivery_note",
  "inspection_request",
  "consultant_photo",
  "consultant_doc",
  "snag_photo",
  "permit_doc",
  "handover_doc",
  "drawing_plan",
  "general",
] as const;

export type DocumentTypeKey = (typeof DOCUMENT_TYPES)[number];

export interface DocumentUsageRef {
  module: DocumentModule;
  docType: DocumentTypeKey;
  entityType: string;
  entityId: string;
  entityRef?: string | null;
  partyType?: "subcontractor" | "supplier" | "authority" | "client" | null;
  partyId?: string | null;
  partyName?: string | null;
  sourceTable?: string | null;
  sourceId?: string | null;
  linkUrl?: string | null;
  locked?: boolean;
  addedAt: string;
}

export interface DocumentOrigin {
  module: DocumentModule;
  docType: DocumentTypeKey;
  folderPath: string[];
  autoManaged: boolean;
  sourceTable?: string | null;
  sourceId?: string | null;
}

export interface DocumentMetadata {
  origin?: DocumentOrigin;
  usages?: DocumentUsageRef[];
}

export interface DocumentModuleInfo {
  key: DocumentModule;
  labelAr: string;
  labelEn: string;
  rootFolder: string | null;
}

export interface DocumentTypeInfo {
  key: DocumentTypeKey;
  module: DocumentModule;
  labelAr: string;
  labelEn: string;
  category: string;
  folderPath: string[];
}

export const DOCUMENT_MODULE_INFO: Record<DocumentModule, DocumentModuleInfo> = {
  subcontractors: {
    key: "subcontractors",
    labelAr: "مقاولو الباطن",
    labelEn: "Subcontractors",
    rootFolder: "01 - مقاولو الباطن | Subcontractors",
  },
  payments: {
    key: "payments",
    labelAr: "المدفوعات والمالية",
    labelEn: "Payments & Finance",
    rootFolder: "02 - المدفوعات والمالية | Payments & Finance",
  },
  procurement: {
    key: "procurement",
    labelAr: "المشتريات والتوريدات",
    labelEn: "Procurement & Supply",
    rootFolder: "03 - المشتريات والتوريدات | Procurement & Supply",
  },
  engineering: {
    key: "engineering",
    labelAr: "الهندسي والجودة",
    labelEn: "Engineering & QA-QC",
    rootFolder: "04 - الهندسي والجودة | Engineering & QA-QC",
  },
  permits: {
    key: "permits",
    labelAr: "الرخص والمعاملات",
    labelEn: "Permits & Clearances",
    rootFolder: "05 - الرخص والمعاملات | Permits & Clearances",
  },
  handover: {
    key: "handover",
    labelAr: "تسليم الوحدات",
    labelEn: "Unit Handover",
    rootFolder: "06 - تسليم الوحدات | Unit Handover",
  },
  general: {
    key: "general",
    labelAr: "ملفات عامة ومخططات",
    labelEn: "General & Drawings",
    rootFolder: "07 - ملفات عامة ومخططات | General & Drawings",
  },
};

export const DOCUMENT_TYPE_INFO: Record<DocumentTypeKey, DocumentTypeInfo> = {
  subcontractor_contract: {
    key: "subcontractor_contract",
    module: "subcontractors",
    labelAr: "عقد مقاول باطن",
    labelEn: "Subcontractor Contract",
    category: "contract",
    folderPath: [
      "01 - مقاولو الباطن | Subcontractors",
      "عقود مقاولي الباطن | Subcontractor Contracts",
    ],
  },
  subcontractor_settlement: {
    key: "subcontractor_settlement",
    module: "subcontractors",
    labelAr: "مخالصة / سحب عمل",
    labelEn: "Settlement / Termination",
    category: "contract",
    folderPath: [
      "01 - مقاولو الباطن | Subcontractors",
      "المخالصات وسحب العمل | Final Settlements & Terminations",
    ],
  },
  subcontractor_ipc: {
    key: "subcontractor_ipc",
    module: "subcontractors",
    labelAr: "مستخلص مقاول باطن",
    labelEn: "Subcontractor IPC",
    category: "invoice",
    folderPath: [
      "01 - مقاولو الباطن | Subcontractors",
      "مستخلصات الباطن | Subcontractor Certificates (IPCs)",
    ],
  },
  bill_invoice: {
    key: "bill_invoice",
    module: "payments",
    labelAr: "أصل فاتورة",
    labelEn: "Original Invoice",
    category: "invoice",
    folderPath: [
      "02 - المدفوعات والمالية | Payments & Finance",
      "أصول الفواتير | Original Invoices",
    ],
  },
  payment_order: {
    key: "payment_order",
    module: "payments",
    labelAr: "أمر دفع / حوالة",
    labelEn: "Payment Order",
    category: "invoice",
    folderPath: [
      "02 - المدفوعات والمالية | Payments & Finance",
      "أوامر الدفع والحوالات | Payment Orders",
    ],
  },
  fine_chargeback: {
    key: "fine_chargeback",
    module: "payments",
    labelAr: "غرامة / خصم",
    labelEn: "Fine / Chargeback",
    category: "invoice",
    folderPath: [
      "02 - المدفوعات والمالية | Payments & Finance",
      "الغرامات والخصومات | Fines & Chargebacks",
    ],
  },
  supplier_doc: {
    key: "supplier_doc",
    module: "procurement",
    labelAr: "مستند مورد",
    labelEn: "Supplier Document",
    category: "other",
    folderPath: [
      "03 - المشتريات والتوريدات | Procurement & Supply",
      "مستندات الموردين | Supplier Documents",
    ],
  },
  material_doc: {
    key: "material_doc",
    module: "procurement",
    labelAr: "مستند / اعتماد مادة",
    labelEn: "Material Document",
    category: "other",
    folderPath: [
      "03 - المشتريات والتوريدات | Procurement & Supply",
      "مستندات واعتمادات المواد | Material Documents",
    ],
  },
  quotation: {
    key: "quotation",
    module: "procurement",
    labelAr: "عرض سعر (RFQ)",
    labelEn: "Supplier Quotation",
    category: "other",
    folderPath: [
      "03 - المشتريات والتوريدات | Procurement & Supply",
      "عروض الأسعار | Quotations (RFQs)",
    ],
  },
  delivery_note: {
    key: "delivery_note",
    module: "procurement",
    labelAr: "إذن استلام توريد",
    labelEn: "Delivery Note",
    category: "Delivery Note",
    folderPath: [
      "03 - المشتريات والتوريدات | Procurement & Supply",
      "أذون الاستلام | Delivery Notes",
    ],
  },
  inspection_request: {
    key: "inspection_request",
    module: "engineering",
    labelAr: "مستند طلب فحص",
    labelEn: "Inspection Request",
    category: "other",
    folderPath: [
      "04 - الهندسي والجودة | Engineering & QA-QC",
      "طلبات الفحص | Inspection Requests",
    ],
  },
  consultant_photo: {
    key: "consultant_photo",
    module: "engineering",
    labelAr: "صورة فحص استشاري",
    labelEn: "Consultant Inspection Photo",
    category: "photo",
    folderPath: [
      "04 - الهندسي والجودة | Engineering & QA-QC",
      "مرفقات وصور الاستشاري | Consultant Attachments",
      "صور الفحص والموقع | Inspection Photos",
    ],
  },
  consultant_doc: {
    key: "consultant_doc",
    module: "engineering",
    labelAr: "مستند / تقرير استشاري",
    labelEn: "Consultant Document",
    category: "other",
    folderPath: [
      "04 - الهندسي والجودة | Engineering & QA-QC",
      "مرفقات وصور الاستشاري | Consultant Attachments",
      "مستندات وتقارير الاستشاري | Consultant Documents",
    ],
  },
  snag_photo: {
    key: "snag_photo",
    module: "engineering",
    labelAr: "صورة ملاحظة (Snag)",
    labelEn: "Snag List Photo",
    category: "snag list",
    folderPath: [
      "04 - الهندسي والجودة | Engineering & QA-QC",
      "قائمة الملاحظات | Snag List",
    ],
  },
  permit_doc: {
    key: "permit_doc",
    module: "permits",
    labelAr: "مستند رخصة / معاملة",
    labelEn: "Permit Document",
    category: "other",
    folderPath: ["05 - الرخص والمعاملات | Permits & Clearances"],
  },
  handover_doc: {
    key: "handover_doc",
    module: "handover",
    labelAr: "مستند تسليم وحدة",
    labelEn: "Unit Handover Document",
    category: "other",
    folderPath: ["06 - تسليم الوحدات | Unit Handover"],
  },
  drawing_plan: {
    key: "drawing_plan",
    module: "general",
    labelAr: "مخطط هندسي",
    labelEn: "Drawing / Plan",
    category: "plan",
    folderPath: [
      "07 - ملفات عامة ومخططات | General & Drawings",
      "المخططات الهندسية | Drawings & Plans",
    ],
  },
  general: {
    key: "general",
    module: "general",
    labelAr: "ملف عام",
    labelEn: "General File",
    category: "general",
    folderPath: [
      "07 - ملفات عامة ومخططات | General & Drawings",
      "ملفات عامة | General Files",
    ],
  },
};

const IMAGE_EXTENSIONS = new Set([
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "bmp",
  "svg",
  "heic",
  "heif",
  "jfif",
  "tif",
  "tiff",
]);

export function isImageAttachment(fileName?: string | null, mimeType?: string | null): boolean {
  const mime = (mimeType || "").trim().toLowerCase();
  if (mime.startsWith("image/")) return true;
  const name = (fileName || "").trim().toLowerCase();
  const ext = name.includes(".") ? name.split(".").pop() || "" : "";
  return IMAGE_EXTENSIONS.has(ext);
}

/**
 * Formats a canonical bilingual folder name ("01 - مقاولو الباطن | Subcontractors" or "عقود | Contracts")
 * to display purely in Arabic when lang is Arabic, or purely in English when lang is English.
 * User-created custom folder names without " | " are returned untouched.
 */
export function formatBilingualFolderName(name?: string | null, lang?: string | null): string {
  const raw = (name ?? "").trim();
  if (!raw) return "";
  const isAr = (lang || "ar").toLowerCase().startsWith("ar");

  if (raw.toLowerCase() === "recycle bin") {
    return isAr ? "سلة المحذوفات" : "Recycle Bin";
  }

  const numberedMatch = raw.match(/^(\d{2}\s*-\s*)([^|]+?)\s*\|\s*(.+)$/);
  if (numberedMatch) {
    const [, prefix, arPart, enPart] = numberedMatch;
    return `${prefix}${isAr ? arPart.trim() : enPart.trim()}`;
  }

  const pairMatch = raw.match(/^([^|]+?)\s*\|\s*(.+)$/);
  if (pairMatch) {
    const [, arPart, enPart] = pairMatch;
    return isAr ? arPart.trim() : enPart.trim();
  }

  return name ?? "";
}

export function formatBilingualFolderPath(folderPath: string[], lang?: string | null): string {
  return folderPath.map((seg) => formatBilingualFolderName(seg, lang)).join(" / ");
}

export function getDocumentModuleLabel(module: DocumentModule, lang?: string | null): string {
  const info = DOCUMENT_MODULE_INFO[module];
  if (!info) return module;
  return (lang || "ar").toLowerCase().startsWith("ar") ? info.labelAr : info.labelEn;
}

export function getDocumentTypeLabel(docType: DocumentTypeKey, lang?: string | null): string {
  const info = DOCUMENT_TYPE_INFO[docType];
  if (!info) return docType;
  return (lang || "ar").toLowerCase().startsWith("ar") ? info.labelAr : info.labelEn;
}

export function getDocumentMetadata(raw: unknown): DocumentMetadata {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as DocumentMetadata;
  return {
    origin: obj.origin,
    usages: Array.isArray(obj.usages) ? obj.usages : [],
  };
}

export function getDocumentModules(doc: { metadata?: unknown }): DocumentModule[] {
  const meta = getDocumentMetadata(doc.metadata);
  const set = new Set<DocumentModule>();
  if (meta.origin?.module) set.add(meta.origin.module);
  for (const u of meta.usages ?? []) {
    if (u.module) set.add(u.module);
  }
  if (set.size === 0) set.add("general");
  return Array.from(set);
}

export function getDocumentTypes(doc: { metadata?: unknown }): DocumentTypeKey[] {
  const meta = getDocumentMetadata(doc.metadata);
  const set = new Set<DocumentTypeKey>();
  if (meta.origin?.docType) set.add(meta.origin.docType);
  for (const u of meta.usages ?? []) {
    if (u.docType) set.add(u.docType);
  }
  if (set.size === 0) set.add("general");
  return Array.from(set);
}

export function isDocumentLocked(doc: { metadata?: unknown }): boolean {
  const meta = getDocumentMetadata(doc.metadata);
  return (meta.usages ?? []).some((u) => Boolean(u.locked));
}

export function getPrimaryUsage(doc: { metadata?: unknown }): DocumentUsageRef | null {
  const meta = getDocumentMetadata(doc.metadata);
  return (meta.usages && meta.usages.length > 0) ? meta.usages[0] : null;
}

export function matchesDocumentSearch(
  doc: { name?: string | null; fileName?: string | null; category?: string | null; tags?: string[] | null; metadata?: unknown },
  rawQuery: string,
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (doc.name?.toLowerCase().includes(q)) return true;
  if (doc.fileName?.toLowerCase().includes(q)) return true;
  if (doc.category?.toLowerCase().includes(q)) return true;
  if (Array.isArray(doc.tags) && doc.tags.some((t) => String(t).toLowerCase().includes(q))) return true;
  const meta = getDocumentMetadata(doc.metadata);
  if (meta.origin?.docType) {
    const info = DOCUMENT_TYPE_INFO[meta.origin.docType];
    if (info && (info.labelAr.toLowerCase().includes(q) || info.labelEn.toLowerCase().includes(q))) return true;
  }
  for (const u of meta.usages ?? []) {
    if (u.entityRef?.toLowerCase().includes(q)) return true;
    if (u.partyName?.toLowerCase().includes(q)) return true;
    const info = DOCUMENT_TYPE_INFO[u.docType];
    if (info && (info.labelAr.toLowerCase().includes(q) || info.labelEn.toLowerCase().includes(q))) return true;
  }
  return false;
}
