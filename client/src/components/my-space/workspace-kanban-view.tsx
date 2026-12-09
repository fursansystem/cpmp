import { useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import { GripVertical, ShieldCheck, Star } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { toast } from "@/hooks/use-toast";
import {
  UNIFIED_WORK_STATUSES,
  type UnifiedWorkItem,
  type UnifiedWorkStatus,
} from "@shared/my-space";
import {
  CriticalPathBadge,
  formatMoneySar,
  ModuleBadge,
  PriorityBadge,
  STATUS_STYLE,
} from "./my-space-helpers";

export type SwimlaneOption = "none" | "project" | "priority" | "module";

export function WorkspaceKanbanView({
  items,
  swimlaneBy,
  onInspectItem,
}: {
  items: UnifiedWorkItem[];
  swimlaneBy: SwimlaneOption;
  onInspectItem: (item: UnifiedWorkItem) => void;
}) {
  const { t } = useTranslation(["myspace", "enums"]);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);

  const moveTaskMutation = useMutation({
    mutationFn: async ({ taskId, status }: { taskId: string; status: UnifiedWorkStatus }) => {
      return await apiRequest("PATCH", `/api/my-space/tasks/${taskId}`, { status });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/badge-count"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tasks"] });
    },
    onError: (err: Error) => {
      toast({ title: err.message, variant: "destructive" });
    },
  });

  const pinMutation = useMutation({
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

  const byUid = useMemo(() => new Map(items.map((i) => [i.uid, i])), [items]);

  const swimlanes = useMemo(() => {
    if (swimlaneBy === "none") {
      return [{ key: "all", label: "", rows: items }];
    }
    const map = new Map<string, { label: string; rows: UnifiedWorkItem[] }>();
    for (const item of items) {
      let key = "other";
      let label = "";
      if (swimlaneBy === "project") {
        key = item.projectId || "personal";
        label = item.projectName || t("myspace:common.personal_badge");
      } else if (swimlaneBy === "priority") {
        key = item.priority;
        label = t(`myspace:priority.${item.priority}`);
      } else if (swimlaneBy === "module") {
        key = item.isPersonal ? "personal" : item.module;
        label = item.isPersonal
          ? t("myspace:common.personal_badge")
          : t(`myspace:modules.${item.module}`);
      }
      const entry = map.get(key) ?? { label, rows: [] };
      entry.rows.push(item);
      map.set(key, entry);
    }
    return Array.from(map.entries()).map(([key, val]) => ({ key, ...val }));
  }, [items, swimlaneBy, t]);

  const handleDrop = (uid: string, targetStatus: UnifiedWorkStatus) => {
    setDragOverCol(null);
    const dragged = byUid.get(uid);
    if (!dragged || dragged.status === targetStatus) return;

    // Governance gate: native tasks move directly; workflow-governed records open the Quick-Inspect & Gate Drawer!
    if (dragged.directDraggable && dragged.entityType === "task") {
      moveTaskMutation.mutate({ taskId: dragged.entityId, status: targetStatus });
    } else {
      toast({
        title: dragged.referenceNo,
        description: t("myspace:workspace.workflow_gate_notice"),
      });
      onInspectItem(dragged);
    }
  };

  if (items.length === 0) {
    return (
      <Card className="p-10 text-center text-sm text-muted-foreground">
        {t("myspace:workspace.empty_workspace")}
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {swimlanes.map((lane) => (
        <div key={lane.key} className="space-y-2.5">
          {lane.label && (
            <div className="flex items-center gap-2 px-1">
              <h4 className="text-xs font-black text-foreground">{lane.label}</h4>
              <Badge variant="secondary" className="text-[11px] font-bold">
                {lane.rows.length}
              </Badge>
            </div>
          )}

          <div className="flex w-full gap-3 overflow-x-auto pb-3">
            {UNIFIED_WORK_STATUSES.map((colStatus) => {
              const colItems = lane.rows.filter((i) => i.status === colStatus);
              const dropKey = `${lane.key}:${colStatus}`;
              return (
                <div
                  key={colStatus}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverCol(dropKey);
                  }}
                  onDragLeave={() => setDragOverCol(null)}
                  onDrop={(e) => {
                    e.preventDefault();
                    const uid = e.dataTransfer.getData("text/plain");
                    if (uid) handleDrop(uid, colStatus);
                  }}
                  className={cn(
                    "min-w-[260px] flex-1 rounded-2xl border bg-muted/20 p-2.5 flex flex-col gap-2.5 min-h-[260px] transition-colors",
                    dragOverCol === dropKey && "border-primary bg-primary/5"
                  )}
                >
                  <div className="flex items-center justify-between px-1.5 py-1">
                    <Badge
                      variant="outline"
                      className={cn("text-xs font-bold", STATUS_STYLE[colStatus])}
                    >
                      {t(`enums:unified_work_status.${colStatus}`)}
                    </Badge>
                    <span className="text-xs font-bold tabular-nums text-muted-foreground">
                      {colItems.length}
                    </span>
                  </div>

                  <div className="space-y-2 flex-1">
                    {colItems.map((card) => (
                      <div
                        key={card.uid}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData("text/plain", card.uid);
                        }}
                        onClick={() => onInspectItem(card)}
                        className="group rounded-xl border bg-background p-3 shadow-xs hover:border-primary/50 cursor-grab active:cursor-grabbing space-y-2 transition-all"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <GripVertical className="w-3.5 h-3.5 text-muted-foreground/40 shrink-0" />
                            <span
                              dir="ltr"
                              className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-mono font-bold truncate"
                            >
                              {card.referenceNo}
                            </span>
                            {!card.directDraggable && (
                              <span
                                title={t("myspace:workspace.workflow_gate_notice")}
                                className="shrink-0 inline-flex"
                              >
                                <ShieldCheck className="w-3.5 h-3.5 text-indigo-500" />
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              pinMutation.mutate(card);
                            }}
                            className={cn(
                              "p-0.5 rounded",
                              card.overlay.pinnedToday
                                ? "text-amber-500"
                                : "text-muted-foreground/30 hover:text-amber-500"
                            )}
                          >
                            <Star
                              className={cn(
                                "w-3.5 h-3.5",
                                card.overlay.pinnedToday && "fill-current"
                              )}
                            />
                          </button>
                        </div>

                        <p className="text-xs font-bold text-foreground line-clamp-2 leading-snug">
                          {card.title}
                        </p>

                        {card.projectName && (
                          <p className="text-[11px] text-muted-foreground truncate">
                            {card.projectName}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1">
                          <div className="flex flex-wrap items-center gap-1">
                            <ModuleBadge module={card.module} isPersonal={card.isPersonal} />
                            <PriorityBadge priority={card.priority} />
                            <CriticalPathBadge impact={card.criticalPathImpact} />
                          </div>

                          {card.commercial && (
                            <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                              {formatMoneySar(card.commercial.amount, t("myspace:common.sar"))}
                            </span>
                          )}
                        </div>

                        {card.overdueDays > 0 && (
                          <div className="text-[11px] font-bold text-red-600 dark:text-red-400">
                            {t("myspace:common.overdue_days", { days: card.overdueDays })}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
