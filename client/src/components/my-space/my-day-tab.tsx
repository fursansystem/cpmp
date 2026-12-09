import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Flame,
  Lock,
  Plus,
  RotateCcw,
  ShieldCheck,
  Star,
  Sun,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { num } from "@/lib/i18n-format";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { toast } from "@/hooks/use-toast";
import type { MySpaceStage1Payload, UnifiedWorkItem } from "@shared/my-space";
import {
  CriticalPathBadge,
  formatMoneySar,
  ModuleBadge,
  PriorityBadge,
  StatusBadge,
} from "./my-space-helpers";

export function MyDayTab({
  payload,
  filteredByUid,
  selectedProjectFilter,
  onInspectItem,
  onOpenApprovalItem,
  onSwitchTab,
}: {
  payload: MySpaceStage1Payload;
  filteredByUid: Map<string, UnifiedWorkItem>;
  selectedProjectFilter: string;
  onInspectItem: (item: UnifiedWorkItem) => void;
  onOpenApprovalItem: (item: UnifiedWorkItem) => void;
  onSwitchTab: (tab: "my-day" | "workspace" | "approvals") => void;
}) {
  const { t } = useTranslation("myspace");
  const [quickTitle, setQuickTitle] = useState("");
  const [quickPersonal, setQuickPersonal] = useState(
    selectedProjectFilter === "personal" || payload.projects.length === 0
  );

  const [openOverdue, setOpenOverdue] = useState(true);
  const [openApprovals, setOpenApprovals] = useState(true);
  const [openPinned, setOpenPinned] = useState(true);
  const [openScheduled, setOpenScheduled] = useState(true);

  const resolveList = (uids: string[]) =>
    uids.map((id) => filteredByUid.get(id)).filter(Boolean) as UnifiedWorkItem[];

  const overdueItems = resolveList(payload.myDay.overdueIds);
  const approvalItems = resolveList(payload.myDay.approvalsTodayIds);
  const pinnedItems = resolveList(payload.myDay.dueOrPinnedTodayIds);
  const scheduledItems = resolveList(payload.myDay.scheduledSiteTodayIds);

  const quickAddMutation = useMutation({
    mutationFn: async () => {
      const targetProjId =
        !quickPersonal && selectedProjectFilter !== "all" && selectedProjectFilter !== "personal"
          ? selectedProjectFilter
          : !quickPersonal
          ? payload.projects[0]?.id ?? null
          : null;

      return await apiRequest("POST", "/api/my-space/tasks", {
        title: quickTitle.trim(),
        isPersonal: quickPersonal || !targetProjId,
        projectId: targetProjId,
        priority: "medium",
        status: "not_started",
        pinnedToday: true,
      });
    },
    onSuccess: () => {
      setQuickTitle("");
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/badge-count"] });
    },
    onError: (err: Error) => {
      toast({ title: err.message, variant: "destructive" });
    },
  });

  const pinToggleMutation = useMutation({
    mutationFn: async (item: UnifiedWorkItem) => {
      return await apiRequest("PATCH", "/api/my-space/overlays", {
        entityType: item.entityType,
        entityId: item.entityId,
        pinnedToday: !item.overlay.pinnedToday,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
    },
  });

  const clearRolloversMutation = useMutation({
    mutationFn: async () => {
      return await apiRequest("POST", "/api/my-space/overlays/clear-rollovers", {});
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
    },
  });

  const kpiCards = [
    {
      key: "todayTotal",
      label: t("my_day.kpi_today_total"),
      value: payload.kpis.todayTotal,
      icon: Sun,
      tone: "text-amber-600 bg-amber-500/10",
      onClick: () => setOpenPinned(true),
    },
    {
      key: "overdue",
      label: t("my_day.kpi_overdue_sla"),
      value: payload.kpis.overdueOrSlaBreached,
      icon: AlertTriangle,
      tone:
        payload.kpis.overdueOrSlaBreached > 0
          ? "text-red-600 bg-red-500/10"
          : "text-slate-500 bg-slate-500/10",
      onClick: () => setOpenOverdue(true),
    },
    {
      key: "approvals",
      label: t("my_day.kpi_pending_approvals"),
      value: payload.kpis.pendingApprovals,
      icon: ShieldCheck,
      tone: "text-indigo-600 bg-indigo-500/10",
      onClick: () => onSwitchTab("approvals"),
    },
    {
      key: "scheduled",
      label: t("my_day.kpi_scheduled_today"),
      value: payload.kpis.scheduledTodayCount,
      icon: CalendarClock,
      tone: "text-sky-600 bg-sky-500/10",
      onClick: () => setOpenScheduled(true),
    },
    {
      key: "critical",
      label: t("my_day.kpi_critical"),
      value: payload.kpis.criticalCount,
      icon: Flame,
      tone:
        payload.kpis.criticalCount > 0
          ? "text-orange-600 bg-orange-500/10"
          : "text-slate-500 bg-slate-500/10",
      onClick: () => onSwitchTab("workspace"),
    },
    {
      key: "completed",
      label: t("my_day.kpi_completed_today"),
      value: payload.kpis.completedTodayCount,
      icon: CheckCircle2,
      tone: "text-emerald-600 bg-emerald-500/10",
      onClick: () => onSwitchTab("workspace"),
    },
  ];

  const renderRow = (item: UnifiedWorkItem, showApproveJump = false) => (
    <div
      key={item.uid}
      onClick={() => (showApproveJump ? onOpenApprovalItem(item) : onInspectItem(item))}
      className="group flex items-center justify-between gap-3 rounded-xl border bg-background/80 hover:border-primary/40 hover:bg-accent/20 px-3.5 py-2.5 cursor-pointer transition-all"
    >
      <div className="flex items-start gap-3 min-w-0 flex-1">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            pinToggleMutation.mutate(item);
          }}
          className={cn(
            "mt-0.5 rounded-md p-1 transition-colors",
            item.overlay.pinnedToday
              ? "text-amber-500 hover:text-amber-600"
              : "text-muted-foreground/40 hover:text-amber-500"
          )}
          title={
            item.overlay.pinnedToday
              ? t("workspace.unpin_from_day")
              : t("workspace.pin_to_day")
          }
        >
          <Star className={cn("w-4 h-4", item.overlay.pinnedToday && "fill-current")} />
        </button>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              dir="ltr"
              className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-mono font-bold text-foreground"
            >
              {item.referenceNo}
            </span>
            <span className="text-sm font-bold text-foreground truncate">{item.title}</span>
            {item.overlay.isRolledOverPin && (
              <Badge
                variant="outline"
                className="text-[10px] font-bold bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
              >
                {t("my_day.rolled_over_badge")}
              </Badge>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <ModuleBadge module={item.module} isPersonal={item.isPersonal} />
            {item.projectName && <span className="truncate font-medium">{item.projectName}</span>}
            {item.overdueDays > 0 && (
              <span className="font-bold text-red-600 dark:text-red-400">
                {t("common.overdue_days", { days: item.overdueDays })}
              </span>
            )}
            {item.commercial && (
              <span className="font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                {formatMoneySar(item.commercial.amount, t("common.sar"))}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <CriticalPathBadge impact={item.criticalPathImpact} />
        <PriorityBadge priority={item.priority} />
        {showApproveJump ? (
          <Button
            size="sm"
            className="h-8 text-xs font-bold"
            onClick={(e) => {
              e.stopPropagation();
              onOpenApprovalItem(item);
            }}
          >
            {t("my_day.go_to_decision")}
          </Button>
        ) : (
          <div className="hidden sm:block">
            <StatusBadge status={item.status} />
          </div>
        )}
      </div>
    </div>
  );

  const renderSection = (
    title: string,
    count: number,
    open: boolean,
    onOpenChange: (v: boolean) => void,
    list: UnifiedWorkItem[],
    emptyText: string,
    accentClass: string,
    showApproveJump = false
  ) => (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <Card className="overflow-hidden border-slate-200/80 dark:border-white/10">
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="w-full flex items-center justify-between px-4 py-3 bg-muted/25 hover:bg-muted/40 transition-colors text-start"
          >
            <div className="flex items-center gap-2.5">
              <span className={cn("w-2 h-2 rounded-full", accentClass)} />
              <h3 className="text-sm font-bold text-foreground">{title}</h3>
              <Badge variant="secondary" className="text-xs font-bold tabular-nums">
                {num(count)}
              </Badge>
            </div>
            <ChevronDown
              className={cn(
                "w-4 h-4 text-muted-foreground transition-transform",
                open && "rotate-180"
              )}
            />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="p-3 space-y-2">
            {list.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">{emptyText}</p>
            ) : (
              list.map((it) => renderRow(it, showApproveJump))
            )}
          </div>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );

  return (
    <div className="space-y-5">
      {/* 6 Interactive KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {kpiCards.map((k) => (
          <Card
            key={k.key}
            onClick={k.onClick}
            className="p-3.5 cursor-pointer hover:border-primary/40 transition-all flex items-center gap-3"
          >
            <div className={cn("rounded-xl p-2.5 shrink-0", k.tone)}>
              <k.icon className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xl font-black tabular-nums text-foreground leading-none">
                {num(k.value)}
              </div>
              <div className="text-[11px] font-semibold text-muted-foreground truncate mt-1">
                {k.label}
              </div>
            </div>
          </Card>
        ))}
      </div>

      {/* Quick-Add Bar + Smart Rollover Cleanup */}
      <Card className="p-3 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Plus className="w-4 h-4 text-muted-foreground absolute start-3 top-1/2 -translate-y-1/2" />
          <Input
            value={quickTitle}
            onChange={(e) => setQuickTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && quickTitle.trim()) {
                quickAddMutation.mutate();
              }
            }}
            placeholder={t("my_day.quick_add_placeholder")}
            className="ps-9"
            data-testid="input-myday-quick-add"
          />
        </div>

        <div className="flex items-center gap-2 px-2">
          <Switch
            id="quick-personal-toggle"
            checked={quickPersonal}
            disabled={payload.projects.length === 0}
            onCheckedChange={setQuickPersonal}
          />
          <Label htmlFor="quick-personal-toggle" className="text-xs font-semibold flex items-center gap-1 cursor-pointer">
            <Lock className="w-3 h-3 text-purple-600" />
            {t("my_day.quick_add_personal")}
          </Label>
        </div>

        <Button
          size="sm"
          disabled={!quickTitle.trim() || quickAddMutation.isPending}
          onClick={() => quickAddMutation.mutate()}
          data-testid="button-myday-quick-add"
        >
          <Plus className="w-4 h-4 me-1" />
          {t("my_day.quick_add_button")}
        </Button>

        {payload.kpis.rolledOverPinsCount > 0 && (
          <Button
            size="sm"
            variant="outline"
            disabled={clearRolloversMutation.isPending}
            onClick={() => clearRolloversMutation.mutate()}
          >
            <RotateCcw className="w-3.5 h-3.5 me-1.5" />
            {t("my_day.clear_rolled_over", { count: payload.kpis.rolledOverPinsCount })}
          </Button>
        )}
      </Card>

      {/* 4 Focused Collapsible Sections */}
      <div className="space-y-4">
        {renderSection(
          t("my_day.section_overdue"),
          overdueItems.length,
          openOverdue,
          setOpenOverdue,
          overdueItems,
          t("my_day.section_overdue_empty"),
          "bg-red-500"
        )}

        {renderSection(
          t("my_day.section_approvals"),
          approvalItems.length,
          openApprovals,
          setOpenApprovals,
          approvalItems,
          t("my_day.section_approvals_empty"),
          "bg-indigo-500",
          true
        )}

        {renderSection(
          t("my_day.section_due_pinned"),
          pinnedItems.length,
          openPinned,
          setOpenPinned,
          pinnedItems,
          t("my_day.section_due_pinned_empty"),
          "bg-amber-500"
        )}

        {renderSection(
          t("my_day.section_scheduled"),
          scheduledItems.length,
          openScheduled,
          setOpenScheduled,
          scheduledItems,
          t("my_day.section_scheduled_empty"),
          "bg-sky-500"
        )}
      </div>
    </div>
  );
}
