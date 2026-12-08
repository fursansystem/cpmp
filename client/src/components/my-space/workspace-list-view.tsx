import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { ArrowUpRight, Eye, Star } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { UnifiedWorkItem } from "@shared/my-space";
import {
  CriticalPathBadge,
  formatMoneySar,
  ModuleBadge,
  PriorityBadge,
  StatusBadge,
} from "./my-space-helpers";

export type GroupByOption = "none" | "project" | "priority" | "module" | "status";

export function WorkspaceListView({
  items,
  groupBy,
  canSeeCommercial,
  onInspectItem,
}: {
  items: UnifiedWorkItem[];
  groupBy: GroupByOption;
  canSeeCommercial: boolean;
  onInspectItem: (item: UnifiedWorkItem) => void;
}) {
  const { t } = useTranslation(["myspace", "enums"]);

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

  const groups = useMemo(() => {
    if (groupBy === "none") {
      return [{ key: "all", label: "", rows: items }];
    }
    const map = new Map<string, { label: string; rows: UnifiedWorkItem[] }>();
    for (const item of items) {
      let key = "other";
      let label = "";
      if (groupBy === "project") {
        key = item.projectId || "personal";
        label = item.projectName || t("myspace:common.personal_badge");
      } else if (groupBy === "priority") {
        key = item.priority;
        label = t(`myspace:priority.${item.priority}`);
      } else if (groupBy === "module") {
        key = item.isPersonal ? "personal" : item.module;
        label = item.isPersonal
          ? t("myspace:common.personal_badge")
          : t(`myspace:modules.${item.module}`);
      } else if (groupBy === "status") {
        key = item.status;
        label = t(`enums:unified_work_status.${item.status}`);
      }
      const bucket = map.get(key) ?? { label, rows: [] };
      bucket.rows.push(item);
      map.set(key, bucket);
    }
    return Array.from(map.entries()).map(([key, val]) => ({ key, ...val }));
  }, [items, groupBy, t]);

  if (items.length === 0) {
    return (
      <Card className="p-10 text-center text-sm text-muted-foreground">
        {t("myspace:workspace.empty_workspace")}
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {groups.map((grp) => (
        <Card key={grp.key} className="overflow-hidden">
          {grp.label && (
            <div className="flex items-center justify-between bg-muted/35 px-4 py-2.5 border-b">
              <span className="text-xs font-bold text-foreground">{grp.label}</span>
              <Badge variant="secondary" className="text-xs font-bold tabular-nums">
                {grp.rows.length}
              </Badge>
            </div>
          )}
          <div className="w-full overflow-x-auto">
            <Table className="w-full">
              <TableHeader>
                <TableRow className="bg-muted/15">
                  <TableHead className="w-10" />
                  <TableHead>{t("myspace:workspace.col_item")}</TableHead>
                  <TableHead>{t("myspace:workspace.col_project")}</TableHead>
                  <TableHead>{t("myspace:workspace.col_module")}</TableHead>
                  <TableHead>{t("myspace:workspace.col_status")}</TableHead>
                  <TableHead>{t("myspace:workspace.col_priority")}</TableHead>
                  <TableHead>{t("myspace:workspace.col_sla")}</TableHead>
                  {canSeeCommercial && (
                    <TableHead>{t("myspace:workspace.col_commercial")}</TableHead>
                  )}
                  <TableHead className="text-end">{t("myspace:workspace.col_actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {grp.rows.map((item) => (
                  <TableRow
                    key={item.uid}
                    onClick={() => onInspectItem(item)}
                    className="cursor-pointer hover:bg-accent/30"
                  >
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => pinMutation.mutate(item)}
                        className={cn(
                          "rounded p-1 transition-colors",
                          item.overlay.pinnedToday
                            ? "text-amber-500"
                            : "text-muted-foreground/40 hover:text-amber-500"
                        )}
                      >
                        <Star
                          className={cn("w-4 h-4", item.overlay.pinnedToday && "fill-current")}
                        />
                      </button>
                    </TableCell>
                    <TableCell className="min-w-[260px]">
                      <div className="flex items-center gap-2">
                        <span
                          dir="ltr"
                          className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-mono font-bold shrink-0"
                        >
                          {item.referenceNo}
                        </span>
                        <span className="font-semibold text-sm truncate">{item.title}</span>
                      </div>
                      {item.subtitle && (
                        <div className="text-xs text-muted-foreground truncate mt-0.5">
                          {item.subtitle}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-xs font-medium">
                      {item.projectName || t("myspace:common.personal_badge")}
                    </TableCell>
                    <TableCell>
                      <ModuleBadge module={item.module} isPersonal={item.isPersonal} />
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={item.status} />
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        <PriorityBadge priority={item.priority} />
                        <CriticalPathBadge impact={item.criticalPathImpact} />
                      </div>
                    </TableCell>
                    <TableCell className="text-xs tabular-nums">
                      {item.overdueDays > 0 ? (
                        <span className="font-bold text-red-600 dark:text-red-400">
                          {t("myspace:common.overdue_days", { days: item.overdueDays })}
                        </span>
                      ) : item.slaDueToday ? (
                        <span className="font-bold text-amber-600">
                          {t("myspace:common.due_today")}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">
                          {item.dueDate || t("myspace:common.age_days", { days: item.ageDays })}
                        </span>
                      )}
                    </TableCell>
                    {canSeeCommercial && (
                      <TableCell className="text-xs font-bold tabular-nums">
                        {item.commercial
                          ? formatMoneySar(item.commercial.amount, t("myspace:common.sar"))
                          : "—"}
                      </TableCell>
                    )}
                    <TableCell
                      className="text-end"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1">
                        {item.deepLink && item.deepLink !== "/my-space" && (
                          <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" asChild>
                            <Link href={item.deepLink}>
                              {t("myspace:workspace.resume_work")}
                              <ArrowUpRight className="w-3.5 h-3.5 ms-1" />
                            </Link>
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 w-8 p-0"
                          onClick={() => onInspectItem(item)}
                        >
                          <Eye className="w-4 h-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Card>
      ))}
    </div>
  );
}
