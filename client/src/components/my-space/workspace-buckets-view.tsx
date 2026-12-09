import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import { GripVertical, Plus, Star, Trash2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { toast } from "@/hooks/use-toast";
import type { UnifiedWorkItem, WorkBucketDto } from "@shared/my-space";
import {
  BUCKET_COLOR_DOT,
  ModuleBadge,
  PriorityBadge,
  StatusBadge,
} from "./my-space-helpers";

const COLORS = ["blue", "rose", "amber", "emerald", "indigo", "violet", "cyan", "orange", "slate"];

export function WorkspaceBucketsView({
  items,
  buckets,
  onInspectItem,
}: {
  items: UnifiedWorkItem[];
  buckets: WorkBucketDto[];
  onInspectItem: (item: UnifiedWorkItem) => void;
}) {
  const { t, i18n } = useTranslation("myspace");
  const isAr = i18n.language === "ar";
  const [dragOverBucket, setDragOverBucket] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [nameAr, setNameAr] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [color, setColor] = useState("blue");

  const moveBucketMutation = useMutation({
    mutationFn: async ({
      item,
      bucketId,
    }: {
      item: UnifiedWorkItem;
      bucketId: string | null;
    }) => {
      return await apiRequest("PATCH", "/api/my-space/overlays", {
        entityType: item.entityType,
        entityId: item.entityId,
        bucketId,
        bucketPinned: Boolean(bucketId),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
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

  const createBucketMutation = useMutation({
    mutationFn: async () => {
      return await apiRequest("POST", "/api/my-space/buckets", {
        nameAr: nameAr.trim() || nameEn.trim(),
        nameEn: nameEn.trim() || nameAr.trim(),
        color,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
      setNameAr("");
      setNameEn("");
      setCreateOpen(false);
    },
    onError: (err: Error) => {
      toast({ title: err.message, variant: "destructive" });
    },
  });

  const deleteBucketMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/my-space/buckets/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
    },
  });

  const itemByUid = new Map(items.map((i) => [i.uid, i]));

  // Auto-suggest default bucket matching when user hasn't explicitly pinned a bucket yet
  const resolveEffectiveBucketId = (item: UnifiedWorkItem): string | null => {
    if (item.overlay.bucketId) return item.overlay.bucketId;
    const bySys = new Map(buckets.filter((b) => b.systemKey).map((b) => [b.systemKey!, b.id]));
    if (item.isPersonal) return bySys.get("personal") ?? null;
    if (item.priority === "urgent" || item.overdueDays > 0) return bySys.get("urgent") ?? null;
    if (item.module === "subcontractors") return bySys.get("contracts") ?? null;
    if (item.module === "payments" || item.module === "progress_matrix")
      return bySys.get("commercial") ?? null;
    if (item.module === "procurement" || item.module === "warehouse")
      return bySys.get("procurement") ?? null;
    if (item.module === "requests") return bySys.get("technical") ?? null;
    if (item.module === "snag_list" || item.module === "handover") return bySys.get("site") ?? null;
    return null;
  };

  const columns: { id: string | null; label: string; color: string; isCustom: boolean }[] = [
    ...buckets.map((b) => ({
      id: b.id,
      label: isAr ? b.nameAr : b.nameEn,
      color: b.color,
      isCustom: !b.systemKey,
    })),
    {
      id: null,
      label: t("workspace.unbucketed"),
      color: "slate",
      isCustom: false,
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button size="sm" variant="outline" onClick={() => setCreateOpen(true)}>
          <Plus className="w-4 h-4 me-1.5" />
          {t("workspace.new_bucket")}
        </Button>
      </div>

      <div className="flex w-full gap-3 overflow-x-auto pb-4">
        {columns.map((col) => {
          const key = col.id ?? "__unbucketed__";
          const colItems = items.filter((it) => resolveEffectiveBucketId(it) === col.id);
          return (
            <div
              key={key}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverBucket(key);
              }}
              onDragLeave={() => setDragOverBucket(null)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverBucket(null);
                const uid = e.dataTransfer.getData("text/plain");
                const dragged = itemByUid.get(uid);
                if (dragged) {
                  moveBucketMutation.mutate({ item: dragged, bucketId: col.id });
                }
              }}
              className={cn(
                "min-w-[270px] flex-1 rounded-2xl border bg-muted/20 p-2.5 flex flex-col gap-2.5 min-h-[280px] transition-colors",
                dragOverBucket === key && "border-primary bg-primary/5"
              )}
            >
              <div className="flex items-center justify-between px-2 py-1">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={cn(
                      "w-2.5 h-2.5 rounded-full shrink-0",
                      BUCKET_COLOR_DOT[col.color] || "bg-blue-500"
                    )}
                  />
                  <span className="text-xs font-black text-foreground truncate">{col.label}</span>
                  <Badge variant="secondary" className="text-[11px] font-bold tabular-nums">
                    {colItems.length}
                  </Badge>
                </div>
                {col.isCustom && col.id && (
                  <button
                    type="button"
                    onClick={() => deleteBucketMutation.mutate(col.id!)}
                    className="text-muted-foreground hover:text-destructive p-1"
                    title={t("workspace.delete_bucket")}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="space-y-2 flex-1">
                {colItems.map((card) => (
                  <div
                    key={card.uid}
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData("text/plain", card.uid)}
                    onClick={() => onInspectItem(card)}
                    className="rounded-xl border bg-background p-3 shadow-xs hover:border-primary/50 cursor-grab active:cursor-grabbing space-y-2 transition-all"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1 min-w-0">
                        <GripVertical className="w-3.5 h-3.5 text-muted-foreground/40 shrink-0" />
                        <span
                          dir="ltr"
                          className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-mono font-bold truncate"
                        >
                          {card.referenceNo}
                        </span>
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
                          className={cn("w-3.5 h-3.5", card.overlay.pinnedToday && "fill-current")}
                        />
                      </button>
                    </div>

                    <p className="text-xs font-bold text-foreground line-clamp-2">{card.title}</p>

                    <div className="flex flex-wrap items-center gap-1">
                      <ModuleBadge module={card.module} isPersonal={card.isPersonal} />
                      <StatusBadge status={card.status} />
                      <PriorityBadge priority={card.priority} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("workspace.new_bucket")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1">
              <Label>{t("workspace.bucket_name_ar")}</Label>
              <Input value={nameAr} onChange={(e) => setNameAr(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>{t("workspace.bucket_name_en")}</Label>
              <Input value={nameEn} onChange={(e) => setNameEn(e.target.value)} dir="ltr" />
            </div>
            <div className="space-y-1">
              <Label>{t("workspace.bucket_color")}</Label>
              <Select value={color} onValueChange={setColor}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {COLORS.map((c) => (
                    <SelectItem key={c} value={c}>
                      <span className="inline-flex items-center gap-2">
                        <span className={cn("w-2.5 h-2.5 rounded-full", BUCKET_COLOR_DOT[c])} />
                        {c}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              disabled={(!nameAr.trim() && !nameEn.trim()) || createBucketMutation.isPending}
              onClick={() => createBucketMutation.mutate()}
            >
              {t("workspace.create_bucket")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
