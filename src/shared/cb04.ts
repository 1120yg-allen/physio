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
  /** 達成率(照管系統下拉選項的文字) */
  rate: string;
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
  learning: { cooperation: Rating3 | null; return_demo: Rating3 | null };
  /** 前次指導追蹤 */
  prev_guidance: string;
  /** 指導追蹤成效 */
  guidance_effect: string;
  /** 介入項目代碼(見 CB04_INTERVENTIONS) */
  interventions: string[];
  /** 38 其他問題處理的內容 */
  intervention_other: string;
  /** 指導建議 */
  guidance: string;
  next_visit: { date: string; time: string };
  close_case: boolean | null;
  /** 輔評(輔具評估) */
  aux_eval: boolean | null;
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

/** 達成率建議選項(可自由輸入;待對照照管系統下拉選單原文) */
export const GOAL_RATE_SUGGESTIONS: readonly string[] = ['0%', '25%', '50%', '75%', '100%'];

/** 指導追蹤成效建議選項(可自由輸入;待對照照管系統下拉選單原文) */
export const GUIDANCE_EFFECT_SUGGESTIONS: readonly string[] = ['未達30%,尚需加強指導', '30%~70%,持續指導', '70%以上,已能正確執行'];

/** 復能目標達成情形建議文字 */
export const REABLEMENT_SUGGESTIONS: readonly string[] = ['尚未滿1照顧組合之次數'];

export const GOALS_PER_TERM = 3;

const emptyGoals = (): Cb04Goal[] => Array.from({ length: GOALS_PER_TERM }, () => ({ text: '', rate: '' }));

export function emptyCb04(): Cb04 {
  return {
    v: 1,
    copay: null,
    guide_target: { patient: false, family: false, family_note: '', caregiver: false, other: false, other_note: '' },
    short_goals: emptyGoals(),
    long_goals: emptyGoals(),
    status: { mental: null, stamina: null, cooperation: null, execution: null },
    learning: { cooperation: null, return_demo: null },
    prev_guidance: '',
    guidance_effect: '',
    interventions: [],
    intervention_other: '',
    guidance: '',
    next_visit: { date: '', time: '' },
    close_case: null,
    aux_eval: null,
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const bool = (v: unknown): boolean => v === true;
const triBool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const rating = (v: unknown): Rating3 | null => (v === 'good' || v === 'fair' || v === 'poor' ? v : null);

function goals(v: unknown): Cb04Goal[] {
  const list = Array.isArray(v) ? v : [];
  return Array.from({ length: GOALS_PER_TERM }, (_, i) => {
    const g = list[i];
    return isObj(g) ? { text: str(g.text), rate: str(g.rate) } : { text: '', rate: '' };
  });
}

/** 將資料庫讀出的 JSON 整理成完整結構(缺欄位補預設,型別不符者丟棄) */
export function normalizeCb04(raw: unknown): Cb04 {
  if (!isObj(raw)) return emptyCb04();
  const gt = isObj(raw.guide_target) ? raw.guide_target : {};
  const st = isObj(raw.status) ? raw.status : {};
  const le = isObj(raw.learning) ? raw.learning : {};
  const nv = isObj(raw.next_visit) ? raw.next_visit : {};
  const known = new Set(CB04_INTERVENTIONS.map((x) => x.code));
  return {
    v: 1,
    copay: typeof raw.copay === 'number' && Number.isFinite(raw.copay) ? raw.copay : null,
    guide_target: { patient: bool(gt.patient), family: bool(gt.family), family_note: str(gt.family_note), caregiver: bool(gt.caregiver), other: bool(gt.other), other_note: str(gt.other_note) },
    short_goals: goals(raw.short_goals),
    long_goals: goals(raw.long_goals),
    status: { mental: rating(st.mental), stamina: rating(st.stamina), cooperation: rating(st.cooperation), execution: rating(st.execution) },
    learning: { cooperation: rating(le.cooperation), return_demo: rating(le.return_demo) },
    prev_guidance: str(raw.prev_guidance),
    guidance_effect: str(raw.guidance_effect),
    interventions: Array.isArray(raw.interventions) ? raw.interventions.filter((c): c is string => typeof c === 'string' && known.has(c)) : [],
    intervention_other: str(raw.intervention_other),
    guidance: str(raw.guidance),
    next_visit: { date: str(nv.date), time: str(nv.time) },
    close_case: triBool(raw.close_case),
    aux_eval: triBool(raw.aux_eval),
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
  c.short_goals = prev.short_goals.map((g) => ({ text: g.text, rate: '' }));
  c.long_goals = prev.long_goals.map((g) => ({ text: g.text, rate: '' }));
  c.prev_guidance = prev.guidance;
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
export function cb04MissingFields(r: Pick<LtcRecord, 'executed_content'>, c: Cb04): string[] {
  const miss: string[] = [];
  if (!hasGuideTarget(c.guide_target)) miss.push('指導對象');
  if (!c.short_goals.some((g) => g.text.trim())) miss.push('短期目標');
  if (!r.executed_content?.trim()) miss.push('本次服務內容');
  if (!c.guidance.trim()) miss.push('指導建議');
  if (c.interventions.includes('38') && !c.intervention_other.trim()) miss.push('其他介入項目內容');
  return miss;
}

export function interventionText(c: Cb04): string {
  return CB04_INTERVENTIONS.filter((x) => c.interventions.includes(x.code))
    .map((x) => (x.code === '38' && c.intervention_other.trim() ? `${x.code} ${x.label}(${c.intervention_other.trim()})` : `${x.code} ${x.label}`))
    .join('、');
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
export function cb04Sections(r: Pick<LtcRecord, 'executed_content' | 'completion'>, c: Cb04): { label: string; text: string }[] {
  const goalLines = (list: Cb04Goal[]): string =>
    list.map((g, i) => (g.text.trim() ? `目標${i + 1}:${g.text.trim()}${g.rate ? `(達成率 ${g.rate})` : ''}` : '')).filter(Boolean).join('\n');
  const ratingLine = (items: readonly { key: string; label: string }[], vals: Record<string, Rating3 | null>): string =>
    items.map((x) => (vals[x.key] ? `${x.label}:${RATING3_LABEL[vals[x.key] as Rating3]}` : '')).filter(Boolean).join('、');
  return [
    { label: '指導對象', text: guideTargetText(c.guide_target) },
    { label: '復能目標達成情形', text: r.completion ?? '' },
    { label: '短期目標(1個月)', text: goalLines(c.short_goals) },
    { label: '長期目標(3個月)', text: goalLines(c.long_goals) },
    { label: '個案狀態評估', text: ratingLine(CB04_STATUS_ITEMS, c.status) },
    { label: '本次服務內容', text: r.executed_content ?? '' },
    { label: '照顧者/個案學習成效', text: ratingLine(CB04_LEARNING_ITEMS, c.learning) },
    { label: '前次指導追蹤', text: c.prev_guidance },
    { label: '指導追蹤成效', text: c.guidance_effect },
    { label: '介入項目', text: interventionText(c) },
    { label: '指導建議', text: c.guidance },
    { label: '下次訪視時間', text: [c.next_visit.date ? rocDate(c.next_visit.date) : '', c.next_visit.time].filter(Boolean).join(' ') },
    { label: '是否結案', text: c.close_case === null ? '' : c.close_case ? '是' : '否' },
    { label: '輔評', text: c.aux_eval === null ? '' : c.aux_eval ? '是' : '否' },
  ].filter((s) => s.text.trim() !== '');
}
