// 營運統計(規格外新增,使用者同意):只做計數與加總,不做任何臨床判讀。
// 輸入為完整資料列,輸出只有數字;畫面上才會出現個案姓名。
import type { Encounter, Patient, Receipt } from './schema';

export interface MonthStats {
  month: string; // YYYY-MM
  /** 有效服務人次:已簽章/已送出,且未被已簽章的新版本取代(更正版只算一次) */
  visits: number;
  visitsSelfPay: number;
  visitsLtc: number;
  /** 當月有服務的不重複個案數 */
  patients: number;
  /** 當月新建檔個案數 */
  newPatients: number;
  /** 當月開立且未作廢的收據/發票登記 */
  receipts: number;
  income: number;
  stampTax: number;
  voided: number;
  /** 當月服務但仍是草稿(未簽章)的筆數 */
  drafts: number;
}

export function monthOf(isoDate: string): string {
  return isoDate.slice(0, 7);
}

/** 由某月往前推 n 個月(含當月),新→舊 */
export function recentMonths(month: string, n: number): string[] {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const t = y * 12 + (m - 1) - i;
    out.push(`${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`);
  }
  return out;
}

/** 有效的服務紀錄(已簽章/已送出,且沒有被已簽章的新版本取代) */
export function effectiveVisits(encounters: Encounter[]): Encounter[] {
  const final = encounters.filter((e) => e.status !== 'draft');
  const replaced = new Set(final.map((e) => e.supersedes_id).filter((x): x is string => x !== null));
  return final.filter((e) => !replaced.has(e.id));
}

export function monthStats(months: string[], encounters: Encounter[], patients: Patient[], receipts: Receipt[]): MonthStats[] {
  const visits = effectiveVisits(encounters);
  return months.map((month) => {
    const v = visits.filter((e) => monthOf(e.service_date) === month);
    const r = receipts.filter((x) => monthOf(x.issued_on) === month);
    const ok = r.filter((x) => x.status === 'issued');
    return {
      month,
      visits: v.length,
      visitsSelfPay: v.filter((e) => e.track === 'self_pay').length,
      visitsLtc: v.filter((e) => e.track === 'ltc').length,
      patients: new Set(v.map((e) => e.patient_id)).size,
      newPatients: patients.filter((p) => monthOf(p.created_at) === month).length,
      receipts: ok.length,
      income: ok.reduce((a, x) => a + x.amount, 0),
      stampTax: ok.reduce((a, x) => a + x.stamp_tax, 0),
      voided: r.filter((x) => x.status === 'voided').length,
      drafts: encounters.filter((e) => e.status === 'draft' && monthOf(e.service_date) === month).length,
    };
  });
}

/** 印花稅試算:銀錢收據按金額千分之四,未滿 1 元不計。統一發票免貼印花,回傳 0。是否適用請向記帳士確認。 */
export function stampTaxFor(kind: Receipt['kind'], amount: number): number {
  return kind === 'invoice' ? 0 : Math.floor((amount * 4) / 1000);
}
