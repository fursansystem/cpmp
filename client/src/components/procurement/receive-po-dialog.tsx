import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Warehouse,
  AlertTriangle,
  PackageCheck,
  Paperclip,
  FileText,
  X,
  Upload,
  Loader2,
  Camera,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { formatBilingualFolderName } from "@shared/document-metadata";
import { DISCREPANCY_TYPES, type DiscrepancyType } from "@shared/schema";
import { enumText } from "@/lib/enums";

interface ReceivePoDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  po: any;
}

const num = (v: unknown) =>
  Number(v ?? 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const today = () => new Date().toISOString().split("T")[0];

export function ReceivePoDialog({ open, onOpenChange, projectId, po }: ReceivePoDialogProps) {
  const { t, i18n } = useTranslation("procurement");
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [warehouseId, setWarehouseId] = useState("");
  const [arrivalDate, setArrivalDate] = useState(today());
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [dnQuantities, setDnQuantities] = useState<Record<string, string>>({});
  const [dnTouched, setDnTouched] = useState<Record<string, boolean>>({});
  const [discrepancyTypes, setDiscrepancyTypes] = useState<Record<string, DiscrepancyType>>({});
  const [discrepancyNotes, setDiscrepancyNotes] = useState<Record<string, string>>({});
  const [deliveryNote, setDeliveryNote] = useState<{ id: string; name: string } | null>(null);
  const [evidenceDoc, setEvidenceDoc] = useState<{ id: string; name: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadingEvidence, setUploadingEvidence] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const evidenceInputRef = useRef<HTMLInputElement>(null);

  const { data: warehouses = [] } = useQuery<any[]>({
    queryKey: ["/api/projects", projectId, "warehouses"],
    enabled: !!projectId && open,
  });

  // Start clean every time the dialog opens, or a previous receipt's numbers linger.
  useEffect(() => {
    if (!open) return;
    setQuantities({});
    setDnQuantities({});
    setDnTouched({});
    setDiscrepancyTypes({});
    setDiscrepancyNotes({});
    setInvoiceNumber("");
    setDeliveryNote(null);
    setEvidenceDoc(null);
    setArrivalDate(today());
    setUploading(false);
    setUploadingEvidence(false);
  }, [open]);

  // Uploads a delivery note or discrepancy proof file straight from the device into the
  // project's "Delivery Note" folder, keeping all receiving documents in one place.
  const uploadToDeliveryFolder = async (file: File, kind: "dn" | "evidence") => {
    const setBusy = kind === "dn" ? setUploading : setUploadingEvidence;
    setBusy(true);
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
      if (!put.ok) throw new Error(t("receive_po.errors.upload_failed"));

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
        tags: kind === "evidence" ? ["discrepancy"] : [],
      });
      const doc = await docRes.json();

      if (kind === "dn") {
        setDeliveryNote({ id: doc.id, name: doc.fileName || doc.name });
      } else {
        setEvidenceDoc({ id: doc.id, name: doc.fileName || doc.name });
      }
      toast({
        title:
          kind === "dn"
            ? t("receive_po.toasts.upload_success_title")
            : t("receive_po.toasts.evidence_success_title"),
        description: t("receive_po.toasts.upload_success_desc", {
          folder: formatBilingualFolderName(folder.name, i18n.language),
        }),
      });
    } catch (e: any) {
      toast({
        title: t("receive_po.errors.upload_title"),
        description: e?.message || t("receive_po.errors.generic"),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
      if (kind === "dn" && fileInputRef.current) fileInputRef.current.value = "";
      if (kind === "evidence" && evidenceInputRef.current) evidenceInputRef.current.value = "";
    }
  };

  // Default to the project's main warehouse so the common case needs no choice.
  useEffect(() => {
    if (open && !warehouseId && warehouses.length > 0) {
      setWarehouseId((warehouses.find((w) => w.isDefault) ?? warehouses[0]).id);
    }
  }, [open, warehouses, warehouseId]);

  const items: any[] = po?.items ?? [];

  // Mirror DN quantity from Actual quantity until the user explicitly diverges them,
  // so standard matching deliveries require zero extra effort from the storekeeper.
  const handleActualChange = (itemId: string, val: string) => {
    setQuantities((prev) => ({ ...prev, [itemId]: val }));
    if (!dnTouched[itemId]) {
      setDnQuantities((prev) => ({ ...prev, [itemId]: val }));
      return;
    }
    const actualNum = Number(val) || 0;
    const dnNum = Number(dnQuantities[itemId]) || 0;
    if (Math.abs(actualNum - dnNum) > 0.0001) {
      setDiscrepancyTypes((prev) => {
        if (prev[itemId]) return prev;
        return { ...prev, [itemId]: actualNum < dnNum ? "shortage" : "overage" };
      });
    }
  };

  const handleDnChange = (itemId: string, val: string) => {
    setDnTouched((prev) => ({ ...prev, [itemId]: true }));
    setDnQuantities((prev) => ({ ...prev, [itemId]: val }));
    const actualNum = Number(quantities[itemId]) || 0;
    const dnNum = Number(val) || 0;
    if (Math.abs(actualNum - dnNum) > 0.0001) {
      setDiscrepancyTypes((prev) => {
        const cur = prev[itemId];
        if (!cur || (actualNum > dnNum && cur === "shortage") || (actualNum < dnNum && cur === "overage")) {
          return { ...prev, [itemId]: actualNum < dnNum ? "shortage" : "overage" };
        }
        return prev;
      });
    }
  };

  const lineStates = useMemo(() => {
    return items.map((item) => {
      const actualStr = (quantities[item.id] ?? "").trim();
      const dnStr = (dnQuantities[item.id] ?? "").trim();
      const actualNum = actualStr !== "" ? Number(actualStr) : 0;
      const dnNum = dnStr !== "" ? Number(dnStr) : actualNum;
      const active = actualNum > 0 || dnNum > 0;
      const variance = Number((actualNum - dnNum).toFixed(2));
      const hasVariance = active && Math.abs(variance) > 0.0001;
      const remaining = Math.max(Number(item.remainingQuantity ?? 0), 0);
      const exceeds = actualNum > remaining;
      return {
        item,
        actualStr,
        dnStr,
        actualNum,
        dnNum,
        active,
        variance,
        hasVariance,
        remaining,
        exceeds,
      };
    });
  }, [items, quantities, dnQuantities]);

  const activeLines = lineStates.filter((l) => l.active);
  const discrepantLines = lineStates.filter((l) => l.hasVariance);
  const missingDiscrepancyInfo = discrepantLines.some(
    (l) => !discrepancyTypes[l.item.id] || !(discrepancyNotes[l.item.id] || "").trim()
  );
  const hasOverReceipt = lineStates.some((l) => l.exceeds);
  const totalEntered = useMemo(
    () => lineStates.reduce((s, l) => s + l.actualNum, 0),
    [lineStates]
  );

  const receiveMutation = useMutation({
    mutationFn: async () => {
      if (activeLines.length === 0) throw new Error(t("receive_po.errors.enter_at_least_one"));
      if (!warehouseId) throw new Error(t("receive_po.errors.choose_warehouse"));
      if (missingDiscrepancyInfo) throw new Error(t("receive_po.discrepancy.missing_details"));

      const lines = activeLines.map((l) => ({
        poItemId: l.item.id,
        quantity: l.actualNum.toFixed(2),
        dnQuantity: l.dnNum.toFixed(2),
        discrepancyType: l.hasVariance ? discrepancyTypes[l.item.id] : null,
        discrepancyNotes: l.hasVariance ? (discrepancyNotes[l.item.id] || "").trim() : null,
      }));

      const res = await apiRequest("POST", `/api/purchase-orders/${po.id}/receipts`, {
        warehouseId,
        arrivalDate,
        deliveryInvoiceNumber: invoiceNumber || null,
        deliveryNoteId: deliveryNote?.id ?? null,
        discrepancyEvidenceId: discrepantLines.length > 0 ? (evidenceDoc?.id ?? null) : null,
        lines,
      });
      return await res.json();
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/purchase-orders", po.id] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "purchase-orders"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "deliveries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "stock-balances"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "stock-movements"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "stock-insights"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "stock-activity"] });

      const desc =
        data.discrepancies?.length > 0
          ? t("receive_po.toasts.discrepancy_recorded", { count: data.discrepancies.length })
          : data.overReceived?.length > 0
            ? t("receive_po.toasts.over_received_alert", { items: data.overReceived.join(", ") })
            : t("receive_po.toasts.stock_updated");

      toast({
        title: t("receive_po.toasts.received_title", { shipmentNumber: data.shipmentNumber }),
        description: desc,
      });
      onOpenChange(false);
    },
    onError: (e: any) => {
      let msg = e?.message || t("receive_po.errors.generic");
      const match = msg.match(/^\d+:\s*(\{.*\})$/);
      if (match) {
        try {
          const parsed = JSON.parse(match[1]);
          msg = parsed.details || parsed.error || msg;
        } catch {
          // keep original
        }
      }
      toast({ title: t("receive_po.errors.receive_title"), description: msg, variant: "destructive" });
    },
  });

  const fillRemaining = () => {
    const next: Record<string, string> = {};
    for (const i of items) {
      const remaining = Math.max(Number(i.remainingQuantity ?? 0), 0);
      if (remaining > 0) next[i.id] = remaining.toFixed(2);
    }
    setQuantities(next);
    setDnQuantities(next);
    setDnTouched({});
    setDiscrepancyTypes({});
    setDiscrepancyNotes({});
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-6xl max-h-[92vh] overflow-y-auto rounded-2xl">
          <DialogHeader className="text-end">
            <DialogTitle className="flex items-center gap-2 text-lg font-black">
              <PackageCheck className="w-5 h-5 text-primary" />
              {t("receive_po.title")}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {po?.poNumber} · {po?.supplierName}
            </DialogDescription>
          </DialogHeader>

          {!po?.isReceivable ? (
            <div className="py-10 flex flex-col items-center gap-3 text-center">
              <AlertTriangle className="w-10 h-10 text-amber-500" />
              <p className="font-black">{t("receive_po.cannot_receive")}</p>
              <p className="text-sm text-muted-foreground">
                {t("receive_po.status_requires_approval", { status: po?.status })}
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Shipment header */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold flex items-center gap-1.5">
                    <Warehouse className="w-3.5 h-3.5" />
                    {t("receive_po.receiving_warehouse")} <span className="text-destructive">*</span>
                  </Label>
                  <Select value={warehouseId} onValueChange={setWarehouseId}>
                    <SelectTrigger className="h-10 rounded-xl">
                      <SelectValue placeholder={t("receive_po.choose_warehouse")} />
                    </SelectTrigger>
                    <SelectContent>
                      {warehouses.map((w) => (
                        <SelectItem key={w.id} value={w.id}>
                          {w.name}
                          {w.isDefault ? t("receive_po.default_suffix") : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs font-bold">
                    {t("receive_po.arrival_date")} <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    type="date"
                    value={arrivalDate}
                    onChange={(e) => setArrivalDate(e.target.value)}
                    className="h-10 rounded-xl"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs font-bold">{t("receive_po.supplier_invoice_number")}</Label>
                  <Input
                    value={invoiceNumber}
                    onChange={(e) => setInvoiceNumber(e.target.value)}
                    placeholder={t("receive_po.optional")}
                    className="h-10 rounded-xl"
                  />
                </div>
              </div>

              {/* Delivery note attachment */}
              <div className="space-y-1.5">
                <Label className="text-xs font-bold flex items-center gap-1.5">
                  <Paperclip className="w-3.5 h-3.5" />
                  {t("receive_po.delivery_note")}
                </Label>
                {deliveryNote ? (
                  <div className="flex items-center justify-between gap-3 border rounded-xl p-3 bg-muted/30">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-4 h-4 text-primary shrink-0" />
                      <span className="truncate text-xs font-bold">{deliveryNote.name}</span>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setDeliveryNote(null)}
                      className="h-8 text-destructive hover:bg-destructive/10 rounded-lg shrink-0"
                    >
                      <X className="w-4 h-4" />
                    </Button>
                  </div>
                ) : (
                  <>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".pdf,.jpg,.jpeg,.png,.webp,.heic"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) uploadToDeliveryFolder(file, "dn");
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      disabled={uploading}
                      onClick={() => fileInputRef.current?.click()}
                      className="h-10 rounded-xl w-full justify-start gap-2 text-xs font-bold text-muted-foreground"
                    >
                      {uploading ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          {t("receive_po.uploading")}
                        </>
                      ) : (
                        <>
                          <Upload className="w-4 h-4" />
                          {t("receive_po.upload_from_device")}
                        </>
                      )}
                    </Button>
                    <p className="text-[10px] text-muted-foreground">
                      {t("receive_po.saved_in_folder_hint")}
                    </p>
                  </>
                )}
              </div>

              {/* Lines */}
              <div className="flex items-center justify-between">
                <Label className="text-xs font-black">{t("receive_po.items_enter_actual")}</Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={fillRemaining}
                  className="rounded-xl font-bold text-[11px] h-8"
                >
                  {t("receive_po.fill_all_remaining")}
                </Button>
              </div>

              <div className="rounded-xl border border-border/60 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/30 hover:bg-muted/30">
                      <TableHead className="text-start text-[11px] font-black">{t("receive_po.table.item")}</TableHead>
                      <TableHead className="text-start text-[11px] font-black">{t("receive_po.table.unit")}</TableHead>
                      <TableHead className="text-start text-[11px] font-black">{t("receive_po.table.ordered")}</TableHead>
                      <TableHead className="text-start text-[11px] font-black">{t("receive_po.table.previously_received")}</TableHead>
                      <TableHead className="text-start text-[11px] font-black">{t("receive_po.table.remaining")}</TableHead>
                      <TableHead className="text-start text-[11px] font-black w-[125px]">{t("receive_po.table.dn_qty")}</TableHead>
                      <TableHead className="text-start text-[11px] font-black w-[125px]">{t("receive_po.table.arrived_now")}</TableHead>
                      <TableHead className="text-start text-[11px] font-black w-[90px]">{t("receive_po.table.variance")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {lineStates.map(({ item, remaining, exceeds, variance, hasVariance }) => (
                      <Fragment key={item.id}>
                        <TableRow
                          className={cn(
                            "hover:bg-muted/20",
                            hasVariance && "bg-rose-50/40 dark:bg-rose-950/15"
                          )}
                        >
                          <TableCell className="min-w-[160px]">
                            <span className="font-bold text-xs">
                              {item.materialName || item.itemDescription}
                            </span>
                          </TableCell>
                          <TableCell className="text-xs">{item.unit}</TableCell>
                          <TableCell className="text-xs font-bold">{num(item.orderedQuantity)}</TableCell>
                          <TableCell className="text-xs text-emerald-600 font-bold">
                            {num(item.receivedQuantity)}
                          </TableCell>
                          <TableCell
                            className={cn(
                              "text-xs font-black",
                              remaining > 0 ? "text-amber-600" : "text-muted-foreground"
                            )}
                          >
                            {num(remaining)}
                          </TableCell>
                          <TableCell>
                            <Input
                              type="number"
                              min="0"
                              step="0.01"
                              inputMode="decimal"
                              value={dnQuantities[item.id] ?? ""}
                              onChange={(e) => handleDnChange(item.id, e.target.value)}
                              placeholder="0.00"
                              className={cn(
                                "h-9 rounded-lg text-xs",
                                hasVariance && "border-rose-400 focus-visible:ring-rose-400"
                              )}
                            />
                          </TableCell>
                          <TableCell>
                            <Input
                              type="number"
                              min="0"
                              step="0.01"
                              inputMode="decimal"
                              value={quantities[item.id] ?? ""}
                              onChange={(e) => handleActualChange(item.id, e.target.value)}
                              placeholder="0.00"
                              className={cn(
                                "h-9 rounded-lg text-xs font-bold",
                                exceeds && "border-amber-500 focus-visible:ring-amber-500",
                                hasVariance && "border-rose-500 focus-visible:ring-rose-500"
                              )}
                            />
                            {exceeds && (
                              <span className="text-[10px] font-bold text-amber-600 mt-1 block">
                                {t("receive_po.table.exceeds_remaining")}
                              </span>
                            )}
                          </TableCell>
                          <TableCell>
                            {hasVariance ? (
                              <Badge
                                className={cn(
                                  "rounded-full border-none text-[10px] font-black tabular-nums",
                                  variance < 0
                                    ? "bg-destructive/15 text-destructive"
                                    : "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
                                )}
                              >
                                {variance > 0 ? `+${num(variance)}` : num(variance)}
                              </Badge>
                            ) : (
                              <span className="text-[11px] text-muted-foreground">—</span>
                            )}
                          </TableCell>
                        </TableRow>

                        {hasVariance && (
                          <TableRow className="bg-rose-50/60 dark:bg-rose-950/25 hover:bg-rose-50/60 dark:hover:bg-rose-950/25">
                            <TableCell colSpan={8} className="py-2.5 px-4">
                              <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
                                <div className="md:col-span-4 space-y-1">
                                  <Label className="text-[10px] font-black text-destructive">
                                    {t("receive_po.discrepancy.type_label")} *
                                  </Label>
                                  <Select
                                    value={discrepancyTypes[item.id] ?? ""}
                                    onValueChange={(val) =>
                                      setDiscrepancyTypes((prev) => ({ ...prev, [item.id]: val as DiscrepancyType }))
                                    }
                                  >
                                    <SelectTrigger className="h-9 rounded-lg text-xs bg-background">
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      {DISCREPANCY_TYPES.map((dt) => (
                                        <SelectItem key={dt} value={dt} className="text-xs">
                                          {enumText("discrepancy_type", dt)}
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                </div>
                                <div className="md:col-span-8 space-y-1">
                                  <Label className="text-[10px] font-black text-destructive">
                                    {t("receive_po.discrepancy.notes_label")} *
                                  </Label>
                                  <Input
                                    value={discrepancyNotes[item.id] ?? ""}
                                    onChange={(e) =>
                                      setDiscrepancyNotes((prev) => ({ ...prev, [item.id]: e.target.value }))
                                    }
                                    placeholder={t("receive_po.discrepancy.notes_placeholder")}
                                    className={cn(
                                      "h-9 rounded-lg text-xs bg-background",
                                      !(discrepancyNotes[item.id] || "").trim() && "border-destructive/50"
                                    )}
                                  />
                                </div>
                              </div>
                            </TableCell>
                          </TableRow>
                        )}
                      </Fragment>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {discrepantLines.length > 0 && (
                <div className="rounded-xl border border-destructive/35 bg-destructive/5 p-3.5 space-y-3">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-destructive shrink-0 mt-0.5" />
                    <p className="text-xs font-bold text-destructive leading-relaxed">
                      {t("receive_po.discrepancy.banner", { count: discrepantLines.length })}
                    </p>
                  </div>

                  {/* Optional proof photo / signed DN upload */}
                  <div className="space-y-1.5 pt-1 border-t border-destructive/15">
                    <Label className="text-[11px] font-bold flex items-center gap-1.5 text-foreground/85">
                      <Camera className="w-3.5 h-3.5 text-destructive" />
                      {t("receive_po.discrepancy.evidence_label")}
                    </Label>
                    {evidenceDoc ? (
                      <div className="flex items-center justify-between gap-3 border border-destructive/25 rounded-xl p-2.5 bg-background">
                        <div className="flex items-center gap-2 min-w-0">
                          <FileText className="w-4 h-4 text-destructive shrink-0" />
                          <span className="truncate text-xs font-bold">{evidenceDoc.name}</span>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setEvidenceDoc(null)}
                          className="h-7 text-destructive hover:bg-destructive/10 rounded-lg shrink-0"
                        >
                          <X className="w-4 h-4" />
                        </Button>
                      </div>
                    ) : (
                      <>
                        <input
                          ref={evidenceInputRef}
                          type="file"
                          accept=".pdf,.jpg,.jpeg,.png,.webp,.heic"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) uploadToDeliveryFolder(file, "evidence");
                          }}
                        />
                        <Button
                          type="button"
                          variant="outline"
                          disabled={uploadingEvidence}
                          onClick={() => evidenceInputRef.current?.click()}
                          className="h-9 rounded-xl w-full justify-start gap-2 text-xs font-bold bg-background border-destructive/30 text-foreground/80 hover:border-destructive"
                        >
                          {uploadingEvidence ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              {t("receive_po.uploading")}
                            </>
                          ) : (
                            <>
                              <Upload className="w-4 h-4 text-destructive" />
                              {t("receive_po.discrepancy.upload_evidence")}
                            </>
                          )}
                        </Button>
                        <p className="text-[10px] text-muted-foreground">
                          {t("receive_po.discrepancy.evidence_hint")}
                        </p>
                      </>
                    )}
                  </div>
                </div>
              )}

              {hasOverReceipt && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-50 dark:bg-amber-900/10 p-3 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <p className="text-xs text-amber-800 dark:text-amber-300">
                    {t("receive_po.over_receipt_warning")}
                  </p>
                </div>
              )}
            </div>
          )}

          <DialogFooter className="flex-row-reverse justify-start gap-2 sm:justify-start">
            <Button
              onClick={() => receiveMutation.mutate()}
              disabled={
                receiveMutation.isPending ||
                activeLines.length === 0 ||
                !warehouseId ||
                !po?.isReceivable ||
                missingDiscrepancyInfo
              }
              className="rounded-xl font-bold gap-2"
            >
              <PackageCheck className="w-4 h-4" />
              {receiveMutation.isPending ? t("receive_po.submitting") : t("receive_po.submit_action")}
            </Button>
            <Button variant="outline" onClick={() => onOpenChange(false)} className="rounded-xl font-bold">
              {t("receive_po.cancel")}
            </Button>
            {totalEntered > 0 && (
              <Badge variant="secondary" className="rounded-full font-bold text-[11px] self-center me-auto">
                {t("receive_po.total_entered", { count: totalEntered })}
              </Badge>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
