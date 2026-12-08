import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  Fingerprint,
  PenLine,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Users,
  Wallet,
  XCircle,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { num } from "@/lib/i18n-format";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { toast } from "@/hooks/use-toast";
import type {
  ApprovalCategory,
  DelegationMode,
  MySpaceStage1Payload,
  ReviewVerdict,
  UnifiedWorkItem,
} from "@shared/my-space";
import {
  CriticalPathBadge,
  formatMoneySar,
  ModuleBadge,
  PriorityBadge,
  SignatureSetupDialog,
} from "./my-space-helpers";
import { DelegationDialog } from "./delegation-dialog";

type CategoryFilter = "all" | ApprovalCategory;

export function ApprovalsTab({
  payload,
  filteredByUid,
  selectedApprovalUid,
  onSelectApprovalUid,
  onInspectItem,
}: {
  payload: MySpaceStage1Payload;
  filteredByUid: Map<string, UnifiedWorkItem>;
  selectedApprovalUid: string | null;
  onSelectApprovalUid: (uid: string | null) => void;
  onInspectItem: (item: UnifiedWorkItem) => void;
}) {
  const { t } = useTranslation("myspace");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [note, setNote] = useState("");
  const [chosenTransitionKey, setChosenTransitionKey] = useState<string>("");
  const [sigDialogOpen, setSigDialogOpen] = useState(false);
  const [delDialogOpen, setDelDialogOpen] = useState(false);
  const [delMode, setDelMode] = useState<DelegationMode>("assign_reviewer");

  // Include records awaiting viewer's approval decision OR awaiting viewer's technical review verdict
  const queueItems = useMemo(() => {
    const list: UnifiedWorkItem[] = [];
    filteredByUid.forEach((item) => {
      if (item.status === "completed") return;
      const isPendingTechReviewForMe =
        item.activeDelegation?.mode === "assign_reviewer" &&
        item.activeDelegation.status === "active" &&
        item.activeDelegation.delegateUserId === payload.viewer.userId;
      if (item.requiresApprovalDecision || isPendingTechReviewForMe) {
        list.push(item);
      }
    });
    return list;
  }, [filteredByUid, payload.viewer.userId]);

  const filteredQueue = useMemo(() => {
    if (category === "all") return queueItems;
    return queueItems.filter((i) => i.approvalCategory === category);
  }, [queueItems, category]);

  useEffect(() => {
    if (filteredQueue.length === 0) {
      if (selectedApprovalUid !== null) onSelectApprovalUid(null);
      return;
    }
    if (!selectedApprovalUid || !filteredQueue.some((i) => i.uid === selectedApprovalUid)) {
      onSelectApprovalUid(filteredQueue[0].uid);
    }
  }, [filteredQueue, selectedApprovalUid]);

  const activeItem = useMemo(
    () => filteredQueue.find((i) => i.uid === selectedApprovalUid) ?? filteredQueue[0] ?? null,
    [filteredQueue, selectedApprovalUid]
  );

  useEffect(() => {
    setNote("");
    if (activeItem?.inlineTransitions?.length) {
      const firstApprove =
        activeItem.inlineTransitions.find((tr) => tr.allowedStatus !== "Requires Action") ||
        activeItem.inlineTransitions[0];
      setChosenTransitionKey(`${firstApprove.toStepId}::${firstApprove.allowedStatus}`);
    } else {
      setChosenTransitionKey("");
    }
  }, [activeItem?.uid]);

  const decideMutation = useMutation({
    mutationFn: async (decision: "approve" | "reject") => {
      if (!activeItem) return;
      if (decision === "reject" && !note.trim()) {
        throw new Error(t("approvals.reason_required_error"));
      }
      let toStepId: number | undefined;
      let newStatus: string | undefined;
      if (chosenTransitionKey && activeItem.inlineTransitions?.length) {
        const [stepStr, statusStr] = chosenTransitionKey.split("::");
        toStepId = Number(stepStr);
        newStatus = statusStr;
      }
      return await apiRequest("POST", "/api/my-space/approvals/decide", {
        entityType: activeItem.entityType,
        entityId: activeItem.entityId,
        decision,
        note: note.trim() || null,
        toStepId,
        newStatus,
      });
    },
    onSuccess: () => {
      setNote("");
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/badge-count"] });
    },
    onError: (err: Error) => {
      if (err.message.includes("SIGNATURE_REQUIRED")) {
        setSigDialogOpen(true);
      }
      toast({ title: err.message, variant: "destructive" });
    },
  });

  const submitReviewMutation = useMutation({
    mutationFn: async (verdict: ReviewVerdict) => {
      if (!activeItem?.activeDelegation) return;
      return await apiRequest(
        "POST",
        `/api/my-space/delegations/${activeItem.activeDelegation.id}/respond`,
        {
          reviewVerdict: verdict,
          responseNote: note.trim() || null,
        }
      );
    },
    onSuccess: () => {
      setNote("");
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/badge-count"] });
    },
    onError: (err: Error) => {
      toast({ title: err.message, variant: "destructive" });
    },
  });

  const recallMutation = useMutation({
    mutationFn: async (delegationId: string) => {
      return await apiRequest("POST", `/api/my-space/delegations/${delegationId}/recall`, {});
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
    },
  });

  const categories: { key: CategoryFilter; label: string }[] = [
    { key: "all", label: t("approvals.cat_all") },
    { key: "engineering", label: t("approvals.cat_engineering") },
    { key: "progress_ipc", label: t("approvals.cat_progress_ipc") },
    { key: "procurement", label: t("approvals.cat_procurement") },
    { key: "subcontractors", label: t("approvals.cat_subcontractors") },
    { key: "finance", label: t("approvals.cat_finance") },
    { key: "warehouse", label: t("approvals.cat_warehouse") },
    { key: "permits_invitations", label: t("approvals.cat_permits_invitations") },
  ];

  const isActingViaExecDelegation =
    activeItem?.activeDelegation?.mode === "delegate_execution" &&
    activeItem.activeDelegation.status === "active" &&
    activeItem.activeDelegation.delegateUserId === payload.viewer.userId;

  const isPendingTechReviewForMe =
    activeItem?.activeDelegation?.mode === "assign_reviewer" &&
    activeItem.activeDelegation.status === "active" &&
    activeItem.activeDelegation.delegateUserId === payload.viewer.userId;

  return (
    <div className="space-y-4">
      {/* Financial & Operational Exposure Summary Bar */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card className="p-3.5 flex items-center gap-3">
          <div className="rounded-xl p-2.5 bg-indigo-500/10 text-indigo-600">
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div>
            <div className="text-xl font-black tabular-nums leading-none">
              {num(queueItems.length)}
            </div>
            <div className="text-xs text-muted-foreground mt-1">
              {t("approvals.summary_total_waiting")}
            </div>
          </div>
        </Card>

        <Card className="p-3.5 flex items-center gap-3">
          <div className="rounded-xl p-2.5 bg-red-500/10 text-red-600">
            <AlertTriangle className="w-4 h-4" />
          </div>
          <div>
            <div className="text-xl font-black tabular-nums leading-none">
              {num(payload.kpis.urgentOrOverdueApprovals)}
            </div>
            <div className="text-xs text-muted-foreground mt-1">
              {t("approvals.summary_overdue")}
            </div>
          </div>
        </Card>

        <Card className="p-3.5 flex items-center gap-3">
          <div className="rounded-xl p-2.5 bg-emerald-500/10 text-emerald-600">
            <Wallet className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-base sm:text-lg font-black tabular-nums leading-none truncate">
              {payload.kpis.pendingCommercialTotalSar !== null
                ? formatMoneySar(payload.kpis.pendingCommercialTotalSar, t("common.sar"))
                : t("approvals.masked_commercial")}
            </div>
            <div className="text-xs text-muted-foreground mt-1">
              {t("approvals.summary_financial_exposure")}
            </div>
          </div>
        </Card>

        <Card className="p-3.5 flex items-center gap-3">
          <div className="rounded-xl p-2.5 bg-sky-500/10 text-sky-600">
            <ClipboardCheck className="w-4 h-4" />
          </div>
          <div>
            <div className="text-xl font-black tabular-nums leading-none">
              {num(payload.kpis.reviewerVerifiedReadyCount)}
            </div>
            <div className="text-xs text-muted-foreground mt-1">
              {t("approvals.summary_reviewer_verified")}
            </div>
          </div>
        </Card>
      </div>

      {/* Category Pills */}
      <div className="flex flex-wrap items-center gap-1.5">
        {categories.map((c) => {
          const count =
            c.key === "all"
              ? queueItems.length
              : queueItems.filter((i) => i.approvalCategory === c.key).length;
          if (c.key !== "all" && count === 0) return null;
          const active = category === c.key;
          return (
            <button
              key={c.key}
              type="button"
              onClick={() => setCategory(c.key)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold border transition-all",
                active
                  ? "bg-primary text-primary-foreground border-primary shadow-xs"
                  : "bg-background text-muted-foreground hover:text-foreground border-border"
              )}
            >
              <span>{c.label}</span>
              <Badge
                variant={active ? "secondary" : "outline"}
                className="text-[10px] px-1.5 py-0 h-4 tabular-nums"
              >
                {count}
              </Badge>
            </button>
          );
        })}
      </div>

      {/* Split-Pane Decision Desk */}
      {filteredQueue.length === 0 ? (
        <Card className="p-12 text-center text-sm text-muted-foreground">
          {t("approvals.queue_empty")}
        </Card>
      ) : (
        <div className="grid w-full grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Start Pane (Right in RTL / Left in LTR): Categorized Queue */}
          <Card className="lg:col-span-5 xl:col-span-4 divide-y max-h-[75vh] overflow-y-auto">
            {filteredQueue.map((item) => {
              const selected = activeItem?.uid === item.uid;
              return (
                <button
                  key={item.uid}
                  type="button"
                  onClick={() => onSelectApprovalUid(item.uid)}
                  className={cn(
                    "w-full text-start p-3.5 transition-colors space-y-1.5 block",
                    selected
                      ? "bg-primary/8 border-s-4 border-s-primary"
                      : "hover:bg-accent/30"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      dir="ltr"
                      className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-mono font-bold"
                    >
                      {item.referenceNo}
                    </span>
                    <div className="flex items-center gap-1">
                      <PriorityBadge priority={item.priority} />
                    </div>
                  </div>

                  <div className="text-sm font-bold text-foreground line-clamp-2">
                    {item.title}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="truncate">{item.projectName || "—"}</span>
                    {item.commercial && (
                      <span className="font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {formatMoneySar(item.commercial.amount, t("common.sar"))}
                      </span>
                    )}
                  </div>

                  {item.activeDelegation?.status === "review_submitted" && (
                    <Badge
                      variant="outline"
                      className={cn(
                        "text-[10px] font-bold",
                        item.activeDelegation.reviewVerdict === "verified"
                          ? "bg-emerald-500/10 text-emerald-700 border-emerald-500/30"
                          : "bg-amber-500/10 text-amber-700 border-amber-500/30"
                      )}
                    >
                      {item.activeDelegation.reviewVerdict === "verified"
                        ? t("approvals.reviewer_verdict_verified")
                        : t("approvals.reviewer_verdict_changes")}
                    </Badge>
                  )}
                </button>
              );
            })}
          </Card>

          {/* End Pane (Left in RTL / Right in LTR): Inspection & Decision Desk */}
          <Card className="lg:col-span-7 xl:col-span-8 p-5 space-y-4">
            {!activeItem ? (
              <p className="py-12 text-center text-sm text-muted-foreground">
                {t("approvals.select_prompt")}
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        dir="ltr"
                        className="rounded-lg bg-muted px-2 py-0.5 text-xs font-mono font-bold"
                      >
                        {activeItem.referenceNo}
                      </span>
                      <ModuleBadge module={activeItem.module} />
                      <CriticalPathBadge impact={activeItem.criticalPathImpact} />
                      {/* Separation of Duties Badge */}
                      {!activeItem.sodConflict ? (
                        <Badge
                          variant="outline"
                          className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25 text-[11px] font-bold"
                        >
                          {t("approvals.sod_verified")}
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30 text-[11px] font-bold"
                        >
                          {t("approvals.sod_conflict_title")}
                        </Badge>
                      )}
                    </div>
                    <h2 className="text-lg font-black text-foreground">{activeItem.title}</h2>
                    {activeItem.subtitle && (
                      <p className="text-xs text-muted-foreground">{activeItem.subtitle}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => onInspectItem(activeItem)}
                    >
                      {t("workspace.inspect_item")}
                    </Button>
                    {activeItem.deepLink && (
                      <Button size="sm" variant="outline" asChild>
                        <Link href={activeItem.deepLink}>
                          <ExternalLink className="w-3.5 h-3.5 me-1.5" />
                          {t("drawer.open_source_page")}
                        </Link>
                      </Button>
                    )}
                  </div>
                </div>

                {/* Metadata & Commercial Summary */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                  <div className="rounded-xl border bg-muted/20 p-2.5">
                    <span className="text-muted-foreground block">{t("workspace.col_project")}</span>
                    <span className="font-bold text-foreground">
                      {activeItem.projectName || "—"}
                    </span>
                  </div>
                  <div className="rounded-xl border bg-muted/20 p-2.5">
                    <span className="text-muted-foreground block">
                      {t("approvals.preparer_label")}
                    </span>
                    <span className="font-bold text-foreground">
                      {activeItem.preparerName || "—"}
                    </span>
                  </div>
                  {payload.viewer.canSeeCommercial && (
                    <div className="rounded-xl border bg-emerald-500/5 border-emerald-500/20 p-2.5">
                      <span className="text-muted-foreground block">
                        {t("workspace.col_commercial")}
                      </span>
                      <span className="font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {activeItem.commercial
                          ? formatMoneySar(activeItem.commercial.amount, t("common.sar"))
                          : "—"}
                      </span>
                    </div>
                  )}
                </div>

                {activeItem.description && (
                  <div className="rounded-xl border bg-muted/20 p-3 text-xs whitespace-pre-wrap">
                    {activeItem.description}
                  </div>
                )}

                {/* Delegation / Technical Review Banners */}
                {isActingViaExecDelegation && activeItem.activeDelegation && (
                  <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-3 text-xs font-semibold text-indigo-900 dark:text-indigo-200 flex items-center gap-2">
                    <UserCheck className="w-4 h-4 shrink-0" />
                    <span>
                      {t("approvals.acting_on_behalf_banner", {
                        name: activeItem.activeDelegation.accountableUserName,
                      })}
                    </span>
                  </div>
                )}

                {activeItem.activeDelegation &&
                  activeItem.activeDelegation.accountableUserId === payload.viewer.userId && (
                    <div className="rounded-xl border bg-muted/30 p-3 text-xs space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold">
                          {t("approvals.delegated_to_banner", {
                            name: activeItem.activeDelegation.delegateUserName,
                            mode: activeItem.activeDelegation.mode,
                          })}
                        </span>
                        {activeItem.activeDelegation.status === "active" && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 text-xs"
                            onClick={() => recallMutation.mutate(activeItem.activeDelegation!.id)}
                          >
                            <RotateCcw className="w-3 h-3 me-1" />
                            {t("approvals.btn_recall_delegation")}
                          </Button>
                        )}
                      </div>
                      {activeItem.activeDelegation.responseNote && (
                        <p className="text-muted-foreground">
                          “{activeItem.activeDelegation.responseNote}”
                        </p>
                      )}
                    </div>
                  )}

                {/* SoD Conflict Warning */}
                {activeItem.sodConflict && (
                  <div className="rounded-xl border border-red-500/35 bg-red-500/10 p-3.5 text-xs space-y-1 text-red-800 dark:text-red-200">
                    <div className="font-bold flex items-center gap-1.5">
                      <ShieldAlert className="w-4 h-4" />
                      {t("approvals.sod_conflict_title")}
                    </div>
                    <p>{t("approvals.sod_conflict_desc")}</p>
                  </div>
                )}

                {/* CASE A: Current viewer is an Assigned Technical Reviewer */}
                {isPendingTechReviewForMe && !activeItem.requiresApprovalDecision ? (
                  <div className="space-y-3 pt-2">
                    {activeItem.activeDelegation?.instructions && (
                      <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs">
                        <span className="font-bold block mb-1">
                          {t("delegation.instructions_label")}:
                        </span>
                        {activeItem.activeDelegation.instructions}
                      </div>
                    )}
                    <div className="space-y-1.5">
                      <Label className="text-xs">{t("approvals.decision_note_label")}</Label>
                      <Textarea
                        rows={3}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder={t("approvals.decision_note_placeholder")}
                      />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        disabled={submitReviewMutation.isPending}
                        onClick={() => submitReviewMutation.mutate("verified")}
                      >
                        <CheckCircle2 className="w-4 h-4 me-1.5" />
                        {t("approvals.btn_submit_review_verified")}
                      </Button>
                      <Button
                        variant="outline"
                        disabled={submitReviewMutation.isPending}
                        onClick={() => submitReviewMutation.mutate("changes_needed")}
                      >
                        {t("approvals.btn_submit_review_changes")}
                      </Button>
                    </div>
                  </div>
                ) : activeItem.requiresFullInspectionPage ? (
                  /* CASE B: Checklist-gated Field/Material Request (WIR / MIR / MAR / SSR) */
                  <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 space-y-3">
                    <div className="text-sm font-bold text-amber-900 dark:text-amber-200">
                      {t("approvals.checklist_gated_title")}
                    </div>
                    <p className="text-xs text-amber-800/90 dark:text-amber-200/80">
                      {t("approvals.checklist_gated_desc", {
                        code: activeItem.referenceNo,
                      })}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button asChild>
                        <Link href={activeItem.deepLink}>
                          <ExternalLink className="w-4 h-4 me-1.5" />
                          {t("approvals.open_full_request")}
                        </Link>
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => {
                          setDelMode("assign_reviewer");
                          setDelDialogOpen(true);
                        }}
                      >
                        <Users className="w-4 h-4 me-1.5" />
                        {t("approvals.btn_assign_reviewer")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  /* CASE C: Inline Quick Approve & Mandatory SHA-256 Digital Signature */
                  <div className="space-y-4 pt-1">
                    {/* Office Request Step Selector (SD / ASD / DSR / RFI / NCR / SI) */}
                    {activeItem.inlineTransitions && activeItem.inlineTransitions.length > 0 && (
                      <div className="space-y-1.5">
                        <Label className="text-xs">{t("approvals.select_transition")}</Label>
                        <Select
                          value={chosenTransitionKey}
                          onValueChange={setChosenTransitionKey}
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {activeItem.inlineTransitions.map((tr) => (
                              <SelectItem
                                key={`${tr.toStepId}::${tr.allowedStatus}`}
                                value={`${tr.toStepId}::${tr.allowedStatus}`}
                              >
                                {tr.stepName} ({tr.allowedStatus})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}

                    {/* Decision 3: Mandatory Saved Personal Signature Box */}
                    {!payload.viewer.hasSavedSignature ? (
                      <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-0.5 max-w-md">
                          <div className="text-xs font-bold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                            <PenLine className="w-4 h-4" />
                            {t("approvals.signature_required_title")}
                          </div>
                          <p className="text-[11px] text-amber-800/90 dark:text-amber-200/80">
                            {t("approvals.signature_required_desc")}
                          </p>
                        </div>
                        <Button
                          size="sm"
                          onClick={() => setSigDialogOpen(true)}
                          data-testid="button-upload-signature-now"
                        >
                          <PenLine className="w-3.5 h-3.5 me-1.5" />
                          {t("approvals.upload_signature_now")}
                        </Button>
                      </div>
                    ) : (
                      <div className="rounded-xl border bg-muted/20 p-3 flex items-center justify-between gap-3">
                        <div className="space-y-0.5">
                          <div className="text-xs font-bold flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                            <Fingerprint className="w-4 h-4" />
                            {t("approvals.signature_preview_label")}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {payload.viewer.fullName}
                          </div>
                        </div>
                        {payload.viewer.signatureDataUrl && (
                          <img
                            src={payload.viewer.signatureDataUrl}
                            alt="User Signature"
                            className="h-11 max-w-[140px] object-contain bg-white rounded-md border px-2 py-1"
                          />
                        )}
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <Label className="text-xs">{t("approvals.decision_note_label")}</Label>
                      <Textarea
                        rows={2}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder={t("approvals.decision_note_placeholder")}
                        data-testid="textarea-approval-note"
                      />
                    </div>

                    {/* 4 Governance Action Buttons */}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        disabled={
                          !payload.viewer.hasSavedSignature ||
                          activeItem.sodConflict ||
                          decideMutation.isPending
                        }
                        onClick={() => decideMutation.mutate("approve")}
                        data-testid="button-approve-sign-sha256"
                      >
                        <Fingerprint className="w-4 h-4 me-1.5" />
                        {t("approvals.btn_approve_sign")}
                      </Button>

                      <Button
                        variant="destructive"
                        disabled={decideMutation.isPending}
                        onClick={() => decideMutation.mutate("reject")}
                        data-testid="button-return-reject"
                      >
                        <XCircle className="w-4 h-4 me-1.5" />
                        {t("approvals.btn_return_reject")}
                      </Button>

                      <Button
                        variant="outline"
                        onClick={() => {
                          setDelMode("assign_reviewer");
                          setDelDialogOpen(true);
                        }}
                      >
                        <Users className="w-4 h-4 me-1.5" />
                        {t("approvals.btn_assign_reviewer")}
                      </Button>

                      {/* Decision 4: Delegate Execution only for PMs & Admins, and zero sub-delegation */}
                      {payload.viewer.canDelegateExecution && !isActingViaExecDelegation && (
                        <Button
                          variant="outline"
                          onClick={() => {
                            setDelMode("delegate_execution");
                            setDelDialogOpen(true);
                          }}
                        >
                          <UserCheck className="w-4 h-4 me-1.5" />
                          {t("approvals.btn_delegate_execution")}
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </Card>
        </div>
      )}

      <SignatureSetupDialog
        open={sigDialogOpen}
        onOpenChange={setSigDialogOpen}
        onSaved={() => {}}
      />

      <DelegationDialog
        open={delDialogOpen}
        onOpenChange={setDelDialogOpen}
        item={activeItem}
        mode={delMode}
        colleagues={payload.colleagues}
      />
    </div>
  );
}
