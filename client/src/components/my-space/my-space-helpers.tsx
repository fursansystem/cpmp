import { useState, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import {
  AlertTriangle,
  Flame,
  Lock,
  PenLine,
  ShieldCheck,
  Sparkles,
  Upload,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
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
import { useAuth } from "@/lib/auth";
import { toast } from "@/hooks/use-toast";
import type {
  AssignableOrgColleague,
  CriticalPathImpact,
  MySpaceModuleSource,
  TaskPriority,
  UnifiedWorkStatus,
  WorkBucketDto,
} from "@shared/my-space";
import {
  CRITICAL_PATH_IMPACTS,
  TASK_PRIORITIES,
  UNIFIED_WORK_STATUSES,
} from "@shared/my-space";

export const PRIORITY_STYLE: Record<TaskPriority, string> = {
  urgent: "bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/25",
  high: "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/25",
  medium: "bg-sky-500/10 text-sky-700 dark:text-sky-400 border-sky-500/25",
  low: "bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-500/25",
};

export const STATUS_STYLE: Record<UnifiedWorkStatus, string> = {
  backlog: "bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-400/25",
  not_started: "bg-zinc-500/10 text-zinc-700 dark:text-zinc-300 border-zinc-400/25",
  in_progress: "bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-500/25",
  waiting_review: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 border-indigo-500/25",
  waiting_approval: "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/25",
  blocked: "bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/25",
  completed: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25",
};

export const BUCKET_COLOR_DOT: Record<string, string> = {
  rose: "bg-rose-500",
  amber: "bg-amber-500",
  sky: "bg-sky-500",
  emerald: "bg-emerald-500",
  indigo: "bg-indigo-500",
  violet: "bg-violet-500",
  cyan: "bg-cyan-500",
  orange: "bg-orange-500",
  slate: "bg-slate-500",
  blue: "bg-blue-500",
};

export function formatMoneySar(amount: number, sarLabel: string): string {
  return `\u2066${num(amount, amount % 1 === 0 ? 0 : 2)} ${sarLabel}\u2069`;
}

export function PriorityBadge({ priority }: { priority: TaskPriority }) {
  const { t } = useTranslation("myspace");
  return (
    <Badge variant="outline" className={cn("text-[11px] font-bold", PRIORITY_STYLE[priority])}>
      {t(`priority.${priority}`)}
    </Badge>
  );
}

export function StatusBadge({ status }: { status: UnifiedWorkStatus }) {
  const { t } = useTranslation("enums");
  return (
    <Badge variant="outline" className={cn("text-[11px] font-bold", STATUS_STYLE[status])}>
      {t(`unified_work_status.${status}`)}
    </Badge>
  );
}

export function CriticalPathBadge({ impact }: { impact: CriticalPathImpact }) {
  const { t } = useTranslation("myspace");
  if (impact === "none") return null;
  const isCrit = impact === "critical" || impact === "high";
  return (
    <Badge
      variant="outline"
      className={cn(
        "text-[11px] font-bold gap-1",
        impact === "critical"
          ? "bg-red-600/15 text-red-700 dark:text-red-300 border-red-600/30"
          : isCrit
          ? "bg-orange-500/10 text-orange-700 dark:text-orange-300 border-orange-500/25"
          : "bg-slate-500/10 text-slate-600 dark:text-slate-300"
      )}
    >
      <Flame className="w-3 h-3 shrink-0" />
      {t(`critical_path.${impact}`)}
    </Badge>
  );
}

export function ModuleBadge({
  module,
  isPersonal,
}: {
  module: MySpaceModuleSource;
  isPersonal?: boolean;
}) {
  const { t } = useTranslation("myspace");
  if (isPersonal) {
    return (
      <Badge
        variant="outline"
        className="text-[11px] font-bold gap-1 bg-purple-500/10 text-purple-700 dark:text-purple-300 border-purple-500/25"
      >
        <Lock className="w-3 h-3" />
        {t("common.personal_badge")}
      </Badge>
    );
  }
  return (
    <Badge variant="secondary" className="text-[11px] font-semibold">
      {t(`modules.${module}`)}
    </Badge>
  );
}

// Instant Signature Upload Dialog for Decision 3 (Mandatory Saved Personal Signature)
export function SignatureSetupDialog({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation("myspace");
  const { user, refetchUser } = useAuth();
  const [preview, setPreview] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!user || !preview) throw new Error("Signature image is required");
      await apiRequest("PATCH", `/api/users/${user.id}`, {
        fullName: user.fullName,
        fullNameArabic: user.fullNameArabic || "",
        email: user.email,
        phone: user.phone ?? null,
        photo: user.photo ?? null,
        signature: preview,
      });
    },
    onSuccess: async () => {
      await refetchUser();
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
      toast({ title: t("approvals.signature_saved_toast") });
      setPreview(null);
      onOpenChange(false);
      onSaved();
    },
    onError: (err: Error) => {
      toast({ title: err.message, variant: "destructive" });
    },
  });

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onloadend = () => {
      setPreview(reader.result as string);
    };
    reader.readAsDataURL(file);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PenLine className="w-5 h-5 text-primary" />
            {t("approvals.signature_required_title")}
          </DialogTitle>
          <DialogDescription>{t("approvals.signature_required_desc")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <input
            ref={inputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml"
            className="hidden"
            onChange={handleFile}
          />
          <div
            onClick={() => inputRef.current?.click()}
            className="cursor-pointer rounded-xl border-2 border-dashed border-muted-foreground/30 hover:border-primary/60 bg-muted/20 p-6 text-center transition-colors"
          >
            {preview ? (
              <img
                src={preview}
                alt="Signature Preview"
                className="max-h-28 mx-auto object-contain bg-white rounded-lg p-2 border"
              />
            ) : (
              <div className="space-y-2">
                <Upload className="w-8 h-8 mx-auto text-muted-foreground" />
                <p className="text-sm font-semibold">{t("approvals.upload_signature_now")}</p>
                <p className="text-xs text-muted-foreground">PNG / JPG / SVG</p>
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            disabled={!preview || saveMutation.isPending}
            onClick={() => saveMutation.mutate()}
          >
            <ShieldCheck className="w-4 h-4 me-1.5" />
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Create / Edit Task Dialog (Supports Private Personal Tasks & Intra-Org Project Tasks)
export function MySpaceTaskDialog({
  open,
  onOpenChange,
  projects,
  colleagues,
  buckets,
  defaultProjectId,
  defaultPinToday = false,
  defaultBucketId = null,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  projects: { id: string; name: string }[];
  colleagues: AssignableOrgColleague[];
  buckets: WorkBucketDto[];
  defaultProjectId?: string | null;
  defaultPinToday?: boolean;
  defaultBucketId?: string | null;
}) {
  const { t, i18n } = useTranslation(["myspace", "enums"]);
  const isAr = i18n.language === "ar";

  const [isPersonal, setIsPersonal] = useState(
    defaultProjectId === "personal" || projects.length === 0
  );
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [projectId, setProjectId] = useState<string>(
    defaultProjectId && defaultProjectId !== "all" && defaultProjectId !== "personal"
      ? defaultProjectId
      : projects[0]?.id || ""
  );
  const [assignedTo, setAssignedTo] = useState<string>("unassigned");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [criticalPathImpact, setCriticalPathImpact] = useState<CriticalPathImpact>("none");
  const [status, setStatus] = useState<UnifiedWorkStatus>("not_started");
  const [dueDate, setDueDate] = useState<string>("");
  const [pinnedToday, setPinnedToday] = useState<boolean>(defaultPinToday);
  const [bucketId, setBucketId] = useState<string>(defaultBucketId || "none");

  const createMutation = useMutation({
    mutationFn: async () => {
      if (!title.trim()) throw new Error(t("myspace:task_dialog.title_label"));
      if (!isPersonal && !projectId) throw new Error(t("myspace:task_dialog.select_project"));
      const selectedColleague = colleagues.find((c) => c.teamMemberId === assignedTo);
      return await apiRequest("POST", "/api/my-space/tasks", {
        title: title.trim(),
        description: description.trim() || null,
        isPersonal,
        projectId: isPersonal ? null : projectId,
        assignedTo: !isPersonal && assignedTo !== "unassigned" ? assignedTo : null,
        assigneeUserId: !isPersonal && selectedColleague ? selectedColleague.userId : null,
        priority,
        criticalPathImpact,
        status,
        dueDate: dueDate || null,
        pinnedToday,
        bucketId: bucketId !== "none" ? bucketId : null,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/badge-count"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tasks"] });
      setTitle("");
      setDescription("");
      setDueDate("");
      onOpenChange(false);
    },
    onError: (err: Error) => {
      toast({ title: err.message, variant: "destructive" });
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-primary" />
            {t("myspace:task_dialog.create_title")}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-1">
          <div className="grid grid-cols-2 gap-2 rounded-xl bg-muted/50 p-1">
            <button
              type="button"
              onClick={() => setIsPersonal(true)}
              className={cn(
                "rounded-lg px-3 py-2 text-xs font-bold transition-all flex items-center justify-center gap-1.5",
                isPersonal
                  ? "bg-background text-primary shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Lock className="w-3.5 h-3.5" />
              {t("myspace:task_dialog.scope_personal")}
            </button>
            <button
              type="button"
              disabled={projects.length === 0}
              onClick={() => {
                setIsPersonal(false);
                if (!projectId && projects[0]) setProjectId(projects[0].id);
              }}
              className={cn(
                "rounded-lg px-3 py-2 text-xs font-bold transition-all flex items-center justify-center gap-1.5",
                !isPersonal
                  ? "bg-background text-primary shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
                projects.length === 0 && "opacity-40 cursor-not-allowed"
              )}
            >
              {t("myspace:task_dialog.scope_org_project")}
            </button>
          </div>

          <div className="space-y-1.5">
            <Label>{t("myspace:task_dialog.title_label")}</Label>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("myspace:task_dialog.title_placeholder")}
              data-testid="input-myspace-task-title"
            />
          </div>

          <div className="space-y-1.5">
            <Label>{t("myspace:task_dialog.description_label")}</Label>
            <Textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          {!isPersonal && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>{t("myspace:task_dialog.project_label")}</Label>
                <Select value={projectId} onValueChange={setProjectId}>
                  <SelectTrigger>
                    <SelectValue placeholder={t("myspace:task_dialog.select_project")} />
                  </SelectTrigger>
                  <SelectContent>
                    {projects.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>{t("myspace:task_dialog.assignee_label")}</Label>
                <Select value={assignedTo} onValueChange={setAssignedTo}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unassigned">
                      {t("myspace:task_dialog.unassigned")}
                    </SelectItem>
                    {colleagues
                      .filter((c) => Boolean(c.teamMemberId))
                      .map((c) => (
                        <SelectItem key={c.teamMemberId!} value={c.teamMemberId!}>
                          {isAr ? c.nameAr || c.name : c.name}
                          {c.position ? ` (${c.position})` : ""}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label>{t("myspace:task_dialog.priority_label")}</Label>
              <Select value={priority} onValueChange={(v) => setPriority(v as TaskPriority)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TASK_PRIORITIES.map((p) => (
                    <SelectItem key={p} value={p}>
                      {t(`myspace:priority.${p}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>{t("myspace:task_dialog.critical_impact_label")}</Label>
              <Select
                value={criticalPathImpact}
                onValueChange={(v) => setCriticalPathImpact(v as CriticalPathImpact)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CRITICAL_PATH_IMPACTS.map((cp) => (
                    <SelectItem key={cp} value={cp}>
                      {t(`myspace:critical_path.${cp}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5 col-span-2 sm:col-span-1">
              <Label>{t("myspace:task_dialog.status_label")}</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as UnifiedWorkStatus)}>
                <SelectTrigger>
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
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>{t("myspace:task_dialog.due_date_label")}</Label>
              <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </div>

            <div className="space-y-1.5">
              <Label>{t("myspace:task_dialog.bucket_label")}</Label>
              <Select value={bucketId} onValueChange={setBucketId}>
                <SelectTrigger>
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
          </div>

          <div className="flex items-center justify-between rounded-xl border bg-muted/20 px-3 py-2.5">
            <Label htmlFor="pin-today-switch" className="text-xs font-bold cursor-pointer">
              {t("myspace:task_dialog.pin_today_label")}
            </Label>
            <Switch
              id="pin-today-switch"
              checked={pinnedToday}
              onCheckedChange={setPinnedToday}
            />
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("myspace:common.cancel")}
          </Button>
          <Button
            disabled={!title.trim() || createMutation.isPending}
            onClick={() => createMutation.mutate()}
            data-testid="button-save-myspace-task"
          >
            {t("myspace:task_dialog.save_task")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
