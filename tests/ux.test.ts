import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeTime } from '../src/client/dom';
import { createApp } from '../src/server/app';
import { SqliteRepo } from '../src/server/db';
import { newService, patientInput } from './helpers';

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

describe('24 小時制時間輸入', () => {
  it('常見寫法都補成 HH:MM', () => {
    expect(normalizeTime('930')).toBe('09:30');
    expect(normalizeTime('1400')).toBe('14:00');
    expect(normalizeTime('9')).toBe('09:00');
    expect(normalizeTime('14:05')).toBe('14:05');
    expect(normalizeTime('14：05')).toBe('14:05');
    expect(normalizeTime('8.15')).toBe('08:15');
  });
  it('不合理的時間回傳 null(不會靜默改成別的時間)', () => {
    for (const v of ['2460', '1275', 'abc', '', '12345', '下午5點']) expect(normalizeTime(v), v).toBeNull();
  });
});

describe('重複建檔檢查', () => {
  it('同姓名(忽略空白)同生日才算重複;可排除自己', async () => {
    const svc = newService(new SqliteRepo(':memory:'));
    const p = await svc.createPatient(patientInput);
    expect(await svc.findDuplicatePatients('王 大明', patientInput.birth_date)).toHaveLength(1);
    expect(await svc.findDuplicatePatients('王大明', '1950-03-03')).toHaveLength(0);
    expect(await svc.findDuplicatePatients('王大明', patientInput.birth_date, p.id)).toHaveLength(0);
    await svc.archivePatient(p.id);
    expect(await svc.findDuplicatePatients('王大明', patientInput.birth_date)).toHaveLength(1); // 已結案也要提醒
  });
});

describe('自訂動作', () => {
  it('可新增,名稱必填且不可重複', async () => {
    const svc = newService(new SqliteRepo(':memory:'));
    await svc.seedDictionaries();
    const e = await svc.createExercise({ name: ' 彈力帶髖外展 ', category: 'exercise', sets: 3, reps: 12 });
    expect(e).toMatchObject({ name: '彈力帶髖外展', category: 'exercise', default_dose: { sets: 3, reps: 12, resistance: null, duration: null } });
    expect((await svc.listExercises()).map((x) => x.name)).toContain('彈力帶髖外展');
    await expect(svc.createExercise({ name: '彈力帶髖外展', category: 'exercise' })).rejects.toThrow('已有');
    await expect(svc.createExercise({ name: '  ', category: 'exercise' })).rejects.toThrow('名稱');
  });
});

describe('今日總覽', () => {
  it('列出今天未取消的行程與所有未簽章草稿(新→舊)', async () => {
    const svc = newService(new SqliteRepo(':memory:'));
    const p = await svc.createPatient(patientInput);
    const a1 = await svc.createAppointment({ patient_id: p.id, track: 'self_pay', date: '2026-10-20', start: '14:00', end: '15:00' });
    const a2 = await svc.createAppointment({ patient_id: p.id, track: 'self_pay', date: '2026-10-20', start: '16:00', end: '17:00' });
    await svc.createAppointment({ patient_id: p.id, track: 'self_pay', date: '2026-10-21', start: '09:00', end: '10:00' });
    await svc.cancelAppointment(a2.id);
    const old = await svc.createEncounter({ patient_id: p.id, track: 'self_pay', service_date: '2026-10-18', start_time: '10:00', end_time: '10:45' });
    const signed = await svc.createEncounter({ patient_id: p.id, track: 'self_pay', service_date: '2026-10-19', start_time: '10:00', end_time: '10:45' });
    await svc.signEncounter(signed.id);
    const { encounter: started } = await svc.startFromAppointment(a1.id);

    const o = await svc.todayOverview('2026-10-20');
    expect(o.appointments.map((x) => x.appointment.id)).toEqual([a1.id]);
    expect(o.appointments[0]?.encounter?.id).toBe(started.id);
    expect(o.appointments[0]?.patient?.name).toBe('王大明');
    expect(o.drafts.map((x) => x.encounter.id)).toEqual([started.id, old.id]);
  });
});

describe('GET /api/status', () => {
  it('回報最近備份日期與見證鏈狀態,不含個案資料', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'physio-st-'));
    writeFileSync(join(dir, 'physio-2026-10-18.sqlite'), '');
    writeFileSync(join(dir, 'physio-2026-10-19-120000.sqlite'), '');
    const repo = new SqliteRepo(':memory:');
    const server = createApp(repo, '/nonexistent', { backupDir: dir });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    cleanup = () => { server.close(); rmSync(dir, { recursive: true, force: true }); };
    const st = await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/status`)).json();
    expect(st).toEqual({ backup_last: '2026-10-19', backup_configured: true, witness_total: 0, witness_problems: 0 });
  });
});
