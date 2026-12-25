// 長照專業服務紀錄(CB04 復能專業服務紀錄排版):存在 ltc_records.cb04(JSON)。
// 欄位順序依照管/特約單位的服務紀錄表單:訪視詳情 → 生活化目標 → 個案狀態評估 → 本次服務內容
// → 學習成效 → 前次指導追蹤 → 介入項目 → 指導建議 → 下次訪視/結案。
// 全部為純函式,不讀寫資料庫。內容含個案服務資料,不得寫入 log。
import type { LtcRecord } from './schema';

/** 三級評等:佳 / 尚可 / 不佳 */
export type Rating3 = 'good' | 'fair' | 'poor';
export const RATING3_LABEL: Record<Rating3, string> = { good: '佳', fair: '尚可', poor: '不佳' };
export const RATING3_LIST: readonly Rating3[] = ['good', 'fair', 'poor'];

export interface Cb04Goal {
  text: string;
  /** 達成率(照管系統下拉選項,見 GOAL_RATE_OPTIONS) */
  rate: string;
  /** 完成程度(查核要求寫在目標後面的「(已完成__%)」,見 GOAL_LEVEL_OPTIONS) */
  level: string;
}

export interface Cb04GuideTarget {
  patient: boolean;
  family: boolean;
  /** 家屬:稱謂 */
  family_note: string;
  /** 外籍看護 */
  caregiver: boolean;
  other: boolean;
  other_note: string;
}

/** 客觀量測(選填):讓第三者看得懂個案這次的狀況 */
export interface Cb04Vitals {
  bp_sys: number | null;
  bp_dia: number | null;
  hr: number | null;
  spo2: number | null;
  /** 疼痛分數 0–10 */
  pain: number | null;
}

/** 治療師自訂欄位(欄位名稱存在常用句庫,值存在每筆紀錄) */
export interface Cb04Extra {
  name: string;
  value: string;
}

export interface Cb04 {
  v: 1;
  /** 自付額(元) */
  copay: number | null;
  guide_target: Cb04GuideTarget;
  /** 短期目標(1 個月)3 條 */
  short_goals: Cb04Goal[];
  /** 長期目標(3 個月)3 條 */
  long_goals: Cb04Goal[];
  status: { mental: Rating3 | null; stamina: Rating3 | null; cooperation: Rating3 | null; execution: Rating3 | null };
  /** 個案狀態評估的補充說明 */
  status_note: string;
  vitals: Cb04Vitals;
  learning: { cooperation: Rating3 | null; return_demo: Rating3 | null };
  /** 學習成效的補充說明 */
  learning_note: string;
  /** 前次指導追蹤 */
  prev_guidance: string;
  /** 指導追蹤成效 */
  guidance_effect: string;
  /** 介入項目代碼(見 CB04_INTERVENTIONS) */
  interventions: string[];
  /** 38 其他問題處理的內容 */
  intervention_other: string;
  /** 治療師自己加的介入項目(表單清單以外) */
  custom_interventions: string[];
  /** 指導建議 */
  guidance: string;
  next_visit: { date: string; time: string };
  close_case: boolean | null;
  /** 結案報告摘要(是否結案=是時必填) */
  close_summary: string;
  /** 輔評(輔具評估) */
  aux_eval: boolean | null;
  /** 自訂欄位 */
  extra: Cb04Extra[];
  /** 照會日期(第一次訪視填,用來檢查是否逾 7 個工作天) */
  referral_date: string;
  /** 照會逾時說明 */
  delay_note: string;
}

export const CB04_STATUS_ITEMS: readonly { key: keyof Cb04['status']; label: string }[] = [
  { key: 'mental', label: '精神狀況' },
  { key: 'stamina', label: '體力狀況' },
  { key: 'cooperation', label: '配合度' },
  { key: 'execution', label: '執行程度' },
];

export const CB04_LEARNING_ITEMS: readonly { key: keyof Cb04['learning']; label: string }[] = [
  { key: 'cooperation', label: '配合度' },
  { key: 'return_demo', label: '回覆示教' },
];

/** 介入項目(代碼與名稱依服務紀錄表單) */
export const CB04_INTERVENTIONS: readonly { code: string; label: string }[] = [
  { code: '07', label: '移位訓練' },
  { code: '08', label: '走路訓練' },
  { code: '09', label: '上下樓梯訓練' },
  { code: '19', label: '不動症候群評估或訓練' },
  { code: '25', label: '其他醫療照護衛教處理' },
  { code: '26', label: '跌倒風險評估或訓練' },
  { code: '27', label: '安全疑慮評估或訓練' },
  { code: '28', label: '居家環境障礙評估或建議' },
  { code: '32', label: '輔具使用評估或建議' },
  { code: '34', label: '被動關節或牽張運動訓練' },
  { code: '35', label: '肌耐力訓練' },
  { code: '36', label: '墊上運動訓練' },
  { code: '37', label: '坐站姿平衡訓練' },
  { code: '38', label: '其他問題處理' },
];

/** 目標達成率(照管系統下拉選項原文) */
export const GOAL_RATE_OPTIONS: readonly string[] = ['未達30%,尚需加強指導', '未達50%,稍有進步', '達成70%以上,進步多', '達成100%,已達成目標'];

/** 目標完成程度(查核範例的完成率分級,寫在目標後面) */
export const GOAL_LEVEL_OPTIONS: readonly string[] = [
  '完全依賴(0%)', '大量協助(15%)', '中度協助(30%)', '輕度協助(45%)',
  '接觸保護(60%)', '監督保護/口頭提醒(75%)', '獨立完成但還有進步空間(90%)', '獨立完成(100%)',
];

/** 由完成程度選項取出百分比文字(「大量協助(15%)」→「15%」);沒有 % 的舊資料原樣回傳 */
export function ratePercent(rate: string): string {
  const m = /(\d+)\s*%/.exec(rate);
  return m ? `${m[1]}%` : rate.trim();
}

/** 目標加上完成程度:「…每天 2 次(已完成15%)」 */
export function goalWithRate(g: Pick<Cb04Goal, 'text' | 'level'>): string {
  const t = g.text.trim();
  if (!t) return '';
  const pct = ratePercent(g.level);
  return pct ? `${t.replace(/[。.]$/u, '')}(已完成${pct})` : t;
}

/** 指導追蹤成效(照管系統下拉選項原文;第 4 項和目標達成率不同,只有「達成100%」) */
export const GUIDANCE_EFFECT_OPTIONS: readonly string[] = ['未達30%,尚需加強指導', '未達50%,稍有進步', '達成70%以上,進步多', '達成100%'];

/** 復能目標達成情形(照管系統下拉選項原文) */
export const REABLEMENT_OPTIONS: readonly string[] = [
  '尚未滿1照顧組合之次數',
  '已滿1照顧組合之次數,且已達目標',
  '已滿1照顧組合之次數,但尚未達目標',
  '未滿1照顧組合之次數,且已達目標',
  '未滿1照顧組合之次數,但尚未達目標',
];

export const GOALS_PER_TERM = 3;

const emptyGoals = (): Cb04Goal[] => Array.from({ length: GOALS_PER_TERM }, () => ({ text: '', rate: '', level: '' }));

export function emptyCb04(): Cb04 {
  return {
    v: 1,
    copay: null,
    guide_target: { patient: false, family: false, family_note: '', caregiver: false, other: false, other_note: '' },
    short_goals: emptyGoals(),
    long_goals: emptyGoals(),
    status: { mental: null, stamina: null, cooperation: null, execution: null },
    status_note: '',
    vitals: { bp_sys: null, bp_dia: null, hr: null, spo2: null, pain: null },
    learning: { cooperation: null, return_demo: null },
    learning_note: '',
    prev_guidance: '',
    guidance_effect: '',
    interventions: [],
    intervention_other: '',
    custom_interventions: [],
    guidance: '',
    next_visit: { date: '', time: '' },
    close_case: null,
    close_summary: '',
    aux_eval: null,
    extra: [],
    referral_date: '',
    delay_note: '',
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const bool = (v: unknown): boolean => v === true;
const triBool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const rating = (v: unknown): Rating3 | null => (v === 'good' || v === 'fair' || v === 'poor' ? v : null);

function goals(v: unknown): Cb04Goal[] {
  const list = Array.isArray(v) ? v : [];
  return Array.from({ length: GOALS_PER_TERM }, (_, i) => {
    const g = list[i];
    if (!isObj(g)) return { text: '', rate: '', level: '' };
    // 早期版本把完成程度(如「大量協助(15%)」)存在 rate:搬到 level
    const rate = str(g.rate);
    const legacyLevel = GOAL_LEVEL_OPTIONS.includes(rate);
    return { text: str(g.text), rate: legacyLevel ? '' : rate, level: str(g.level) || (legacyLevel ? rate : '') };
  });
}

/** 將資料庫讀出的 JSON 整理成完整結構(缺欄位補預設,型別不符者丟棄) */
export function normalizeCb04(raw: unknown): Cb04 {
  if (!isObj(raw)) return emptyCb04();
  const gt = isObj(raw.guide_target) ? raw.guide_target : {};
  const st = isObj(raw.status) ? raw.status : {};
  const le = isObj(raw.learning) ? raw.learning : {};
  const nv = isObj(raw.next_visit) ? raw.next_visit : {};
  const vt = isObj(raw.vitals) ? raw.vitals : {};
  const seen = new Set<string>();
  const extra: Cb04Extra[] = [];
  for (const x of Array.isArray(raw.extra) ? raw.extra : []) {
    if (!isObj(x)) continue;
    const name = str(x.name).trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    extra.push({ name, value: str(x.value) });
  }
  const known = new Set(CB04_INTERVENTIONS.map((x) => x.code));
  return {
    v: 1,
    copay: typeof raw.copay === 'number' && Number.isFinite(raw.copay) ? raw.copay : null,
    guide_target: { patient: bool(gt.patient), family: bool(gt.family), family_note: str(gt.family_note), caregiver: bool(gt.caregiver), other: bool(gt.other), other_note: str(gt.other_note) },
    short_goals: goals(raw.short_goals),
    long_goals: goals(raw.long_goals),
    status: { mental: rating(st.mental), stamina: rating(st.stamina), cooperation: rating(st.cooperation), execution: rating(st.execution) },
    status_note: str(raw.status_note),
    vitals: { bp_sys: num(vt.bp_sys), bp_dia: num(vt.bp_dia), hr: num(vt.hr), spo2: num(vt.spo2), pain: num(vt.pain) },
    learning: { cooperation: rating(le.cooperation), return_demo: rating(le.return_demo) },
    learning_note: str(raw.learning_note),
    prev_guidance: str(raw.prev_guidance),
    guidance_effect: str(raw.guidance_effect),
    interventions: Array.isArray(raw.interventions) ? raw.interventions.filter((c): c is string => typeof c === 'string' && known.has(c)) : [],
    intervention_other: str(raw.intervention_other),
    custom_interventions: Array.isArray(raw.custom_interventions)
      ? [...new Set(raw.custom_interventions.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean))]
      : [],
    guidance: str(raw.guidance),
    next_visit: { date: str(nv.date), time: str(nv.time) },
    close_case: triBool(raw.close_case),
    close_summary: str(raw.close_summary),
    aux_eval: triBool(raw.aux_eval),
    extra,
    referral_date: str(raw.referral_date),
    delay_note: str(raw.delay_note),
  };
}

/**
 * 新的一次訪視:從上一次紀錄帶入不常變動的內容。
 * 帶入:目標文字(達成率清空)、自付額、指導對象;上次的「指導建議」成為本次的「前次指導追蹤」。
 */
export function carryOver(prev: Cb04 | null): Cb04 {
  const c = emptyCb04();
  if (!prev) return c;
  c.copay = prev.copay;
  c.guide_target = { ...prev.guide_target };
  c.short_goals = prev.short_goals.map((g) => ({ text: g.text, rate: '', level: '' }));
  c.long_goals = prev.long_goals.map((g) => ({ text: g.text, rate: '', level: '' }));
  c.prev_guidance = prev.guidance;
  // 自訂欄位沿用名稱,值清空
  c.extra = prev.extra.map((x) => ({ name: x.name, value: '' }));
  return c;
}

export const hasGuideTarget = (t: Cb04GuideTarget): boolean => t.patient || t.family || t.caregiver || t.other;

export function guideTargetText(t: Cb04GuideTarget): string {
  return [
    t.patient ? '個案' : null,
    t.family ? `家屬${t.family_note ? `:${t.family_note}` : ''}` : null,
    t.caregiver ? '外看' : null,
    t.other ? `其他${t.other_note ? `:${t.other_note}` : ''}` : null,
  ].filter(Boolean).join('、');
}

/** CB04 排版的必填欄位(紀錄有 cb04 時取代舊版的「照顧目標/完成度」要求) */
export function cb04MissingFields(r: Pick<LtcRecord, 'executed_content' | 'feedback'>, c: Cb04, serviceDate?: string): string[] {
  const miss: string[] = [];
  if (!hasGuideTarget(c.guide_target)) miss.push('指導對象');
  if (!c.short_goals.some((g) => g.text.trim())) miss.push('短期目標');
  if (!r.executed_content?.trim()) miss.push('本次服務內容');
  if (!r.feedback?.trim()) miss.push('個案/案家回饋');
  if (!c.guidance.trim()) miss.push('指導建議');
  if (c.interventions.includes('38') && !c.intervention_other.trim()) miss.push('其他介入項目內容');
  if (c.close_case === true && !c.close_summary.trim()) miss.push('結案報告');
  if (serviceDate && referralOverdue(c, serviceDate) && !c.delay_note.trim()) miss.push('照會逾時說明');
  return miss;
}

// ───────────── 照會時效(照會後 7 個工作天內要第一次訪視,逾時要說明) ─────────────

export const REFERRAL_MAX_WORKDAYS = 7;

/** from 隔天起算到 to(含)之間的工作天數(週一到週五;國定假日無法自動判斷) */
export function workdaysBetween(from: string, to: string): number {
  const a = new Date(`${from}T00:00:00Z`);
  const b = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || b <= a) return 0;
  let n = 0;
  for (const d = new Date(a); d < b;) {
    d.setUTCDate(d.getUTCDate() + 1);
    const w = d.getUTCDay();
    if (w !== 0 && w !== 6) n++;
  }
  return n;
}

export const referralOverdue = (c: Pick<Cb04, 'referral_date'>, serviceDate: string): boolean =>
  !!c.referral_date && workdaysBetween(c.referral_date, serviceDate) > REFERRAL_MAX_WORKDAYS;

// ───────────── 撰寫小幫手:服務內容、指導建議 ─────────────

export interface ContentParts { finding: string; done: string; response: string }
/** 三段組成本次服務內容:評估發現 → 執行內容 → 個案反應 */
export function composeContent(p: ContentParts): string {
  return [
    p.finding.trim() ? `評估:${trimEnd(p.finding)}。` : '',
    p.done.trim() ? `執行:${trimEnd(p.done)}。` : '',
    p.response.trim() ? `個案反應:${trimEnd(p.response)}。` : '',
  ].join('');
}

export interface GuidanceParts { what: string; freq: string; who: string; caution: string }
/** 指導建議:做什麼、頻率、誰協助、注意事項 */
export function composeGuidance(p: GuidanceParts): string {
  if (!p.what.trim()) return '';
  const head = [trimEnd(p.what), p.freq.trim() ? trimEnd(p.freq) : '', p.who.trim() ? `由${trimEnd(p.who)}協助` : ''].filter(Boolean).join(',');
  return `${head}。${p.caution.trim() ? `注意:${trimEnd(p.caution)}。` : ''}`;
}

const trimEnd = (s: string): string => s.trim().replace(/[，,。.;;]+$/u, '');

/** 客觀量測文字:「血壓 120/80 mmHg、心跳 72 次/分、血氧 98%、疼痛 3/10」 */
export function vitalsText(v: Cb04Vitals): string {
  return [
    v.bp_sys !== null && v.bp_dia !== null ? `血壓 ${v.bp_sys}/${v.bp_dia} mmHg` : '',
    v.hr !== null ? `心跳 ${v.hr} 次/分` : '',
    v.spo2 !== null ? `血氧 ${v.spo2}%` : '',
    v.pain !== null ? `疼痛 ${v.pain}/10` : '',
  ].filter(Boolean).join('、');
}

/** 客觀量測的合理範圍(超出只提醒,不擋) */
export function vitalsWarnings(v: Cb04Vitals): string[] {
  const out: string[] = [];
  if (v.bp_sys !== null && (v.bp_sys < 60 || v.bp_sys > 250)) out.push('收縮壓數值不太合理,請再確認');
  if (v.bp_dia !== null && (v.bp_dia < 30 || v.bp_dia > 150)) out.push('舒張壓數值不太合理,請再確認');
  if ((v.bp_sys === null) !== (v.bp_dia === null)) out.push('血壓請同時填收縮壓與舒張壓');
  if (v.hr !== null && (v.hr < 30 || v.hr > 220)) out.push('心跳數值不太合理,請再確認');
  if (v.spo2 !== null && (v.spo2 < 50 || v.spo2 > 100)) out.push('血氧應在 50–100%');
  if (v.pain !== null && (v.pain < 0 || v.pain > 10)) out.push('疼痛分數應在 0–10');
  return out;
}

/** 時間輸入:「1530」→「15:30」、「930」→「09:30」;其他格式原樣回傳 */
export function normalizeTime(v: string): string {
  const t = v.trim().replace(/[：.]/g, ':');
  const m = /^(\d{1,2}):?(\d{2})$/.exec(t);
  if (!m) return t;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return t;
  return `${String(hh).padStart(2, '0')}:${m[2]}`;
}

/**
 * 儲存前的「沒填欄位」清單(含選填欄位,供二次確認;不擋儲存)。
 * 目標只列「有寫目標但沒選達成率/完成程度」,以及短期目標 1 沒寫。
 */
export function cb04BlankFields(r: Pick<LtcRecord, 'executed_content' | 'feedback' | 'completion'>, c: Cb04): string[] {
  const out: string[] = [];
  if (c.copay === null) out.push('自付額');
  if (!r.completion?.trim()) out.push('復能目標達成情形');
  if (!hasGuideTarget(c.guide_target)) out.push('指導對象');
  const goalBlanks = (list: Cb04Goal[], term: string): void => {
    list.forEach((g, i) => {
      if (!g.text.trim()) { if (term === '短期' && i === 0) out.push('短期目標1'); return; }
      if (!g.rate.trim()) out.push(`${term}目標${i + 1}的達成率`);
      if (!g.level.trim()) out.push(`${term}目標${i + 1}的完成程度`);
    });
  };
  goalBlanks(c.short_goals, '短期');
  if (!c.long_goals.some((g) => g.text.trim())) out.push('長期目標');
  goalBlanks(c.long_goals, '長期');
  for (const x of CB04_STATUS_ITEMS) if (!c.status[x.key]) out.push(`個案狀態評估:${x.label}`);
  if (!r.executed_content?.trim()) out.push('本次服務內容');
  if (!r.feedback?.trim()) out.push('個案/案家回饋');
  for (const x of CB04_LEARNING_ITEMS) if (!c.learning[x.key]) out.push(`學習成效:${x.label}`);
  if (!c.guidance_effect.trim()) out.push('指導追蹤成效');
  if (c.interventions.length === 0 && c.custom_interventions.length === 0) out.push('介入項目');
  if (c.interventions.includes('38') && !c.intervention_other.trim()) out.push('38 其他問題處理的內容');
  if (!c.guidance.trim()) out.push('指導建議');
  if (c.close_case === null) out.push('是否結案');
  if (c.close_case === true && !c.close_summary.trim()) out.push('結案報告');
  if (c.close_case !== true && !c.next_visit.date) out.push('下次訪視日期');
  if (c.close_case !== true && !c.next_visit.time) out.push('下次訪視時間');
  if (c.aux_eval === null) out.push('輔評');
  for (const x of c.extra) if (!x.value.trim()) out.push(`自訂欄位:${x.name}`);
  return out;
}

// ───────────── 查核常見不符合原因的提醒(不擋上傳) ─────────────

/** 本次服務內容至少這麼多字,第三者才看得懂 */
export const MIN_CONTENT_CHARS = 80;
/** 指導建議至少這麼多字(做什麼、幾次、誰協助、注意事項) */
export const MIN_GUIDANCE_CHARS = 40;
/** 與上次相似度達此值視為「每次內容重複」 */
export const SIMILAR_THRESHOLD = 0.8;

const plain = (s: string): string => s.replace(/[\s\p{P}\p{S}\d]+/gu, '');

/** 兩段文字的相似度(字元雙字組 Dice 係數,0–1;忽略空白、標點與數字) */
export function textSimilarity(a: string, b: string): number {
  const x = plain(a);
  const y = plain(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const grams = (s: string): Map<string, number> => {
    const m = new Map<string, number>();
    if (s.length === 1) m.set(s, 1);
    for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1); }
    return m;
  };
  const gx = grams(x);
  const gy = grams(y);
  let both = 0;
  let total = 0;
  for (const n of gx.values()) total += n;
  for (const n of gy.values()) total += n;
  for (const [g, n] of gx) both += Math.min(n, gy.get(g) ?? 0);
  return (2 * both) / total;
}

const hasNumber = (s: string): boolean => /[0-9０-９一二三四五六七八九十百半兩]/u.test(s);

/**
 * 依照管查核「常見不符合原因」給的提醒:目標要可量化、有完成率;服務內容不可太精簡、
 * 不可每次重複;指導建議要有細節。prev 為同個案上一筆紀錄(比對重複用)。
 */
export function cb04QualityWarnings(
  r: Pick<LtcRecord, 'executed_content' | 'feedback'>,
  c: Cb04,
  prev?: { r: Pick<LtcRecord, 'executed_content' | 'feedback'>; c: Cb04 | null } | null,
): string[] {
  const out: string[] = [];
  const goalCheck = (list: Cb04Goal[], term: string): void => {
    list.forEach((g, i) => {
      if (!g.text.trim()) return;
      if (!hasNumber(g.text)) out.push(`${term}目標${i + 1}沒有可量化的數字(次數、距離、時間或分數)`);
      if (!g.level.trim()) out.push(`${term}目標${i + 1}尚未選完成程度(已完成__%)`);
    });
  };
  goalCheck(c.short_goals, '短期');
  goalCheck(c.long_goals, '長期');
  const content = r.executed_content?.trim() ?? '';
  if (content && plain(content).length < MIN_CONTENT_CHARS) out.push(`本次服務內容只有 ${plain(content).length} 字,建議寫出評估發現、做了什麼、個案反應,讓第三者看得懂`);
  out.push(...vitalsWarnings(c.vitals));
  const guidance = c.guidance.trim();
  if (guidance && plain(guidance).length < MIN_GUIDANCE_CHARS) out.push('指導建議可再加細節:做什麼、每天幾次、誰協助、注意事項');
  if (prev) {
    const pc = prev.r.executed_content?.trim() ?? '';
    const sim = textSimilarity(content, pc);
    if (content && pc && sim >= SIMILAR_THRESHOLD) out.push(`本次服務內容和上次相似度 ${Math.round(sim * 100)}%,請寫出這次個案狀況的不同`);
    const pf = prev.r.feedback?.trim() ?? '';
    const fb = r.feedback?.trim() ?? '';
    if (fb && pf && textSimilarity(fb, pf) >= SIMILAR_THRESHOLD) out.push('個案/案家回饋和上次幾乎相同,請寫這次的反應');
  }
  return out;
}

export function interventionText(c: Cb04): string {
  return [
    ...CB04_INTERVENTIONS.filter((x) => c.interventions.includes(x.code))
      .map((x) => (x.code === '38' && c.intervention_other.trim() ? `${x.code} ${x.label}(${c.intervention_other.trim()})` : `${x.code} ${x.label}`)),
    ...c.custom_interventions,
  ].join('、');
}

/** 專業服務(CB 碼)本次與上次訪視須間隔至少 7 日 */
export const CB_MIN_INTERVAL_DAYS = 7;
export const needsInterval = (code: string | null): boolean => !!code && code.startsWith('CB');

/** 西元 YYYY-MM-DD → 民國 YYY/MM/DD(照管系統顯示格式) */
export function rocDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  if (!y || !m || !d) return iso;
  return `${Number(y) - 1911}/${m}/${d}`;
}

// ───────────── 照顧目標撰寫小幫手(SMART × GAS × 台灣五要素) ─────────────

export type GoalTerm = 'short' | 'long';

export interface GoalParts {
  /** 對象:個案或照顧者(照顧者學習與執行技巧) */
  who: 'patient' | 'caregiver';
  /** 執行活動(S):要做什麼 */
  activity: string;
  /** 執行方式/環境(R):在哪裡、用什麼方式或輔具 */
  method: string;
  /** 協助程度(A) */
  assist: string;
  /** 可測量性(M):時間、頻率、強度 */
  measure: string;
}

export const ASSIST_LEVELS: readonly string[] = ['完全獨立', '在旁人監督下', '在口頭提示下', '在旁人少量協助下', '在旁人中度協助下', '在旁人大量協助下'];

/** 短期 4 週(GAS 0,預期結果)、長期 12 週(GAS +2,超越預期) */
export const TERM_WEEKS: Record<GoalTerm, number> = { short: 4, long: 12 };

const trimPunct = (s: string): string => s.trim().replace(/[，,。.;;]+$/u, '');

/**
 * 組成一句自然語句的照顧目標(不標示 SMART/五要素):
 * 「在 4 週內,個案將能在旁人監督下,使用助行器於家中走道,從臥室步行 10 公尺至客廳,每天 2 次。」
 * 沒填的部分略過;活動沒填時回傳空字串。
 */
export function composeGoal(term: GoalTerm, p: GoalParts): string {
  const activity = trimPunct(p.activity);
  if (!activity) return '';
  const who = p.who === 'caregiver' ? '照顧者' : '個案';
  const parts = [trimPunct(p.assist), trimPunct(p.method), activity].filter(Boolean);
  const measure = trimPunct(p.measure);
  return `在${TERM_WEEKS[term]}週內,${who}將能${parts.join(',')}${measure ? `,${measure}` : ''}。`;
}

// ───────────── 複製到照管系統 ─────────────

/** 依表單順序整理成可貼上的文字(各段一行標題 + 內容) */
export interface Cb04Section {
  label: string;
  /** 可複製貼到照管系統的文字 */
  text: string;
  /** 只顯示、不複製的補充(如照管系統下拉要選的達成率) */
  hint?: string;
}

export function cb04Sections(r: Pick<LtcRecord, 'executed_content' | 'completion' | 'feedback'>, c: Cb04): Cb04Section[] {
  // 每個目標各一段:照管系統每個目標是獨立的文字框 + 達成率下拉
  const goalSecs = (list: Cb04Goal[], term: string): Cb04Section[] =>
    list.map((g, i) => ({ label: `${term}目標${i + 1}`, text: goalWithRate(g), hint: g.rate ? `達成率:${g.rate}` : undefined }));
  const content = [r.executed_content?.trim() ?? '', r.feedback?.trim() ? `個案/案家回饋:${r.feedback.trim()}` : ''].filter(Boolean).join('\n');
  const ratingLine = (items: readonly { key: string; label: string }[], vals: Record<string, Rating3 | null>): string =>
    items.map((x) => (vals[x.key] ? `${x.label}:${RATING3_LABEL[vals[x.key] as Rating3]}` : '')).filter(Boolean).join('、');
  return [
    { label: '照會逾時說明', text: c.delay_note.trim() ? `照會日期 ${c.referral_date ? rocDate(c.referral_date) : ''}:${c.delay_note.trim()}` : '' },
    { label: '指導對象', text: guideTargetText(c.guide_target) },
    { label: '復能目標達成情形', text: r.completion ?? '' },
    ...goalSecs(c.short_goals, '短期'),
    ...goalSecs(c.long_goals, '長期'),
    { label: '個案狀態評估', text: [ratingLine(CB04_STATUS_ITEMS, c.status), c.status_note.trim()].filter(Boolean).join('\n') },
    { label: '客觀量測', text: vitalsText(c.vitals) },
    { label: '本次服務內容', text: content },
    { label: '其他紀錄', text: c.extra.filter((x) => x.value.trim()).map((x) => `${x.name}:${x.value.trim()}`).join('\n') },
    { label: '照顧者/個案學習成效', text: [ratingLine(CB04_LEARNING_ITEMS, c.learning), c.learning_note.trim()].filter(Boolean).join('\n') },
    { label: '前次指導追蹤', text: c.prev_guidance },
    { label: '指導追蹤成效', text: c.guidance_effect },
    { label: '介入項目', text: interventionText(c) },
    { label: '指導建議', text: c.guidance },
    { label: '下次訪視時間', text: [c.next_visit.date ? rocDate(c.next_visit.date) : '', c.next_visit.time].filter(Boolean).join(' ') },
    { label: '是否結案', text: c.close_case === null ? '' : c.close_case ? '是' : '否' },
    { label: '結案報告', text: c.close_case ? c.close_summary : '' },
    { label: '輔評', text: c.aux_eval === null ? '' : c.aux_eval ? '是' : '否' },
  ].filter((s): s is Cb04Section => s.text.trim() !== '');
}
