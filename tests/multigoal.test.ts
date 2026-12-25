import { describe, expect, it } from 'vitest';
import { migrate, SqliteRepo } from '../src/server/db';
import { verifyWitness, witnessPending } from '../src/server/witness';
import { goalIdsOf, ltcMissingFields } from '../src/shared/ltc';
import { DataService } from '../src/shared/service';
import { fakeClock, newIdb, patientInput, seqIds, type RepoHandle } from './helpers';

const factories: [string, () => Promise<RepoHandle>][] = [['SQLite', async () => ({ name: 's', repo: new SqliteRepo(':memory:'), close: () => undefined })], ['IndexedDB', () => newIdb()]];

async function setupWith(repo: RepoHandle['repo']) {
  const svc = new DataService({ repo, newId: seqIds(), now: fakeClock('2026-10-01T09:00:00+08:00') });
  const p = await svc.createPatient({ ...patientInput, name: '長照乙', track: 'ltc', ltc_level: 4, referral_required: false });
  const g1 = await svc.createGoal({ patient_id: p.id, description: '床到輪椅移位' });
  const g2 = await svc.createGoal({ patient_id: p.id, description: '室內行走 10 公尺' });
  const g3 = await svc.createGoal({ patient_id: p.id, description: '自行如廁' });
  const staff = await svc.createLtc('ltc_staff', { name: '陳治療師', profession: 'PT', ltc_level: 2, valid_from: '2025-01-01', valid_to: null });
  const e = await svc.createEncounter({ patient_id: p.id, track: 'ltc', service_date: '2026-10-05', start_time: '09:00', end_time: '10:00', service_code: 'CA07', location: 'home' });
  return { svc, p, g1, g2, g3, staff, e };
}

describe.each(factories)('長照紀錄多個照顧目標 — %s', (_n, make) => {
  it('可選多個目標;第一個同時寫入 care_goal_id;重複的只留一個', async () => {
    const h = await make();
    const s = await setupWith(h.repo);
    const r = await s.svc.saveLtcRecord(s.e.id, { care_goal_id: null, goal_ids: [s.g2.id, s.g1.id, s.g2.id], staff_id: s.staff.id, executed_content: '移位與行走訓練', guidance_summary: '指導照顧者', completion: '80%', feedback: null, quota_month: '2026-11' });
    expect(r.care_goal_id).toBe(s.g2.id);
    expect(goalIdsOf(r)).toEqual([s.g2.id, s.g1.id]);
    expect(goalIdsOf(await s.svc.getLtcRecord(s.e.id))).toEqual([s.g2.id, s.g1.id]);
    expect(ltcMissingFields(s.e, r)).toEqual([]);
    await expect(s.svc.signEncounter(s.e.id)).resolves.toMatchObject({ status: 'signed' });
  });

  it('全部取消勾選 = 沒有目標,簽章會被擋', async () => {
    const h = await make();
    const s = await setupWith(h.repo);
    await s.svc.saveLtcRecord(s.e.id, { care_goal_id: null, goal_ids: [s.g1.id], staff_id: s.staff.id, executed_content: 'x', guidance_summary: '指導照顧者', completion: '80%', feedback: null, quota_month: '2026-11' });
    const r = await s.svc.saveLtcRecord(s.e.id, { care_goal_id: null, goal_ids: [], staff_id: s.staff.id, executed_content: 'x', guidance_summary: '指導照顧者', completion: '80%', feedback: null, quota_month: '2026-11' });
    expect(goalIdsOf(r)).toEqual([]);
    await expect(s.svc.signEncounter(s.e.id)).rejects.toThrow('照顧目標');
  });

  it('舊資料(只有單一 care_goal_id)照樣讀得到', async () => {
    const h = await make();
    const s = await setupWith(h.repo);
    const r = await s.svc.saveLtcRecord(s.e.id, { care_goal_id: s.g3.id, staff_id: s.staff.id, executed_content: 'x', guidance_summary: '指導照顧者', completion: '80%', feedback: null, quota_month: '2026-11' });
    expect(goalIdsOf(r)).toEqual([s.g3.id]);
  });
});

describe('舊資料庫升級(遷移 11)', () => {
  it('升級前已見證的長照紀錄,升級後驗證仍通過;新欄位在簽章後也鎖定', async () => {
    const repo = new SqliteRepo(':memory:');
    // 模擬舊版資料庫:沒有 care_goal_ids 欄位、遷移 11 尚未執行
    repo.db.exec('DROP TRIGGER IF EXISTS trg_ltc_records_locked_update');
    repo.db.exec('ALTER TABLE ltc_records DROP COLUMN care_goal_ids');
    repo.db.exec('DELETE FROM schema_migrations WHERE version = 11');
    repo.db.exec(`CREATE TRIGGER trg_ltc_records_locked_update BEFORE UPDATE ON ltc_records
      WHEN EXISTS (SELECT 1 FROM encounters e WHERE e.id = OLD.encounter_id AND e.signed_at IS NOT NULL AND julianday(NEW.updated_at) > julianday(e.signed_at))
      AND (OLD.care_goal_id IS NOT NEW.care_goal_id) BEGIN SELECT RAISE(ABORT, '已簽章紀錄不可修改'); END`);
    const id = 'r1';
    repo.db.exec(`INSERT INTO patients (id, name, birth_date, gender, track, referral_required, created_at, updated_at) VALUES ('p1','甲','1940-01-01','female','ltc',0,'2026-10-01T00:00:00Z','2026-10-01T00:00:00Z')`);
    repo.db.exec(`INSERT INTO encounters (id, patient_id, track, service_date, start_time, end_time, status, signed_at, version, no_show, created_at, updated_at) VALUES ('e1','p1','ltc','2026-10-05','09:00','10:00','signed','2026-10-05T03:00:00Z',1,0,'2026-10-05T01:00:00Z','2026-10-05T02:00:00Z')`);
    repo.db.exec(`INSERT INTO ltc_records (id, encounter_id, care_goal_id, executed_content, submission_status, created_at, updated_at) VALUES ('${id}','e1','g1','訓練',0,'2026-10-05T01:00:00Z','2026-10-05T02:00:00Z')`);
    expect(witnessPending(repo)).toBe(1);
    expect(verifyWitness(repo).problems).toEqual([]);

    migrate(repo.db);
    const cols = (repo.db.prepare('PRAGMA table_info(ltc_records)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain('care_goal_ids');
    expect(verifyWitness(repo).problems).toEqual([]);
    expect(() => repo.db.prepare("UPDATE ltc_records SET care_goal_ids = 'g1,g2', updated_at = '2026-10-06T00:00:00Z' WHERE id = ?").run(id)).toThrow('已簽章紀錄不可修改');
  });
});

describe('服務紀錄表欄位(附錄一)', () => {
  const enc = (id: string, date: string, over: Record<string, unknown> = {}) => ({
    id, patient_id: 'p', track: 'ltc', service_date: date, start_time: '09:00', end_time: '10:00', service_code: 'CA07', location: 'home',
    status: 'signed', signed_at: `${date}T03:00:00Z`, version: 1, supersedes_id: null, no_show: false, no_show_photo: null, gps: null,
    created_at: `${date}T01:00:00Z`, updated_at: `${date}T01:00:00Z`, ...over,
  }) as unknown as import('../src/shared/schema').Encounter;

  it('第幾次服務:只算同代碼、有效版本、未爽約;可從計畫起始日算', async () => {
    const { visitNumber } = await import('../src/shared/ltc');
    const all = [
      enc('a', '2026-10-01'), enc('b', '2026-10-08'), enc('b2', '2026-10-08', { version: 2, supersedes_id: 'b', created_at: '2026-10-09T00:00:00Z' }),
      enc('c', '2026-10-15', { no_show: true }), enc('d', '2026-10-15', { service_code: 'CC01' }), enc('e', '2026-10-22'),
    ];
    const e = all[5]!;
    expect(visitNumber(all, e)).toBe(3); // a、b2(b 被取代、c 爽約、d 不同代碼不算)
    expect(visitNumber(all, e, '2026-10-05')).toBe(2);
    expect(visitNumber(all, all[0]!)).toBe(1);
  });

  it('指導對象文字含照顧者姓名與其他說明', async () => {
    const { guideTargetText } = await import('../src/shared/ltc');
    expect(guideTargetText({ guide_targets: 'patient,caregiver,other', caregiver_name: '女兒 王小美', guide_other: '外籍看護' })).toBe('個案、照顧者(女兒 王小美)、其他(外籍看護)');
    expect(guideTargetText(null)).toBe('');
  });

  it('新欄位可儲存;新版本會帶入;簽章後鎖定', async () => {
    const repo = new SqliteRepo(':memory:');
    const s = await setupWith(repo);
    await s.svc.saveLtcRecord(s.e.id, {
      care_goal_id: null, goal_ids: [s.g1.id], staff_id: s.staff.id, executed_content: '移位訓練', completion: '80%', feedback: null, quota_month: '2026-11',
      guide_targets: 'patient,caregiver', caregiver_name: '女兒', guidance_summary: '指導轉位扶持位置', assist_level: 'partial', review_last: '上週每天練 2 次', caution: '注意血壓', family_ack: '女兒 王小美',
    });
    await s.svc.signEncounter(s.e.id);
    const r = await s.svc.getLtcRecord(s.e.id);
    expect(r).toMatchObject({ assist_level: 'partial', guidance_summary: '指導轉位扶持位置', family_ack: '女兒 王小美' });
    expect(() => repo.db.prepare("UPDATE ltc_records SET guidance_summary = 'x', updated_at = '2027-01-01T00:00:00Z' WHERE encounter_id = ?").run(s.e.id)).toThrow('已簽章紀錄不可修改');
    const v2 = await s.svc.reviseEncounter(s.e.id);
    expect(await s.svc.getLtcRecord(v2.id)).toMatchObject({ guidance_summary: '指導轉位扶持位置', caregiver_name: '女兒' });
    await expect(s.svc.saveLtcRecord(v2.id, { care_goal_id: null, staff_id: null, executed_content: null, completion: null, feedback: null, quota_month: null, assist_level: 'bad' })).rejects.toThrow();
  });
});
