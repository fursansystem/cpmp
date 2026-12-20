import { useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { LayoutGroup, motion, useReducedMotion } from "framer-motion";
import { Columns3, FolderKanban, List } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type {
  UnifiedWorkItem,
  WorkBucketDto,
  WorkspaceLens,
} from "@shared/my-space";
import { WorkspaceListView, type GroupByOption } from "./workspace-list-view";
import { WorkspaceKanbanView, type SwimlaneOption } from "./workspace-kanban-view";
import { WorkspaceBucketsView } from "./workspace-buckets-view";

type ViewMode = "list" | "kanban" | "buckets";

export function WorkspaceTab({
  items,
  buckets,
  viewerId,
  canSeeCommercial,
  onInspectItem,
}: {
  items: UnifiedWorkItem[];
  buckets: WorkBucketDto[];
  viewerId: string;
  canSeeCommercial: boolean;
  onInspectItem: (item: UnifiedWorkItem) => void;
}) {
  const { t } = useTranslation("myspace");
  const [lens, setLens] = useState<WorkspaceLens>("waiting_for_me");
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [groupBy, setGroupBy] = useState<GroupByOption>("none");
  const [swimlaneBy, setSwimlaneBy] = useState<SwimlaneOption>("none");
  const prefersReducedMotion = useReducedMotion();
  const morphTransition = prefersReducedMotion
    ? { duration: 0.01 }
    : { type: "spring" as const, stiffness: 170, damping: 21, mass: 1 };

  const matchLens = (item: UnifiedWorkItem, target: WorkspaceLens): boolean => {
    switch (target) {
      case "my_tasks":
        return item.entityType === "task" && item.status !== "completed";
      case "waiting_for_me":
        return (
          item.status !== "completed" &&
          (item.ballInCourt === "mine_direct" ||
            item.ballInCourt === "mine_delegated" ||
            item.ballInCourt === "mine_pool")
        );
      case "in_progress":
        return item.status === "in_progress" || item.status === "waiting_review";
      case "waiting_on_others":
        return (
          item.status !== "completed" &&
          (item.ballInCourt === "waiting_on_counterparty" ||
            item.ballInCourt === "waiting_on_delegate")
        );
      case "delegated":
        return Boolean(
          item.activeDelegation &&
            (item.activeDelegation.accountableUserId === viewerId ||
              item.activeDelegation.delegateUserId === viewerId)
        );
    }
  };

  const lensItems = useMemo(
    () => items.filter((it) => matchLens(it, lens)),
    [items, lens, viewerId]
  );

  const lensCounts = useMemo<Record<WorkspaceLens, number>>(() => {
    const keys: WorkspaceLens[] = [
      "waiting_for_me",
      "my_tasks",
      "in_progress",
      "waiting_on_others",
      "delegated",
    ];
    const counts = {} as Record<WorkspaceLens, number>;
    for (const k of keys) {
      counts[k] = items.filter((it) => matchLens(it, k)).length;
    }
    return counts;
  }, [items, viewerId]);

  const lenses: {
    key: WorkspaceLens;
    label: string;
    accentDot: string;
    activeCardClass: string;
    pillHoverClass: string;
  }[] = [
    {
      key: "waiting_for_me",
      label: t("workspace.lens_waiting_for_me"),
      accentDot: "bg-amber-500",
      activeCardClass: "border-amber-500/25",
      pillHoverClass: "hover:border-amber-500/40 hover:bg-amber-500/5",
    },
    {
      key: "my_tasks",
      label: t("workspace.lens_my_tasks"),
      accentDot: "bg-blue-500",
      activeCardClass: "border-blue-500/25",
      pillHoverClass: "hover:border-blue-500/40 hover:bg-blue-500/5",
    },
    {
      key: "in_progress",
      label: t("workspace.lens_in_progress"),
      accentDot: "bg-sky-500",
      activeCardClass: "border-sky-500/25",
      pillHoverClass: "hover:border-sky-500/40 hover:bg-sky-500/5",
    },
    {
      key: "waiting_on_others",
      label: t("workspace.lens_waiting_on_others"),
      accentDot: "bg-violet-500",
      activeCardClass: "border-violet-500/25",
      pillHoverClass: "hover:border-violet-500/40 hover:bg-violet-500/5",
    },
    {
      key: "delegated",
      label: t("workspace.lens_delegated"),
      accentDot: "bg-indigo-500",
      activeCardClass: "border-indigo-500/25",
      pillHoverClass: "hover:border-indigo-500/40 hover:bg-indigo-500/5",
    },
  ];
  const activeLens = lenses.find((l) => l.key === lens) ?? lenses[0];

  return (
    <LayoutGroup id="workspace-lenses">
      <div className="space-y-4">
        {/* Sub-navigation Lenses + Polymorphic View Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {lenses
              .filter((l) => l.key !== lens)
              .map((l) => (
                <motion.button
                  key={l.key}
                  type="button"
                  layout
                  layoutId={`workspace-lens-surface-${l.key}`}
                  style={{ borderRadius: 999 }}
                  transition={morphTransition}
                  onClick={() => setLens(l.key)}
                  data-testid={`pill-workspace-lens-${l.key}`}
                  className={cn(
                    "inline-flex items-center gap-2 border bg-card/90 px-3.5 py-2 shadow-xs transition-colors cursor-pointer",
                    l.pillHoverClass
                  )}
                >
                  <motion.div
                    layout="position"
                    transition={morphTransition}
                    className="flex items-center gap-2"
                  >
                    <span className={cn("w-2 h-2 rounded-full shrink-0", l.accentDot)} />
                    <span className="text-xs sm:text-sm font-bold text-foreground whitespace-nowrap">
                      {l.label}
                    </span>
                    <Badge variant="secondary" className="text-xs font-bold tabular-nums">
                      {lensCounts[l.key]}
                    </Badge>
                  </motion.div>
                </motion.button>
              ))}
          </div>

        <div className="flex flex-wrap items-center gap-2">
          {viewMode === "list" && (
            <Select value={groupBy} onValueChange={(v) => setGroupBy(v as GroupByOption)}>
              <SelectTrigger className="h-9 w-[155px] text-xs">
                <SelectValue placeholder={t("workspace.group_by")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{t("workspace.group_none")}</SelectItem>
                <SelectItem value="project">{t("workspace.group_project")}</SelectItem>
                <SelectItem value="priority">{t("workspace.group_priority")}</SelectItem>
                <SelectItem value="module">{t("workspace.group_module")}</SelectItem>
                <SelectItem value="status">{t("workspace.group_status")}</SelectItem>
              </SelectContent>
            </Select>
          )}

          {viewMode === "kanban" && (
            <Select value={swimlaneBy} onValueChange={(v) => setSwimlaneBy(v as SwimlaneOption)}>
              <SelectTrigger className="h-9 w-[160px] text-xs">
                <SelectValue placeholder={t("workspace.swimlane_by")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{t("workspace.group_none")}</SelectItem>
                <SelectItem value="project">{t("workspace.group_project")}</SelectItem>
                <SelectItem value="priority">{t("workspace.group_priority")}</SelectItem>
                <SelectItem value="module">{t("workspace.group_module")}</SelectItem>
              </SelectContent>
            </Select>
          )}

          <div className="inline-flex rounded-xl border bg-muted/40 p-1 gap-1">
            <Button
              size="sm"
              variant={viewMode === "list" ? "default" : "ghost"}
              className="h-7 px-2.5 text-xs"
              onClick={() => setViewMode("list")}
              data-testid="button-view-list"
            >
              <List className="w-3.5 h-3.5 me-1" />
              {t("workspace.view_list")}
            </Button>
            <Button
              size="sm"
              variant={viewMode === "kanban" ? "default" : "ghost"}
              className="h-7 px-2.5 text-xs"
              onClick={() => setViewMode("kanban")}
              data-testid="button-view-kanban"
            >
              <Columns3 className="w-3.5 h-3.5 me-1" />
              {t("workspace.view_kanban")}
            </Button>
            <Button
              size="sm"
              variant={viewMode === "buckets" ? "default" : "ghost"}
              className="h-7 px-2.5 text-xs"
              onClick={() => setViewMode("buckets")}
              data-testid="button-view-buckets"
            >
              <FolderKanban className="w-3.5 h-3.5 me-1" />
              {t("workspace.view_buckets")}
            </Button>
          </div>
        </div>
      </div>

        {/* Active Polymorphic View inside Morphing Lens Card */}
        <motion.div
          key={activeLens.key}
          layout
          layoutId={`workspace-lens-surface-${activeLens.key}`}
          style={{ borderRadius: 18 }}
          transition={morphTransition}
          data-testid={`card-workspace-lens-${activeLens.key}`}
          className={cn(
            "overflow-hidden border bg-card shadow-sm",
            activeLens.activeCardClass
          )}
        >
          <div className="px-4 py-3 bg-muted/25 border-b border-border/60 flex items-center justify-between gap-2">
            <motion.div
              layout="position"
              transition={morphTransition}
              className="flex items-center gap-2.5"
            >
              <span className={cn("w-2 h-2 rounded-full shrink-0", activeLens.accentDot)} />
              <h3 className="text-sm font-bold text-foreground">{activeLens.label}</h3>
              <Badge variant="secondary" className="text-xs font-bold tabular-nums">
                {lensCounts[activeLens.key]}
              </Badge>
            </motion.div>
          </div>

          <motion.div
            key={`content-${activeLens.key}-${viewMode}`}
            initial={prefersReducedMotion ? false : { opacity: 0, filter: "blur(5px)" }}
            animate={{ opacity: 1, filter: "blur(0px)" }}
            transition={{ duration: 0.38, ease: [0.22, 1, 0.36, 1], delay: 0.12 }}
            className="p-3"
          >
            {viewMode === "list" && (
              <WorkspaceListView
                items={lensItems}
                groupBy={groupBy}
                canSeeCommercial={canSeeCommercial}
                onInspectItem={onInspectItem}
              />
            )}
            {viewMode === "kanban" && (
              <WorkspaceKanbanView
                items={lensItems}
                swimlaneBy={swimlaneBy}
                onInspectItem={onInspectItem}
              />
            )}
            {viewMode === "buckets" && (
              <WorkspaceBucketsView
                items={lensItems}
                buckets={buckets}
                onInspectItem={onInspectItem}
              />
            )}
          </motion.div>
        </motion.div>
      </div>
    </LayoutGroup>
  );
}
