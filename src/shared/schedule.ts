// 排程相關純函式:日期運算(台北時區)、時間重疊、同日地址排序提示(SPEC §5)。
import type { Appointment } from './schema';
import { toTaipeiIso } from './time';

const DAY_MS = 86_400_000;

/** 日期字串加減天數(YYYY-MM-DD) */
export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** 該日所在週的星期一 */
export function weekStart(date: string): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0=日
  return addDays(date, -((dow + 6) % 7));
}

export function weekDates(date: string): string[] {
  const s = weekStart(date);
  return Array.from({ length: 7 }, (_, i) => addDays(s, i));
}

const WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'];
export function weekdayLabel(date: string): string {
  return `週${WEEKDAY[new Date(`${date}T00:00:00Z`).getUTCDay()]}`;
}

/** 重複行程最多建立幾筆(避免手誤一次建出上百筆) */
export const MAX_RECURRING = 60;

/**
 * 重複預約的日期:從 startDate 起連續 weeks 週內,星期幾符合 weekdays(0=日…6=六)的日期。
 * weekdays 空白時只回傳 startDate(不重複)。不含早於 startDate 的日期。
 */
export function recurringDates(startDate: string, weekdays: number[], weeks: number): string[] {
  if (weekdays.length === 0) return [startDate];
  const set = new Set(weekdays);
  const out: string[] = [];
  for (let i = 0; i < Math.max(1, weeks) * 7; i++) {
    const d = addDays(startDate, i);
    if (set.has(new Date(`${d}T00:00:00Z`).getUTCDay())) out.push(d);
  }
  return out;
}

const dow = (d: string): number => new Date(`${d}T00:00:00Z`).getUTCDay();

/**
 * 每週/隔週固定:startDate 到 endDate(含)之間,星期幾符合 weekdays 的日期。
 * everyWeeks=2 為隔週(以 startDate 所在的那一週為第 1 週,週一起算)。
 */
export function weeklyDates(startDate: string, endDate: string, weekdays: number[], everyWeeks = 1): string[] {
  if (weekdays.length === 0 || endDate < startDate) return [];
  const set = new Set(weekdays);
  const step = Math.max(1, Math.floor(everyWeeks));
  const firstMonday = weekStart(startDate);
  const out: string[] = [];
  for (let d = startDate; d <= endDate; d = addDays(d, 1)) {
    const weekIdx = Math.round((Date.parse(weekStart(d)) - Date.parse(firstMonday)) / (7 * 864e5));
    if (weekIdx % step === 0 && set.has(dow(d))) out.push(d);
  }
  return out;
}

/**
 * 每月第幾個星期幾:nths 為 1–5,-1 代表當月最後一個(例:每月第 1、2 個星期三 → weekdays [3], nths [1, 2])。
 * 只回傳 startDate 到 endDate(含)之間的日期。
 */
export function monthlyNthDates(startDate: string, endDate: string, weekdays: number[], nths: number[]): string[] {
  if (weekdays.length === 0 || nths.length === 0 || endDate < startDate) return [];
  const wset = new Set(weekdays);
  const nset = new Set(nths);
  const out: string[] = [];
  for (let d = startDate; d <= endDate; d = addDays(d, 1)) {
    if (!wset.has(dow(d))) continue;
    const day = Number(d.slice(8, 10));
    const nth = Math.ceil(day / 7);
    const isLast = addDays(d, 7).slice(0, 7) !== d.slice(0, 7);
    if (nset.has(nth) || (isLast && nset.has(-1))) out.push(d);
  }
  return out;
}

/** 月曆格子:該月的日期,週一開始;前後補 null 到整週 */
export function monthGrid(month: string): (string | null)[] {
  const first = `${month}-01`;
  const lead = (dow(first) + 6) % 7;
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let d = first; d.slice(0, 7) === month; d = addDays(d, 1)) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

/** 'YYYY-MM' 加減月 */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

/** 幾個月後的同一天;該月沒有這天就用月底(1/31 + 1 個月 → 2/28) */
export function sameDayMonthsLater(date: string, n: number): string {
  const month = addMonths(date.slice(0, 7), n);
  const last = monthGrid(month).filter((x): x is string => x !== null).pop()!;
  const want = `${month}-${date.slice(8, 10)}`;
  return want > last ? last : want;
}

/** ISO 時間 → 台北日期 YYYY-MM-DD */
export function dateOf(iso: string): string {
  return toTaipeiIso(new Date(Date.parse(iso))).slice(0, 10);
}

/** ISO 時間 → 台北時刻 HH:mm */
export function timeOf(iso: string): string {
  return toTaipeiIso(new Date(Date.parse(iso))).slice(11, 16);
}

/** 日期 + 時刻 → ISO 8601(+08:00) */
export function makeIso(date: string, time: string): string {
  return `${date}T${time}:00+08:00`;
}

/** 同日行程依開始時間排序,不含已取消者(除非 includeCancelled) */
export function appointmentsOn(list: Appointment[], date: string, includeCancelled = false): Appointment[] {
  return list
    .filter((a) => dateOf(a.start_at) === date && (includeCancelled || a.status !== 'cancelled'))
    .sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
}

/** 找出時間重疊的行程對(已取消者不計) */
export function overlappingIds(list: Appointment[]): Set<string> {
  const active = list.filter((a) => a.status !== 'cancelled').sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  const out = new Set<string>();
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i] as Appointment;
      const b = active[j] as Appointment;
      if (Date.parse(b.start_at) >= Date.parse(a.end_at)) break;
      out.add(a.id);
      out.add(b.id);
    }
  }
  return out;
}

// ───────────── 地址排序提示 ─────────────

export interface ParsedAddress {
  city: string;
  district: string;
  road: string;
  /** 門牌號(數字),無法解析為 0 */
  number: number;
  raw: string;
}

const CITY_RE = /^(.{2,3}[縣市])/;
const DISTRICT_RE = /^(.{1,3}?[區鄉鎮市])/;
const ROAD_RE = /^(.+?(?:大道|路|街))(?:([一二三四五六七八九十]+)段)?/;

const CN_DIGIT: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
function sectionNo(s: string | undefined): number {
  if (!s) return 0;
  if (s === '十') return 10;
  if (s.startsWith('十')) return 10 + (CN_DIGIT[s.slice(1)] ?? 0);
  if (s.endsWith('十')) return (CN_DIGIT[s.slice(0, -1)] ?? 0) * 10;
  return CN_DIGIT[s] ?? 0;
}

/** 解析台灣地址;解析不出的層級為空字串(排序時排在最後) */
export function parseAddress(raw: string): ParsedAddress {
  let rest = raw.trim().replace(/^\d{3,6}/, '').replace(/臺/g, '台').replace(/\s+/g, '');
  const city = CITY_RE.exec(rest)?.[1] ?? '';
  rest = rest.slice(city.length);
  const district = DISTRICT_RE.exec(rest)?.[1] ?? '';
  rest = rest.slice(district.length);
  const rm = ROAD_RE.exec(rest);
  const road = rm ? `${rm[1]}${rm[2] ? String(sectionNo(rm[2])).padStart(2, '0') : ''}` : '';
  rest = rm ? rest.slice(rm[0].length) : rest;
  const num = /(\d+)[號之]?/.exec(rest.replace(/^.*?巷\d*弄?/, '').replace(/^\d+巷/, ''));
  return { city, district, road, number: num ? Number(num[1]) : 0, raw };
}

const cmpStr = (a: string, b: string): number => (a === '' && b !== '' ? 1 : b === '' && a !== '' ? -1 : a.localeCompare(b, 'zh-Hant'));

/**
 * 同日多個到宅行程的地址排序建議:縣市 → 區 → 路 → 門牌,讓相近地點排在一起。
 * 僅供參考,**不是路線規劃**(不計距離、不考慮時間窗與交通)。
 * 回傳依建議順序排列的行程;沒有地址的行程排最後。
 */
export function addressOrder(list: Appointment[]): Appointment[] {
  return list
    .filter((a) => a.status !== 'cancelled')
    .map((a) => ({ a, p: parseAddress(a.location_text ?? '') }))
    .sort(
      (x, y) =>
        cmpStr(x.p.city, y.p.city) || cmpStr(x.p.district, y.p.district) || cmpStr(x.p.road, y.p.road) || x.p.number - y.p.number ||
        Date.parse(x.a.start_at) - Date.parse(y.a.start_at),
    )
    .map((x) => x.a);
}

/** 建議順序是否與時間順序不同(不同時才值得提示) */
export function orderDiffersFromTime(list: Appointment[]): boolean {
  const byTime = list.filter((a) => a.status !== 'cancelled').sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  const byAddr = addressOrder(list);
  return byTime.some((a, i) => a.id !== byAddr[i]?.id);
}
