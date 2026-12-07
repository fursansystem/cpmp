import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, FileText, Loader2, Paperclip, Upload, X, AlertTriangle } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { DISCREPANCY_RESOLUTION_ACTIONS, type DiscrepancyResolutionAction } from "@shared/schema";
import { enumText } from "@/lib/enums";

interface ResolveDiscrepancyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  delivery: any | null;
}

export function ResolveDiscrepancyDialog({
  open,
  onOpenChange,
  projectId,
  delivery,
}: ResolveDiscrepancyDialogProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [action, setAction] = useState<DiscrepancyResolutionAction>("credit_note");
  const [notes, setNotes] = useState("");
  const [doc, setDoc] = useState<{ id: string; name: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setAction("credit_note");
    setNotes("");
    setDoc(null);
    setUploading(false);
  }, [open, delivery?.id]);

  const mismatchedItems = (delivery?.items ?? []).filter(
    (it: any) =>
      it.dnQuantity != null && Math.abs(Number(it.arrivalQuantity ?? 0) - Number(it.dnQuantity ?? 0)) > 0.0001
  );

  const uploadDoc = async (file: File) => {
    setUploading(true);
    try {
      const folderRes = await apiRequest("GET", `/api/projects/${projectId}/delivery-note-folder`);
      const folder = await folderRes.json();

      const urlRes = await apiRequest("POST", "/api/uploads/request-url", {
        name: file.name,
        size: file.size,
        contentType: file.type || "application/octet-stream",
        folder: folder.id,
        projectId,
      });
      const { uploadURL, objectPath } = await urlRes.json();

      const put = await fetch(uploadURL, {
        method: "PUT",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      });
      if (!put.ok) throw new Error("فشل رفع الملف");

      const sizeLabel =
        file.size > 1024 * 1024
          ? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
          : `${Math.round(file.size / 1024)} KB`;

      const docRes = await apiRequest("POST", "/api/documents", {
        projectId,
        folderId: folder.id,
        name: file.name,
        fileName: file.name,
        type: (file.name.split(".").pop() || "FILE").toUpperCase(),
        category: "Delivery Note",
        size: sizeLabel,
        fileData: objectPath,
        tags: ["discrepancy_resolution"],
      });
      const created = await docRes.json();
      setDoc({ id: created.id, name: created.fileName || created.name });
      toast({ title: "تم رفع مستند التسوية بنجاح" });
    } catch (e: any) {
      toast({
        title: "تعذّر رفع المستند",
        description: e?.message || "حدث خطأ أثناء الرفع",
        variant: "destructive",
      });
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const resolveMutation = useMutation({
    mutationFn: async () => {
      if (!delivery) throw new Error("التوريد غير محدد");
      if (!notes.trim()) throw new Error("ملاحظات معالجة وإغلاق الفرق مطلوبة");
      const res = await apiRequest("POST", `/api/deliveries/${delivery.id}/resolve-discrepancy`, {
        resolutionAction: action,
        resolutionNotes: notes.trim(),
        resolutionDocId: doc?.id ?? null,
      });
      return await res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "deliveries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "purchase-orders"] });
      if (delivery?.purchaseOrderId) {
        queryClient.invalidateQueries({ queryKey: ["/api/purchase-orders", delivery.purchaseOrderId] });
      }
      queryClient.invalidateQueries({ queryKey: ["payments"] });
      toast({
        title: "تم إغلاق فرق الاستلام بنجاح",
        description: "تم توثيق إجراء التسوية وإزالة التنبيه المفتوح في قسم المدفوعات.",
      });
      onOpenChange(false);
    },
    onError: (e: any) => {
      let msg = e?.message || "تعذّر إغلاق الفرق";
      const match = msg.match(/^\d+:\s*(\{.*\})$/);
      if (match) {
        try {
          const parsed = JSON.parse(match[1]);
          msg = parsed.details || parsed.error || msg;
        } catch {
          // keep original
        }
      }
      toast({ title: "تعذّر إغلاق الفرق", description: msg, variant: "destructive" });
    },
  });

  if (!delivery) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl rounded-2xl">
        <DialogHeader className="text-end">
          <DialogTitle className="flex items-center gap-2 text-lg font-black">
            <CheckCircle2 className="w-5 h-5 text-emerald-600" />
            معالجة وإغلاق فرق الاستلام — {delivery.shipmentNumber}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {delivery.supplierName || delivery.supplier}
            {delivery.purchaseOrderNumber ? ` · ${delivery.purchaseOrderNumber}` : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {mismatchedItems.length > 0 && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-50/70 dark:bg-amber-900/15 p-3 space-y-1.5">
              <p className="text-[11px] font-black text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" />
                البنود التي بها فرق ({mismatchedItems.length})
              </p>
              <div className="space-y-1">
                {mismatchedItems.map((it: any) => {
                  const actual = Number(it.arrivalQuantity ?? 0);
                  const dn = Number(it.dnQuantity ?? 0);
                  const diff = Number((actual - dn).toFixed(2));
                  return (
                    <div key={it.id} className="text-xs flex flex-wrap items-center gap-1.5">
                      <span className="font-bold">{it.materialName}:</span>
                      <span className="text-muted-foreground">
                        إيصال {dn} / فعلي {actual} {it.unit}
                      </span>
                      <Badge className="rounded-full border-none bg-destructive/15 text-destructive text-[10px] font-black px-2 py-0">
                        {diff > 0 ? `+${diff}` : diff}
                      </Badge>
                      {it.discrepancyType && (
                        <span className="text-[10px] font-bold text-amber-800 dark:text-amber-300">
                          ({enumText("discrepancy_type", it.discrepancyType)})
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <Label className="text-xs font-bold">
              نوع المعالجة / التسوية <span className="text-destructive">*</span>
            </Label>
            <Select value={action} onValueChange={(v) => setAction(v as DiscrepancyResolutionAction)}>
              <SelectTrigger className="h-10 rounded-xl text-xs font-bold">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DISCREPANCY_RESOLUTION_ACTIONS.map((a) => (
                  <SelectItem key={a} value={a} className="text-xs">
                    {enumText("discrepancy_resolution_action", a)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs font-bold">
              تفاصيل وملاحظات الإغلاق <span className="text-destructive">*</span>
            </Label>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="مثال: تم استلام إشعار دائن رقم CN-2026-14 بقيمة الـ 10 أكياس الناقصة، أو تم تعويض النقص في الشحنة DN-009..."
              className="rounded-xl min-h-[88px] text-sm"
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs font-bold flex items-center gap-1.5">
              <Paperclip className="w-3.5 h-3.5" />
              إرفاق مستند الإغلاق (إشعار دائن / مراسلة — اختياري)
            </Label>
            {doc ? (
              <div className="flex items-center justify-between gap-3 border rounded-xl p-2.5 bg-muted/30">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span className="truncate text-xs font-bold">{doc.name}</span>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setDoc(null)}
                  className="h-7 text-destructive hover:bg-destructive/10 rounded-lg shrink-0"
                >
                  <X className="w-4 h-4" />
                </Button>
              </div>
            ) : (
              <>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,.webp,.heic"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) uploadDoc(f);
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={uploading}
                  onClick={() => fileRef.current?.click()}
                  className="h-10 rounded-xl w-full justify-start gap-2 text-xs font-bold text-muted-foreground"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      جارٍ الرفع...
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4" />
                      رفع مستند التسوية من الجهاز
                    </>
                  )}
                </Button>
              </>
            )}
          </div>
        </div>

        <DialogFooter className="flex-row-reverse justify-start gap-2 sm:justify-start">
          <Button
            onClick={() => resolveMutation.mutate()}
            disabled={resolveMutation.isPending || !notes.trim()}
            className="rounded-xl font-bold gap-2 bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            <CheckCircle2 className="w-4 h-4" />
            {resolveMutation.isPending ? "جارٍ الإغلاق..." : "تأكيد إغلاق الفرق"}
          </Button>
          <Button variant="outline" onClick={() => onOpenChange(false)} className="rounded-xl font-bold">
            إلغاء
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
