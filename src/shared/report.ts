// 進度報告/結案摘要(規格外新增,使用者同意)的純函式。
// 只把同一項目的「期間內第一次」與「最近一次」數值並排、算出數字差;
// 不判斷好壞、不給建議(避免成為醫療器材軟體)。
import type { ExamHistoryRow, SoapContent } from './soap';

export interface FirstLast<T> {
  label: string;
  firstDate: string;
  first: T;
  /** 期間內只有一次紀錄時為 null */
  lastDate: string | null;
  last: T | null;
}

/** ROM/MMT 歷史表 → 每列的第一次與最後一次(只有一次時 last 為 null) */
export function examFirstLast(dates: string[], rows: ExamHistoryRow[]): FirstLast<string>[] {
  const out: FirstLast<string>[] = [];
  for (const r of rows) {
    const idx = r.values.map((v, i) => (v === null ? -1 : i)).filter((i) => i >= 0);
    if (idx.length === 0) continue;
    const a = idx[0] as number;
    const b = idx[idx.length - 1] as number;
    out.push({ label: r.label, firstDate: dates[a] as string, first: r.values[a] as string, lastDate: b === a ? null : (dates[b] as string), last: b === a ? null : (r.values[b] as string) });
  }
  return out;
}

/** 數值序列(已依時間排序)→ 第一次、最後一次與差值 */
export function numberFirstLast(label: string, points: { date: string; value: number }[]): (FirstLast<number> & { diff: number | null }) | null {
  if (points.length === 0) return null;
  const a = points[0] as { date: string; value: number };
  const b = points[points.length - 1] as { date: string; value: number };
  const single = points.length === 1;
  return { label, firstDate: a.date, first: a.value, lastDate: single ? null : b.date, last: single ? null : b.value, diff: single ? null : Math.round((b.value - a.value) * 100) / 100 };
}

/** 差值顯示:+3、−1.5、0 */
export function fmtDiff(d: number | null): string {
  if (d === null) return '–';
  if (d === 0) return '0';
  return d > 0 ? `+${d}` : `−${Math.abs(d)}`;
}

/** 期間內做過的介入,依次數多到少(同一次看診重複列出只算一次) */
export function interventionCounts(visits: SoapContent[], nameOf: (id: string) => string): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const v of visits) {
    for (const id of new Set(v.objective.interventions.map((i) => i.item_id))) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts.entries()].map(([id, count]) => ({ name: nameOf(id), count })).sort((x, y) => y.count - x.count || x.name.localeCompare(y.name, 'zh-Hant'));
}

/** 日期是否在區間內(含頭尾;空字串表示不限) */
export function inRange(date: string, from: string, to: string): boolean {
  return (!from || date >= from) && (!to || date <= to);
}
