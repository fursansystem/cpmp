import type { StockBalance } from "@shared/schema";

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
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("الأرصدة");
  if (rows.length > 0) {
    const keys = Object.keys(rows[0]);
    ws.columns = keys.map((key) => ({ header: key, key, width: Math.max(key.length + 4, 14) }));
    rows.forEach((r) => ws.addRow(r));
  }
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `stock-balances-${new Date().toISOString().split("T")[0]}.xlsx`;
  a.click();
  URL.revokeObjectURL(url);
}

