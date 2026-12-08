import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  Fingerprint,
  History,
  RotateCcw,
  ShieldCheck,
  Star,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsMobile } from "@/hooks/use-mobile";
import { useAuth } from "@/lib/auth";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import type {
  UnifiedWorkItem,
  UnifiedWorkStatus,
  WorkBucketDto,
} from "@shared/my-space";
import { UNIFIED_WORK_STATUSES } from "@shared/my-space";
import {
  CriticalPathBadge,
  formatMoneySar,
  ModuleBadge,
  PriorityBadge,
  StatusBadge,
} from "./my-space-helpers";

interface TimelineEventDto {
  id: string;
  timestampUtc: string;
  userName: string;
  actingOnBehalfOfUserId?: string | null;
  actionType: string;
  eventCategory: string;
  eventCode: string;
  description: string;
  workflowStage?: string | null;
  approvalStatus?: string | null;
  riskLevel: string;
}

export function WorkItemDrawer({
  item,
  open,
  onOpenChange,
  buckets,
  onGoToApproval,
}: {
  item: UnifiedWorkItem | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  buckets: WorkBucketDto[];
  onGoToApproval?: (item: UnifiedWorkItem) => void;
}) {
  const { t, i18n } = useTranslation(["myspace", "enums"]);
  const isAr = i18n.language === "ar";
  const isMobile = useIsMobile();
  const { user } = useAuth();
  const isSuperAdmin = user?.role === "super_admin";

  const [personalNote, setPersonalNote] = useState("");
  const [activeTab, setActiveTab] = useState("overview");

  useEffect(() => {
    setPersonalNote(item?.overlay.personalNote || "");
    setActiveTab("overview");
  }, [item?.uid]);

  const timelineQuery = useQuery<{ events: TimelineEventDto[] }>({
    queryKey: ["/api/my-space/entity-timeline", item?.entityType, item?.entityId],
    enabled: Boolean(open && item && activeTab === "timeline"),
    queryFn: async () => {
      const res = await fetch(
        `/api/my-space/entity-timeline?entityType=${encodeURIComponent(
          item!.entityType
        )}&entityId=${encodeURIComponent(item!.entityId)}`
      );
      if (!res.ok) throw new Error("Failed to load timeline");
      return res.json();
    },
  });

  const overlayMutation = useMutation({
    mutationFn: async (patch: Record<string, unknown>) => {
      if (!item) return;
      return await apiRequest("PATCH", "/api/my-space/overlays", {
        entityType: item.entityType,
        entityId: item.entityId,
        ...patch,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
    },
    onError: (err: Error) => {
      toast({ title: err.message, variant: "destructive" });
    },
  });

  const taskStatusMutation = useMutation({
    mutationFn: async (nextStatus: UnifiedWorkStatus) => {
      if (!item || item.entityType !== "task") return;
      return await apiRequest("PATCH", `/api/my-space/tasks/${item.entityId}`, {
        status: nextStatus,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/badge-count"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tasks"] });
    },
  });

  const deleteTaskMutation = useMutation({
    mutationFn: async () => {
      if (!item || item.entityType !== "task") return;
      await apiRequest("DELETE", `/api/my-space/tasks/${item.entityId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/badge-count"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tasks"] });
      onOpenChange(false);
    },
  });

  if (!item) return null;

  const body = (
    <div className="space-y-5 px-1 pb-6">
      <div className="flex flex-wrap items-center gap-2">
        <ModuleBadge module={item.module} isPersonal={item.isPersonal} />
        <StatusBadge status={item.status} />
        <PriorityBadge priority={item.priority} />
        <CriticalPathBadge impact={item.criticalPathImpact} />
        {item.commercial && (
          <Badge variant="outline" className="font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
            {formatMoneySar(item.commercial.amount, t("myspace:common.sar"))}
          </Badge>
        )}
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="overview">{t("myspace:drawer.tab_overview")}</TabsTrigger>
          <TabsTrigger value="timeline" className="gap-1.5">
            <History className="w-3.5 h-3.5" />
            {t("myspace:drawer.tab_timeline")}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-4 pt-3">
          {item.description && (
            <div className="rounded-xl border bg-muted/20 p-3 text-sm text-foreground/90 whitespace-pre-wrap">
              {item.description}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5 text-xs">
            {item.projectName && (
              <div className="rounded-lg border bg-background p-2.5">
                <span className="text-muted-foreground block">{t("myspace:workspace.col_project")}</span>
                <span className="font-bold text-foreground">{item.projectName}</span>
              </div>
            )}
            {item.dueDate && (
              <div className="rounded-lg border bg-background p-2.5">
                <span className="text-muted-foreground block">{t("myspace:workspace.col_sla")}</span>
                <span className={cn("font-bold tabular-nums", item.overdueDays > 0 && "text-red-600")}>
                  {item.dueDate}
                </span>
              </div>
            )}
          </div>

          {/* Action Bar: Pin to My Day, Approval Jump, or Native Task Status */}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={item.overlay.pinnedToday ? "default" : "outline"}
              onClick={() =>
                overlayMutation.mutate({ pinnedToday: !item.overlay.pinnedToday })
              }
            >
              <Star
                className={cn(
                  "w-4 h-4 me-1.5",
                  item.overlay.pinnedToday && "fill-current"
                )}
              />
              {item.overlay.pinnedToday
                ? t("myspace:workspace.unpin_from_day")
                : t("myspace:workspace.pin_to_day")}
            </Button>

            {item.requiresApprovalDecision && onGoToApproval && (
              <Button
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  onGoToApproval(item);
                }}
              >
                <ShieldCheck className="w-4 h-4 me-1.5" />
                {t("myspace:my_day.go_to_decision")}
              </Button>
            )}

            {item.deepLink && item.deepLink !== "/my-space" && (
              <Button size="sm" variant="outline" asChild>
                <Link href={item.deepLink}>
                  <ExternalLink className="w-4 h-4 me-1.5" />
                  {t("myspace:drawer.open_source_page")}
                </Link>
              </Button>
            )}
          </div>

          {/* Native Task Controls */}
          {item.entityType === "task" && (
            <div className="rounded-xl border bg-muted/20 p-3 space-y-3">
              <div className="space-y-1.5">
                <Label className="text-xs">{t("myspace:task_dialog.status_label")}</Label>
                <Select
                  value={item.status}
                  onValueChange={(v) => taskStatusMutation.mutate(v as UnifiedWorkStatus)}
                >
                  <SelectTrigger className="h-9">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {UNIFIED_WORK_STATUSES.map((st) => (
                      <SelectItem key={st} value={st}>
                        {t(`enums:unified_work_status.${st}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex items-center justify-between gap-2">
                <Button
                  size="sm"
                  variant={item.status === "completed" ? "outline" : "default"}
                  onClick={() =>
                    taskStatusMutation.mutate(
                      item.status === "completed" ? "in_progress" : "completed"
                    )
                  }
                >
                  {item.status === "completed" ? (
                    <>
                      <RotateCcw className="w-3.5 h-3.5 me-1.5" />
                      {t("myspace:drawer.reopen_task")}
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 me-1.5" />
                      {t("myspace:drawer.mark_completed")}
                    </>
                  )}
                </Button>

                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive hover:text-destructive"
                  onClick={() => deleteTaskMutation.mutate()}
                >
                  <Trash2 className="w-3.5 h-3.5 me-1" />
                  {t("myspace:drawer.delete_task")}
                </Button>
              </div>
            </div>
          )}

          {/* Bucket Assignment */}
          <div className="space-y-1.5">
            <Label className="text-xs">{t("myspace:drawer.bucket_select_label")}</Label>
            <Select
              value={item.overlay.bucketId || "none"}
              onValueChange={(v) =>
                overlayMutation.mutate({
                  bucketId: v === "none" ? null : v,
                  bucketPinned: v !== "none",
                })
              }
            >
              <SelectTrigger className="h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{t("myspace:drawer.no_bucket")}</SelectItem>
                {buckets.map((b) => (
                  <SelectItem key={b.id} value={b.id}>
                    {isAr ? b.nameAr : b.nameEn}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Private Personal Note */}
          <div className="space-y-2">
            <Label className="text-xs">{t("myspace:drawer.personal_note_label")}</Label>
            <Textarea
              rows={3}
              value={personalNote}
              onChange={(e) => setPersonalNote(e.target.value)}
              placeholder={t("myspace:drawer.personal_note_placeholder")}
            />
            <Button
              size="sm"
              variant="secondary"
              disabled={overlayMutation.isPending}
              onClick={() => overlayMutation.mutate({ personalNote: personalNote.trim() || null })}
            >
              {t("myspace:drawer.save_note")}
            </Button>
          </div>

          {/* Latest SHA-256 Signature Attestation */}
          {item.latestAttestation && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-1.5 text-xs">
              <div className="flex items-center gap-1.5 font-bold text-emerald-700 dark:text-emerald-400">
                <Fingerprint className="w-4 h-4" />
                {t("myspace:drawer.attestation_box_title")}
              </div>
              <div className="text-foreground font-semibold">
                {item.latestAttestation.signatoryName} ·{" "}
                {t(`enums:attestation_mode.${item.latestAttestation.attestationMode}`)}
              </div>
              <div className="font-mono text-[11px] text-muted-foreground break-all" dir="ltr">
                SHA-256: {item.latestAttestation.payloadSha256}
              </div>
            </div>
          )}
        </TabsContent>

        <TabsContent value="timeline" className="space-y-3 pt-3">
          {isSuperAdmin && (
            <div className="flex justify-end">
              <Button size="sm" variant="outline" asChild>
                <Link href={`/audit-log`}>
                  <ExternalLink className="w-3.5 h-3.5 me-1.5" />
                  {t("myspace:drawer.open_full_audit")}
                </Link>
              </Button>
            </div>
          )}

          {timelineQuery.isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : (timelineQuery.data?.events ?? []).length === 0 ? (
            <div className="rounded-xl border bg-muted/20 p-6 text-center text-xs text-muted-foreground">
              {t("myspace:drawer.timeline_empty")}
            </div>
          ) : (
            <div className="space-y-2.5">
              {timelineQuery.data!.events.map((ev) => (
                <div key={ev.id} className="rounded-xl border bg-background p-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-foreground">{ev.userName}</span>
                    <span className="text-[11px] text-muted-foreground tabular-nums flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {new Date(ev.timestampUtc).toLocaleString(isAr ? "ar-SA-u-ca-gregory-nu-latn" : "en-GB")}
                    </span>
                  </div>
                  <p className="text-foreground/90">{ev.description}</p>
                  <div className="flex items-center gap-1.5 pt-0.5">
                    <Badge variant="outline" className="text-[10px]">
                      {ev.eventCode}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );

  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent className="max-h-[88vh] px-4">
          <DrawerHeader className="text-start px-1">
            <DrawerTitle className="text-base font-bold">{item.title}</DrawerTitle>
            <DrawerDescription dir="ltr" className="text-xs font-mono">
              {item.referenceNo}
            </DrawerDescription>
          </DrawerHeader>
          <div className="overflow-y-auto">{body}</div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
        <SheetHeader className="pb-4 text-start">
          <SheetTitle className="text-lg font-bold leading-snug">{item.title}</SheetTitle>
          <SheetDescription className="text-xs font-mono" dir="ltr">
            {item.referenceNo} {item.subtitle ? `· ${item.subtitle}` : ""}
          </SheetDescription>
        </SheetHeader>
        {body}
      </SheetContent>
    </Sheet>
  );
}
