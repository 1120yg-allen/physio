// 到期提醒(規格外新增,使用者同意):只提醒「行政上的期限」,不涉及任何臨床判斷。
// 來源:診斷證明/照會單有效期限、治療目標期限、長照照顧計畫/合約迄日、人員資格有效期。
import type { Goal, LtcContract, LtcPlan, LtcStaff, Patient } from './schema';

/** 幾天內到期就開始提醒 */
export const DUE_WINDOW = { referral: 14, goal: 14, plan: 30, contract: 30, staff: 30 } as const;

export type DueKind = keyof typeof DUE_WINDOW;

export interface DueItem {
  kind: DueKind;
  /** 到期日 YYYY-MM-DD */
  date: string;
  /** 剩幾天(負數 = 已過期幾天) */
  days: number;
  title: string;
  /** 點擊前往的畫面 */
  href: string;
}

const DAY_MS = 86_400_000;
export function daysUntil(today: string, date: string): number {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);
}

export const DUE_LABEL: Record<DueKind, string> = {
  referral: '診斷證明/照會單',
  goal: '治療目標期限',
  plan: '長照照顧計畫',
  contract: '長照特約合約',
  staff: '人員資格',
};

/**
 * 列出即將到期或已過期(過期 60 天內)的項目,最急的在前。
 * 已結案個案不提醒。
 */
export function dueItems(today: string, data: { patients: Patient[]; goals: Goal[]; plans: LtcPlan[]; contracts: LtcContract[]; staff: LtcStaff[] }): DueItem[] {
  const out: DueItem[] = [];
  const active = new Map(data.patients.filter((p) => !p.archived_at).map((p) => [p.id, p]));
  const push = (kind: DueKind, date: string | null | undefined, title: string, href: string): void => {
    if (!date) return;
    const days = daysUntil(today, date);
    if (days <= DUE_WINDOW[kind] && days >= -60) out.push({ kind, date, days, title, href });
  };
  for (const p of active.values()) {
    if (p.referral_required && p.referral_doc) push('referral', p.referral_doc.valid_until, p.name, `#/patient/${p.id}`);
  }
  for (const g of data.goals) {
    const p = active.get(g.patient_id);
    if (p) push('goal', g.deadline, `${p.name}:${g.description}`, `#/patient/${p.id}`);
  }
  for (const pl of data.plans) {
    const p = active.get(pl.patient_id);
    if (p && pl.status === 'active') push('plan', pl.end_date, p.name, `#/ltc/settings/${p.id}`);
  }
  for (const c of data.contracts) push('contract', c.end_date, c.name, '#/ltc/settings');
  for (const s of data.staff) push('staff', s.valid_to, s.name, '#/ltc/settings');
  return out.sort((a, b) => a.days - b.days || a.title.localeCompare(b.title, 'zh-Hant'));
}

/** 「剩 3 天」「今天到期」「已過期 2 天」 */
export function dueText(days: number): string {
  if (days === 0) return '今天到期';
  return days > 0 ? `剩 ${days} 天` : `已過期 ${-days} 天`;
}
