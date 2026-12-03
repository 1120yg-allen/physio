// 伺服器見證時間(簽章見證鏈)。只回傳紀錄編號與時間,不含個案資料。
import { toTaipeiIso } from '../shared/time';
import { STATIC_MODE } from './env';

/** 取得伺服器見證時間;離線或純本機版回傳 null(簽章時間僅來自裝置時鐘,標示「待確認」)。 */
export async function fetchWitness(): Promise<Map<string, string> | null> {
  if (STATIC_MODE || !navigator.onLine) return null;
  try {
    const r = await fetch('api/witness', { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return null;
    return new Map(((await r.json()) as { id: string; t: string }[]).map((w) => [w.id, w.t]));
  } catch {
    return null;
  }
}

/** 版本軌跡、病歷列印共用的見證說明文字 */
export function witnessLabel(witness: Map<string, string> | null, encounterId: string): string {
  if (witness === null) return '伺服器見證:無法連線,待確認';
  const t = witness.get(encounterId);
  return t ? `伺服器見證 ${fmtTs(t)}` : '伺服器見證:待伺服器確認';
}

/** ISO 時間戳 → 台北時間「YYYY-MM-DD HH:MM:SS」(伺服器見證時間存為 UTC,顯示一律換成台北時間) */
export function fmtTs(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : toTaipeiIso(new Date(ms)).slice(0, 19).replace('T', ' ');
}
