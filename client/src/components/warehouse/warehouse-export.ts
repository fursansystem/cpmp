import type { StockBalance } from "@shared/schema";
import { exportSheetsToExcel } from "@/lib/excel-utils";

export async function exportStockBalances(balances: StockBalance[]) {
  const rows = balances.map((b) => ({
    المادة: b.materialName,
    الوحدة: b.unit,
    وارد: b.totalIn,
    منصرف: b.totalOut,
    الرصيد: b.balance,
    "الحد الأدنى": b.minStockLevel,
    الحالة: b.isLowStock ? "تحت الحد" : "طبيعي",
  }));
  await exportSheetsToExcel(`stock-balances-${new Date().toISOString().split("T")[0]}.xlsx`, [
    { name: "الأرصدة", rows },
  ]);
}

