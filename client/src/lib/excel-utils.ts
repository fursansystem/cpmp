import type ExcelJS from "exceljs";

async function loadExcelJS(): Promise<typeof ExcelJS> {
  const mod = await import("exceljs");
  return ((mod as unknown as { default?: typeof ExcelJS }).default ?? mod) as typeof ExcelJS;
}

export interface ExcelSheetInput {
  name: string;
  rows: Record<string, unknown>[];
  colWidths?: number[];
}

function normalizeCellValue(val: ExcelJS.CellValue): unknown {
  if (val === null || val === undefined) return "";
  if (typeof val !== "object") return val;
  if (val instanceof Date) return val.toISOString().split("T")[0];
  if ("richText" in val && Array.isArray(val.richText)) {
    return val.richText.map((rt) => rt.text).join("");
  }
  if ("result" in val) {
    return val.result ?? "";
  }
  if ("text" in val) {
    return val.text ?? "";
  }
  if ("error" in val) {
    return "";
  }
  return String(val);
}

export async function downloadWorkbook(wb: ExcelJS.Workbook, filename: string): Promise<void> {
  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportSheetsToExcel(filename: string, sheets: ExcelSheetInput[]): Promise<void> {
  const Excel = await loadExcelJS();
  const wb = new Excel.Workbook();
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name.slice(0, 31));
    if (s.rows.length === 0) continue;

    const headers = Object.keys(s.rows[0]);
    ws.addRow(headers);
    for (const row of s.rows) {
      ws.addRow(headers.map((h) => row[h] ?? ""));
    }
    if (s.colWidths) {
      ws.columns = s.colWidths.map((width) => ({ width }));
    }
  }
  await downloadWorkbook(wb, filename);
}

export async function readExcelAsJson(file: File): Promise<Record<string, unknown>[]> {
  const [Excel, buffer] = await Promise.all([loadExcelJS(), file.arrayBuffer()]);
  const wb = new Excel.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  if (!ws) return [];

  const headers: string[] = [];
  const headerRow = ws.getRow(1);
  const colCount = ws.columnCount || headerRow.cellCount;
  for (let c = 1; c <= colCount; c++) {
    headers.push(String(normalizeCellValue(headerRow.getCell(c).value) ?? "").trim());
  }

  const rows: Record<string, unknown>[] = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const obj: Record<string, unknown> = {};
    let hasValue = false;
    for (let c = 1; c <= headers.length; c++) {
      const header = headers[c - 1];
      if (!header) continue;
      const val = normalizeCellValue(row.getCell(c).value);
      if (val !== "" && val !== null && val !== undefined) {
        hasValue = true;
      }
      obj[header] = val;
    }
    if (hasValue) {
      rows.push(obj);
    }
  });

  return rows;
}

export async function readExcelAsMatrix(file: File): Promise<unknown[][]> {
  const [Excel, buffer] = await Promise.all([loadExcelJS(), file.arrayBuffer()]);
  const wb = new Excel.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  if (!ws) return [];

  const matrix: unknown[][] = [];
  const colCount = ws.columnCount;
  ws.eachRow({ includeEmpty: true }, (row) => {
    const rowArr: unknown[] = [];
    const len = Math.max(colCount, row.cellCount);
    for (let c = 1; c <= len; c++) {
      rowArr.push(normalizeCellValue(row.getCell(c).value));
    }
    matrix.push(rowArr);
  });

  return matrix;
}
