import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { Download, Upload } from "lucide-react";
import ExcelJS from "exceljs";

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}
import { toast } from "@/hooks/use-toast";

interface ColumnMapping {
  key: string;
  header: string;
  required?: boolean;
}

interface ExcelImportExportProps {
  data: Record<string, unknown>[];
  columns: ColumnMapping[];
  entityName: string;
  onImport: (data: Record<string, unknown>[]) => Promise<void>;
  isImporting?: boolean;
}

export function ExcelImportExport({
  data,
  columns,
  entityName,
  onImport,
  isImporting = false,
}: ExcelImportExportProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleExport = async () => {
    if (data.length === 0) {
      toast({
        title: "No data to export",
        description: `There are no ${entityName} to export.`,
        variant: "destructive",
      });
      return;
    }

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet(entityName);
    worksheet.columns = columns.map((col) => ({
      header: col.header,
      key: col.key,
      width: Math.max(col.header.length + 5, 15),
    }));

    data.forEach((item) => {
      const row: Record<string, unknown> = {};
      columns.forEach((col) => {
        row[col.key] = item[col.key] ?? "";
      });
      worksheet.addRow(row);
    });

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const fileName = `${entityName.toLowerCase().replace(/\s+/g, "_")}_${new Date().toISOString().split("T")[0]}.xlsx`;
    downloadBlob(blob, fileName);

    toast({
      title: "Export successful",
      description: `${data.length} ${entityName} exported to ${fileName}`,
    });
  };

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      const arrayBuffer = await file.arrayBuffer();
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(arrayBuffer);
      const worksheet = workbook.worksheets[0];
      if (!worksheet) {
        toast({
          title: "Empty file",
          description: "The Excel file contains no worksheets.",
          variant: "destructive",
        });
        return;
      }

      const headers: string[] = [];
      worksheet.getRow(1).eachCell({ includeEmpty: true }, (cell, colNumber) => {
        headers[colNumber] = String(cell.value ?? "").trim();
      });

      const jsonData: Record<string, unknown>[] = [];
      worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowNumber === 1) return;
        const rowObj: Record<string, unknown> = {};
        let hasValue = false;
        headers.forEach((header, colNumber) => {
          if (!header) return;
          const val = row.getCell(colNumber).value;
          const unwrapped =
            val && typeof val === "object" && "result" in val
              ? (val as { result?: unknown }).result
              : val && typeof val === "object" && "text" in val
                ? (val as { text?: unknown }).text
                : val;
          if (unwrapped !== undefined && unwrapped !== null && unwrapped !== "") {
            hasValue = true;
          }
          rowObj[header] = unwrapped ?? "";
        });
        if (hasValue) jsonData.push(rowObj);
      });

      if (jsonData.length === 0) {
        toast({
          title: "Empty file",
          description: "The Excel file contains no data.",
          variant: "destructive",
        });
        return;
      }

      const rowKeys = Object.keys(jsonData[0] || {});
      const headerMap = new Map<string, string>();
      columns.forEach((col) => {
        const matchedKey = rowKeys.find(
          (k) => k.toLowerCase().trim() === col.header.toLowerCase().trim() ||
                 k.toLowerCase().trim() === col.key.toLowerCase().trim()
        );
        if (matchedKey) {
          headerMap.set(col.key, matchedKey);
        }
      });

      const mappedData = jsonData.map((row) => {
        const mappedRow: Record<string, unknown> = {};
        columns.forEach((col) => {
          const excelKey = headerMap.get(col.key) || col.header;
          const value = row[excelKey];
          if (value !== undefined && value !== null && value !== "") {
            if (typeof value === "number") {
              mappedRow[col.key] = value;
            } else {
              mappedRow[col.key] = String(value).trim();
            }
          }
        });
        return mappedRow;
      });

      const requiredColumns = columns.filter((c) => c.required);
      const missingHeaders = requiredColumns.filter((col) => !headerMap.has(col.key));
      
      if (missingHeaders.length > 0) {
        toast({
          title: "Missing columns",
          description: `Excel file is missing required columns: ${missingHeaders.map((c) => c.header).join(", ")}. Please use the Template button to download the correct format.`,
          variant: "destructive",
        });
        return;
      }

      const validData = mappedData.filter((row) => {
        return requiredColumns.every((col) => {
          const value = row[col.key];
          return value !== undefined && value !== null && value !== "";
        });
      });

      if (validData.length === 0) {
        toast({
          title: "Invalid data",
          description: `No valid rows found. All required columns must have values: ${requiredColumns.map((c) => c.header).join(", ")}`,
          variant: "destructive",
        });
        return;
      }

      await onImport(validData);

      toast({
        title: "Import successful",
        description: `${validData.length} ${entityName} imported successfully.`,
      });
    } catch (error) {
      console.error("Import error:", error);
      toast({
        title: "Import failed",
        description: error instanceof Error ? error.message : "Failed to process file",
        variant: "destructive",
      });
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const downloadTemplate = async () => {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet("Template");
    worksheet.columns = columns.map((col) => ({
      header: col.header,
      key: col.key,
      width: Math.max(col.header.length + 5, 15),
    }));

    const templateRow = columns.reduce((acc, col) => {
      acc[col.key] = col.required ? "(required)" : "(optional)";
      return acc;
    }, {} as Record<string, string>);
    worksheet.addRow(templateRow);

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    downloadBlob(blob, `${entityName.toLowerCase().replace(/\s+/g, "_")}_template.xlsx`);
  };

  return (
    <div className="flex items-center gap-2">
      <input
        ref={fileInputRef}
        type="file"
        accept=".xlsx,.xls,.csv"
        onChange={handleFileChange}
        className="hidden"
        data-testid={`input-import-${entityName.toLowerCase().replace(/\s+/g, "-")}`}
      />
      
      <Button
        variant="outline"
        size="sm"
        onClick={handleImportClick}
        disabled={isImporting}
        data-testid={`button-import-${entityName.toLowerCase().replace(/\s+/g, "-")}`}
      >
        <Upload className="h-4 w-4 me-2" />
        Import
      </Button>
      
      <Button
        variant="outline"
        size="sm"
        onClick={handleExport}
        data-testid={`button-export-${entityName.toLowerCase().replace(/\s+/g, "-")}`}
      >
        <Download className="h-4 w-4 me-2" />
        Export
      </Button>

      <Button
        variant="ghost"
        size="sm"
        onClick={downloadTemplate}
        className="text-muted-foreground"
        data-testid={`button-template-${entityName.toLowerCase().replace(/\s+/g, "-")}`}
      >
        Template
      </Button>
    </div>
  );
}
