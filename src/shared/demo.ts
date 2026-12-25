// 示範資料(規格外新增,使用者同意):只給「純本機試用版」一鍵載入,方便看到完整畫面。
// ⚠ 已簽章紀錄不可刪除,所以正式版(有伺服器)不提供此功能,避免假資料混進真實病歷。
// 全部人名、電話、地址皆為虛構。
import { addDays } from './schedule';
import type { DataService } from './service';
import { emptySoap, serializeSoap, type SoapContent } from './soap';

/** 示範個案姓名前綴,用來辨識與避免重複載入 */
export const DEMO_PREFIX = '示範-';

const dose = (sets: number | null, reps: number | null, resistance: string | null = null, duration: string | null = null) => ({ sets, reps, resistance, duration });

/** 膝關節個案第 i 次(0 起算,共 n 次)的 SOAP:數值隨次數逐步變化 */
function kneeSoap(i: number, n: number, date: string): SoapContent {
  const k = n <= 1 ? 1 : i / (n - 1); // 0 → 1
  const lerp = (a: number, b: number): number => Math.round(a + (b - a) * k);
  const c = emptySoap();
  const at = `${date}T10:20:00+08:00`;
  c.subjective.chief_complaint = i === 0 ? '右膝疼痛半年,上下樓梯與起身時加劇' : '右膝疼痛,上下樓梯較吃力';
  c.subjective.nprs = { score: lerp(6, 3), site: ['r_knee'] };
  c.subjective.pain_detail = { quality: ['痠痛', '緊繃'], aggravating: '下樓梯、久坐後起身', easing: '休息、熱敷', pattern: '早上僵硬約 15 分鐘' };
  c.subjective.hep_adherence = { prescribed: [], reported_sessions: i === 0 ? null : lerp(2, 5), note: '' };
  c.objective.vitals = { ...c.objective.vitals, bp_s: 132, bp_d: 78, hr: 76, spo2: 97 };
  c.objective.interventions = [
    { category: 'manual', item_id: 'ex-mob-joint', dose: dose(null, null, null, '10 分鐘') },
    { category: 'exercise', item_id: 'ex-slr', dose: dose(3, 10) },
    { category: 'functional', item_id: 'ex-sit-stand', dose: dose(3, lerp(6, 10)) },
    ...(i >= 2 ? [{ category: 'functional' as const, item_id: 'ex-stairs', dose: dose(2, 5) }] : []),
  ];
  c.objective.measures = [
    { test_id: 'test-tug', value: Math.round((18 - 5 * k) * 10) / 10, unit: '秒', measured_at: at },
    { test_id: 'test-30scs', value: lerp(6, 10), unit: '次', measured_at: at },
  ];
  c.objective.rom = [
    { joint: 'knee', motion: '屈曲', mode: 'A', left: 130, right: lerp(100, 120), mid: null, pain: i < n - 1 },
    { joint: 'knee', motion: '伸直', mode: 'A', left: 0, right: lerp(-10, -3), mid: null, pain: false },
  ];
  c.objective.mmt = [
    { muscle: '膝伸肌(股四頭肌)', left: '5', right: i < n / 2 ? '3+' : '4' },
    { muscle: '髖外展肌', left: '4', right: i < n - 1 ? '3+' : '4-' },
  ];
  c.objective.gait = i === 0 ? '使用單拐,右側站立期縮短' : '可不用拐杖短距離行走,步態較對稱';
  c.objective.balance = '雙腳站立穩定;單腳站右側約 3 秒';
  c.assessment.trend = i === 0 ? null : 'improving';
  c.assessment.clinical_reasoning = i === 0
    ? '右膝伸肌力不足與活動度受限,影響上下樓梯與起身。'
    : '疼痛下降、坐站次數增加,上下樓仍需扶手。';
  c.plan.next_focus = i === n - 1 ? '加強上下樓梯與戶外行走' : '持續肌力訓練,增加功能性活動';
  c.plan.hep = [
    { item_id: 'ex-slr', dose: dose(3, 10), video_ref: null },
    { item_id: 'ex-sit-stand', dose: dose(2, 10), video_ref: null },
    ...(i >= 2 ? [{ item_id: 'ex-heel-raise', dose: dose(2, 15), video_ref: null }] : []),
  ];
  return c;
}

function backSoap(i: number, date: string): SoapContent {
  const c = emptySoap();
  c.subjective.chief_complaint = '下背痛,久站後加劇';
  c.subjective.nprs = { score: i === 0 ? 5 : 4, site: ['lower_back'] };
  c.subjective.pain_detail = { quality: ['痠痛'], aggravating: '久站、彎腰拿東西', easing: '躺下休息', pattern: '傍晚較明顯' };
  c.objective.interventions = [
    { category: 'manual', item_id: 'ex-mob-soft', dose: dose(null, null, null, '10 分鐘') },
    { category: 'exercise', item_id: 'ex-bridge', dose: dose(3, 10) },
    { category: 'education', item_id: 'ex-edu-posture', dose: dose(null, null) },
  ];
  c.objective.rom = [{ joint: 'trunk', motion: '屈曲', mode: 'A', left: null, right: null, mid: i === 0 ? 60 : 70, pain: true }];
  c.objective.measures = [{ test_id: 'test-sls', value: i === 0 ? 8 : 11, unit: '秒', measured_at: `${date}T15:20:00+08:00` }];
  c.assessment.clinical_reasoning = '核心穩定度不足,姿勢負荷集中於下背。';
  c.plan.next_focus = '核心穩定與搬重物姿勢';
  c.plan.hep = [{ item_id: 'ex-bridge', dose: dose(2, 10), video_ref: null }];
  return c;
}

/** 是否已有示範個案 */
export async function hasDemoData(svc: DataService): Promise<boolean> {
  return (await svc.searchPatients(DEMO_PREFIX, true)).some((p) => p.name.startsWith(DEMO_PREFIX));
}

/**
 * 載入示範資料:2 位自費個案(含初評、目標、已簽章 SOAP、收據、同意)與 1 位長照個案(只有排程),
 * 以及今天與未來的行程。today 為台北日期 YYYY-MM-DD。
 */
export async function loadDemoData(svc: DataService, today: string): Promise<void> {
  if (await hasDemoData(svc)) return;

  // ── 個案 A:膝關節(5 次紀錄 + 每週二、四重複預約) ──
  const a = await svc.createPatient({
    name: `${DEMO_PREFIX}陳大同`, birth_date: '1952-05-14', gender: 'male', track: 'self_pay', referral_required: false,
    phone: '0900-000-001', address: '臺北市示範區範例路 1 號 3 樓', precautions: '高血壓(已服藥);運動中注意血壓',
  });
  await svc.saveIntake(a.id, {
    recorded_on: addDays(today, -35),
    diagnoses: { items: [{ code: 'M17.11', label: '右膝退化性關節炎' }] },
    referral_source: '家屬自行聯絡', onset: '約半年前開始右膝疼痛,近兩個月上下樓梯困難',
    problems: '上下樓梯疼痛、從椅子起身困難、步行耐力下降', medical_history: '高血壓', medications: '降血壓藥',
    allergies: '無', falls: '近一年 1 次(浴室)', assistive_devices: '單拐',
    home_environment: '公寓 3 樓無電梯,浴室無扶手', caregiver: '與太太同住',
    prior_function: '可獨立外出買菜、每天散步 30 分鐘', patient_goals: '能自己走樓梯去市場',
  });
  await svc.createConsent({ patient_id: a.id, kind: 'privacy', signer_name: '陳大同', signer_relation: '本人', signed_on: addDays(today, -35), method: 'paper' });
  await svc.createGoal({ patient_id: a.id, description: 'TUG 縮短到 12 秒以內', baseline_value: 18, target_value: 12, test_id: 'test-tug', deadline: addDays(today, 30) });
  await svc.createGoal({ patient_id: a.id, description: '30 秒坐站達 12 次', baseline_value: 6, target_value: 12, test_id: 'test-30scs', deadline: addDays(today, 10) });

  const n = 5;
  for (let i = 0; i < n; i++) {
    const date = addDays(today, -35 + i * 7);
    const { encounter } = await svc.startVisit({ patient_id: a.id, service_date: date, start_time: '10:00', end_time: '10:50', location: 'home' });
    await svc.saveSoapNote(encounter.id, serializeSoap(kneeSoap(i, n, date)));
    const signed = await svc.signEncounter(encounter.id);
    await svc.addTrip({ trip_date: date, km: 14.5, cost: 0, mode: 'scooter', note: '示範' });
    await svc.createReceipt({ patient_id: a.id, encounter_id: signed.id, kind: 'receipt', issued_on: date, lines: [{ desc: '居家物理治療(50 分鐘)', amount: 1800 }, { desc: '交通費', amount: 200 }], method: i % 2 ? 'transfer' : 'cash' });
  }
  await svc.createRecurringAppointments({ patient_id: a.id, track: 'self_pay', date: addDays(today, 1), start: '10:00', end: '10:50', weekdays: [2, 4], weeks: 4 });

  // ── 個案 B:下背痛(2 次紀錄 + 今天一個行程) ──
  const b = await svc.createPatient({
    name: `${DEMO_PREFIX}林小雲`, birth_date: '1968-11-02', gender: 'female', track: 'self_pay', referral_required: false,
    phone: '0900-000-002', address: '臺北市示範區範例路 25 號',
  });
  await svc.saveIntake(b.id, { recorded_on: addDays(today, -14), diagnoses: { items: [{ code: 'M54.5', label: '下背痛' }] }, problems: '久站與彎腰時下背痛', patient_goals: '能連續做家事 1 小時' });
  for (let i = 0; i < 2; i++) {
    const date = addDays(today, -14 + i * 7);
    const { encounter } = await svc.startVisit({ patient_id: b.id, service_date: date, start_time: '15:00', end_time: '15:50', location: 'home' });
    await svc.saveSoapNote(encounter.id, serializeSoap(backSoap(i, date)));
    await svc.signEncounter(encounter.id);
  }
  await svc.createAppointment({ patient_id: b.id, track: 'self_pay', date: today, start: '15:00', end: '15:50' });

  // ── 個案 C:長照(只有行程,示範排程與路線) ──
  const c = await svc.createPatient({
    name: `${DEMO_PREFIX}張秀英`, birth_date: '1940-02-20', gender: 'female', track: 'ltc', referral_required: false, ltc_level: 5,
    phone: '0900-000-003', address: '臺北市示範區範例路 8 號 1 樓',
  });
  await svc.createAppointment({ patient_id: c.id, track: 'ltc', date: today, start: '13:30', end: '14:30' });
  // 長照紀錄需要服務人員;示範用一位治療師,讓表單可以直接選
  if ((await svc.listLtc('ltc_staff')).length === 0) {
    await svc.createLtc('ltc_staff', { name: `${DEMO_PREFIX}治療師`, profession: 'PT', ltc_level: 2, valid_from: '2025-01-01', valid_to: null });
  }
  // 長照照顧目標通常不只一個,依指引寫出五要素並分短、中、長期
  const goalIds: string[] = [];
  for (const [description, term, deadlineDays] of [
    ['兩週內,在照顧者扶持腰帶下(協助程度),使用床邊扶手(方式/環境)由床移位到輪椅(活動),每天 3 次(可測量)', 'short', 14],
    ['一個月內,在照顧者監督下,使用助行器在室內由臥室走到廁所(約 10 公尺)來回 2 趟', 'mid', 30],
    ['三個月內,扶廁所扶手獨立如廁(含穿脫鬆緊帶褲子),一天中至少白天都能自己完成', 'long', 90],
    ['兩週內,照顧者能正確協助每日居家運動(坐站 3 組×8 下),一週至少 5 天', 'short', 14],
  ] as const) {
    goalIds.push((await svc.createGoal({ patient_id: c.id, description, term, deadline: addDays(today, deadlineDays) })).id);
  }
  // 長照核銷設定:特約、照顧計畫、額度,讓預檢能跑
  const staff = (await svc.listLtc('ltc_staff'))[0];
  if ((await svc.listLtc('ltc_contracts')).length === 0) {
    await svc.createLtc('ltc_contracts', { name: `${DEMO_PREFIX}特約`, start_date: addDays(today, -365), end_date: addDays(today, 365) });
  }
  await svc.createLtc('ltc_plans', { patient_id: c.id, start_date: addDays(today, -21), end_date: addDays(today, 160), status: 'active', closed_at: null, fa400_done_at: null, note: null });
  for (const d of [addDays(today, -7), today, addDays(today, 31), addDays(today, 62)]) {
    const m = svc.defaultQuotaMonth(d);
    if (!(await svc.listLtc('ltc_quotas')).some((q) => q.patient_id === c.id && q.quota_month === m)) {
      await svc.createLtc('ltc_quotas', { patient_id: c.id, quota_month: m, service_code: 'CA07', allowed_count: 4 });
    }
  }
  // 上週已簽章的一次 CA07 服務(看得到「上次指導建議」與完整紀錄樣式)
  const last = addDays(today, -7);
  const le = await svc.createEncounter({ patient_id: c.id, track: 'ltc', service_date: last, start_time: '13:30', end_time: '14:30', service_code: 'CA07', location: 'home' });
  await svc.saveLtcRecord(le.id, {
    care_goal_id: null, goal_ids: [goalIds[0] as string, goalIds[3] as string], staff_id: staff?.id ?? null,
    executed_content: '評估個案目前能力與居家環境;床↔輪椅移位訓練;坐站訓練 3 組×6 下',
    completion: '完成 70%', feedback: '女兒表示晚上移位最吃力', quota_month: svc.defaultQuotaMonth(last),
    guide_targets: 'patient,caregiver', caregiver_name: '女兒 張小芳', guide_other: null,
    guidance_summary: '指導照顧者轉位技巧與安全扶持位置;建議床邊加裝扶手、調整床高;教導每日居家運動(坐站 3 組×6 下)',
    assist_level: 'partial', review_last: '第一次服務,與案家討論最希望達成:自己上廁所、晚上移位不用兩個人', caution: '起身前先坐穩 10 秒,頭暈就停', family_ack: '女兒 張小芳',
  });
  await svc.signEncounter(le.id);
}
