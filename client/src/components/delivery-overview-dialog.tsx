import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Truck, Paperclip, FileSpreadsheet, ChevronRight, X, AlertTriangle, Camera, CheckCircle2, Printer } from "lucide-react";
import { enumText } from "@/lib/enums";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { formatGMT3, cn } from "@/lib/utils";

interface DeliveryOverviewDialogProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  delivery: any;
  onPreviewAttachment?: (attachment: any) => void;
  canResolveDiscrepancy?: boolean;
  onResolveDiscrepancy?: (delivery: any) => void;
  onPrintDiscrepancyReport?: (delivery: any) => void;
}

export function DeliveryOverviewDialog({
  isOpen,
  onOpenChange,
  delivery,
  onPreviewAttachment,
  canResolveDiscrepancy,
  onResolveDiscrepancy,
  onPrintDiscrepancyReport,
}: DeliveryOverviewDialogProps) {
  if (!delivery) return null;

  const hasAnyDiscrepancy =
    Boolean(delivery.hasDiscrepancy) ||
    (delivery.items ?? []).some(
      (it: any) => it.dnQuantity != null && Math.abs(Number(it.arrivalQuantity) - Number(it.dnQuantity)) > 0.0001
    );

  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl rounded-[1.5rem] overflow-hidden p-0 border-none shadow-2xl bg-white dark:bg-background [&>button]:hidden">
        {/* Manual Close Button - Premium Style */}
        <button
          onClick={() => onOpenChange(false)}
          className="absolute top-5 end-5 z-[100] w-10 h-10 flex items-center justify-center rounded-full bg-muted/50 hover:bg-muted transition-all duration-300 text-muted-foreground hover:text-foreground group active:scale-90"
        >
          <X className="w-5 h-5 group-hover:rotate-90 transition-transform duration-300" />
        </button>

        {/* Premium Background Elements */}
        <div className="absolute top-0 right-0 w-64 h-64 bg-primary/5 rounded-full blur-3xl -translate-y-1/2 translate-x-1/2" />
        <div className="absolute bottom-0 left-0 w-48 h-48 bg-primary/5 rounded-full blur-3xl translate-y-1/2 -translate-x-1/2" />
        
        <DialogHeader className="p-8 pb-4 relative z-10">
          <div className="flex items-center gap-5">
            <div className="w-16 h-16 bg-primary rounded-2xl flex items-center justify-center text-primary-foreground shadow-xl shadow-primary/30 rotate-3 group-hover:rotate-0 transition-transform duration-500">
              <Truck className="w-8 h-8" />
            </div>
            <div className="flex-grow text-start">
              <div className="flex items-center gap-2 mb-1">
                <div className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
                <span className="text-[10px] font-black uppercase tracking-[0.2em] text-primary">Delivery Overview</span>
              </div>
              <DialogTitle className="text-2xl font-black tracking-tighter text-foreground uppercase leading-none mb-1 flex items-center gap-2 flex-wrap">
                <span className={cn(delivery.status === "cancelled" && "line-through opacity-60")}>
                  {delivery.shipmentNumber}
                </span>
                {delivery.status === "cancelled" && (
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-destructive/15 text-destructive text-[10px] font-black tracking-normal">
                    ملغي · Cancelled
                  </span>
                )}
              </DialogTitle>
              <DialogDescription className="text-xs font-bold text-muted-foreground uppercase tracking-widest opacity-60">
                {delivery.supplier}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="px-8 pb-6 relative z-10">
          {delivery.status === "cancelled" && (
            <div className="mb-4 rounded-2xl border border-destructive/30 bg-destructive/5 p-3.5 text-xs space-y-1">
              <p className="font-black text-destructive">تم إلغاء هذا التوريد وعكس حركته المخزنية</p>
              {delivery.cancellationReason && (
                <p className="text-foreground/80">السبب: {delivery.cancellationReason}</p>
              )}
              {(delivery.cancelledByName || delivery.cancelledAt) && (
                <p className="text-[11px] text-muted-foreground">
                  {delivery.cancelledByName ? `بواسطة: ${delivery.cancelledByName}` : ""}
                  {delivery.cancelledByName && delivery.cancelledAt ? " · " : ""}
                  {delivery.cancelledAt ? formatGMT3(delivery.cancelledAt, "MMM d, yyyy HH:mm") : ""}
                </p>
              )}
            </div>
          )}

          {delivery.status !== "cancelled" && hasAnyDiscrepancy && (
            delivery.discrepancyStatus === "resolved" ? (
              <div className="mb-4 rounded-2xl border border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-900/15 p-3.5 text-xs space-y-1">
                <p className="font-black text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  تمت معالجة وإغلاق فرق الاستلام
                </p>
                {delivery.discrepancyResolutionAction && (
                  <p className="text-foreground/85">
                    <span className="font-bold">إجراء التسوية:</span>{" "}
                    {enumText("discrepancy_resolution_action", delivery.discrepancyResolutionAction)}
                  </p>
                )}
                {delivery.discrepancyResolutionNotes && (
                  <p className="text-muted-foreground">{delivery.discrepancyResolutionNotes}</p>
                )}
                {(delivery.discrepancyResolvedByName || delivery.discrepancyResolvedAt) && (
                  <p className="text-[11px] text-muted-foreground pt-0.5">
                    {delivery.discrepancyResolvedByName ? `بواسطة: ${delivery.discrepancyResolvedByName}` : ""}
                    {delivery.discrepancyResolvedByName && delivery.discrepancyResolvedAt ? " · " : ""}
                    {delivery.discrepancyResolvedAt ? formatGMT3(delivery.discrepancyResolvedAt, "MMM d, yyyy HH:mm") : ""}
                  </p>
                )}
              </div>
            ) : (
              <div className="mb-4 rounded-2xl border border-amber-500/40 bg-amber-50/70 dark:bg-amber-900/15 p-3.5 text-xs flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <p className="font-black text-amber-800 dark:text-amber-300">
                    توريد يحتوي على فرق مفتوح بين إيصال المورد والمستلم الفعلي
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    الكمية المستلمة فعليًا فقط هي المضافة للمخزون وأمر الشراء؛ وكمية الإيصال موثّقة أدناه للمطابقة المالية.
                  </p>
                </div>
              </div>
            )
          )}
          {/* Metadata Cards */}
          <div className="grid grid-cols-2 gap-2 mb-6">
            <div className="bg-muted/30 p-2.5 rounded-[1.5rem] border border-muted/50 backdrop-blur-sm group hover:border-primary/30 transition-colors">
              <span className="text-[8px] font-black uppercase tracking-[0.15em] text-muted-foreground block mb-0.5 opacity-60">
                Invoice Number
              </span>
              <span className="text-base font-mono font-black text-foreground tracking-tight">
                {delivery.deliveryInvoiceNumber || "---"}
              </span>
            </div>
            <div className="bg-muted/30 p-2.5 rounded-[1.5rem] border border-muted/50 backdrop-blur-sm group hover:border-primary/30 transition-colors">
              <span className="text-[8px] font-black uppercase tracking-[0.15em] text-muted-foreground block mb-0.5 opacity-60">
                Arrival Date
              </span>
              <span className="text-base font-black text-foreground tracking-tight">
                {formatGMT3(delivery.arrivalDate, "MMM d, yyyy")}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 mb-4 ms-1">
            <div className="w-2 h-2 rounded-full bg-primary/40" />
            <h3 className="text-[11px] font-black uppercase tracking-[0.25em] text-foreground/70">
              Composition List
            </h3>
          </div>

          {/* Scrollable Items Table */}
          <div className="border border-muted/50 rounded-[1.5rem] overflow-hidden shadow-xl bg-white dark:bg-muted/5 backdrop-blur-md">
            <div className="max-h-[400px] overflow-y-auto scrollbar-thin scrollbar-thumb-muted-foreground/20">
              <Table>
                <TableHeader className="bg-muted/50 sticky top-0 z-20 backdrop-blur-md">
                  <TableRow className="border-none hover:bg-transparent">
                    <TableHead className="py-4 ps-6 font-black uppercase text-[10px] tracking-[0.15em] text-muted-foreground">
                      Material
                    </TableHead>
                    {hasAnyDiscrepancy && (
                      <TableHead className="py-4 w-[95px] font-black uppercase text-[10px] tracking-[0.12em] text-center text-muted-foreground">
                        DN Qty
                      </TableHead>
                    )}
                    <TableHead className="py-4 w-[110px] font-black uppercase text-[10px] tracking-[0.15em] text-center text-muted-foreground">
                      {hasAnyDiscrepancy ? "Actual" : "Quantity"}
                    </TableHead>
                    {hasAnyDiscrepancy && (
                      <TableHead className="py-4 w-[85px] font-black uppercase text-[10px] tracking-[0.12em] text-center text-muted-foreground">
                        Diff
                      </TableHead>
                    )}
                    <TableHead className="py-4 w-[80px] font-black uppercase text-[10px] tracking-[0.15em] text-center text-muted-foreground">
                      Unit
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {delivery.items?.map((item: any) => {
                    const actual = Number(item.arrivalQuantity ?? 0);
                    const dn = item.dnQuantity != null ? Number(item.dnQuantity) : actual;
                    const diff = Number((actual - dn).toFixed(2));
                    const hasVar = Math.abs(diff) > 0.0001;
                    return (
                    <TableRow
                      key={item.id}
                      className={cn(
                        "border-muted/20 hover:bg-primary/5 transition-colors group/row",
                        hasVar && "bg-amber-50/40 dark:bg-amber-900/10"
                      )}
                    >
                      <TableCell className="py-2.5 ps-6">
                        <div className="flex flex-col">
                          <span className="font-black text-sm text-foreground group-hover/row:text-primary transition-colors uppercase tracking-tight">
                            {item.materialName}
                          </span>
                          {item.materialDescription && (
                            <span className="text-[10px] text-muted-foreground/60 font-bold uppercase tracking-widest mt-1">
                              {item.materialDescription}
                            </span>
                          )}
                          {hasVar && (item.discrepancyType || item.discrepancyNotes) && (
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                              {item.discrepancyType && (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-destructive/15 text-destructive font-bold text-[10px]">
                                  {enumText("discrepancy_type", item.discrepancyType)}
                                </span>
                              )}
                              {item.discrepancyNotes && (
                                <span className="text-muted-foreground font-medium">
                                  {item.discrepancyNotes}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </TableCell>
                      {hasAnyDiscrepancy && (
                        <TableCell className="py-2.5 text-center">
                          <span className="font-mono font-bold text-muted-foreground text-xs">
                            {dn}
                          </span>
                        </TableCell>
                      )}
                      <TableCell className="py-2.5 text-center">
                         <span className="font-mono font-black text-primary text-sm tracking-tighter">
                          {item.arrivalQuantity}
                        </span>
                      </TableCell>
                      {hasAnyDiscrepancy && (
                        <TableCell className="py-2.5 text-center">
                          {hasVar ? (
                            <span
                              className={cn(
                                "inline-flex items-center px-2 py-0.5 rounded-full font-mono font-black text-[11px]",
                                diff < 0
                                  ? "bg-destructive/15 text-destructive"
                                  : "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
                              )}
                            >
                              {diff > 0 ? `+${diff}` : diff}
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </TableCell>
                      )}
                      <TableCell className="py-2.5 text-center">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-muted/50 text-[8px] font-black text-muted-foreground uppercase tracking-widest">
                          {item.unit}
                        </span>
                      </TableCell>
                    </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </div>

          {/* Attachment Preview Section */}
          {delivery.attachment && (
            <div className="mt-6">
              <div
                className="group p-3 bg-primary/5 rounded-[1.5rem] border border-dashed border-primary/20 hover:border-primary hover:bg-primary/10 transition-all duration-300 cursor-pointer flex items-center justify-between"
                onClick={() => onPreviewAttachment?.(delivery.attachment)}
              >
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 bg-white dark:bg-background rounded-lg flex items-center justify-center border-none shadow-sm group-hover:bg-primary group-hover:text-white transition-all duration-300">
                    <Paperclip className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="text-[8px] font-black uppercase tracking-widest text-primary block mb-0.5">
                      Attached Document
                    </span>
                    <span className="font-black text-[11px] text-foreground uppercase tracking-tight truncate max-w-[200px] block">
                      {delivery.attachment.fileName || delivery.attachment.name || "View Document"}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-2 text-primary font-black text-[9px] uppercase tracking-widest me-1">
                  Preview
                  <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform rtl:rotate-180" />
                </div>
              </div>
            </div>
          )}

          {delivery.evidenceAttachment && (
            <div className="mt-3">
              <div
                className="group p-3 bg-amber-500/5 rounded-[1.5rem] border border-dashed border-amber-500/35 hover:border-amber-500 hover:bg-amber-500/10 transition-all duration-300 cursor-pointer flex items-center justify-between"
                onClick={() => onPreviewAttachment?.(delivery.evidenceAttachment)}
              >
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 bg-white dark:bg-background rounded-lg flex items-center justify-center border-none shadow-sm group-hover:bg-amber-500 group-hover:text-white transition-all duration-300">
                    <Camera className="w-4 h-4 text-amber-600 group-hover:text-white" />
                  </div>
                  <div>
                    <span className="text-[8px] font-black uppercase tracking-widest text-amber-700 dark:text-amber-400 block mb-0.5">
                      إثبات فرق الاستلام · Discrepancy Proof
                    </span>
                    <span className="font-black text-[11px] text-foreground uppercase tracking-tight truncate max-w-[240px] block">
                      {delivery.evidenceAttachment.fileName || delivery.evidenceAttachment.name || "View Proof"}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400 font-black text-[9px] uppercase tracking-widest me-1">
                  Preview
                  <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform rtl:rotate-180" />
                </div>
              </div>
            </div>
          )}

          {delivery.resolutionAttachment && (
            <div className="mt-3">
              <div
                className="group p-3 bg-emerald-500/5 rounded-[1.5rem] border border-dashed border-emerald-500/35 hover:border-emerald-500 hover:bg-emerald-500/10 transition-all duration-300 cursor-pointer flex items-center justify-between"
                onClick={() => onPreviewAttachment?.(delivery.resolutionAttachment)}
              >
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 bg-white dark:bg-background rounded-lg flex items-center justify-center border-none shadow-sm group-hover:bg-emerald-600 group-hover:text-white transition-all duration-300">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 group-hover:text-white" />
                  </div>
                  <div>
                    <span className="text-[8px] font-black uppercase tracking-widest text-emerald-700 dark:text-emerald-400 block mb-0.5">
                      مستند إغلاق الفرق · Resolution Document
                    </span>
                    <span className="font-black text-[11px] text-foreground uppercase tracking-tight truncate max-w-[240px] block">
                      {delivery.resolutionAttachment.fileName || delivery.resolutionAttachment.name || "View Document"}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400 font-black text-[9px] uppercase tracking-widest me-1">
                  Preview
                  <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform rtl:rotate-180" />
                </div>
              </div>
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            {hasAnyDiscrepancy && onPrintDiscrepancyReport && (
              <Button
                type="button"
                variant="outline"
                onClick={() => onPrintDiscrepancyReport(delivery)}
                className="h-11 rounded-[1.5rem] font-bold text-xs gap-1.5 border-amber-500/40 text-amber-800 dark:text-amber-300"
              >
                <Printer className="w-4 h-4" />
                طباعة محضر الفرق
              </Button>
            )}
            {delivery.status !== "cancelled" &&
              hasAnyDiscrepancy &&
              delivery.discrepancyStatus === "open" &&
              canResolveDiscrepancy &&
              onResolveDiscrepancy && (
                <Button
                  type="button"
                  onClick={() => onResolveDiscrepancy(delivery)}
                  className="h-11 rounded-[1.5rem] font-bold text-xs gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  معالجة وإغلاق الفرق
                </Button>
              )}
            <Button
              onClick={() => onOpenChange(false)}
              className="px-10 h-11 rounded-[1.5rem] font-black text-[11px] uppercase tracking-[0.2em] bg-foreground hover:bg-foreground/90 text-background shadow-xl transition-all active:scale-95"
            >
              Close
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
