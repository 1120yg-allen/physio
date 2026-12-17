// 薪資匯出(規格外新增,使用者同意):把某月的訪視、自費收據、交通里程整理成「薪資計算本」可匯入的格式。
// 只帶計薪需要的欄位:日期、起訖時間與時數、長照/自費、服務代碼、狀態、收據金額、里程。
// 不帶 SOAP、診斷、地址、電話;個案只帶遮蔽後的簡稱(例:王○明)。
// 檔案只在本機產生,由使用者自行貼到或選進薪資計算本,不經任何雲端服務(C1)。
// 本檔不判斷是否計入薪資:由薪資計算本預判、使用者逐筆決定。
import type { Encounter, EncounterTrack, PayMethod, Receipt, Trip, TripMode } from './schema';

export const PAYROLL_FORMAT = 'physio-payroll';
export const PAYROLL_VERSION = 1;

export type PayrollVisitStatus = 'signed' | 'draft' | 'no_show';

export interface PayrollReceipt {
  number: string;
  issued_on: string;
  amount: number;
  method: PayMethod;
  voided: boolean;
}

export interface PayrollVisit {
  kind: 'visit';
  /** 來源編號:同一次服務的所有更正版共用(取版本鏈第一版的 id),重複匯入時用來對應 */
  src: string;
  date: string;
  start: string;
  end: string;
  /** 由起訖時間換算的時數(兩位小數) */
  hours: number;
  track: EncounterTrack;
  service_code: string | null;
  status: PayrollVisitStatus;
  version: number;
  who: string;
  /** 連到這次服務(任一版本)的收據/發票登記,含已作廢 */
  receipts: PayrollReceipt[];
  /** 未作廢收據金額合計 */
  amount: number;
}

export interface PayrollLooseReceipt extends PayrollReceipt {
  kind: 'receipt';
  src: string;
  date: string;
  who: string;
}

export interface PayrollTrip {
  kind: 'trip';
  src: string;
  date: string;
  km: number;
  cost: number;
  mode: TripMode;
}

export type PayrollItem = PayrollVisit | PayrollLooseReceipt | PayrollTrip;

export interface PayrollExport {
  format: typeof PAYROLL_FORMAT;
  version: typeof PAYROLL_VERSION;
  month: string;
  exported_at: string;
  items: PayrollItem[];
}

/** 個案簡稱:保留第一個與最後一個字,中間以 ○ 遮蔽(王大明 → 王○明;林美 → 林○;歐陽娜娜 → 歐○○娜) */
export function maskName(name: string): string {
  const chars = [...name.replace(/\s+/g, '')];
  if (chars.length === 0) return '';
  if (chars.length === 1) return `${chars[0]}○`;
  if (chars.length === 2) return `${chars[0]}○`;
  return `${chars[0]}${'○'.repeat(chars.length - 2)}${chars[chars.length - 1]}`;
}

/** HH:MM → 時數差(兩位小數);格式不對或結束不晚於開始回傳 0 */
export function hoursBetween(start: string, end: string): number {
  const toMin = (t: string): number | null => {
    const m = /^(\d{1,2}):(\d{2})/.exec(t);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const a = toMin(start);
  const b = toMin(end);
  if (a === null || b === null || b <= a) return 0;
  return Math.round(((b - a) / 60) * 100) / 100;
}

/** 依 supersedes_id 找出每筆紀錄所屬版本鏈的第一版 id */
function chainRoots(encounters: Encounter[]): Map<string, string> {
  const byId = new Map(encounters.map((e) => [e.id, e]));
  const roots = new Map<string, string>();
  for (const e of encounters) {
    let cur = e;
    const seen = new Set<string>();
    while (cur.supersedes_id && !seen.has(cur.id)) {
      seen.add(cur.id);
      const prev = byId.get(cur.supersedes_id);
      if (!prev) break;
      cur = prev;
    }
    roots.set(e.id, cur.id);
  }
  return roots;
}

/**
 * 同一次服務只取一版:有已簽章/已送出的版本就取版本號最大的那一版(更正中的草稿不影響已簽章的薪資),
 * 全部都是草稿才取最新草稿。
 */
function pickVersion(chain: Encounter[]): Encounter {
  const final = chain.filter((e) => e.status !== 'draft');
  const pool = final.length ? final : chain;
  return pool.reduce((a, b) => (b.version > a.version ? b : a));
}

export function buildPayrollExport(input: {
  month: string;
  exportedAt: string;
  encounters: Encounter[];
  receipts: Receipt[];
  trips: Trip[];
  patientName: (patientId: string) => string;
}): PayrollExport {
  const { month } = input;
  const roots = chainRoots(input.encounters);
  const chains = new Map<string, Encounter[]>();
  for (const e of input.encounters) {
    const r = roots.get(e.id) as string;
    const list = chains.get(r) ?? [];
    list.push(e);
    chains.set(r, list);
  }

  const toReceipt = (r: Receipt): PayrollReceipt => ({ number: r.number, issued_on: r.issued_on, amount: r.amount, method: r.method, voided: r.status === 'voided' });
  const receiptsByRoot = new Map<string, Receipt[]>();
  const loose: Receipt[] = [];
  for (const r of input.receipts) {
    const root = r.encounter_id ? roots.get(r.encounter_id) : undefined;
    if (root) {
      const list = receiptsByRoot.get(root) ?? [];
      list.push(r);
      receiptsByRoot.set(root, list);
    } else if (r.issued_on.startsWith(month)) {
      loose.push(r);
    }
  }

  const visits: PayrollVisit[] = [];
  for (const [root, chain] of chains) {
    const e = pickVersion(chain);
    if (!e.service_date.startsWith(month)) continue;
    const rs = (receiptsByRoot.get(root) ?? []).slice().sort((a, b) => a.issued_on.localeCompare(b.issued_on) || a.number.localeCompare(b.number));
    visits.push({
      kind: 'visit',
      src: `v:${root}`,
      date: e.service_date,
      start: e.start_time,
      end: e.end_time,
      hours: hoursBetween(e.start_time, e.end_time),
      track: e.track,
      service_code: e.service_code,
      status: e.no_show ? 'no_show' : e.status === 'draft' ? 'draft' : 'signed',
      version: e.version,
      who: maskName(input.patientName(e.patient_id)),
      receipts: rs.map(toReceipt),
      amount: rs.filter((r) => r.status !== 'voided').reduce((a, r) => a + r.amount, 0),
    });
  }

  const looseItems: PayrollLooseReceipt[] = loose.map((r) => ({ kind: 'receipt', src: `r:${r.id}`, date: r.issued_on, who: maskName(input.patientName(r.patient_id)), ...toReceipt(r) }));
  const tripItems: PayrollTrip[] = input.trips
    .filter((t) => !t.deleted && t.trip_date.startsWith(month))
    .map((t) => ({ kind: 'trip', src: `t:${t.id}`, date: t.trip_date, km: t.km, cost: t.cost, mode: t.mode }));

  const order = (x: PayrollItem): string => `${x.date} ${x.kind === 'visit' ? x.start : x.kind === 'receipt' ? '99:98' : '99:99'} ${x.src}`;
  const items: PayrollItem[] = [...visits, ...looseItems, ...tripItems].sort((a, b) => order(a).localeCompare(order(b)));
  return { format: PAYROLL_FORMAT, version: PAYROLL_VERSION, month, exported_at: input.exportedAt, items };
}

/** 匯出摘要(畫面顯示用) */
export function payrollSummary(x: PayrollExport): { ltc: number; selfPay: number; drafts: number; receipts: number; trips: number } {
  const v = x.items.filter((i): i is PayrollVisit => i.kind === 'visit');
  return {
    ltc: v.filter((i) => i.track === 'ltc').length,
    selfPay: v.filter((i) => i.track === 'self_pay').length,
    drafts: v.filter((i) => i.status === 'draft').length,
    receipts: x.items.filter((i) => i.kind === 'receipt').length,
    trips: x.items.filter((i) => i.kind === 'trip').length,
  };
}
