import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Printer, AlertTriangle, Building2, MapPin, CheckCircle2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import type { Project, Organization } from "@shared/schema";
import { enumText } from "@/lib/enums";
import { formatGMT3 } from "@/lib/utils";

interface DiscrepancyReportPrintDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  delivery: any | null;
  poNumber?: string | null;
  supplierName?: string | null;
}

const fmtNum = (v: unknown) =>
  Number(v ?? 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function DiscrepancyReportPrintDialog({
  open,
  onOpenChange,
  projectId,
  delivery,
  poNumber,
  supplierName,
}: DiscrepancyReportPrintDialogProps) {
  const { data: project } = useQuery<Project>({
    queryKey: ["/api/projects", projectId],
    enabled: open && !!projectId,
  });

  const { data: organization } = useQuery<Organization>({
    queryKey: ["/api/organizations", project?.organizationId],
    enabled: open && !!project?.organizationId,
  });

  if (!delivery) return null;

  const items: any[] = delivery.items ?? [];
  const mismatchedItems = items.filter(
    (it) => it.dnQuantity != null && Math.abs(Number(it.arrivalQuantity ?? 0) - Number(it.dnQuantity ?? 0)) > 0.0001
  );
  const shownItems = mismatchedItems.length > 0 ? mismatchedItems : items;
  const isResolved = delivery.discrepancyStatus === "resolved";
  const effectivePo = poNumber ?? delivery.purchaseOrderNumber ?? null;
  const effectiveSupplier = supplierName ?? delivery.supplierName ?? delivery.supplier;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[92vh] overflow-y-auto p-6 rounded-2xl print:p-0 print:max-w-none print:shadow-none print:border-none">
        <DialogHeader className="border-b pb-4 print:hidden flex flex-row items-center justify-between gap-2">
          <DialogTitle className="text-lg font-black flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-amber-600" />
            معاينة وطباعة محضر فرق الاستلام (Material Discrepancy Report)
          </DialogTitle>
          <Button
            onClick={() => window.print()}
            className="rounded-xl font-bold gap-2 bg-primary text-primary-foreground h-9 px-4"
          >
            <Printer className="w-4 h-4" />
            طباعة / تصدير PDF
          </Button>
        </DialogHeader>

        <div className="space-y-6 p-5 print:p-8 bg-white dark:bg-slate-950 rounded-xl border print:border-none text-slate-900 dark:text-slate-100">
          {/* Document Header */}
          <div className="flex items-start justify-between border-b pb-5 gap-4">
            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-xl bg-amber-100 dark:bg-amber-900/40 flex items-center justify-center text-amber-700 dark:text-amber-300 font-black text-base">
                  MDR
                </div>
                <div>
                  <h1 className="font-black text-xl tracking-tight text-amber-800 dark:text-amber-300">
                    محضر فرق استلام مواد
                  </h1>
                  <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-widest">
                    Material Receipt Discrepancy Report
                  </p>
                </div>
              </div>
              {organization && (
                <div className="text-xs text-muted-foreground pt-1">
                  <p className="font-bold text-foreground">{organization.nameArabic || organization.name}</p>
                  {organization.vatNumber && <p>الرقم الضريبي: {organization.vatNumber}</p>}
                  {organization.phone && <p>الهاتف: {organization.phone}</p>}
                </div>
              )}
            </div>

            <div className="text-left rtl:text-right space-y-1.5">
              <div className="inline-block bg-slate-100 dark:bg-slate-900 px-3 py-1.5 rounded-lg border font-mono font-bold text-sm text-primary">
                {delivery.shipmentNumber}
              </div>
              <div className="text-xs text-muted-foreground space-y-0.5">
                <p>
                  تاريخ الوصول: <span className="font-semibold text-foreground">{delivery.arrivalDate}</span>
                </p>
                {effectivePo && (
                  <p>
                    أمر الشراء (PO): <span className="font-mono font-semibold text-foreground">{effectivePo}</span>
                  </p>
                )}
                {delivery.deliveryInvoiceNumber && (
                  <p>
                    رقم فاتورة / إيصال المورد:{" "}
                    <span className="font-mono font-semibold text-foreground">{delivery.deliveryInvoiceNumber}</span>
                  </p>
                )}
                <p className="pt-0.5">
                  حالة الفرق:{" "}
                  <Badge
                    className={
                      isResolved
                        ? "rounded-full border-none bg-emerald-100 text-emerald-800 text-[10px] font-bold px-2 py-0"
                        : "rounded-full border-none bg-amber-100 text-amber-800 text-[10px] font-bold px-2 py-0"
                    }
                  >
                    {isResolved ? "تمت المعالجة والإغلاق · Resolved" : "مفتوح بانتظار التسوية · Open"}
                  </Badge>
                </p>
              </div>
            </div>
          </div>

          {/* Supplier & Project Grid */}
          <div className="grid grid-cols-2 gap-4 p-4 rounded-xl bg-slate-50 dark:bg-slate-900/50 border text-xs">
            <div className="space-y-1">
              <p className="font-bold text-primary text-xs mb-1 flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5" />
                بيانات المورد (Supplier)
              </p>
              <p className="font-bold text-sm text-foreground">{effectiveSupplier}</p>
              {delivery.warehouseName && <p>المستودع المستلم: {delivery.warehouseName}</p>}
            </div>
            <div className="space-y-1">
              <p className="font-bold text-primary text-xs mb-1 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5" />
                بيانات المشروع (Project)
              </p>
              <p className="font-bold text-sm text-foreground">{project?.name || "—"}</p>
              {project?.location && <p>الموقع: {project.location}</p>}
            </div>
          </div>

          {/* Discrepancy Items Table */}
          <div className="border rounded-xl overflow-hidden">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-100 dark:bg-slate-900 border-b font-bold text-slate-800 dark:text-slate-200">
                <tr>
                  <th className="p-2.5 w-8 text-center">#</th>
                  <th className="p-2.5">المادة / Material</th>
                  <th className="p-2.5 w-16 text-center">الوحدة</th>
                  <th className="p-2.5 w-24 text-center">كمية الإيصال (DN)</th>
                  <th className="p-2.5 w-24 text-center">المستلم فعليًا</th>
                  <th className="p-2.5 w-20 text-center">الفرق</th>
                  <th className="p-2.5 w-32">نوع الفرق</th>
                  <th className="p-2.5">السبب / الملاحظات</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {shownItems.map((it, idx) => {
                  const actual = Number(it.arrivalQuantity ?? 0);
                  const dn = it.dnQuantity != null ? Number(it.dnQuantity) : actual;
                  const diff = Number((actual - dn).toFixed(2));
                  return (
                    <tr key={it.id || idx}>
                      <td className="p-2.5 text-center font-bold text-muted-foreground">{idx + 1}</td>
                      <td className="p-2.5 font-bold">{it.materialName}</td>
                      <td className="p-2.5 text-center">{it.unit}</td>
                      <td className="p-2.5 text-center font-mono font-bold">{fmtNum(dn)}</td>
                      <td className="p-2.5 text-center font-mono font-bold text-primary">{fmtNum(actual)}</td>
                      <td className="p-2.5 text-center font-mono font-black text-destructive">
                        {diff > 0 ? `+${fmtNum(diff)}` : fmtNum(diff)}
                      </td>
                      <td className="p-2.5 font-bold">
                        {it.discrepancyType ? enumText("discrepancy_type", it.discrepancyType) : "—"}
                      </td>
                      <td className="p-2.5 text-muted-foreground">{it.discrepancyNotes || "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Accounting Note */}
          <div className="rounded-xl border border-amber-500/35 bg-amber-50/60 dark:bg-amber-900/15 p-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
            <strong>ملاحظة رسمية:</strong> تم إدخال <strong>الكمية المستلمة فعليًا</strong> فقط إلى رصيد المستودع وتقدم أمر الشراء، ولا تُعتمد أي فاتورة إلا وفق الكميات الفعلية المستلمة أو بعد استلام إشعار دائن / تعويض رسمي من المورد.
          </div>

          {/* Resolution Section (if closed) */}
          {isResolved && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-50/60 dark:bg-emerald-900/15 p-4 text-xs space-y-1.5">
              <p className="font-black text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                تفاصيل المعالجة والإغلاق (Resolution Details)
              </p>
              {delivery.discrepancyResolutionAction && (
                <p>
                  <span className="font-bold">إجراء التسوية:</span>{" "}
                  {enumText("discrepancy_resolution_action", delivery.discrepancyResolutionAction)}
                </p>
              )}
              {delivery.discrepancyResolutionNotes && (
                <p>
                  <span className="font-bold">الملاحظات:</span> {delivery.discrepancyResolutionNotes}
                </p>
              )}
              {(delivery.discrepancyResolvedByName || delivery.discrepancyResolvedAt) && (
                <p className="text-[11px] text-muted-foreground pt-1">
                  {delivery.discrepancyResolvedByName ? `أُغلق بواسطة: ${delivery.discrepancyResolvedByName}` : ""}
                  {delivery.discrepancyResolvedByName && delivery.discrepancyResolvedAt ? " · " : ""}
                  {delivery.discrepancyResolvedAt ? formatGMT3(delivery.discrepancyResolvedAt, "MMM d, yyyy HH:mm") : ""}
                </p>
              )}
            </div>
          )}

          {/* Signatures Block */}
          <div className="grid grid-cols-3 gap-6 pt-8 border-t text-center text-xs">
            <div className="space-y-10">
              <div>
                <p className="font-black">أمين المستودع</p>
                <p className="text-[10px] text-muted-foreground">Storekeeper</p>
              </div>
              <div className="border-t border-dashed border-slate-400 pt-1.5 text-[10px] text-muted-foreground">
                الاسم والتوقيع / Name & Signature
              </div>
            </div>
            <div className="space-y-10">
              <div>
                <p className="font-black">سائق / مندوب المورد</p>
                <p className="text-[10px] text-muted-foreground">Supplier / Driver Rep.</p>
              </div>
              <div className="border-t border-dashed border-slate-400 pt-1.5 text-[10px] text-muted-foreground">
                الاسم والتوقيع / Name & Signature
              </div>
            </div>
            <div className="space-y-10">
              <div>
                <p className="font-black">مدير المشروع / المشتريات</p>
                <p className="text-[10px] text-muted-foreground">Project Manager / Procurement</p>
              </div>
              <div className="border-t border-dashed border-slate-400 pt-1.5 text-[10px] text-muted-foreground">
                الاسم والتوقيع / Name & Signature
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
