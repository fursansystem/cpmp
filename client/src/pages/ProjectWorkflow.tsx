import { useEffect, useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useParams, useLocation } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ShieldCheck,
  Users,
  ShoppingCart,
  Warehouse,
  FileCheck2,
  Save,
  Check,
  X,
  UserCheck,
  Layers,
  Info,
  RotateCcw,
  Copy,
  Pencil,
  HardHat,
  Percent,
  ArrowRight,
  Building2,
  AlertCircle,
  LayoutDashboard,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import type { TeamMember, Project } from "@shared/schema";
import { DEFAULT_VO_THRESHOLD_PERCENT } from "@shared/subcontractor-workflow";
import { WORKFLOW_STAGES } from "@/components/workflow/project-workflow-matrix-dialog";

export default function ProjectWorkflow() {
  const { projectId } = useParams<{ projectId: string }>();
  const [location, navigate] = useLocation();
  const { i18n } = useTranslation(["common", "warehouse", "projects"]);
  const isArabic = (i18n.language || "ar").startsWith("ar");
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const getInitialTab = () => {
    try {
      const params = new URLSearchParams(window.location.search);
      const tabParam = params.get("tab");
      if (tabParam && ["purchase_orders", "warehouse", "requests", "snag_list", "subcontractors", "payments"].includes(tabParam)) {
        return tabParam;
      }
    } catch {}
    return "purchase_orders";
  };

  const [activeTab, setActiveTab] = useState<string>(getInitialTab);
  const [stageAssignments, setStageAssignments] = useState<Record<string, string[]>>({});
  const [voThreshold, setVoThreshold] = useState<number>(DEFAULT_VO_THRESHOLD_PERCENT);

  // Sync tab with URL
  useEffect(() => {
    const currentTab = getInitialTab();
    if (currentTab !== activeTab) {
      setActiveTab(currentTab);
    }
  }, [location]);

  const handleTabChange = (val: string) => {
    setActiveTab(val);
    window.history.replaceState(null, "", `/projects/${projectId}/workflow?tab=${val}`);
  };

  // Query Project Info
  const { data: project } = useQuery<Project>({
    queryKey: ["/api/projects", projectId],
    enabled: !!projectId,
  });

  // Query Workflow assignments and candidates
  const { data, isLoading } = useQuery<{
    assignments: any[];
    candidates: (TeamMember & { orgType?: string; orgName?: string })[];
    defaultMembers?: Record<
      string,
      { id: string; name: string; position: string | null; orgType: string }[]
    >;
    subcontractorPolicy?: { voApprovalThresholdPercent: number };
    canManage: boolean;
  }>({
    queryKey: ["/api/projects", projectId, "workflow-assignments"],
    enabled: !!projectId,
  });

  // Populate state on data load
  useEffect(() => {
    if (data?.assignments) {
      const map: Record<string, string[]> = {};
      data.assignments.forEach((a) => {
        if (!map[a.stage]) map[a.stage] = [];
        if (a.teamMemberId && !map[a.stage].includes(a.teamMemberId)) {
          map[a.stage].push(a.teamMemberId);
        }
      });

      // Legacy backward compatibility for requests
      if (map["req_submit"]) {
        if (!map["req_contractor_prep"]) map["req_contractor_prep"] = [...map["req_submit"]];
        if (!map["req_contractor_submit"]) map["req_contractor_submit"] = [...map["req_submit"]];
        if (!map["req_contractor_pm"]) map["req_contractor_pm"] = [...map["req_submit"]];
      }
      if (map["req_inspect"]) {
        if (!map["req_eng_review"]) map["req_eng_review"] = [...map["req_inspect"]];
        if (!map["req_site_inspect"]) map["req_site_inspect"] = [...map["req_inspect"]];
      }
      if (map["req_approve"]) {
        if (!map["req_consultant_pm"]) map["req_consultant_pm"] = [...map["req_approve"]];
        if (!map["req_final_approve"]) map["req_final_approve"] = [...map["req_approve"]];
      }

      setStageAssignments(map);
      if (data.subcontractorPolicy && Number.isFinite(data.subcontractorPolicy.voApprovalThresholdPercent)) {
        setVoThreshold(data.subcontractorPolicy.voApprovalThresholdPercent);
      }
    }
  }, [data]);

  // Save mutation
  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload: { module: string; stage: string; teamMemberIds: string[] }[] = [];
      WORKFLOW_STAGES.forEach((stage) => {
        const assignedIds = stageAssignments[stage.key] || [];
        payload.push({
          module: stage.module,
          stage: stage.key,
          teamMemberIds: assignedIds,
        });
      });

      return await apiRequest("PUT", `/api/projects/${projectId}/workflow-assignments`, {
        assignments: payload,
        subcontractorPolicy: {
          voApprovalThresholdPercent: Math.max(0, Math.min(100, Number(voThreshold) || 0)),
        },
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "workflow-assignments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "workflow-permissions"] });
      queryClient.invalidateQueries({ queryKey: ["payments"] });
      toast({
        title: isArabic ? "تم حفظ إعدادات سير العمل بنجاح" : "Workflow assignments saved successfully",
        description: isArabic
          ? "تم تطبيق تفويض الصلاحيات فوراً على جميع أعضاء المشروع."
          : "Delegation rules applied immediately to project members.",
      });
    },
    onError: (err: any) => {
      toast({
        title: isArabic ? "فشل الحفظ" : "Save failed",
        description: err?.message || (isArabic ? "حدث خطأ غير متوقع" : "Unexpected error"),
        variant: "destructive",
      });
    },
  });

  const candidates = data?.candidates || [];
  const canManage = data?.canManage !== false;

  const toggleMember = (stageKey: string, memberId: string) => {
    setStageAssignments((prev) => {
      const current = prev[stageKey] || [];
      if (current.includes(memberId)) {
        return { ...prev, [stageKey]: current.filter((id) => id !== memberId) };
      } else {
        return { ...prev, [stageKey]: [...current, memberId] };
      }
    });
  };

  const removeMember = (stageKey: string, memberId: string) => {
    setStageAssignments((prev) => ({
      ...prev,
      [stageKey]: (prev[stageKey] || []).filter((id) => id !== memberId),
    }));
  };

  const loadDefaultsAsCustom = (stageKey: string, excludeMemberId?: string) => {
    const stageDefaultMembers = data?.defaultMembers?.[stageKey] || [];
    const ids = stageDefaultMembers
      .map((m) => m.id)
      .filter((id) => id !== excludeMemberId);
    setStageAssignments((prev) => ({
      ...prev,
      [stageKey]: ids,
    }));
    toast({
      title: isArabic ? "تم تحويل المرحلة للتخصيص" : "Stage converted to custom",
      description: excludeMemberId
        ? (isArabic ? "تم استبعاد العضو واعتماد باقي الأعضاء للتعديل المباشر." : "Member excluded and remaining members loaded for editing.")
        : (isArabic ? "تم نسخ الأعضاء الافتراضيين، يمكنك الآن الإضافة أو الحذف بحرية." : "Default members loaded, you can now add or remove freely."),
    });
  };

  const resetToDefault = (stageKey: string) => {
    setStageAssignments((prev) => ({
      ...prev,
      [stageKey]: [],
    }));
    toast({
      title: isArabic ? "تمت العودة للوضع الافتراضي" : "Reverted to Default Mode",
      description: isArabic
        ? "ستطبق القاعدة الديناميكية التلقائية للنظام على هذه المرحلة."
        : "Dynamic system rules will apply to this stage.",
    });
  };

  const getMemberById = (id: string) => candidates.find((c) => c.id === id);

  const modulesTabs = [
    { key: "purchase_orders", labelAr: "المشتريات", labelEn: "Purchase Orders", icon: ShoppingCart },
    { key: "warehouse", labelAr: "المستودع والتوريدات", labelEn: "Warehouse", icon: Warehouse },
    { key: "requests", labelAr: "طلبات الفحص الهندسية", labelEn: "Inspection Requests", icon: FileCheck2 },
    { key: "snag_list", labelAr: "قائمة الملاحظات", labelEn: "Snag List", icon: Layers },
    { key: "subcontractors", labelAr: "مقاولو الباطن", labelEn: "Subcontractors", icon: HardHat },
    { key: "payments", labelAr: "المدفوعات والمالية", labelEn: "Payments & Finance", icon: Wallet },
  ];

  return (
    <div className="min-h-screen bg-background flex flex-col" dir={isArabic ? "rtl" : "ltr"}>
      {/* Top Sticky Header */}
      <header className="sticky top-0 z-30 bg-background/95 backdrop-blur-md border-b border-border/70 shadow-xs">
        <div className="w-full px-4 sm:px-6 lg:px-8 xl:px-10 py-3.5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate(`/projects/${projectId}`)}
              className="rounded-xl gap-2 font-bold text-xs text-muted-foreground hover:text-foreground shrink-0"
            >
              <ArrowRight className="w-4 h-4 rtl:rotate-0 ltr:rotate-180" />
              <span>{isArabic ? "العودة للمشروع" : "Back to Project"}</span>
            </Button>
            <div className="h-6 w-px bg-border/60 shrink-0 hidden sm:block" />
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="p-2 bg-primary/10 text-primary rounded-xl shrink-0">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-base sm:text-lg font-black text-foreground truncate">
                    {isArabic ? "مركز تحكم مسارات العمل والتفويض" : "Workflow Control & Delegation Center"}
                  </h1>
                  {project && (
                    <Badge variant="outline" className="text-[11px] font-bold rounded-lg border-primary/20 bg-primary/5 text-primary gap-1">
                      <Building2 className="w-3 h-3" /> {project.name}
                    </Badge>
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground truncate hidden sm:block">
                  {isArabic
                    ? "حدد الأعضاء المسؤولين عن كل مرحلة في هذا المشروع بالاسم. المراحل الخالية ستعمل بالصلاحيات الافتراضية."
                    : "Assign specific project members to each workflow stage. Unassigned stages will use default system permissions."}
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => navigate(`/projects/${projectId}`)}
              className="rounded-xl font-bold text-xs h-9 px-4"
            >
              {isArabic ? "إلغاء" : "Cancel"}
            </Button>
            {canManage && (
              <Button
                size="sm"
                onClick={() => saveMutation.mutate()}
                disabled={saveMutation.isPending}
                className="rounded-xl font-bold text-xs h-9 px-5 gap-2 bg-primary hover:bg-primary/90 text-primary-foreground shadow-sm shadow-primary/20"
              >
                <Save className="w-4 h-4" />
                <span>
                  {saveMutation.isPending
                    ? isArabic
                      ? "جارٍ الحفظ..."
                      : "Saving..."
                    : isArabic
                    ? "حفظ إعدادات سير العمل"
                    : "Save Assignments"}
                </span>
              </Button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 w-full px-4 sm:px-6 lg:px-8 xl:px-10 py-6 space-y-6">
        {isLoading ? (
          <div className="p-6 space-y-4">
            <Skeleton className="h-12 w-full rounded-2xl" />
            <Skeleton className="h-32 w-full rounded-2xl" />
            <Skeleton className="h-32 w-full rounded-2xl" />
            <Skeleton className="h-32 w-full rounded-2xl" />
          </div>
        ) : (
          <Tabs
            value={activeTab}
            onValueChange={handleTabChange}
            className="w-full space-y-6"
          >
            {/* Tabs List */}
            <div className="bg-card p-1.5 rounded-2xl border border-border/70 shadow-xs">
              <TabsList className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 w-full h-auto min-h-12 bg-muted/40 p-1 rounded-xl gap-1.5">
                {modulesTabs.map((tab) => {
                  const Icon = tab.icon;
                  return (
                    <TabsTrigger
                      key={tab.key}
                      value={tab.key}
                      className="text-xs sm:text-sm font-bold gap-2 rounded-xl py-2.5 data-[state=active]:bg-background data-[state=active]:text-primary data-[state=active]:shadow-sm transition-all"
                    >
                      <Icon className="w-4 h-4 text-primary shrink-0" />
                      <span className="truncate">{isArabic ? tab.labelAr : tab.labelEn}</span>
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            </div>

            {/* Tab Contents */}
            {modulesTabs.map((tab) => {
              const stages = WORKFLOW_STAGES.filter((s) => s.module === tab.key);

              return (
                <TabsContent key={tab.key} value={tab.key} className="space-y-4 outline-none m-0">
                  {/* Major VO Threshold Banner for Subcontractors */}
                  {tab.key === "subcontractors" && (
                    <div className="p-5 rounded-2xl border border-primary/25 bg-primary/5 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-xs">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 font-bold text-sm text-foreground">
                          <Percent className="w-4 h-4 text-primary" />
                          <span>
                            {isArabic
                              ? "سياسة اعتماد أوامر التغيير الكبرى (Major VO Approval Threshold)"
                              : "Major Variation Order (VO) Approval Threshold"}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed max-w-3xl">
                          {isArabic
                            ? "العقود تُفعّل مباشرةً لتسريع العمل؛ وعندما يتجاوز إجمالي أوامر التغيير هذه النسبة من قيمة العقد الأصلي يُعلّق الأمر حتى يعتمده المخوّلون في مرحلة (اعتماد أوامر التغيير). القيمة 0% تتطلب اعتماد كل أمر تغيير."
                            : "Contracts activate directly for operational speed. When cumulative Variation Orders exceed this % of the Original Contract Value, new/edited VOs require approval by Stage 2 assignees before IPC billing (0% = every VO requires approval)."}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 flex-wrap">
                        {[0, 5, 10, 15].map((preset) => (
                          <Button
                            key={preset}
                            type="button"
                            size="sm"
                            variant={voThreshold === preset ? "default" : "outline"}
                            disabled={!canManage}
                            onClick={() => setVoThreshold(preset)}
                            className="h-8 px-3 text-xs font-bold rounded-xl tabular-nums"
                          >
                            {preset === 0 ? (isArabic ? "الكل (0%)" : "All (0%)") : `${preset}%`}
                          </Button>
                        ))}
                        <div className="relative w-24">
                          <Input
                            type="number"
                            min={0}
                            max={100}
                            step="0.5"
                            disabled={!canManage}
                            value={voThreshold}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              setVoThreshold(Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 0);
                            }}
                            className="h-8 text-xs text-end pe-6 rounded-xl bg-background tabular-nums font-bold"
                          />
                          <span className="absolute end-2 top-2 text-xs text-muted-foreground font-bold">%</span>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Stage Cards Grid */}
                  <div className="grid grid-cols-1 gap-4">
                    {stages.map((stage) => {
                      const assignedMemberIds = stageAssignments[stage.key] || [];
                      const hasAssigned = assignedMemberIds.length > 0;
                      const stageDefaultMembers = data?.defaultMembers?.[stage.key] || [];

                      return (
                        <div
                          key={stage.key}
                          className="p-5 rounded-2xl border border-border/80 bg-card hover:border-primary/40 transition-all shadow-xs space-y-4"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                            <div className="space-y-1.5 flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <h4 className="font-black text-sm sm:text-base text-foreground">
                                  {isArabic ? stage.titleAr : stage.titleEn}
                                </h4>
                                {hasAssigned ? (
                                  <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-none text-xs font-bold gap-1 px-2.5 py-0.5 rounded-full">
                                    <UserCheck className="w-3.5 h-3.5" />
                                    {assignedMemberIds.length} {isArabic ? "مكلف يدوياً" : "Manually Assigned"}
                                  </Badge>
                                ) : (
                                  <Badge variant="outline" className="text-muted-foreground text-[11px] font-semibold border-primary/20 bg-primary/5 text-primary rounded-full px-2.5 py-0.5">
                                    {isArabic ? "الوضع الافتراضي" : "Default Mode"}
                                  </Badge>
                                )}
                              </div>
                              <p className="text-xs text-muted-foreground leading-relaxed">
                                {isArabic ? stage.descriptionAr : stage.descriptionEn}
                              </p>
                              <div className="flex items-center gap-1.5 text-xs text-muted-foreground/90 mt-1">
                                <Info className="w-3.5 h-3.5 text-primary shrink-0" />
                                <span>{isArabic ? stage.defaultRuleAr : stage.defaultRuleEn}</span>
                              </div>
                            </div>

                            {/* Member Selector & Quick Actions */}
                            {canManage && (
                              <div className="flex items-center gap-2 shrink-0 flex-wrap">
                                {hasAssigned ? (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => resetToDefault(stage.key)}
                                    className="h-8 text-xs font-bold gap-1.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-xl px-3"
                                    title={isArabic ? "إلغاء التخصيص والعودة للوضع الافتراضي التلقائي" : "Reset to dynamic default mode"}
                                  >
                                    <RotateCcw className="w-3.5 h-3.5" />
                                    <span>{isArabic ? "إعادة للافتراضي" : "Reset to Default"}</span>
                                  </Button>
                                ) : (
                                  stageDefaultMembers.length > 0 && (
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      onClick={() => loadDefaultsAsCustom(stage.key)}
                                      className="h-8 text-xs font-bold gap-1.5 text-primary border-primary/30 hover:bg-primary/5 rounded-xl px-3"
                                      title={isArabic ? "تحرير وتعديل الأعضاء بالزيادة أو النقصان" : "Edit members by adding or removing"}
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                      <span>{isArabic ? "تحرير" : "Edit"}</span>
                                    </Button>
                                  )
                                )}

                                <Popover>
                                  <PopoverTrigger asChild>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      className="h-8 text-xs font-bold gap-1.5 rounded-xl shrink-0 border-primary/30 hover:border-primary text-foreground"
                                    >
                                      <Users className="w-3.5 h-3.5 text-primary" />
                                      <span>{isArabic ? "تخصيص أعضاء محددين" : "Assign Members"}</span>
                                    </Button>
                                  </PopoverTrigger>
                                  <PopoverContent className="w-88 p-0 rounded-2xl shadow-xl border border-border" align="end">
                                    <div className="p-3 px-4 border-b bg-muted/40 flex items-center justify-between text-xs">
                                      {hasAssigned ? (
                                        <>
                                          <span className="text-xs text-emerald-700 dark:text-emerald-400 font-bold flex items-center gap-1.5">
                                            <UserCheck className="w-4 h-4" />
                                            {isArabic ? `${assignedMemberIds.length} عضو مخصص` : `${assignedMemberIds.length} assigned`}
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() => resetToDefault(stage.key)}
                                            className="text-xs text-muted-foreground hover:text-destructive flex items-center gap-1 font-semibold transition-colors"
                                          >
                                            <RotateCcw className="w-3 h-3" />
                                            {isArabic ? "إعادة للافتراضي" : "Reset"}
                                          </button>
                                        </>
                                      ) : (
                                        <>
                                          <span className="text-xs text-muted-foreground font-semibold">
                                            {isArabic ? "الوضع الحالي: افتراضي" : "Mode: Default"}
                                          </span>
                                          {stageDefaultMembers.length > 0 && (
                                            <button
                                              type="button"
                                              onClick={() => loadDefaultsAsCustom(stage.key)}
                                              className="text-xs text-primary hover:underline flex items-center gap-1 font-bold"
                                            >
                                              <Copy className="w-3.5 h-3.5" />
                                              {isArabic ? `تحديد الافتراضيين (${stageDefaultMembers.length})` : `Select defaults (${stageDefaultMembers.length})`}
                                            </button>
                                          )}
                                        </>
                                      )}
                                    </div>
                                    <Command>
                                      <CommandInput
                                        placeholder={isArabic ? "ابحث باسم العضو أو الوظيفة..." : "Search member..."}
                                        className="h-10 text-xs"
                                      />
                                      <CommandList className="max-h-64 p-1">
                                        <CommandEmpty className="p-4 text-xs text-center text-muted-foreground">
                                          {isArabic ? "لا يوجد أعضاء مطابقون" : "No members found"}
                                        </CommandEmpty>
                                        <CommandGroup>
                                          {candidates.map((member) => {
                                            const isSelected = assignedMemberIds.includes(member.id);
                                            const orgLabel =
                                              member.orgType === "contractor"
                                                ? isArabic ? "المقاول" : "Contractor"
                                                : member.orgType === "consultant"
                                                ? isArabic ? "الاستشاري" : "Consultant"
                                                : member.orgType === "developer"
                                                ? isArabic ? "المالك" : "Owner"
                                                : "";

                                            return (
                                              <CommandItem
                                                key={member.id}
                                                value={`${member.name} ${member.position || ""} ${orgLabel}`}
                                                onSelect={() => toggleMember(stage.key, member.id)}
                                                className="flex items-center justify-between text-xs py-2 px-3 rounded-xl cursor-pointer"
                                              >
                                                <div className="flex items-center gap-2.5">
                                                  <Avatar className="w-7 h-7 rounded-full">
                                                    <AvatarFallback className="text-[10px] font-bold bg-primary/10 text-primary">
                                                      {member.name.slice(0, 2).toUpperCase()}
                                                    </AvatarFallback>
                                                  </Avatar>
                                                  <div>
                                                    <div className="flex items-center gap-1.5">
                                                      <p className="font-bold text-foreground text-xs">{member.name}</p>
                                                      {orgLabel && (
                                                        <span className="text-[9px] px-1.5 py-0.5 bg-muted rounded font-bold text-muted-foreground">
                                                          {orgLabel}
                                                        </span>
                                                      )}
                                                    </div>
                                                    {member.position && (
                                                      <p className="text-[10px] text-muted-foreground">
                                                        {member.position}
                                                      </p>
                                                    )}
                                                  </div>
                                                </div>
                                                {isSelected && <Check className="w-4 h-4 text-primary shrink-0" />}
                                              </CommandItem>
                                            );
                                          })}
                                        </CommandGroup>
                                      </CommandList>
                                    </Command>
                                  </PopoverContent>
                                </Popover>
                              </div>
                            )}
                          </div>

                          {/* 1. Manually Assigned Members Badges */}
                          {hasAssigned ? (
                            <div className="pt-3 border-t border-border/60 flex flex-wrap gap-2 items-center">
                              <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                                <UserCheck className="w-4 h-4" />
                                {isArabic ? "الأعضاء المكلّفون بالاسم:" : "Assigned Members:"}
                              </span>
                              {assignedMemberIds.map((mId) => {
                                const m = getMemberById(mId);
                                if (!m) return null;
                                return (
                                  <Badge
                                    key={mId}
                                    variant="secondary"
                                    className="px-2.5 py-1 text-xs font-semibold rounded-xl gap-2 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200 border border-emerald-500/25"
                                  >
                                    <Avatar className="w-4 h-4 rounded-full">
                                      <AvatarFallback className="text-[9px] font-bold bg-emerald-500/20 text-emerald-700">
                                        {m.name.slice(0, 1)}
                                      </AvatarFallback>
                                    </Avatar>
                                    <span>{m.name}</span>
                                    {m.position && (
                                      <span className="text-[10px] opacity-75">({m.position})</span>
                                    )}
                                    {canManage && (
                                      <button
                                        type="button"
                                        onClick={() => removeMember(stage.key, mId)}
                                        className="text-muted-foreground hover:text-destructive p-0.5 rounded-full hover:bg-destructive/10 transition-colors"
                                      >
                                        <X className="w-3 h-3" />
                                      </button>
                                    )}
                                  </Badge>
                                );
                              })}
                            </div>
                          ) : (
                            /* 2. Default Qualified Members */
                            <div className="pt-3 border-t border-border/60 space-y-2">
                              <div className="flex items-center gap-1.5 text-xs font-bold text-muted-foreground">
                                <Users className="w-4 h-4 text-primary/70" />
                                <span>
                                  {isArabic
                                    ? "الأعضاء المؤهلون تلقائياً في المشروع (الوضع الافتراضي):"
                                    : "Default Qualified Members in Project:"}
                                </span>
                              </div>
                              <div className="flex flex-wrap gap-2 items-center">
                                {stageDefaultMembers.length > 0 ? (
                                  stageDefaultMembers.map((m) => (
                                    <Badge
                                      key={m.id}
                                      variant="outline"
                                      className="px-2.5 py-1 text-xs font-medium rounded-xl gap-2 bg-muted/40 border-muted-foreground/20 text-foreground group hover:border-primary/40 transition-colors"
                                    >
                                      <Avatar className="w-4 h-4 rounded-full">
                                        <AvatarFallback className="text-[9px] font-bold bg-primary/10 text-primary">
                                          {m.name.slice(0, 1)}
                                        </AvatarFallback>
                                      </Avatar>
                                      <span className="font-bold">{m.name}</span>
                                      {m.position && (
                                        <span className="text-[10px] text-muted-foreground">({m.position})</span>
                                      )}
                                      {m.orgType && (
                                        <span className="text-[9px] px-1.5 py-0.5 bg-background/80 rounded font-bold text-muted-foreground border border-border/60">
                                          {m.orgType}
                                        </span>
                                      )}
                                      {canManage && (
                                        <button
                                          type="button"
                                          onClick={() => loadDefaultsAsCustom(stage.key, m.id)}
                                          className="text-muted-foreground/60 hover:text-destructive p-0.5 rounded-full hover:bg-destructive/10 transition-colors"
                                          title={isArabic ? `استبعاد ${m.name} وتعديل القائمة (نقصان)` : `Exclude ${m.name} and edit`}
                                        >
                                          <X className="w-3 h-3" />
                                        </button>
                                      )}
                                    </Badge>
                                  ))
                                ) : (
                                  <span className="text-xs text-muted-foreground/80 italic">
                                    {isArabic
                                      ? "لا يوجد أعضاء مطابقون مسجلون في المشروع حالياً (يحتفظ مدير النظام الأعلى بالصلاحية)."
                                      : "No matching members registered in project (Super Admin retains access)."}
                                  </span>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </TabsContent>
              );
            })}
          </Tabs>
        )}
      </main>

      {/* Sticky Bottom Actions Bar */}
      <footer className="sticky bottom-0 z-30 bg-background/95 backdrop-blur-md border-t border-border/70 py-4 px-4 sm:px-6 lg:px-8 xl:px-10 shadow-md">
        <div className="w-full flex flex-wrap items-center justify-between gap-4">
          <p className="text-xs text-muted-foreground flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-primary shrink-0" />
            <span>
              {isArabic
                ? "يحتفظ مدير النظام الأعلى (Super Admin) بصلاحية الطوارئ دائماً."
                : "Super Admin retains emergency override for all stages."}
            </span>
          </p>
          <div className="flex items-center gap-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => navigate(`/projects/${projectId}`)}
              className="rounded-xl font-bold text-xs h-10 px-5"
            >
              {isArabic ? "إلغاء" : "Cancel"}
            </Button>
            {canManage && (
              <Button
                size="sm"
                onClick={() => saveMutation.mutate()}
                disabled={saveMutation.isPending}
                className="rounded-xl font-bold text-xs h-10 px-6 gap-2 bg-primary hover:bg-primary/90 text-primary-foreground shadow-sm shadow-primary/20"
              >
                <Save className="w-4 h-4" />
                <span>
                  {saveMutation.isPending
                    ? isArabic
                      ? "جارٍ الحفظ..."
                      : "Saving..."
                    : isArabic
                    ? "حفظ إعدادات سير العمل"
                    : "Save Assignments"}
                </span>
              </Button>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
