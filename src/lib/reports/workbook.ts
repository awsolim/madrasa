import ExcelJS from "exceljs";
import { populatedColumns, type ReportTable } from "./program-report";

export const reportTimeZone = "America/Edmonton";
const dateParts = new Intl.DateTimeFormat("en-CA", { timeZone: reportTimeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
function excelDate(value: string, dateOnly: boolean) {
  if (dateOnly) return new Date(`${value.slice(0, 10)}T00:00:00Z`);
  const parts = dateParts.formatToParts(new Date(value));
  const n = (name: string) => Number(parts.find(p => p.type === name)?.value);
  return new Date(Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")));
}

export async function buildReportWorkbook(table: ReportTable, programTitle: string, preparedAt = new Date()) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Madrasa";
  workbook.created = preparedAt;
  workbook.calcProperties.fullCalcOnLoad = true;
  const sheet = workbook.addWorksheet(table.title.slice(0, 31), { views: [{ state: "frozen", ySplit: 6, xSplit: 1, showGridLines: false }] });
  const columns = populatedColumns(table);
  sheet.columns = columns.map(column => ({ key: column.key, width: column.width ?? 23 }));
  for (const [index, text] of [programTitle, table.title, `${table.scope} · ${table.rows.length} records`, `Prepared ${preparedAt.toLocaleString("en-CA", { timeZone: reportTimeZone })} · Times: ${reportTimeZone}`, table.note].entries()) {
    const row = sheet.getRow(index + 1);
    row.getCell(1).value = text;
    if (columns.length > 1) sheet.mergeCells(index + 1, 1, index + 1, columns.length);
    row.height = index === 0 ? 27 : index === 4 ? 30 : 21;
    row.alignment = { vertical: "middle", wrapText: true };
    row.font = { name: "Calibri", size: index === 0 ? 16 : index === 1 ? 13 : 10, bold: index < 2, color: { argb: index < 2 ? "FF17624F" : "FF52616A" } };
  }
  const header = sheet.getRow(6);
  header.values = columns.map(column => column.title);
  header.height = 32;
  header.eachCell(cell => {
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF26323A" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5EEE9" } };
    cell.alignment = { vertical: "middle", wrapText: true };
    cell.border = { bottom: { style: "thin", color: { argb: "FFB8CDC2" } } };
  });
  for (const record of table.rows) {
    const row = sheet.addRow(columns.map(column => record[column.key] ?? null));
    const lines = Math.max(1, ...columns.map(column => {
      const value = record[column.key];
      if (value == null || column.kind === "link" || column.kind === "date" || column.kind === "datetime") return 1;
      return String(value).split(/\r?\n/).reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / Math.max(6, (column.width ?? 23) - 3))), 0);
    }));
    row.height = Math.min(409, Math.max(32, lines * 14 + 8));
    row.font = { name: "Calibri", size: 10, color: { argb: "FF26323A" } };
    row.alignment = { vertical: "middle", wrapText: true };
    if (row.number % 2) row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF4F7F5" } };
    columns.forEach((column, index) => {
      const cell = row.getCell(index + 1);
      const value = record[column.key];
      if (value == null || value === "") return;
      if (column.kind === "money") { cell.numFmt = '#,##0.00;[Red](#,##0.00);0.00'; cell.alignment = { vertical: "middle", horizontal: "right" }; }
      if (column.kind === "date" || column.kind === "datetime") {
        const date = excelDate(String(value), column.kind === "date");
        if (!Number.isFinite(date.getTime())) throw new Error(`Invalid date in ${column.title}.`);
        cell.value = date;
        cell.numFmt = column.kind === "date" ? "mmm d, yyyy" : "mmm d, yyyy h:mm AM/PM";
      }
      if (column.kind === "link" && /^https:\/\//i.test(String(value))) {
        cell.value = { text: "View receipt", hyperlink: String(value) };
        cell.font = { name: "Calibri", size: 10, color: { argb: "FF17624F" }, underline: true };
      }
    });
  }
  const lastDataRow = sheet.rowCount;
  if (!table.rows.length) {
    const row = sheet.addRow([table.emptyMessage]);
    if (columns.length > 1) sheet.mergeCells(row.number, 1, row.number, columns.length);
    row.height = 34;
    row.font = { name: "Calibri", size: 11, italic: true, color: { argb: "FF52616A" } };
  } else {
    sheet.autoFilter = { from: { row: 6, column: 1 }, to: { row: lastDataRow, column: columns.length } };
    if (table.totalKey && table.currencyKey) {
      const amountColumn = columns.findIndex(column => column.key === table.totalKey) + 1;
      const currencyColumn = columns.findIndex(column => column.key === table.currencyKey) + 1;
      const currencies = [...new Set(table.rows.map(row => String(row[table.currencyKey!]).toUpperCase()))];
      for (const currency of currencies) {
        if (!/^[A-Z]{3}$/.test(currency)) throw new Error("Unknown payment currency.");
        const row = sheet.addRow([`Net total (${currency})`]);
        const amounts = `${sheet.getColumn(amountColumn).letter}7:${sheet.getColumn(amountColumn).letter}${lastDataRow}`;
        const codes = `${sheet.getColumn(currencyColumn).letter}7:${sheet.getColumn(currencyColumn).letter}${lastDataRow}`;
        row.getCell(amountColumn).value = { formula: `SUMIF(${codes},"${currency}",${amounts})`, result: table.rows.filter(record => String(record[table.currencyKey!]).toUpperCase() === currency).reduce((sum, record) => sum + Number(record[table.totalKey!] ?? 0), 0) };
        row.getCell(amountColumn).numFmt = '#,##0.00;[Red](#,##0.00);0.00';
        row.height = 24; row.font = { name: "Calibri", size: 10, bold: true };
      }
    }
  }
  sheet.pageSetup = { orientation: "landscape", paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: "1:6" };
  sheet.headerFooter.oddFooter = "Madrasa · &P of &N";
  return workbook.xlsx.writeBuffer();
}
