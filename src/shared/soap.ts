// SPEC §2.3 SOAP 內容結構(存於 soap_notes 的四個 JSON 欄位)與相關純函式。
// 注意:SPEC 原文的 `npre` 為 NPRS 之筆誤,本實作欄位名為 `nprs`。
// 內容皆為特種個資,不得寫入 log。
import type { Encounter, SoapNote } from './schema';

export type InterventionCategory = 'manual' | 'exercise' | 'functional' | 'education';
export type Trend = 'improving' | 'maintaining' | 'declining';
export type RiskFlag = 'fall' | 'cardiac' | 'skin' | 'swallowing' | 'other';

export interface Dose {
  sets: number | null;
  reps: number | null;
  resistance: string | null;
  duration: string | null;
}

export interface Intervention {
  category: InterventionCategory;
  item_id: string;
  dose: Dose;
}

export interface Measure {
  test_id: string;
  value: number;
  unit: string;
  measured_at: string;
}

export interface Observation {
  region: string;
  quality_tag: string[];
  note: string;
}

export interface HepItem {
  item_id: string;
  dose: Dose;
  video_ref: string | null;
}

/** 疼痛描述(規格外擴充):性質、加重/緩解因子、型態 */
export interface PainDetail {
  quality: string[];
  aggravating: string;
  easing: string;
  pattern: string;
}

/** 關節活動度一列:左右側各一值;頸、軀幹等中線部位只填 mid。單位:度 */
export interface RomItem {
  joint: string;
  motion: string;
  /** A=主動(AROM)、P=被動(PROM) */
  mode: 'A' | 'P';
  left: number | null;
  right: number | null;
  mid: number | null;
  /** 測量時誘發疼痛 */
  pain: boolean;
}

/** 徒手肌力測試(MMT)一列:0–5 級,可加 +/-(例:4-、3+) */
export interface MmtItem {
  muscle: string;
  left: string | null;
  right: string | null;
}

export interface Subjective {
  chief_complaint: string;
  nprs: { score: number | null; site: string[] };
  pain_detail: PainDetail;
  borg_rpe: number | null;
  hep_adherence: { prescribed: string[]; reported_sessions: number | null; note: string };
  flags: { sleep: boolean; appetite: boolean; mood: boolean; note: string };
}

export interface Objective {
  vitals: { bp_s: number | null; bp_d: number | null; hr: number | null; spo2: number | null };
  measures: Measure[];
  observations: Observation[];
  interventions: Intervention[];
  rom: RomItem[];
  mmt: MmtItem[];
  /** 步態描述(治療師記錄,系統不判讀) */
  gait: string;
  /** 平衡/姿勢控制描述 */
  balance: string;
}

export interface GoalProgress {
  goal_id: string;
  baseline: number | null;
  current: number | null;
  target: number | null;
  pct: number | null;
}

export interface Assessment {
  goal_progress: GoalProgress[];
  clinical_reasoning: string;
  trend: Trend | null;
  /** 治療師自行勾選;系統不做自動判讀(CLAUDE.md 禁止事項) */
  risk_flags: RiskFlag[];
}

export interface Plan {
  next_focus: string;
  hep: HepItem[];
  frequency_change: string;
  referral: string;
}

export interface SoapContent {
  subjective: Subjective;
  objective: Objective;
  assessment: Assessment;
  plan: Plan;
}

export const emptyDose = (): Dose => ({ sets: null, reps: null, resistance: null, duration: null });

export function emptySoap(): SoapContent {
  return {
    subjective: {
      chief_complaint: '',
      nprs: { score: null, site: [] },
      pain_detail: { quality: [], aggravating: '', easing: '', pattern: '' },
      borg_rpe: null,
      hep_adherence: { prescribed: [], reported_sessions: null, note: '' },
      flags: { sleep: false, appetite: false, mood: false, note: '' },
    },
    objective: {
      vitals: { bp_s: null, bp_d: null, hr: null, spo2: null },
      measures: [],
      observations: [],
      interventions: [],
      rom: [],
      mmt: [],
      gait: '',
      balance: '',
    },
    assessment: { goal_progress: [], clinical_reasoning: '', trend: null, risk_flags: [] },
    plan: { next_focus: '', hep: [], frequency_change: '', referral: '' },
  };
}

function obj(v: Record<string, unknown> | null): Record<string, unknown> {
  return v ?? {};
}

/** 將儲存的四個 JSON 欄位還原為完整結構(缺漏欄位以預設值補齊,相容舊資料) */
export function parseSoap(note: Pick<SoapNote, 'subjective' | 'objective' | 'assessment' | 'plan'> | null): SoapContent {
  const base = emptySoap();
  if (!note) return base;
  const s = obj(note.subjective) as Partial<Subjective>;
  const o = obj(note.objective) as Partial<Objective>;
  const a = obj(note.assessment) as Partial<Assessment>;
  const p = obj(note.plan) as Partial<Plan>;
  return {
    subjective: {
      ...base.subjective,
      ...s,
      nprs: { ...base.subjective.nprs, ...(s.nprs ?? {}) },
      pain_detail: { ...base.subjective.pain_detail, ...(s.pain_detail ?? {}) },
      hep_adherence: { ...base.subjective.hep_adherence, ...(s.hep_adherence ?? {}) },
      flags: { ...base.subjective.flags, ...(s.flags ?? {}) },
    },
    objective: { ...base.objective, ...o, vitals: { ...base.objective.vitals, ...(o.vitals ?? {}) } },
    assessment: { ...base.assessment, ...a },
    plan: { ...base.plan, ...p },
  };
}

/** 轉為可存入 soap_notes 的四個欄位 */
export function serializeSoap(c: SoapContent): Pick<SoapNote, 'subjective' | 'objective' | 'assessment' | 'plan'> {
  return {
    subjective: c.subjective as unknown as Record<string, unknown>,
    objective: c.objective as unknown as Record<string, unknown>,
    assessment: c.assessment as unknown as Record<string, unknown>,
    plan: c.plan as unknown as Record<string, unknown>,
  };
}

/**
 * 快速模式「複製上次治療」:把上次的介入清單、觀察與 HEP 處方帶入新紀錄,讓「寫紀錄」變成「校對紀錄」。
 * 刻意不複製:測驗數值、生命徵象、NPRS、主訴(這些是本次新測量,舊值不可冒充新值)。
 */
export function prefillFromPrevious(prev: SoapContent | null): SoapContent {
  const next = emptySoap();
  if (!prev) return next;
  next.objective.interventions = prev.objective.interventions.map((i) => ({ ...i, dose: { ...i.dose } }));
  next.objective.observations = prev.objective.observations.map((o) => ({ ...o, quality_tag: [...o.quality_tag] }));
  next.plan.hep = prev.plan.hep.map((h) => ({ ...h, dose: { ...h.dose } }));
  next.plan.next_focus = prev.plan.next_focus;
  next.subjective.hep_adherence.prescribed = prev.plan.hep.map((h) => h.item_id);
  // ROM/MMT:只帶入「上次量過哪些項目」,數值留空重新測量(舊值顯示為參考,不冒充本次數值)
  next.objective.rom = prev.objective.rom.map((r) => ({ ...r, left: null, right: null, mid: null, pain: false }));
  next.objective.mmt = prev.objective.mmt.map((m) => ({ ...m, left: null, right: null }));
  return next;
}

/** 簽章前提:S 有主訴,O 至少有一項介入/測驗/觀察。其餘欄位不強制,以免擋住日常回診。 */
export function soapMissing(c: SoapContent): string[] {
  const missing: string[] = [];
  if (c.subjective.chief_complaint.trim() === '') missing.push('主訴');
  const o = c.objective;
  const objectiveCount = o.interventions.length + o.measures.length + o.observations.length + filledRom(o.rom).length + filledMmt(o.mmt).length + (o.gait.trim() ? 1 : 0) + (o.balance.trim() ? 1 : 0);
  if (objectiveCount === 0) missing.push('介入、測驗或觀察(至少一項)');
  return missing;
}

/** 從同一個案的服務紀錄中找出「上一次」自費紀錄(排除自己、取最新版本、日期最近者) */
export function pickPreviousEncounter(all: Encounter[], excludeId: string | null): Encounter | null {
  const superseded = new Set(all.map((e) => e.supersedes_id).filter((x): x is string => x !== null));
  const cand = all
    .filter((e) => e.track === 'self_pay' && e.id !== excludeId && !superseded.has(e.id))
    .sort((a, b) => b.service_date.localeCompare(a.service_date) || b.start_time.localeCompare(a.start_time) || b.created_at.localeCompare(a.created_at));
  return cand[0] ?? null;
}

/** 有填數值的 ROM 列(快速模式帶入但未測的空列不算) */
export function filledRom(list: RomItem[]): RomItem[] {
  return list.filter((r) => r.left !== null || r.right !== null || r.mid !== null);
}

/** 有填等級的 MMT 列 */
export function filledMmt(list: MmtItem[]): MmtItem[] {
  return list.filter((m) => (m.left ?? '') !== '' || (m.right ?? '') !== '');
}

/** MMT 等級選項 */
export const MMT_GRADES = ['0', '1', '2-', '2', '2+', '3-', '3', '3+', '4-', '4', '4+', '5'] as const;

/** 關節與可量測動作;中線部位(頸、軀幹)只有單一數值 */
export const ROM_JOINTS: Record<string, { label: string; midline: boolean; motions: string[] }> = {
  neck: { label: '頸', midline: true, motions: ['屈曲', '伸直', '左側彎', '右側彎', '左旋轉', '右旋轉'] },
  trunk: { label: '軀幹', midline: true, motions: ['屈曲', '伸直', '左側彎', '右側彎', '左旋轉', '右旋轉'] },
  shoulder: { label: '肩', midline: false, motions: ['屈曲', '伸直', '外展', '內收', '外轉', '內轉'] },
  elbow: { label: '肘', midline: false, motions: ['屈曲', '伸直', '旋前', '旋後'] },
  wrist: { label: '腕', midline: false, motions: ['屈曲', '伸直', '橈偏', '尺偏'] },
  hip: { label: '髖', midline: false, motions: ['屈曲', '伸直', '外展', '內收', '外轉', '內轉'] },
  knee: { label: '膝', midline: false, motions: ['屈曲', '伸直'] },
  ankle: { label: '踝', midline: false, motions: ['背屈', '蹠屈', '內翻', '外翻'] },
};

/** 常用 MMT 肌群 */
export const MMT_MUSCLES = ['肩屈肌', '肩外展肌', '肩外轉肌', '肘屈肌', '肘伸肌', '腕伸肌', '握力', '髖屈肌', '髖伸肌', '髖外展肌', '髖內收肌', '膝伸肌(股四頭肌)', '膝屈肌(膕旁肌)', '踝背屈肌', '踝蹠屈肌'] as const;

/** 疼痛性質常用選項 */
export const PAIN_QUALITIES = ['痠痛', '刺痛', '鈍痛', '抽痛', '灼熱', '麻', '緊繃', '放射痛'] as const;

/** ROM 列的顯示文字,例:「膝 屈曲(AROM)左 120° 右 95°*」(* 為測量時疼痛) */
export function romText(r: RomItem): string {
  const j = ROM_JOINTS[r.joint];
  const v = (n: number | null): string => (n === null ? '–' : `${n}°`);
  const vals = j?.midline ? v(r.mid) : `左 ${v(r.left)} 右 ${v(r.right)}`;
  return `${j?.label ?? r.joint} ${r.motion}(${r.mode === 'A' ? 'AROM' : 'PROM'})${vals}${r.pain ? '(疼痛)' : ''}`;
}

/** MMT 列的顯示文字,例:「膝伸肌(股四頭肌) 左 5 右 4-」 */
export function mmtText(m: MmtItem): string {
  return `${m.muscle} 左 ${m.left ?? '–'} 右 ${m.right ?? '–'}`;
}

export interface ExamHistoryRow {
  /** 例:「膝 屈曲(AROM)右」、「膝伸肌(股四頭肌) 左」 */
  label: string;
  /** 與 dates 對齊的數值文字;該次未測為 null */
  values: (string | null)[];
}

/**
 * 歷次理學檢查對照表(病歷總覽/列印用):把各次的 ROM、MMT 依「項目 + 側別」整理成一列,欄為日期(舊→新)。
 * 只整理數值,不做判讀。
 */
export function examHistory(visits: { date: string; content: SoapContent }[]): { dates: string[]; rom: ExamHistoryRow[]; mmt: ExamHistoryRow[] } {
  const used = visits.filter((v) => filledRom(v.content.objective.rom).length + filledMmt(v.content.objective.mmt).length > 0);
  const dates = used.map((v) => v.date);
  const romRows = new Map<string, (string | null)[]>();
  const mmtRows = new Map<string, (string | null)[]>();
  const put = (map: Map<string, (string | null)[]>, key: string, idx: number, val: string): void => {
    if (!map.has(key)) map.set(key, dates.map(() => null));
    (map.get(key) as (string | null)[])[idx] = val;
  };
  used.forEach((v, idx) => {
    for (const r of filledRom(v.content.objective.rom)) {
      const j = ROM_JOINTS[r.joint];
      const base = `${j?.label ?? r.joint} ${r.motion}(${r.mode === 'A' ? 'AROM' : 'PROM'})`;
      const mark = r.pain ? '*' : '';
      if (j?.midline) {
        if (r.mid !== null) put(romRows, base, idx, `${r.mid}°${mark}`);
      } else {
        if (r.left !== null) put(romRows, `${base}左`, idx, `${r.left}°${mark}`);
        if (r.right !== null) put(romRows, `${base}右`, idx, `${r.right}°${mark}`);
      }
    }
    for (const m of filledMmt(v.content.objective.mmt)) {
      if ((m.left ?? '') !== '') put(mmtRows, `${m.muscle} 左`, idx, m.left as string);
      if ((m.right ?? '') !== '') put(mmtRows, `${m.muscle} 右`, idx, m.right as string);
    }
  });
  const rows = (map: Map<string, (string | null)[]>): ExamHistoryRow[] => [...map.entries()].map(([label, values]) => ({ label, values }));
  return { dates, rom: rows(romRows), mmt: rows(mmtRows) };
}
