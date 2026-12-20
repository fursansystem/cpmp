import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  FileSignature,
  FolderKanban,
  Plus,
  RotateCw,
  Search,
  Sun,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { TASK_PRIORITIES, type MySpaceStage1Payload, type UnifiedWorkItem } from "@shared/my-space";
import { MyDayTab } from "@/components/my-space/my-day-tab";

const WorkspaceTab = lazy(() =>
  import("@/components/my-space/workspace-tab").then((m) => ({ default: m.WorkspaceTab })),
);
const ApprovalsTab = lazy(() =>
  import("@/components/my-space/approvals-tab").then((m) => ({ default: m.ApprovalsTab })),
);
const WorkItemDrawer = lazy(() =>
  import("@/components/my-space/work-item-drawer").then((m) => ({ default: m.WorkItemDrawer })),
);
const MySpaceTaskDialog = lazy(() =>
  import("@/components/my-space/my-space-helpers").then((m) => ({ default: m.MySpaceTaskDialog })),
);

type MainTab = "my-day" | "workspace" | "approvals";

function readInitialUrlTab(): MainTab | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("tab");
  if (raw === "my-day" || raw === "workspace" || raw === "approvals") return raw;
  return null;
}

export default function MySpace() {
  const { t } = useTranslation("myspace");

  const initialUrlTab = useRef<MainTab | null>(readInitialUrlTab());
  const appliedSmartDefault = useRef(false);

  const [activeTab, setActiveTab] = useState<MainTab>(initialUrlTab.current || "my-day");
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [priorityFilter, setPriorityFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");

  const [taskDialogOpen, setTaskDialogOpen] = useState(false);
  const [drawerItem, setDrawerItem] = useState<UnifiedWorkItem | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedApprovalUid, setSelectedApprovalUid] = useState<string | null>(null);

  const forceRefreshRef = useRef(false);

  const stage1Query = useQuery<MySpaceStage1Payload>({
    queryKey: ["/api/my-space/stage1", projectFilter],
    staleTime: 10_000,
    meta: { persist: false },
    queryFn: async () => {
      const params = new URLSearchParams();
      if (projectFilter && projectFilter !== "all") {
        params.set("projectId", projectFilter);
      }
      if (forceRefreshRef.current) {
        params.set("refresh", "1");
        forceRefreshRef.current = false;
      }
      const qs = params.toString() ? `?${params.toString()}` : "";
      const res = await fetch(`/api/my-space/stage1${qs}`);
      if (!res.ok) throw new Error("Failed to load My Space");
      return res.json();
    },
  });

  const payload = stage1Query.data;

  // Decision 1: Smart Default Landing — opens on Approvals if urgent/overdue approvals exist, else My Day
  useEffect(() => {
    if (!payload || appliedSmartDefault.current) return;
    appliedSmartDefault.current = true;
    if (!initialUrlTab.current) {
      setActiveTab(payload.smartDefaultTab);
    }
  }, [payload]);

  const handleTabSwitch = (next: MainTab) => {
    setActiveTab(next);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", next);
      window.history.replaceState({}, "", url.toString());
    }
  };

  // Client-side search & priority filter over the server-scoped items
  const filteredItems = useMemo(() => {
    if (!payload) return [];
    const q = searchQuery.trim().toLowerCase();
    return payload.items.filter((item) => {
      if (priorityFilter !== "all" && item.priority !== priorityFilter) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.referenceNo.toLowerCase().includes(q) ||
        (item.projectName && item.projectName.toLowerCase().includes(q)) ||
        (item.subtitle && item.subtitle.toLowerCase().includes(q))
      );
    });
  }, [payload, priorityFilter, searchQuery]);

  const filteredByUid = useMemo(
    () => new Map(filteredItems.map((i) => [i.uid, i])),
    [filteredItems]
  );

  // Keep open drawer item synced with refreshed payload
  const liveDrawerItem = useMemo(() => {
    if (!drawerItem || !payload) return drawerItem;
    return payload.items.find((i) => i.uid === drawerItem.uid) ?? drawerItem;
  }, [drawerItem, payload]);

  const handleInspectItem = (item: UnifiedWorkItem) => {
    setDrawerItem(item);
    setDrawerOpen(true);
  };

  const handleJumpToApproval = (item: UnifiedWorkItem) => {
    setSelectedApprovalUid(item.uid);
    handleTabSwitch("approvals");
  };

  return (
    <div className="w-full min-w-0 p-4 sm:p-6 lg:p-8 space-y-5" data-testid="page-my-space">
      {/* Unified Command Top Bar */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black font-display tracking-tight text-foreground">
            {t("header.title")}
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            {t("header.subtitle")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 sm:flex-initial sm:w-64">
            <Search className="w-4 h-4 text-muted-foreground absolute start-3 top-1/2 -translate-y-1/2" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("header.search_placeholder")}
              className="ps-9 h-9 text-xs"
              data-testid="input-myspace-search"
            />
          </div>

          <Select value={projectFilter} onValueChange={setProjectFilter}>
            <SelectTrigger className="h-9 w-[175px] text-xs" data-testid="select-myspace-project">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("header.all_projects")}</SelectItem>
              <SelectItem value="personal">{t("header.personal_only")}</SelectItem>
              {(payload?.projects ?? []).map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={priorityFilter} onValueChange={setPriorityFilter}>
            <SelectTrigger className="h-9 w-[140px] text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("header.all_priorities")}</SelectItem>
              {TASK_PRIORITIES.map((p) => (
                <SelectItem key={p} value={p}>
                  {t(`priority.${p}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button
            size="sm"
            variant="outline"
            className="h-9"
            onClick={() => {
              forceRefreshRef.current = true;
              void stage1Query.refetch();
            }}
            disabled={stage1Query.isFetching}
          >
            <RotateCw className={cn("w-3.5 h-3.5", stage1Query.isFetching && "animate-spin")} />
          </Button>

          <Button
            size="sm"
            className="h-9 font-bold"
            onClick={() => setTaskDialogOpen(true)}
            data-testid="button-myspace-new-task"
          >
            <Plus className="w-4 h-4 me-1.5" />
            {t("header.new_task")}
          </Button>
        </div>
      </div>

      {/* Three Pillars Mode Switcher */}
      <div className="flex flex-wrap items-center gap-2 border-b pb-3">
        <button
          type="button"
          onClick={() => handleTabSwitch("my-day")}
          data-testid="tab-myspace-my-day"
          className={cn(
            "inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-black transition-all",
            activeTab === "my-day"
              ? "bg-primary text-primary-foreground shadow-sm"
              : "bg-muted/40 text-muted-foreground hover:text-foreground hover:bg-muted"
          )}
        >
          <Sun className="w-4 h-4" />
          <span>{t("tabs.my_day")}</span>
          {payload && (
            <Badge
              variant={activeTab === "my-day" ? "secondary" : "outline"}
              className="text-xs font-bold tabular-nums"
            >
              {payload.kpis.todayTotal}
            </Badge>
          )}
        </button>

        <button
          type="button"
          onClick={() => handleTabSwitch("workspace")}
          data-testid="tab-myspace-workspace"
          className={cn(
            "inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-black transition-all",
            activeTab === "workspace"
              ? "bg-primary text-primary-foreground shadow-sm"
              : "bg-muted/40 text-muted-foreground hover:text-foreground hover:bg-muted"
          )}
        >
          <FolderKanban className="w-4 h-4" />
          <span>{t("tabs.workspace")}</span>
          {payload && (
            <Badge
              variant={activeTab === "workspace" ? "secondary" : "outline"}
              className="text-xs font-bold tabular-nums"
            >
              {filteredItems.filter((i) => i.status !== "completed").length}
            </Badge>
          )}
        </button>

        <button
          type="button"
          onClick={() => handleTabSwitch("approvals")}
          data-testid="tab-myspace-approvals"
          className={cn(
            "inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-black transition-all",
            activeTab === "approvals"
              ? "bg-primary text-primary-foreground shadow-sm"
              : "bg-muted/40 text-muted-foreground hover:text-foreground hover:bg-muted"
          )}
        >
          <FileSignature className="w-4 h-4" />
          <span>{t("tabs.approvals")}</span>
          {payload && (
            <Badge
              variant={
                activeTab === "approvals"
                  ? "secondary"
                  : payload.kpis.urgentOrOverdueApprovals > 0
                  ? "destructive"
                  : "outline"
              }
              className="text-xs font-bold tabular-nums"
            >
              {payload.kpis.pendingApprovals}
            </Badge>
          )}
        </button>
      </div>

      {/* Main Content */}
      {stage1Query.isLoading || !payload ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[...Array(6)].map((_, idx) => (
              <Card key={idx} className="p-4">
                <Skeleton className="h-10 w-full" />
              </Card>
            ))}
          </div>
          <Card className="p-6 space-y-3">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </Card>
        </div>
      ) : (
        <>
          {activeTab === "my-day" && (
            <MyDayTab
              payload={payload}
              filteredByUid={filteredByUid}
              selectedProjectFilter={projectFilter}
              onInspectItem={handleInspectItem}
              onOpenApprovalItem={handleJumpToApproval}
              onSwitchTab={handleTabSwitch}
            />
          )}

          {activeTab === "workspace" && (
            <Suspense fallback={<Card className="p-6"><Skeleton className="h-24 w-full" /></Card>}>
              <WorkspaceTab
                items={filteredItems}
                buckets={payload.buckets}
                viewerId={payload.viewer.userId}
                canSeeCommercial={payload.viewer.canSeeCommercial}
                onInspectItem={handleInspectItem}
              />
            </Suspense>
          )}

          {activeTab === "approvals" && (
            <Suspense fallback={<Card className="p-6"><Skeleton className="h-24 w-full" /></Card>}>
              <ApprovalsTab
                payload={payload}
                filteredByUid={filteredByUid}
                selectedApprovalUid={selectedApprovalUid}
                onSelectApprovalUid={setSelectedApprovalUid}
                onInspectItem={handleInspectItem}
              />
            </Suspense>
          )}

          {taskDialogOpen && (
            <Suspense fallback={null}>
              <MySpaceTaskDialog
                open={taskDialogOpen}
                onOpenChange={setTaskDialogOpen}
                projects={payload.projects}
                colleagues={payload.colleagues}
                buckets={payload.buckets}
                defaultProjectId={projectFilter}
                defaultPinToday={activeTab === "my-day"}
              />
            </Suspense>
          )}

          {drawerOpen && (
            <Suspense fallback={null}>
              <WorkItemDrawer
                item={liveDrawerItem}
                open={drawerOpen}
                onOpenChange={setDrawerOpen}
                buckets={payload.buckets}
                onGoToApproval={handleJumpToApproval}
              />
            </Suspense>
          )}
        </>
      )}
    </div>
  );
}
