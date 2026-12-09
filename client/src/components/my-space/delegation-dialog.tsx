import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation } from "@tanstack/react-query";
import { ShieldAlert, UserCheck, Users } from "lucide-react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { toast } from "@/hooks/use-toast";
import type {
  AssignableOrgColleague,
  DelegationMode,
  UnifiedWorkItem,
} from "@shared/my-space";

export function DelegationDialog({
  open,
  onOpenChange,
  item,
  mode,
  colleagues,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  item: UnifiedWorkItem | null;
  mode: DelegationMode;
  colleagues: AssignableOrgColleague[];
}) {
  const { t, i18n } = useTranslation("myspace");
  const isAr = i18n.language === "ar";
  const [delegateUserId, setDelegateUserId] = useState<string>("");
  const [instructions, setInstructions] = useState<string>("");
  const [dueDate, setDueDate] = useState<string>("");

  // Filter out the record preparer when delegating execution to prevent SoD violation upfront
  const eligibleColleagues = colleagues.filter((c) => {
    if (mode === "delegate_execution" && item?.preparerUserId && c.userId === item.preparerUserId) {
      return false;
    }
    return true;
  });

  const delegateMutation = useMutation({
    mutationFn: async () => {
      if (!item || !delegateUserId) throw new Error(t("delegation.select_colleague"));
      return await apiRequest("POST", "/api/my-space/delegations", {
        entityType: item.entityType,
        entityId: item.entityId,
        mode,
        delegateUserId,
        instructions: instructions.trim() || null,
        dueDate: dueDate || null,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/stage1"] });
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/badge-count"] });
      setDelegateUserId("");
      setInstructions("");
      setDueDate("");
      onOpenChange(false);
    },
    onError: (err: Error) => {
      toast({ title: err.message, variant: "destructive" });
    },
  });

  if (!item) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {mode === "delegate_execution" ? (
              <UserCheck className="w-5 h-5 text-primary" />
            ) : (
              <Users className="w-5 h-5 text-indigo-600" />
            )}
            {mode === "delegate_execution"
              ? t("delegation.dialog_title_execution")
              : t("delegation.dialog_title_reviewer")}
          </DialogTitle>
          <DialogDescription>
            {mode === "delegate_execution"
              ? t("delegation.dialog_desc_execution")
              : t("delegation.dialog_desc_reviewer")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          <div className="rounded-xl border bg-muted/30 px-3 py-2 text-xs">
            <span className="font-bold text-foreground">{item.referenceNo}</span>
            <span className="mx-1.5 text-muted-foreground">·</span>
            <span className="text-muted-foreground">{item.title}</span>
          </div>

          {eligibleColleagues.length === 0 ? (
            <div className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>{t("delegation.no_colleagues")}</span>
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label>{t("delegation.select_colleague")}</Label>
              <Select value={delegateUserId} onValueChange={setDelegateUserId}>
                <SelectTrigger>
                  <SelectValue placeholder={t("delegation.select_colleague")} />
                </SelectTrigger>
                <SelectContent>
                  {eligibleColleagues.map((c) => (
                    <SelectItem key={c.userId} value={c.userId}>
                      {isAr ? c.nameAr || c.name : c.name}
                      {c.position ? ` — ${c.position}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="space-y-1.5">
            <Label>{t("delegation.instructions_label")}</Label>
            <Textarea
              rows={3}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder={t("delegation.instructions_placeholder")}
            />
          </div>

          <div className="space-y-1.5">
            <Label>{t("delegation.due_date_label")}</Label>
            <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            disabled={!delegateUserId || delegateMutation.isPending}
            onClick={() => delegateMutation.mutate()}
          >
            {t("delegation.confirm_send")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
