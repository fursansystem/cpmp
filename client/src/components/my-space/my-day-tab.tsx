import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import { LayoutGroup, motion, useReducedMotion } from "framer-motion";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Flame,
  LayoutGrid,
  List,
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

  type SectionKey = "overdue" | "approvals" | "pinned" | "scheduled";

  const [activeSection, setActiveSection] = useState<SectionKey>(() => {
    if (payload.myDay.overdueIds.length > 0) return "overdue";
    if (payload.myDay.approvalsTodayIds.length > 0) return "approvals";
    if (payload.myDay.dueOrPinnedTodayIds.length > 0) return "pinned";
    if (payload.myDay.scheduledSiteTodayIds.length > 0) return "scheduled";
    return "overdue";
  });
  const prefersReducedMotion = useReducedMotion();
  const morphTransition = prefersReducedMotion
    ? { duration: 0.01 }
    : { type: "spring" as const, stiffness: 170, damping: 21, mass: 1 };
  const [viewMode, setViewMode] = useState<"list" | "grid">(() => {
    try {
      return localStorage.getItem("myspace-myday-view") === "grid" ? "grid" : "list";
    } catch {
      return "list";
    }
  });

  const handleViewModeChange = (mode: "list" | "grid") => {
    setViewMode(mode);
    try {
      localStorage.setItem("myspace-myday-view", mode);
    } catch {
      /* ignore storage errors */
    }
  };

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
      onClick: () => setActiveSection("pinned"),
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
      onClick: () => setActiveSection("overdue"),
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
      onClick: () => setActiveSection("scheduled"),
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

  const renderCard = (item: UnifiedWorkItem, showApproveJump = false) => (
    <div
      key={item.uid}
      onClick={() => (showApproveJump ? onOpenApprovalItem(item) : onInspectItem(item))}
      className="group flex flex-col justify-between gap-3 rounded-xl border bg-background/80 hover:border-primary/40 hover:bg-accent/20 p-3.5 cursor-pointer transition-all"
    >
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                pinToggleMutation.mutate(item);
              }}
              className={cn(
                "rounded-md p-1 transition-colors shrink-0",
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
            <span
              dir="ltr"
              className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-mono font-bold text-foreground shrink-0"
            >
              {item.referenceNo}
            </span>
            {item.overlay.isRolledOverPin && (
              <Badge
                variant="outline"
                className="text-[10px] font-bold bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30 shrink-0"
              >
                {t("my_day.rolled_over_badge")}
              </Badge>
            )}
          </div>
          {!showApproveJump && <StatusBadge status={item.status} />}
        </div>

        <h4 className="text-sm font-bold text-foreground line-clamp-2 leading-snug">
          {item.title}
        </h4>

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

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-border/60">
        <div className="flex flex-wrap items-center gap-1.5">
          <CriticalPathBadge impact={item.criticalPathImpact} />
          <PriorityBadge priority={item.priority} />
        </div>
        {showApproveJump && (
          <Button
            size="sm"
            className="h-7 text-xs font-bold"
            onClick={(e) => {
              e.stopPropagation();
              onOpenApprovalItem(item);
            }}
          >
            {t("my_day.go_to_decision")}
          </Button>
        )}
      </div>
    </div>
  );

  const sections: {
    key: SectionKey;
    title: string;
    list: UnifiedWorkItem[];
    emptyText: string;
    accentDot: string;
    activeCardClass: string;
    pillHoverClass: string;
    showApproveJump?: boolean;
  }[] = [
    {
      key: "overdue",
      title: t("my_day.section_overdue"),
      list: overdueItems,
      emptyText: t("my_day.section_overdue_empty"),
      accentDot: "bg-red-500",
      activeCardClass: "border-red-500/25",
      pillHoverClass: "hover:border-red-500/40 hover:bg-red-500/5",
    },
    {
      key: "approvals",
      title: t("my_day.section_approvals"),
      list: approvalItems,
      emptyText: t("my_day.section_approvals_empty"),
      accentDot: "bg-indigo-500",
      activeCardClass: "border-indigo-500/25",
      pillHoverClass: "hover:border-indigo-500/40 hover:bg-indigo-500/5",
      showApproveJump: true,
    },
    {
      key: "pinned",
      title: t("my_day.section_due_pinned"),
      list: pinnedItems,
      emptyText: t("my_day.section_due_pinned_empty"),
      accentDot: "bg-amber-500",
      activeCardClass: "border-amber-500/25",
      pillHoverClass: "hover:border-amber-500/40 hover:bg-amber-500/5",
    },
    {
      key: "scheduled",
      title: t("my_day.section_scheduled"),
      list: scheduledItems,
      emptyText: t("my_day.section_scheduled_empty"),
      accentDot: "bg-sky-500",
      activeCardClass: "border-sky-500/25",
      pillHoverClass: "hover:border-sky-500/40 hover:bg-sky-500/5",
    },
  ];
  const activeSec = sections.find((s) => s.key === activeSection) ?? sections[0];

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

        <div className="inline-flex rounded-xl border bg-muted/40 p-1 gap-1 ms-auto">
          <Button
            size="sm"
            variant={viewMode === "list" ? "default" : "ghost"}
            className="h-7 px-2.5 text-xs"
            onClick={() => handleViewModeChange("list")}
            data-testid="button-myday-view-list"
          >
            <List className="w-3.5 h-3.5 me-1" />
            {t("my_day.view_list")}
          </Button>
          <Button
            size="sm"
            variant={viewMode === "grid" ? "default" : "ghost"}
            className="h-7 px-2.5 text-xs"
            onClick={() => handleViewModeChange("grid")}
            data-testid="button-myday-view-grid"
          >
            <LayoutGrid className="w-3.5 h-3.5 me-1" />
            {t("my_day.view_grid")}
          </Button>
        </div>
      </Card>

      {/* Side-by-side Section Pills + Morphing Pill-to-Card */}
      <LayoutGroup id="my-day-sections">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {sections
              .filter((s) => s.key !== activeSection)
              .map((sec) => (
                <motion.button
                  key={sec.key}
                  type="button"
                  layout
                  layoutId={`myday-section-surface-${sec.key}`}
                  style={{ borderRadius: 999 }}
                  transition={morphTransition}
                  onClick={() => setActiveSection(sec.key)}
                  data-testid={`pill-myday-section-${sec.key}`}
                  className={cn(
                    "inline-flex items-center gap-2.5 border bg-card/90 px-4 py-2.5 shadow-xs transition-colors cursor-pointer",
                    sec.pillHoverClass
                  )}
                >
                  <motion.div
                    layout="position"
                    transition={morphTransition}
                    className="flex items-center gap-2.5"
                  >
                    <span className={cn("w-2 h-2 rounded-full shrink-0", sec.accentDot)} />
                    <span className="text-sm font-bold text-foreground whitespace-nowrap">
                      {sec.title}
                    </span>
                    <Badge variant="secondary" className="text-xs font-bold tabular-nums">
                      {num(sec.list.length)}
                    </Badge>
                  </motion.div>
                </motion.button>
              ))}
          </div>

          <motion.div
            key={activeSec.key}
            layout
            layoutId={`myday-section-surface-${activeSec.key}`}
            style={{ borderRadius: 18 }}
            transition={morphTransition}
            data-testid={`card-myday-section-${activeSec.key}`}
            className={cn(
              "overflow-hidden border bg-card shadow-sm",
              activeSec.activeCardClass
            )}
          >
            <div className="px-4 py-3 bg-muted/25 border-b border-border/60 flex items-center justify-between gap-2">
              <motion.div
                layout="position"
                transition={morphTransition}
                className="flex items-center gap-2.5"
              >
                <span className={cn("w-2 h-2 rounded-full shrink-0", activeSec.accentDot)} />
                <h3 className="text-sm font-bold text-foreground">{activeSec.title}</h3>
                <Badge variant="secondary" className="text-xs font-bold tabular-nums">
                  {num(activeSec.list.length)}
                </Badge>
              </motion.div>
            </div>

            <motion.div
              key={`content-${activeSec.key}`}
              initial={prefersReducedMotion ? false : { opacity: 0, filter: "blur(5px)" }}
              animate={{ opacity: 1, filter: "blur(0px)" }}
              transition={{ duration: 0.38, ease: [0.22, 1, 0.36, 1], delay: 0.12 }}
            >
              {activeSec.list.length === 0 ? (
                <div className="p-3">
                  <p className="py-4 text-center text-xs text-muted-foreground">
                    {activeSec.emptyText}
                  </p>
                </div>
              ) : viewMode === "grid" ? (
                <div className="p-3 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                  {activeSec.list.map((it) => renderCard(it, activeSec.showApproveJump))}
                </div>
              ) : (
                <div className="p-3 space-y-2">
                  {activeSec.list.map((it) => renderRow(it, activeSec.showApproveJump))}
                </div>
              )}
            </motion.div>
          </motion.div>
        </div>
      </LayoutGroup>
    </div>
  );
}
