const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export function getLocalDateString(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getLocalTimeString(date: Date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function getLocalMonthString(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function isValidDateString(str: string): boolean {
  const match = DATE_RE.exec(str);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const check = new Date(y, m - 1, d);
  return check.getFullYear() === y && check.getMonth() === m - 1 && check.getDate() === d;
}

export function isValidMonthString(str: string): boolean {
  const match = MONTH_RE.exec(str);
  if (!match) return false;
  const m = Number(match[2]);
  return m >= 1 && m <= 12;
}

export function parseLocalDateParts(dateStr: string): { year: number; month: number; day: number } {
  const match = DATE_RE.exec(dateStr);
  if (!match) {
    throw new Error(`无效的日期格式: ${dateStr}`);
  }
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3])
  };
}

export function addDaysToDateString(dateStr: string, deltaDays: number): string {
  const { year, month, day } = parseLocalDateParts(dateStr);
  const d = new Date(year, month - 1, day + deltaDays);
  return getLocalDateString(d);
}

export function shiftMonth(monthStr: string, deltaMonths: number): string {
  const match = MONTH_RE.exec(monthStr);
  if (!match) {
    throw new Error(`无效的月份格式: ${monthStr}`);
  }
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = new Date(y, m - 1 + deltaMonths, 1);
  return getLocalMonthString(d);
}

export function getMonthPrefix(dateStr: string): string {
  return dateStr.slice(0, 7);
}

export function getYearPrefix(dateStr: string): string {
  return dateStr.slice(0, 4);
}

export function getDaysInMonth(monthStr: string): number {
  const match = MONTH_RE.exec(monthStr);
  if (!match) return 30;
  const y = Number(match[1]);
  const m = Number(match[2]);
  return new Date(y, m, 0).getDate();
}

export function getWeekdayLabel(dateStr: string): string {
  if (!isValidDateString(dateStr)) return '';
  const { year, month, day } = parseLocalDateParts(dateStr);
  const idx = new Date(year, month - 1, day).getDay();
  return WEEKDAYS[idx] ?? '';
}

export function formatFriendlyDate(dateStr: string, todayStr: string = getLocalDateString()): string {
  if (!isValidDateString(dateStr)) return dateStr;
  const { month, day } = parseLocalDateParts(dateStr);
  const weekday = getWeekdayLabel(dateStr);
  if (dateStr === todayStr) return `${month}月${day}日 · 今天`;
  if (dateStr === addDaysToDateString(todayStr, -1)) return `${month}月${day}日 · 昨天`;
  return `${month}月${day}日 · ${weekday}`;
}

export function formatMonthLabel(monthStr: string): string {
  const match = MONTH_RE.exec(monthStr);
  if (!match) return monthStr;
  return `${match[1]}年${Number(match[2])}月`;
}

/** 计算 fromDate 到 toDate 的自然日差值（toDate - fromDate） */
export function daysBetween(fromDate: string, toDate: string): number {
  const a = parseLocalDateParts(fromDate);
  const b = parseLocalDateParts(toDate);
  const utcA = Date.UTC(a.year, a.month - 1, a.day);
  const utcB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((utcB - utcA) / 86_400_000);
}
