import { useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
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
      case "completed":
        return item.status === "completed";
    }
  };

  const lensItems = useMemo(
    () => items.filter((it) => matchLens(it, lens)),
    [items, lens, viewerId]
  );

  const lenses: { key: WorkspaceLens; label: string }[] = [
    { key: "waiting_for_me", label: t("workspace.lens_waiting_for_me") },
    { key: "my_tasks", label: t("workspace.lens_my_tasks") },
    { key: "in_progress", label: t("workspace.lens_in_progress") },
    { key: "waiting_on_others", label: t("workspace.lens_waiting_on_others") },
    { key: "delegated", label: t("workspace.lens_delegated") },
    { key: "completed", label: t("workspace.lens_completed") },
  ];

  return (
    <div className="space-y-4">
      {/* Sub-navigation Lenses + Polymorphic View Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {lenses.map((l) => {
            const count = items.filter((it) => matchLens(it, l.key)).length;
            const active = lens === l.key;
            return (
              <button
                key={l.key}
                type="button"
                onClick={() => setLens(l.key)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold border transition-all",
                  active
                    ? "bg-primary text-primary-foreground border-primary shadow-xs"
                    : "bg-background text-muted-foreground hover:text-foreground border-border"
                )}
              >
                <span>{l.label}</span>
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

      {/* Active Polymorphic View */}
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
    </div>
  );
}
