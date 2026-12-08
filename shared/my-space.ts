// Shared domain contract, canonical 7-column statuses, default Planner Buckets,
// and governance constants for My Space (Phase 1 — Stage 1).

export const UNIFIED_WORK_STATUSES = [
  "backlog",
  "not_started",
  "in_progress",
  "waiting_review",
  "waiting_approval",
  "blocked",
  "completed",
] as const;

export type UnifiedWorkStatus = (typeof UNIFIED_WORK_STATUSES)[number];

export const LEGACY_TASK_STATUSES = ["todo", "in-progress", "completed"] as const;

export const ALL_TASK_STATUS_VALUES = [
  ...UNIFIED_WORK_STATUSES,
  "todo",
  "in-progress",
] as const;

export type TaskStatusValue = (typeof ALL_TASK_STATUS_VALUES)[number];

export const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const CRITICAL_PATH_IMPACTS = ["none", "low", "medium", "high", "critical"] as const;
export type CriticalPathImpact = (typeof CRITICAL_PATH_IMPACTS)[number];

export const TASK_VISIBILITIES = ["private", "org_project"] as const;
export type TaskVisibility = (typeof TASK_VISIBILITIES)[number];

export const TASK_TYPES = [
  // Stage 1 canonical task types
  "personal",
  "project",
  "workflow",
  "approval",
  "review",
  "meeting_action",
  "contract_action",
  "procurement_action",
  "commercial_action",
  // Legacy task types kept for full backward compatibility (e.g. permits-service.ts)
  "general",
  "inspection_request",
  "permission_request",
  "approval_request",
  "permit_step",
] as const;

export type TaskTypeValue = (typeof TASK_TYPES)[number];

export const DELEGATION_MODES = ["delegate_execution", "assign_reviewer"] as const;
export type DelegationMode = (typeof DELEGATION_MODES)[number];

export const DELEGATION_STATUSES = ["active", "review_submitted", "completed", "recalled"] as const;
export type DelegationStatus = (typeof DELEGATION_STATUSES)[number];

export const REVIEW_VERDICTS = ["verified", "changes_needed"] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];

export const ATTESTATION_MODES = [
  "digital_signature",
  "delegated_matrix_authority",
  "acting_on_behalf_of",
  "standard",
] as const;
export type AttestationMode = (typeof ATTESTATION_MODES)[number];

export type BallInCourtState =
  | "mine_direct"
  | "mine_delegated"
  | "mine_pool"
  | "waiting_on_delegate"
  | "waiting_on_counterparty"
  | "active_record"
  | "completed";

export type MySpaceModuleSource =
  | "tasks"
  | "requests"
  | "snag_list"
  | "progress_matrix"
  | "subcontractors"
  | "payments"
  | "procurement"
  | "warehouse"
  | "permits"
  | "handover"
  | "invitations";

export type ApprovalCategory =
  | "engineering"
  | "progress_ipc"
  | "procurement"
  | "subcontractors"
  | "finance"
  | "warehouse"
  | "permits_invitations";

export type WorkspaceLens =
  | "my_tasks"
  | "waiting_for_me"
  | "in_progress"
  | "waiting_on_others"
  | "delegated"
  | "completed";

// Site & material inspection request types that require filling checklists / review codes on /requests/:id
export const CHECKLIST_GATED_REQUEST_CODES = new Set(["WIR", "MIR", "MAR", "SSR"]);

// Office / desk request types eligible for inline workflow step transition from Approvals
export const INLINE_OFFICE_REQUEST_CODES = new Set(["SD", "ASD", "DSR", "RFI", "NCR", "SI"]);

export interface DefaultBucketSeed {
  systemKey: string;
  nameAr: string;
  nameEn: string;
  color: string;
  sortOrder: number;
}

export const DEFAULT_WORK_BUCKETS: readonly DefaultBucketSeed[] = [
  { systemKey: "urgent", nameAr: "عاجل", nameEn: "Urgent", color: "rose", sortOrder: 10 },
  { systemKey: "this_week", nameAr: "هذا الأسبوع", nameEn: "This Week", color: "amber", sortOrder: 20 },
  { systemKey: "next_week", nameAr: "الأسبوع القادم", nameEn: "Next Week", color: "sky", sortOrder: 30 },
  { systemKey: "site", nameAr: "أعمال الموقع", nameEn: "Site Works", color: "emerald", sortOrder: 40 },
  { systemKey: "technical", nameAr: "المكتب الفني", nameEn: "Technical Office", color: "indigo", sortOrder: 50 },
  { systemKey: "commercial", nameAr: "التجاري والمستخلصات", nameEn: "Commercial & IPCs", color: "violet", sortOrder: 60 },
  { systemKey: "contracts", nameAr: "العقود ومقاولو الباطن", nameEn: "Contracts & Subcontractors", color: "cyan", sortOrder: 70 },
  { systemKey: "procurement", nameAr: "المشتريات والمستودع", nameEn: "Procurement & Warehouse", color: "orange", sortOrder: 80 },
  { systemKey: "personal", nameAr: "شخصي", nameEn: "Personal", color: "slate", sortOrder: 90 },
] as const;

export function normalizeTaskStatus(raw?: string | null): UnifiedWorkStatus {
  const s = (raw ?? "").trim().toLowerCase();
  switch (s) {
    case "backlog":
      return "backlog";
    case "todo":
    case "not_started":
    case "pending":
    case "draft":
      return "not_started";
    case "in-progress":
    case "in_progress":
    case "active":
      return "in_progress";
    case "waiting_review":
    case "under_review":
      return "waiting_review";
    case "waiting_approval":
    case "pending_approval":
    case "submitted":
      return "waiting_approval";
    case "blocked":
    case "returned":
    case "rejected":
      return "blocked";
    case "completed":
    case "done":
    case "closed":
    case "resolved":
    case "approved":
    case "paid":
    case "issued":
      return "completed";
    default:
      return "not_started";
  }
}

export function isDirectDraggableEntity(entityType: string, sourceType?: string | null): boolean {
  // Only native tasks (excluding mirrored permit_step rows,though those are deduplicated anyway) allow free drag-and-drop status updates.
  // Workflow-governed records open the Quick-Inspect & Gate Drawer instead of bypassing module rules.
  return entityType === "task" && sourceType !== "permit_step";
}

export function computeCriticalPathScore(impact: CriticalPathImpact, priority: TaskPriority, overdueDays: number): number {
  const impactWeight: Record<CriticalPathImpact, number> = {
    critical: 500,
    high: 350,
    medium: 200,
    low: 100,
    none: 0,
  };
  const priorityWeight: Record<TaskPriority, number> = {
    urgent: 160,
    high: 110,
    medium: 60,
    low: 20,
  };
  return (impactWeight[impact] ?? 0) + (priorityWeight[priority] ?? 0) + Math.max(0, overdueDays) * 15;
}

export interface UnifiedCommercialSummary {
  amount: number;
  currency: string;
  secondaryLabel?: string | null;
}

export interface UnifiedDelegationInfo {
  id: string;
  mode: DelegationMode;
  status: DelegationStatus;
  accountableUserId: string;
  accountableUserName: string;
  delegateUserId: string;
  delegateUserName: string;
  instructions?: string | null;
  responseNote?: string | null;
  reviewVerdict?: ReviewVerdict | null;
  dueDate?: string | null;
  createdAt: string;
}

export interface UnifiedAttestationInfo {
  id: string;
  attestationMode: AttestationMode;
  signatoryUserId: string;
  signatoryName: string;
  accountablePrincipalUserId?: string | null;
  accountablePrincipalName?: string | null;
  payloadSha256: string;
  hasSignatureImage: boolean;
  signedAt: string;
}

export interface UnifiedOverlayInfo {
  bucketId: string | null;
  bucketPinned: boolean;
  pinnedToday: boolean;
  pinnedTodayDate: string | null;
  isRolledOverPin: boolean;
  personalPriority: TaskPriority | null;
  personalNote: string | null;
  sortOrder: number;
}

export interface InlineTransitionOption {
  toStepId: number;
  stepName: string;
  allowedStatus: string;
}

export interface UnifiedWorkItem {
  uid: string; // `${entityType}:${entityId}`
  entityType: string;
  entityId: string;
  module: MySpaceModuleSource;
  referenceNo: string;
  title: string;
  subtitle?: string | null;
  description?: string | null;
  projectId: string | null;
  projectName: string | null;
  organizationId: string | null;
  isPersonal: boolean;
  rawStatus: string;
  status: UnifiedWorkStatus;
  priority: TaskPriority;
  criticalPathImpact: CriticalPathImpact;
  ballInCourt: BallInCourtState;
  workflowStage?: string | null;
  dueDate: string | null;
  scheduledDate: string | null;
  ageDays: number;
  overdueDays: number;
  slaBreached: boolean;
  slaDueToday: boolean;
  completedToday: boolean;
  deepLink: string;
  directDraggable: boolean;
  assigneeName?: string | null;
  assigneeUserId?: string | null;
  assignedTeamMemberId?: string | null;
  preparerUserId?: string | null;
  preparerName?: string | null;
  commercial: UnifiedCommercialSummary | null; // Strictly null for Consultants & unauthorized viewers
  overlay: UnifiedOverlayInfo;
  activeDelegation: UnifiedDelegationInfo | null;
  latestAttestation: UnifiedAttestationInfo | null;
  // Approval-specific fields when item is in Approvals queue
  requiresApprovalDecision: boolean;
  approvalCategory?: ApprovalCategory | null;
  inlineApproveSupported: boolean;
  requiresFullInspectionPage: boolean;
  sodConflict: boolean;
  sodConflictReason?: string | null;
  viaWorkflowMatrix: boolean;
  contractId?: string | null; // e.g. for subcontractor VO decision
  inlineTransitions?: InlineTransitionOption[]; // for office request transitions
  attachmentsCount?: number;
}

export interface WorkBucketDto {
  id: string;
  systemKey: string | null;
  nameAr: string;
  nameEn: string;
  color: string;
  sortOrder: number;
  archived: boolean;
}

export interface AssignableOrgColleague {
  userId: string;
  teamMemberId: string | null;
  name: string;
  nameAr: string | null;
  position: string | null;
  role: string;
}

export interface MySpaceStage1Payload {
  todayIso: string;
  smartDefaultTab: "my-day" | "approvals";
  viewer: {
    userId: string;
    fullName: string;
    role: string;
    organizationId: string | null;
    organizationSectorType: string | null;
    isProjectManager: boolean;
    isAccountant: boolean;
    canSeeCommercial: boolean;
    canDelegateExecution: boolean;
    hasSavedSignature: boolean;
    signatureDataUrl: string | null;
  };
  kpis: {
    todayTotal: number;
    overdueOrSlaBreached: number;
    pendingApprovals: number;
    urgentOrOverdueApprovals: number;
    scheduledTodayCount: number;
    criticalCount: number;
    completedTodayCount: number;
    rolledOverPinsCount: number;
    pendingCommercialTotalSar: number | null; // null when commercial is masked
    reviewerVerifiedReadyCount: number;
  };
  projects: { id: string; name: string; status: string }[];
  colleagues: AssignableOrgColleague[];
  buckets: WorkBucketDto[];
  items: UnifiedWorkItem[];
  myDay: {
    overdueIds: string[];
    approvalsTodayIds: string[];
    dueOrPinnedTodayIds: string[];
    scheduledSiteTodayIds: string[];
  };
  approvalsIds: string[];
}
