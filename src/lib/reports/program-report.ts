export type ProgramReportType = "students" | "applications" | "finance_summary" | "payment_history";
export type ReportAccess = "student_records" | "applications" | "finance";
export const programReports: Array<{ id: ProgramReportType; title: string; description: string; access: ReportAccess }> = [
  { id: "students", title: "Student roster", description: "Students, tracks and family contacts.", access: "student_records" },
  { id: "applications", title: "Applications", description: "Review decisions and enrollment progress.", access: "applications" },
  { id: "finance_summary", title: "Payment plans", description: "Agreed fees and subscription status.", access: "finance" },
  { id: "payment_history", title: "Payments received", description: "Payments, refunds, totals and receipts.", access: "finance" },
];

export function reportBackTarget(slug: string, programId: string, mode: "admin" | "teacher", from: string | null) {
  const base = mode === "admin" ? `/m/${slug}/admin/programs` : `/m/${slug}/teacher/classes`;
  // Only known, local destinations. Never accept arbitrary return URLs.
  return from === "finances"
    ? { href: `${base}/${programId}/finances?view=overview`, label: "Finances" }
    : { href: base, label: "Classes" };
}

export type ReportColumn = { key: string; title: string; kind?: "money" | "date" | "datetime" | "link" | "number"; width?: number; optional?: boolean };
export type ReportValue = string | number | null;
export type ReportTable = { title: string; scope: string; note: string; columns: ReportColumn[]; rows: Record<string, ReportValue>[]; emptyMessage: string; totalKey?: string; currencyKey?: string };

export function populatedColumns(table: ReportTable) {
  return table.columns.filter(column => !column.optional || table.rows.some(row => row[column.key] !== null && row[column.key] !== undefined && row[column.key] !== ""));
}

export function reportAge(dateOfBirth: string | null | undefined, fallback: number | string | null | undefined, today: string) {
  const fallbackAge = fallback != null && String(fallback).trim() !== "" && Number.isFinite(Number(fallback)) ? Number(fallback) : null;
  if (!dateOfBirth) return fallbackAge;
  const [year, month, day] = dateOfBirth.slice(0, 10).split("-").map(Number);
  const [nowYear, nowMonth, nowDay] = today.split("-").map(Number);
  if (!year || !month || !day) return fallbackAge;
  const age = nowYear - year - (nowMonth < month || (nowMonth === month && nowDay < day) ? 1 : 0);
  return age >= 0 && age <= 120 ? age : null;
}
