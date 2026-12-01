import { useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DollarSign, FileText, Calendar, Building2, Percent, CheckCircle2, Paperclip, X, Upload, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { useSystemVatRate } from "@/components/payments/payments-common";
import { ProjectStorageModal } from "@/components/ProjectStorageModal";
import { DOCUMENT_TYPE_INFO, formatBilingualFolderName } from "@shared/document-metadata";
import type { Supplier, Document } from "@shared/schema";

interface QuotationItemInput {
  rfqItemId?: string;
  materialId?: string;
  itemName?: string;
  itemDescription: string;
  quantity: number;
  unit: string;
  unitPrice: string;
  totalPrice: number;
  notes?: string;
}

interface QuotationFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  rfqId?: string; // Pre-selected RFQ
  supplierId?: string; // Pre-selected Supplier
}

export function QuotationFormDialog({
  open,
  onOpenChange,
  projectId,
  rfqId: initialRfqId,
  supplierId: initialSupplierId,
}: QuotationFormDialogProps) {
  const { t, i18n } = useTranslation("procurement");
  const isAr = (i18n.language || "ar").startsWith("ar");
  const systemVatRate = useSystemVatRate(15);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: workflowPerms } = useQuery<
    Record<string, { allowed: boolean; hasConfig: boolean; assignedMembers: { id: string; name: string }[] }>
  >({
    queryKey: ["/api/projects", projectId, "workflow-permissions"],
    enabled: !!projectId,
  });

  const canSubmitQuote = !workflowPerms?.quote_submit?.hasConfig || workflowPerms.quote_submit.allowed;
  const quoteSubmitters = workflowPerms?.quote_submit?.assignedMembers?.map((m) => m.name).join("، ");

  const [selectedRfqId, setSelectedRfqId] = useState<string>(initialRfqId || "");
  const [selectedSupplierId, setSelectedSupplierId] = useState<string>(initialSupplierId || "");
  const [quotationNumber, setQuotationNumber] = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [paymentTerms, setPaymentTerms] = useState("30 days from receipt and inspection");
  const [deliveryTerms, setDeliveryTerms] = useState("Delivery to project site");
  const [leadTimeDays, setLeadTimeDays] = useState("7");
  const [taxRate, setTaxRate] = useState("15"); // 15% VAT default
  const [discountAmount, setDiscountAmount] = useState("0");
  const [notes, setNotes] = useState("");
  const [attachedDoc, setAttachedDoc] = useState<Document | null>(null);
  const [storageOpen, setStorageOpen] = useState(false);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleDirectUpload = async (file: File) => {
    setUploadingDoc(true);
    try {
      const folderRes = await apiRequest("GET", `/api/projects/${projectId}/storage-folder/quotation`);
      const folder = await folderRes.json();

      const urlRes = await apiRequest("POST", "/api/uploads/request-url", {
        name: file.name,
        size: file.size,
        contentType: file.type || "application/octet-stream",
        folder: folder?.id || undefined,
        projectId,
      });
      const { uploadURL, objectPath } = await urlRes.json();

      const put = await fetch(uploadURL, {
        method: "PUT",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      });
      if (!put.ok) {
        throw new Error(isAr ? "فشل رفع الملف إلى التخزين السحابي" : "Failed to upload file");
      }

      const sizeLabel =
        file.size >= 1024 * 1024
          ? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
          : `${Math.max(1, Math.round(file.size / 1024))} KB`;

      const info = DOCUMENT_TYPE_INFO.quotation;
      const docRes = await apiRequest("POST", "/api/documents", {
        projectId,
        folderId: folder?.id || undefined,
        name: file.name,
        fileName: file.name,
        type: (file.name.split(".").pop() || "FILE").toUpperCase(),
        category: info.category,
        size: sizeLabel,
        fileData: objectPath,
        fileUrl: objectPath,
        tags: [info.labelAr],
        metadata: {
          origin: {
            module: info.module,
            docType: "quotation",
            folderPath: info.folderPath,
            autoManaged: false,
          },
          usages: [],
        },
      });
      const doc = await docRes.json();
      setAttachedDoc(doc);
      queryClient.invalidateQueries({ queryKey: [`/api/projects/${projectId}/storage`] });
      const displayFolderName = formatBilingualFolderName(
        folder?.name || info.folderPath[info.folderPath.length - 1],
        isAr ? "ar" : "en",
      );
      toast({
        title: isAr ? "تم رفع عرض السعر" : "Quotation uploaded",
        description: isAr
          ? `تم حفظ الملف تلقائياً في مجلد «${displayFolderName}»`
          : `Saved automatically to "${displayFolderName}"`,
      });
    } catch (e: any) {
      toast({
        title: isAr ? "فشل رفع الملف" : "Upload failed",
        description: e?.message || (isAr ? "تعذر رفع مستند عرض السعر" : "Could not upload quotation document"),
        variant: "destructive",
      });
    } finally {
      setUploadingDoc(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const [quoteItems, setQuoteItems] = useState<QuotationItemInput[]>([]);

  // Fetch RFQs for project
  const { data: rfqs = [] } = useQuery<any[]>({
    queryKey: ["/api/projects", projectId, "rfqs"],
    enabled: open && !!projectId,
  });

  // Fetch specific RFQ details to get its items
  const { data: currentRfq } = useQuery<any>({
    queryKey: ["/api/rfqs", selectedRfqId],
    enabled: open && !!selectedRfqId,
  });

  // Fetch Suppliers for project
  const { data: suppliers = [] } = useQuery<Supplier[]>({
    queryKey: ["/api/suppliers", { projectId }],
    enabled: open && !!projectId,
  });

  useEffect(() => {
    if (initialRfqId) setSelectedRfqId(initialRfqId);
    if (initialSupplierId) setSelectedSupplierId(initialSupplierId);
  }, [initialRfqId, initialSupplierId, open]);

  // When RFQ changes or is loaded, initialize quote items
  useEffect(() => {
    if (currentRfq && Array.isArray(currentRfq.items)) {
      setQuoteItems(
        currentRfq.items.map((item: any) => ({
          rfqItemId: item.id,
          materialId: item.materialId || undefined,
          itemName: item.itemName || "",
          itemDescription: item.itemDescription,
          quantity: Number(item.quantity) || 1,
          unit: item.unit || "pcs",
          unitPrice: "0",
          totalPrice: 0,
          notes: "",
        }))
      );
    }
  }, [currentRfq]);

  const handlePriceChange = (index: number, priceStr: string) => {
    const price = parseFloat(priceStr) || 0;
    setQuoteItems((prev) => {
      const updated = [...prev];
      updated[index] = {
        ...updated[index],
        unitPrice: priceStr,
        totalPrice: price * updated[index].quantity,
      };
      return updated;
    });
  };

  // Calculations
  const subtotal = quoteItems.reduce((sum, item) => sum + (item.totalPrice || 0), 0);
  const discount = parseFloat(discountAmount) || 0;
  const taxableAmount = Math.max(0, subtotal - discount);
  const tax = taxableAmount * ((parseFloat(taxRate) || 0) / 100);
  const grandTotal = taxableAmount + tax;

  const createQuotationMutation = useMutation({
    mutationFn: async () => {
      if (!selectedRfqId) throw new Error("Please select an RFQ");
      if (!selectedSupplierId) throw new Error("Please select a supplier");
      if (quoteItems.length === 0) throw new Error("The RFQ has no items");
      if (!attachedDoc?.id) {
        throw new Error("مستند عرض المورد مطلوب. أرفق ملف العرض قبل الحفظ.");
      }

      const payload = {
        rfqId: selectedRfqId,
        supplierId: selectedSupplierId,
        quotationNumber: quotationNumber || `QUOT-${Date.now().toString().slice(-4)}`,
        submissionDate: new Date().toISOString().split("T")[0],
        validUntil: validUntil || null,
        subtotal: subtotal.toFixed(2),
        taxAmount: tax.toFixed(2),
        discountAmount: discount.toFixed(2),
        totalAmount: grandTotal.toFixed(2),
        paymentTerms,
        deliveryTerms,
        leadTimeDays: parseInt(leadTimeDays) || null,
        notes: notes || null,
        documentId: attachedDoc.id,
        items: quoteItems.map((i) => ({
          rfqItemId: i.rfqItemId,
          materialId: i.materialId,
          itemDescription: [i.itemName, i.itemDescription].filter(Boolean).join(" - "),
          quantity: i.quantity.toString(),
          unit: i.unit || "pcs",
          unitPrice: (parseFloat(i.unitPrice) || 0).toFixed(2),
          totalPrice: (i.totalPrice || 0).toFixed(2),
          notes: i.notes || null,
        })),
      };

      const res = await apiRequest("POST", `/api/rfqs/${selectedRfqId}/quotations`, payload);
      return await res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/rfqs", selectedRfqId, "quotations"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "quotations"] });
      queryClient.invalidateQueries({ queryKey: ["/api/projects", projectId, "rfqs"] });
      queryClient.invalidateQueries({ queryKey: [`/api/projects/${projectId}/storage`] });
      toast({
        title: t("quotation.toasts.save_success_title"),
        description: t("quotation.toasts.save_success_desc"),
      });
      onOpenChange(false);
    },
    onError: (err: any) => {
      toast({
        title: t("quotation.toasts.error_title"),
        description: err.message || t("quotation.toasts.save_error_desc"),
        variant: "destructive",
      });
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] flex flex-col p-0 rounded-2xl overflow-hidden">
        <DialogHeader className="p-6 pb-4 border-b shrink-0">
          <DialogTitle className="text-xl font-bold flex items-center gap-2">
            <DollarSign className="w-5 h-5 text-amber-600" />
            {t("quotation.modal_title")}
          </DialogTitle>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Header Info */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Select RFQ */}
            <div className="space-y-2">
              <Label className="font-bold text-sm">
                {t("quotation.linked_rfq")} <span className="text-destructive">*</span>
              </Label>
              <Select value={selectedRfqId} onValueChange={setSelectedRfqId}>
                <SelectTrigger className="h-11 rounded-xl">
                  <SelectValue placeholder={t("quotation.select_rfq_placeholder")} />
                </SelectTrigger>
                <SelectContent>
                  {rfqs.map((rfq) => (
                    <SelectItem key={rfq.id} value={rfq.id}>
                      {rfq.rfqNumber} - {rfq.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Select Supplier */}
            <div className="space-y-2">
              <Label className="font-bold text-sm">
                {t("quotation.quoting_supplier")} <span className="text-destructive">*</span>
              </Label>
              <Select value={selectedSupplierId} onValueChange={setSelectedSupplierId}>
                <SelectTrigger className="h-11 rounded-xl">
                  <SelectValue placeholder={t("quotation.select_supplier_placeholder")} />
                </SelectTrigger>
                <SelectContent>
                  {suppliers.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      <span className="flex items-center gap-1.5">
                        {s.supplierName}
                        {(s as any).isApproved && (
  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 fill-emerald-500/10 shrink-0" />
)}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Quotation Number */}
            <div className="space-y-2">
              <Label className="font-bold text-sm">{t("quotation.quote_number")}</Label>
              <Input
                placeholder={t("quotation.quote_number_placeholder")}
                value={quotationNumber}
                onChange={(e) => setQuotationNumber(e.target.value)}
                className="h-11 rounded-xl"
              />
            </div>

            {/* Valid Until */}
            <div className="space-y-2">
              <Label className="font-bold text-sm flex items-center gap-1.5">
                <Calendar className="w-4 h-4 text-muted-foreground" />
                {t("quotation.valid_until")}
              </Label>
              <Input
                type="date"
                value={validUntil}
                onChange={(e) => setValidUntil(e.target.value)}
                className="h-11 rounded-xl"
              />
            </div>

            {/* Terms */}
            <div className="space-y-2">
              <Label className="font-bold text-sm">{t("quotation.payment_terms")}</Label>
              <Input
                value={paymentTerms}
                onChange={(e) => setPaymentTerms(e.target.value)}
                className="h-11 rounded-xl text-xs"
              />
            </div>

            <div className="space-y-2">
              <Label className="font-bold text-sm">{t("quotation.delivery_terms")}</Label>
              <Input
                value={deliveryTerms}
                onChange={(e) => setDeliveryTerms(e.target.value)}
                className="h-11 rounded-xl text-xs"
              />
            </div>

            <div className="space-y-2">
              <Label className="font-bold text-sm">{t("quotation.lead_time_days")}</Label>
              <Input
                type="number"
                min="0"
                value={leadTimeDays}
                onChange={(e) => setLeadTimeDays(e.target.value)}
                className="h-11 rounded-xl"
              />
            </div>
          </div>

          {/* Supplier Quotation Document */}
          <div className="space-y-2">
            <Label className="font-bold text-sm flex items-center gap-1.5">
              <Paperclip className="w-4 h-4 text-muted-foreground" />
              {t("quotation.attachment_label")}
              <span className="text-destructive">*</span>
              {!attachedDoc && (
                <span className="text-[11px] font-normal text-destructive">— {t("quotation.required_badge")}</span>
              )}
            </Label>
            {attachedDoc ? (
              <div className="flex items-center justify-between gap-3 border rounded-xl p-3 bg-slate-50 dark:bg-slate-900/40">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="w-4 h-4 text-primary shrink-0" />
                  <span className="truncate text-xs font-bold">
                    {(attachedDoc as any).fileName || attachedDoc.name}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 rounded-lg"
                  onClick={() => setAttachedDoc(null)}
                >
                  <X className="w-4 h-4" />
                </Button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.xls,.xlsx,.doc,.docx"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleDirectUpload(file);
                  }}
                />
                <Button
                  type="button"
                  variant="default"
                  disabled={uploadingDoc}
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full h-11 rounded-xl gap-2 text-xs font-bold"
                >
                  {uploadingDoc ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                  {uploadingDoc
                    ? (isAr ? "جاري الرفع..." : "Uploading...")
                    : (isAr ? "رفع مباشر من الجهاز" : "Upload from Device")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={uploadingDoc}
                  onClick={() => setStorageOpen(true)}
                  className="w-full h-11 rounded-xl border-dashed gap-2 text-xs font-bold"
                >
                  <Paperclip className="w-4 h-4" />
                  {t("quotation.attach_from_storage")}
                </Button>
              </div>
            )}
          </div>

          {/* Pricing Items Table */}
          <div className="space-y-3 pt-2">
            <Label className="font-bold text-base flex items-center gap-2">
              <DollarSign className="w-4 h-4 text-amber-600" />
              {t("quotation.item_pricing")}
            </Label>

            {quoteItems.length === 0 ? (
              <div className="text-center p-6 border border-dashed rounded-xl text-muted-foreground text-xs">
                {t("quotation.select_rfq_first")}
              </div>
            ) : (
              <div className="border rounded-xl overflow-hidden bg-white dark:bg-slate-950">
                <table className="w-full text-end text-xs">
                  <thead className="bg-slate-100 dark:bg-slate-900 border-b font-bold text-slate-700 dark:text-slate-300">
                    <tr>
                      <th className="p-3">#</th>
                      <th className="p-3">{t("quotation.table.desc_spec")}</th>
                      <th className="p-3">{t("quotation.table.qty")}</th>
                      <th className="p-3 w-32">{t("quotation.table.unit_price")}</th>
                      <th className="p-3 w-32">{t("quotation.table.total")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {quoteItems.map((item, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/50 dark:hover:bg-slate-900/50">
                        <td className="p-3 font-semibold text-muted-foreground">{idx + 1}</td>
                        <td className="p-3 font-medium text-slate-800 dark:text-slate-200">
                          <div className="font-bold">{item.itemName || item.itemDescription}</div>
                          {item.itemName && item.itemDescription && (
                            <div className="text-[11px] text-muted-foreground font-normal">{item.itemDescription}</div>
                          )}
                        </td>
                        <td className="p-3">
                          <span className="font-bold">{item.quantity}</span> {item.unit}
                        </td>
                        <td className="p-3">
                          <Input
                            type="number"
                            min="0"
                            step="any"
                            value={item.unitPrice}
                            onChange={(e) => handlePriceChange(idx, e.target.value)}
                            className="h-8 rounded-lg text-xs font-bold text-start bg-slate-50 dark:bg-slate-900"
                          />
                        </td>
                        <td className="p-3 font-bold text-emerald-600 dark:text-emerald-400">
                          {item.totalPrice.toLocaleString("en-US", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Financial Summary Card */}
          <div className="bg-slate-50 dark:bg-slate-900/40 p-4 rounded-xl border space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div>
                <Label className="text-xs mb-1 block">{t("quotation.discount_label")}</Label>
                <Input
                  type="number"
                  min="0"
                  step="any"
                  value={discountAmount}
                  onChange={(e) => setDiscountAmount(e.target.value)}
                  className="h-8 rounded-lg text-xs bg-white dark:bg-slate-950"
                />
              </div>

              <div>
                <Label className="text-xs mb-1 block">{t("quotation.vat_rate_label")}</Label>
                <Select
                  value={Number(taxRate) > 0 ? "applied" : "not_applied"}
                  onValueChange={(v) => setTaxRate(v === "applied" ? String(systemVatRate) : "0")}
                >
                  <SelectTrigger className="h-8 rounded-lg text-xs bg-white dark:bg-slate-950">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="applied">
                      {isAr
                        ? `مطبقة (${Number(taxRate) > 0 ? Number(taxRate) : systemVatRate}%)`
                        : `Applied (${Number(taxRate) > 0 ? Number(taxRate) : systemVatRate}%)`}
                    </SelectItem>
                    <SelectItem value="not_applied">{isAr ? "غير مطبقة (0%)" : "Not Applied (0%)"}</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col justify-end space-y-1 text-start">
                <div className="flex justify-between text-muted-foreground">
                  <span>{t("quotation.subtotal")}</span>
                  <span className="font-semibold">{subtotal.toFixed(2)} SAR</span>
                </div>
                {discount > 0 && (
                  <div className="flex justify-between text-amber-600">
                    <span>{t("quotation.discount")}</span>
                    <span className="font-semibold">-{discount.toFixed(2)} SAR</span>
                  </div>
                )}
                <div className="flex justify-between text-muted-foreground">
                  <span>{t("quotation.tax", { rate: taxRate })}</span>
                  <span className="font-semibold">+{tax.toFixed(2)} SAR</span>
                </div>
                <div className="flex justify-between font-bold text-base text-primary border-t pt-1">
                  <span>{t("quotation.grand_total")}</span>
                  <span>{grandTotal.toFixed(2)} SAR</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <DialogFooter className="p-6 pt-4 border-t shrink-0 gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            className="rounded-xl font-bold"
          >
            {t("quotation.cancel")}
          </Button>
          <Button
            type="button"
            onClick={() => createQuotationMutation.mutate()}
            disabled={createQuotationMutation.isPending || !attachedDoc || !canSubmitQuote}
            title={
              !canSubmitQuote
                ? `تسجيل عروض الأسعار مخصص للأعضاء: ${quoteSubmitters || "أعضاء محددين"}`
                : !attachedDoc
                ? t("quotation.attach_supplier_first")
                : undefined
            }
            className="rounded-xl font-bold gap-2 bg-amber-600 hover:bg-amber-700 text-white disabled:opacity-50"
          >
            {createQuotationMutation.isPending ? t("quotation.saving") : t("quotation.save_quote")}
          </Button>
        </DialogFooter>
      </DialogContent>

      <ProjectStorageModal
        projectId={projectId}
        isOpen={storageOpen}
        onClose={() => setStorageOpen(false)}
        onSelect={(selections) => {
          if (selections[0]) setAttachedDoc(selections[0].document);
          setStorageOpen(false);
        }}
        skipLabels
      />
    </Dialog>
  );
}
