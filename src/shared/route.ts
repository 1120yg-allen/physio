// 當日路線與空檔建議:只產生地圖連結與「可以排的時間」,不自動改任何行程。
// 地址只在治療師按下連結時才交給 Google/Apple 地圖;本系統不呼叫任何地圖服務。

/** Google 地圖一次最多 9 個中途點(加起點、終點共 11 站),超過就分段 */
export const MAX_WAYPOINTS = 9;

/** Google 地圖多點路線網址(不需帳號、不需金鑰) */
export function googleRouteUrl(origin: string, stops: string[], returnToOrigin: boolean): string {
  const o = origin.trim();
  const list = stops.map((s) => s.trim()).filter(Boolean);
  const dest = returnToOrigin && o ? o : (list[list.length - 1] ?? o);
  const mids = returnToOrigin && o ? list : list.slice(0, -1);
  const q = new URLSearchParams({ api: '1', travelmode: 'driving', destination: dest });
  if (o) q.set('origin', o);
  if (mids.length) q.set('waypoints', mids.join('|'));
  return `https://www.google.com/maps/dir/?${q.toString()}`;
}

/** 站數太多時切成多段(每段的起點是上一段的最後一站) */
export function routeLegs(origin: string, stops: string[], returnToOrigin: boolean): string[] {
  const list = stops.map((s) => s.trim()).filter(Boolean);
  const all = [origin.trim(), ...list, ...(returnToOrigin && origin.trim() ? [origin.trim()] : [])].filter(Boolean);
  if (all.length <= MAX_WAYPOINTS + 2) return [googleRouteUrl(origin, list, returnToOrigin)];
  const urls: string[] = [];
  for (let i = 0; i < all.length - 1; i += MAX_WAYPOINTS + 1) {
    const seg = all.slice(i, i + MAX_WAYPOINTS + 2);
    urls.push(googleRouteUrl(seg[0] as string, seg.slice(1), false));
  }
  return urls;
}

/** Apple 地圖單段導航(Apple 的網址不支援多個中途點,所以逐站提供) */
export function appleLegUrl(from: string, to: string): string {
  const q = new URLSearchParams({ daddr: to.trim(), dirflg: 'd' });
  if (from.trim()) q.set('saddr', from.trim());
  return `https://maps.apple.com/?${q.toString()}`;
}

const toMin = (t: string): number => {
  const [hh = 0, mm = 0] = t.split(':').map(Number);
  return hh * 60 + mm;
};
const toTime = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export interface SlotOptions {
  /** 一天最早、最晚可服務時間 */
  dayStart: string;
  dayEnd: string;
  /** 前後行程之間預留的交通時間(分鐘) */
  bufferMin: number;
  /** 建議的起始時間以幾分鐘為單位對齊 */
  stepMin: number;
  /** 最多回傳幾個建議 */
  limit: number;
}

export const DEFAULT_SLOT: SlotOptions = { dayStart: '08:00', dayEnd: '18:00', bufferMin: 30, stepMin: 30, limit: 4 };

/**
 * 依當天既有行程,建議可以排的開始時間(HH:MM)。
 * 每個建議都與既有行程前後至少隔 bufferMin 分鐘,且在 dayStart–dayEnd 之內。
 */
export function suggestSlots(busy: { start: string; end: string }[], durationMin: number, opt: Partial<SlotOptions> = {}): string[] {
  const o = { ...DEFAULT_SLOT, ...opt };
  if (durationMin <= 0) return [];
  const blocks = busy.map((b) => [toMin(b.start) - o.bufferMin, toMin(b.end) + o.bufferMin] as const);
  const out: string[] = [];
  const first = Math.ceil(toMin(o.dayStart) / o.stepMin) * o.stepMin;
  for (let s = first; s + durationMin <= toMin(o.dayEnd) && out.length < o.limit; s += o.stepMin) {
    const e = s + durationMin;
    if (blocks.every(([bs, be]) => e <= bs || s >= be)) out.push(toTime(s));
  }
  return out;
}

/** 加分鐘;不跨日(最晚 23:59) */
export const addMinutes = (t: string, m: number): string => toTime(Math.min(toMin(t) + m, 23 * 60 + 59));
export const minutesBetween = (a: string, b: string): number => toMin(b) - toMin(a);
