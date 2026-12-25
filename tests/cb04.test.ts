import { describe, expect, it } from 'vitest';
import {
  GOAL_LEVEL_OPTIONS, GOAL_RATE_OPTIONS, GUIDANCE_EFFECT_OPTIONS, REABLEMENT_OPTIONS, carryOver, cb04BlankFields, cb04MissingFields, cb04QualityWarnings, cb04Sections, composeGoal, emptyCb04, goalWithRate, guideTargetText, interventionText, normalizeCb04, normalizeTime, ratePercent, composeContent, composeGuidance, referralOverdue, vitalsText, vitalsWarnings, workdaysBetween, rocDate, textSimilarity, type Cb04,
} from '../src/shared/cb04';
import { ltcMissingFields, precheck, type LtcContext, type LtcItem } from '../src/shared/ltc';
import { migrate, SqliteRepo } from '../src/server/db';
import { DataService } from '../src/shared/service';
import type { Encounter, LtcRecord, Patient } from '../src/shared/schema';
import { fakeClock, newIdb, patientInput, seqIds, type RepoHandle } from './helpers';

// 測試資料一律為虛構內容,不含任何真實個案資料。
const filled = (): Cb04 => {
  const c = emptyCb04();
  c.copay = 240;
  c.guide_target.patient = true;
  c.guide_target.family = true;
  c.guide_target.family_note = '女兒';
  c.short_goals[0] = { text: '指導個案正確翻身', rate: '未達30%,尚需加強指導', level: '大量協助(15%)' };
  c.long_goals[0] = { text: '在旁人協助下由躺姿轉位坐姿', rate: '', level: '' };
  c.status.mental = 'good';
  c.status.execution = 'fair';
  c.learning.return_demo = 'poor';
  c.prev_guidance = '上次:四肢運動每天兩次';
  c.guidance_effect = '未達30%,尚需加強指導';
  c.interventions = ['07', '34'];
  c.guidance = '每天練習翻身 10 次';
  c.next_visit = { date: '2026-10-17', time: '14:00' };
  c.close_case = false;
  return c;
};

describe('CB04 資料結構', () => {
  it('normalize 補齊缺欄位、丟掉不合法值', () => {
    const c = normalizeCb04({ copay: 'x', short_goals: [{ text: 'A', rate: '25%' }], status: { mental: 'great' }, interventions: ['07', '99', 3], close_case: 'yes' });
    expect(c.copay).toBeNull();
    expect(c.short_goals).toHaveLength(3);
    expect(c.short_goals[0]).toEqual({ text: 'A', rate: '25%', level: '' });
    expect(c.short_goals[2]).toEqual({ text: '', rate: '', level: '' });
    // 早期版本把完成程度存在 rate:搬到 level
    expect(normalizeCb04({ short_goals: [{ text: 'B', rate: '大量協助(15%)' }] }).short_goals[0]).toEqual({ text: 'B', rate: '', level: '大量協助(15%)' });
    expect(c.status.mental).toBeNull();
    expect(c.interventions).toEqual(['07']);
    expect(c.close_case).toBeNull();
    expect(normalizeCb04(null)).toEqual(emptyCb04());
  });

  it('新訪視從上次帶入目標文字(達成率清空)、自付額、指導對象;上次指導建議成為前次指導追蹤', () => {
    const next = carryOver(filled());
    expect(next.short_goals[0]).toEqual({ text: '指導個案正確翻身', rate: '', level: '' });
    expect(next.copay).toBe(240);
    expect(next.guide_target.family_note).toBe('女兒');
    expect(next.prev_guidance).toBe('每天練習翻身 10 次');
    expect(next.guidance).toBe('');
    expect(next.status.mental).toBeNull();
    expect(next.interventions).toEqual([]);
    expect(carryOver(null)).toEqual(emptyCb04());
  });

  it('必填:指導對象、短期目標、本次服務內容、個案/案家回饋、指導建議;勾 38 須填內容;結案須填結案報告', () => {
    expect(cb04MissingFields({ executed_content: null, feedback: null }, emptyCb04())).toEqual(['指導對象', '短期目標', '本次服務內容', '個案/案家回饋', '指導建議']);
    expect(cb04MissingFields({ executed_content: '翻身訓練', feedback: '個案表示較不痠' }, filled())).toEqual([]);
    const c = filled();
    c.interventions.push('38');
    c.close_case = true;
    expect(cb04MissingFields({ executed_content: 'x', feedback: 'y' }, c)).toEqual(['其他介入項目內容', '結案報告']);
    c.close_summary = '服務 3 個月,短期目標皆達成,轉回 A 個管。';
    c.intervention_other = '居家用藥提醒';
    expect(cb04MissingFields({ executed_content: 'x', feedback: 'y' }, c)).toEqual([]);
  });

  it('照管系統下拉選項;完成程度 8 級,目標後面加「(已完成__%)」', () => {
    expect(GOAL_RATE_OPTIONS).toEqual(['未達30%,尚需加強指導', '未達50%,稍有進步', '達成70%以上,進步多', '達成100%,已達成目標']);
    expect(REABLEMENT_OPTIONS).toHaveLength(5);
    expect(GUIDANCE_EFFECT_OPTIONS).toEqual(['未達30%,尚需加強指導', '未達50%,稍有進步', '達成70%以上,進步多', '達成100%']);
    expect(GOAL_LEVEL_OPTIONS).toHaveLength(8);
    expect(GOAL_LEVEL_OPTIONS[0]).toBe('完全依賴(0%)');
    expect(GOAL_LEVEL_OPTIONS[7]).toBe('獨立完成(100%)');
    expect(ratePercent('監督保護/口頭提醒(75%)')).toBe('75%');
    expect(ratePercent('50%')).toBe('50%');
    expect(goalWithRate({ text: '每週外出購物 3 次。', level: '大量協助(15%)' })).toBe('每週外出購物 3 次(已完成15%)');
    expect(goalWithRate({ text: '每週外出購物 3 次', level: '' })).toBe('每週外出購物 3 次');
    expect(goalWithRate({ text: ' ', level: '大量協助(15%)' })).toBe('');
  });

  it('時間輸入 1530 → 15:30', () => {
    expect(normalizeTime('1530')).toBe('15:30');
    expect(normalizeTime('930')).toBe('09:30');
    expect(normalizeTime('14:00')).toBe('14:00');
    expect(normalizeTime('2575')).toBe('2575');
    expect(normalizeTime('')).toBe('');
  });

  it('儲存前列出沒填的欄位(含選填)', () => {
    const empty = cb04BlankFields({ executed_content: null, feedback: null, completion: null }, emptyCb04());
    expect(empty.slice(0, 4)).toEqual(['自付額', '復能目標達成情形', '指導對象', '短期目標1']);
    expect(empty).toContain('個案狀態評估:精神狀況');
    expect(empty).toContain('下次訪視日期');
    const c = filled();
    c.status = { mental: 'good', stamina: 'good', cooperation: 'good', execution: 'good' };
    c.learning = { cooperation: 'good', return_demo: 'fair' };
    c.long_goals[0] = { text: c.long_goals[0]!.text, rate: '未達50%,稍有進步', level: '中度協助(30%)' };
    c.aux_eval = false;
    expect(cb04BlankFields({ executed_content: 'x', feedback: 'y', completion: REABLEMENT_OPTIONS[0]! }, c)).toEqual([]);
    c.short_goals[0]!.rate = '';
    c.close_case = true;
    expect(cb04BlankFields({ executed_content: 'x', feedback: 'y', completion: REABLEMENT_OPTIONS[0]! }, c)).toEqual(['短期目標1的達成率', '結案報告']);
  });

  it('查核提醒:目標無數字/未選完成率、內容太精簡、與上次重複', () => {
    const c = filled();
    const w = cb04QualityWarnings({ executed_content: '翻身訓練', feedback: '還好' }, c);
    expect(w).toContain('短期目標1沒有可量化的數字(次數、距離、時間或分數)');
    expect(w).toContain('長期目標1尚未選完成程度(已完成__%)');
    expect(w.some((x) => x.startsWith('本次服務內容只有'))).toBe(true);
    expect(w).toContain('指導建議可再加細節:做什麼、每天幾次、誰協助、注意事項');

    const long = '評估個案膝關節伸直角度與股四頭肌肌力,目前坐到站需扶扶手,練習坐到站十下兩組,中間休息一分鐘;指導家屬在旁保護並提醒膝蓋對齊腳尖,個案練習後表示膝蓋較不痠,但第二組後段速度變慢需要口頭提醒。';
    const prev = { r: { executed_content: long, feedback: '個案表示膝蓋較不痠' }, c: filled() };
    const dup = cb04QualityWarnings({ executed_content: `${long} `, feedback: '個案表示膝蓋較不痠。' }, c, prev);
    expect(dup.some((x) => x.startsWith('本次服務內容和上次相似度'))).toBe(true);
    expect(dup).toContain('個案/案家回饋和上次幾乎相同,請寫這次的反應');
    const fresh = cb04QualityWarnings({ executed_content: '今日評估步態,個案以四腳拐步行室內走道,轉彎時重心偏移需接觸保護;練習側向跨步與原地轉身各十次,並調整拐杖高度到手腕高度,再請女兒示範保護位置,個案步行十公尺用時較上週縮短。', feedback: '女兒說這週有陪個案到樓下散步兩次' }, c, prev);
    expect(fresh.some((x) => x.includes('相似度') || x.includes('幾乎相同'))).toBe(false);
  });

  it('文字相似度', () => {
    expect(textSimilarity('翻身訓練 10 次', '翻身訓練12次。')).toBe(1);
    expect(textSimilarity('', 'x')).toBe(0);
    expect(textSimilarity('步態訓練', '用藥衛教')).toBe(0);
  });

  it('自訂介入項目:接在表單項目後面,去重、去空白;有自訂項目就不算沒填', () => {
    const c = normalizeCb04({ interventions: ['07'], custom_interventions: [' 呼吸訓練 ', '呼吸訓練', '', 3, '吞嚥衛教'] });
    expect(c.custom_interventions).toEqual(['呼吸訓練', '吞嚥衛教']);
    expect(interventionText(c)).toBe('07 移位訓練、呼吸訓練、吞嚥衛教');
    const only = emptyCb04();
    only.custom_interventions = ['呼吸訓練'];
    expect(cb04BlankFields({ executed_content: null, feedback: null, completion: null }, only)).not.toContain('介入項目');
    expect(carryOver(c).custom_interventions).toEqual([]);
  });

  it('客觀量測:文字與合理範圍提醒', () => {
    const c = emptyCb04();
    c.vitals = { bp_sys: 120, bp_dia: 80, hr: 72, spo2: 98, pain: 3 };
    expect(vitalsText(c.vitals)).toBe('血壓 120/80 mmHg、心跳 72 次/分、血氧 98%、疼痛 3/10');
    expect(vitalsWarnings(c.vitals)).toEqual([]);
    expect(vitalsWarnings({ bp_sys: 120, bp_dia: null, hr: 300, spo2: 101, pain: 11 })).toEqual(['血壓請同時填收縮壓與舒張壓', '心跳數值不太合理,請再確認', '血氧應在 50–100%', '疼痛分數應在 0–10']);
    expect(normalizeCb04({ vitals: { bp_sys: '120', hr: 70 } }).vitals).toEqual({ bp_sys: null, bp_dia: null, hr: 70, spo2: null, pain: null });
  });

  it('自訂欄位:去重、沿用名稱清空值、空值列入沒填、複製在「其他紀錄」', () => {
    const c = normalizeCb04({ extra: [{ name: ' 步行距離 ', value: '10 公尺' }, { name: '步行距離', value: 'x' }, { name: 'TUG', value: '' }, { name: '' }] });
    expect(c.extra).toEqual([{ name: '步行距離', value: '10 公尺' }, { name: 'TUG', value: '' }]);
    expect(carryOver(c).extra).toEqual([{ name: '步行距離', value: '' }, { name: 'TUG', value: '' }]);
    expect(cb04BlankFields({ executed_content: 'x', feedback: 'y', completion: 'z' }, c)).toContain('自訂欄位:TUG');
    expect(cb04Sections({ executed_content: 'x', completion: null, feedback: null }, c).find((s) => s.label === '其他紀錄')!.text).toBe('步行距離:10 公尺');
  });

  it('照會時效:7 個工作天(扣週末),逾時須寫說明', () => {
    expect(workdaysBetween('2026-12-18', '2026-12-21')).toBe(1); // 週五 → 週一
    expect(workdaysBetween('2026-12-01', '2026-12-10')).toBe(7);
    expect(workdaysBetween('2026-12-10', '2026-12-01')).toBe(0);
    const c = emptyCb04();
    c.referral_date = '2026-12-01';
    expect(referralOverdue(c, '2026-12-10')).toBe(false);
    expect(referralOverdue(c, '2026-12-11')).toBe(true);
    const f = { executed_content: 'x', feedback: 'y' };
    expect(cb04MissingFields(f, c, '2026-12-11')).toContain('照會逾時說明');
    c.delay_note = '個案住院中';
    expect(cb04MissingFields(f, c, '2026-12-11')).not.toContain('照會逾時說明');
    expect(cb04Sections({ ...f, completion: null }, c).find((s) => s.label === '照會逾時說明')!.text).toBe('照會日期 115/12/01:個案住院中');
  });

  it('撰寫小幫手:服務內容三段、指導建議四要素', () => {
    expect(composeContent({ finding: '坐到站需扶扶手。', done: '坐到站 10 下 × 2 組', response: '' })).toBe('評估:坐到站需扶扶手。執行:坐到站 10 下 × 2 組。');
    expect(composeGuidance({ what: '練習坐到站', freq: '每天 3 回', who: '女兒', caution: '頭暈就休息' })).toBe('練習坐到站,每天 3 回,由女兒協助。注意:頭暈就休息。');
    expect(composeGuidance({ what: '', freq: 'x', who: 'y', caution: 'z' })).toBe('');
  });

  it('文字輸出:指導對象、介入項目、民國日期', () => {
    const c = filled();
    expect(guideTargetText(c.guide_target)).toBe('個案、家屬:女兒');
    expect(interventionText(c)).toBe('07 移位訓練、34 被動關節或牽張運動訓練');
    expect(rocDate('2026-10-17')).toBe('115/10/17');
  });

  it('依表單順序整理成可貼上的段落,空白段落略過', () => {
    const secs = cb04Sections({ executed_content: '翻身與轉位訓練', completion: '尚未滿1照顧組合之次數', feedback: '女兒說個案這週較願意下床' }, filled());
    expect(secs.map((s) => s.label)).toEqual(['指導對象', '復能目標達成情形', '短期目標1', '長期目標1', '個案狀態評估', '本次服務內容', '照顧者/個案學習成效', '前次指導追蹤', '指導追蹤成效', '介入項目', '指導建議', '下次訪視時間', '是否結案']);
    const g1 = secs.find((s) => s.label === '短期目標1')!;
    expect(g1.text).toBe('指導個案正確翻身(已完成15%)');
    expect(g1.hint).toBe('達成率:未達30%,尚需加強指導');
    expect(secs.find((s) => s.label === '本次服務內容')!.text).toBe('翻身與轉位訓練\n個案/案家回饋:女兒說個案這週較願意下床');
    const closing = { ...filled(), close_case: true, close_summary: '目標達成,結案。' };
    expect(cb04Sections({ executed_content: 'x', completion: null, feedback: null }, closing).find((s) => s.label === '結案報告')!.text).toBe('目標達成,結案。');
    expect(secs.find((s) => s.label === '個案狀態評估')!.text).toBe('精神狀況:佳、執行程度:尚可');
    expect(secs.find((s) => s.label === '下次訪視時間')!.text).toBe('115/10/17 14:00');
  });
});

describe('目標撰寫小幫手', () => {
  it('短期 4 週、長期 12 週,組成自然語句', () => {
    expect(composeGoal('short', { who: 'patient', activity: '從躺姿轉位到坐姿', method: '扶著床欄', assist: '在旁人監督下', measure: '每天 2 次。' }))
      .toBe('在4週內,個案將能在旁人監督下,扶著床欄,從躺姿轉位到坐姿,每天 2 次。');
    expect(composeGoal('long', { who: 'caregiver', activity: '協助個案轉位到輪椅', method: '', assist: '', measure: '' }))
      .toBe('在12週內,照顧者將能協助個案轉位到輪椅。');
    expect(composeGoal('short', { who: 'patient', activity: ' ', method: 'x', assist: 'y', measure: 'z' })).toBe('');
  });
});

describe('長照必填與預檢(CB04)', () => {
  const T = '2026-01-01T00:00:00.000+08:00';
  const enc = (id: string, date: string, code = 'CB04'): Encounter => ({
    id, patient_id: 'p1', track: 'ltc', service_date: date, start_time: '09:00', end_time: '10:00', service_code: code, location: 'home',
    status: 'signed', signed_at: T, version: 1, supersedes_id: null, no_show: null, no_show_photo: null, gps: null, created_at: `${date}T10:00:00.000+08:00`, updated_at: T,
  });
  const rec = (encId: string, cb04: Cb04 | null): LtcRecord => ({
    id: `r-${encId}`, encounter_id: encId, care_goal_id: null, staff_id: 's1', executed_content: '翻身訓練', completion: null, feedback: '個案表示較不痠', quota_month: '2026-11',
    submission_status: 0, cb04, created_at: T, updated_at: T,
  });

  it('有 CB04 內容時不再要求「照顧目標/完成度」;舊紀錄維持原規則', () => {
    expect(ltcMissingFields(enc('e1', '2026-10-10'), rec('e1', filled()))).toEqual([]);
    expect(ltcMissingFields(enc('e1', '2026-10-10'), rec('e1', null))).toEqual(['照顧目標', '指導建議摘要', '完成度']);
    expect(ltcMissingFields(enc('e1', '2026-10-10'), rec('e1', emptyCb04()))).toEqual(['指導對象', '短期目標', '指導建議']);
    expect(ltcMissingFields(enc('e1', '2026-10-10'), { ...rec('e1', filled()), feedback: null })).toEqual(['個案/案家回饋']);
  });

  it('預檢 12:CB 碼兩次訪視間隔不足 7 日 → 警告;CA07 不檢查', () => {
    const patient: Patient = { id: 'p1', name: '測試個案', birth_date: '1945-01-01', gender: null, phone: null, address: null, emergency_contact: null, track: 'ltc', ltc_level: 4, referral_doc: null, referral_required: false, precautions: null, history_note: null, created_at: T, updated_at: T, archived_at: null };
    const ctx: LtcContext = {
      contracts: [{ id: 'c1', name: '特約', start_date: '2026-01-01', end_date: '2026-12-31', created_at: T, updated_at: T }],
      staff: [{ id: 's1', name: '測試治療師', profession: 'PT', ltc_level: 2, valid_from: '2025-01-01', valid_to: null, created_at: T, updated_at: T }],
      plans: [{ id: 'pl1', patient_id: 'p1', start_date: '2026-01-01', end_date: '2026-12-31', status: 'active', closed_at: null, fa400_done_at: null, note: null, created_at: T, updated_at: T }],
      quotas: ['CB04', 'CA07'].map((code) => ({ id: `q-${code}`, patient_id: 'p1', quota_month: '2026-11', service_code: code, allowed_count: 6, created_at: T, updated_at: T })),
      suspensions: [], patients: [patient],
    };
    const it_ = (id: string, date: string, code = 'CB04'): LtcItem => ({ encounter: enc(id, date, code), record: rec(id, filled()) });
    const issues = precheck({ today: '2026-11-05', candidates: [it_('e1', '2026-10-03'), it_('e2', '2026-10-08'), it_('e3', '2026-10-15')], submitted: [], context: ctx });
    expect(issues.filter((i) => i.check === 12).map((i) => i.encounter_id)).toEqual(['e2']);
    expect(issues.find((i) => i.check === 12)!.severity).toBe('warn');
    const ca = precheck({ today: '2026-11-05', candidates: [it_('a1', '2026-10-03', 'CA07'), it_('a2', '2026-10-05', 'CA07')], submitted: [], context: ctx });
    expect(ca.some((i) => i.check === 12)).toBe(false);
    // 13 紀錄品質:內容和上次相同 → 警告(不擋上傳)
    const q = issues.filter((i) => i.check === 13);
    expect(q.every((i) => i.severity === 'warn')).toBe(true);
    expect(q.some((i) => i.encounter_id === 'e2' && i.message.includes('相似度 100%'))).toBe(true);
    expect(q.some((i) => i.encounter_id === 'e1' && i.message.includes('相似度'))).toBe(false);
  });
});

const factories: [string, () => Promise<RepoHandle>][] = [['SQLite', async () => ({ name: 's', repo: new SqliteRepo(':memory:'), close: () => undefined })], ['IndexedDB', () => newIdb()]];

describe.each(factories)('CB04 服務層 — %s', (_n, make) => {
  async function setup() {
    const h = await make();
    const svc = new DataService({ repo: h.repo, newId: seqIds(), now: fakeClock('2026-10-01T09:00:00+08:00') });
    const p = await svc.createPatient({ ...patientInput, name: '測試個案', track: 'ltc', ltc_level: 4, referral_required: false });
    const staff = await svc.createLtc('ltc_staff', { name: '測試治療師', profession: 'PT', ltc_level: 2, valid_from: '2025-01-01', valid_to: null });
    return { h, svc, p, staff };
  }
  const base = (staffId: string) => ({ care_goal_id: null, staff_id: staffId, executed_content: '翻身訓練', completion: null, feedback: '個案表示較不痠', quota_month: '2026-11' });

  it('存取 CB04 內容;舊版呼叫(不帶 cb04)保留既有內容;有 CB04 即可簽章', async () => {
    const s = await setup();
    const e = await s.svc.createEncounter({ patient_id: s.p.id, track: 'ltc', service_date: '2026-10-05', start_time: '09:00', end_time: '10:00', service_code: 'CB04', location: 'home' });
    await s.svc.saveLtcRecord(e.id, { ...base(s.staff.id), cb04: filled() });
    expect(normalizeCb04((await s.svc.getLtcRecord(e.id))!.cb04).guidance).toBe('每天練習翻身 10 次');
    await s.svc.saveLtcRecord(e.id, { ...base(s.staff.id), executed_content: '翻身與轉位訓練' });
    const r = (await s.svc.getLtcRecord(e.id))!;
    expect(r.executed_content).toBe('翻身與轉位訓練');
    expect(normalizeCb04(r.cb04).short_goals[0]!.text).toBe('指導個案正確翻身');
    const signed = await s.svc.signEncounter(e.id);
    expect(signed.status).toBe('signed');
    await expect(s.svc.saveLtcRecord(e.id, { ...base(s.staff.id), cb04: emptyCb04() })).rejects.toThrow('簽章鎖定');
  });

  it('上一次長照紀錄:取較早的最新版本,不含本身與同一版本鏈', async () => {
    const s = await setup();
    const mk = async (date: string, guidance: string) => {
      const e = await s.svc.createEncounter({ patient_id: s.p.id, track: 'ltc', service_date: date, start_time: '09:00', end_time: '10:00', service_code: 'CB04', location: 'home' });
      await s.svc.saveLtcRecord(e.id, { ...base(s.staff.id), cb04: { ...filled(), guidance } });
      await s.svc.signEncounter(e.id);
      return e;
    };
    const a = await mk('2026-10-01', '第一次');
    const b = await mk('2026-10-08', '第二次');
    const cur = await s.svc.createEncounter({ patient_id: s.p.id, track: 'ltc', service_date: '2026-10-15', start_time: '09:00', end_time: '10:00', service_code: 'CB04', location: 'home' });
    const prev = await s.svc.previousLtcRecord(s.p.id, cur);
    expect(prev!.encounter.id).toBe(b.id);
    expect(normalizeCb04(prev!.record!.cb04).guidance).toBe('第二次');
    // 更正第二次紀錄:新版本的「上一次」是第一次,不是自己的舊版
    const v2 = await s.svc.reviseEncounter(b.id);
    expect((await s.svc.previousLtcRecord(s.p.id, v2))!.encounter.id).toBe(a.id);
    // 新版本帶著 CB04 內容
    expect(normalizeCb04((await s.svc.getLtcRecord(v2.id))!.cb04).guidance).toBe('第二次');
    expect(await s.svc.previousLtcRecord(s.p.id, a)).toBeNull();
  });
});

describe('SQLite migration 11', () => {
  it('舊資料庫升級後有 cb04 欄位,且簽章後 cb04 也被鎖定', async () => {
    const repo = new SqliteRepo(':memory:');
    const db = repo.db;
    // 模擬升級前的資料庫:移除 cb04 欄位與 migration 11 紀錄
    db.exec('DROP TRIGGER IF EXISTS trg_ltc_records_locked_update');
    db.exec('ALTER TABLE ltc_records DROP COLUMN cb04');
    db.exec('DELETE FROM schema_migrations WHERE version = 11');
    migrate(db);
    const cols = (db.prepare('PRAGMA table_info(ltc_records)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain('cb04');

    const svc = new DataService({ repo, newId: seqIds(), now: fakeClock('2026-10-01T09:00:00+08:00') });
    const p = await svc.createPatient({ ...patientInput, name: '測試個案', track: 'ltc', ltc_level: 4, referral_required: false });
    const staff = await svc.createLtc('ltc_staff', { name: '測試治療師', profession: 'PT', ltc_level: 2, valid_from: '2025-01-01', valid_to: null });
    const e = await svc.createEncounter({ patient_id: p.id, track: 'ltc', service_date: '2026-10-05', start_time: '09:00', end_time: '10:00', service_code: 'CB04', location: 'home' });
    await svc.saveLtcRecord(e.id, { care_goal_id: null, staff_id: staff.id, executed_content: '翻身訓練', completion: null, feedback: '個案表示較不痠', quota_month: '2026-11', cb04: filled() });
    await svc.signEncounter(e.id);
    expect(() => db.prepare("UPDATE ltc_records SET cb04 = '{}', updated_at = '2099-01-01T00:00:00.000+08:00' WHERE encounter_id = ?").run(e.id)).toThrow('已簽章紀錄不可修改');
  });
});
