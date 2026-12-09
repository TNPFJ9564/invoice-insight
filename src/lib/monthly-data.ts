export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const arabicDigits = (value: string) => value.replace(/[๐-๙]/g, (c) => String(c.charCodeAt(0) - 0x0e50));

export function formatThaiMonth(month: string): string {
  if (!MONTH_PATTERN.test(month)) return month;
  const [year, monthNumber] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year ?? 0, (monthNumber ?? 1) - 1, 15, 12));
  return new Intl.DateTimeFormat("th-TH-u-ca-buddhist", {
    month: "long", year: "numeric", timeZone: "Asia/Bangkok",
  }).format(date);
}

export function formatThaiDate(value: unknown, includeTime = false): string {
  if (value === null || value === undefined || String(value).trim() === "") return "";
  const original = String(value).trim();
  let text = arabicDigits(original);
  let date: Date;
  const slashDate = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (slashDate) {
    let year = Number(slashDate[3]);
    if (year > 2400) year -= 543;
    const month = Number(slashDate[2]);
    const day = Number(slashDate[1]);
    const hour = Number(slashDate[4] ?? 0);
    const minute = Number(slashDate[5] ?? 0);
    const second = Number(slashDate[6] ?? 0);
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return original;
    date = new Date(Date.UTC(year, month - 1, day, hour - 7, minute, second));
  } else {
    const isoDate = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (isoDate && Number(isoDate[1]) > 2400) text = `${Number(isoDate[1]) - 543}${text.slice(4)}`;
    date = new Date(text);
  }
  if (Number.isNaN(date.getTime())) return original;
  const options: Intl.DateTimeFormatOptions = includeTime
    ? { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Bangkok" }
    : { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Bangkok" };
  return new Intl.DateTimeFormat("th-TH-u-ca-buddhist", options).format(date);
}

export function bangkokMonth(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit" }).formatToParts(date);
  return `${parts.find((p) => p.type === "year")?.value}-${parts.find((p) => p.type === "month")?.value}`;
}

export function monthBounds(month: string) {
  if (!MONTH_PATTERN.test(month)) throw new Error("เดือนต้องเป็น YYYY-MM");
  const [year, m] = month.split("-").map(Number);
  return { start: new Date(Date.UTC(year ?? 0, (m ?? 1) - 1, 1, -7)).toISOString(), end: new Date(Date.UTC(year ?? 0, m ?? 1, 1, -7)).toISOString() };
}

/** Sheets serials are local wall time; Thai-formatted timestamps use Buddhist years. */
export function timestampMonth(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000);
    return date.toISOString().slice(0, 7);
  }
  const text = arabicDigits(String(value ?? "").trim());
  const thai = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (thai) {
    const year = Number(thai[3]);
    const month = Number(thai[2]);
    if (month < 1 || month > 12 || Number(thai[1]) < 1 || Number(thai[1]) > 31) return null;
    return `${year > 2400 ? year - 543 : year}-${String(month).padStart(2, "0")}`;
  }
  if (!/^\d{4}-\d{2}-\d{2}/.test(text)) return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : bangkokMonth(date);
}

export function groupSheetMonths(source: "PO" | "INV", sheet: string[][], capturedAt = new Date()) {
  const headers = sheet[0] ?? [];
  const timestampCol = headers.findIndex((h) => /^\s*(timestamp|ประทับเวลา|เวลาบันทึก)\s*$/i.test(String(h)));
  const groups = new Map<string, string[][]>();
  for (const row of sheet.slice(1)) {
    if (!row.some((v) => String(v ?? "").trim())) continue;
    const month = timestampMonth(row[timestampCol >= 0 ? timestampCol : source === "INV" ? 0 : -1])
      ?? (source === "PO" && timestampCol < 0 ? bangkokMonth(capturedAt) : null);
    if (!month) continue;
    const rows = groups.get(month) ?? [];
    rows.push(row);
    groups.set(month, rows);
  }
  return { headers, groups };
}

/** Merge without duplicating repeated reads; do not discard rows after sheet replacement. */
export function mergeArchiveRows(previous: string[][], incoming: string[][]) {
  const counts = new Map<string, number>();
  for (const row of previous) { const key = JSON.stringify(row); counts.set(key, (counts.get(key) ?? 0) + 1); }
  const seen = new Map<string, number>();
  const merged = [...previous];
  for (const row of incoming) {
    const key = JSON.stringify(row), occurrence = (seen.get(key) ?? 0) + 1;
    seen.set(key, occurrence);
    if (occurrence > (counts.get(key) ?? 0)) merged.push(row);
  }
  return merged;
}