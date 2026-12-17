import { describe, expect, it } from 'vitest';
import { SqliteRepo } from '../src/server/db';
import { hoursBetween, maskName, PAYROLL_FORMAT, type PayrollLooseReceipt, type PayrollTrip, type PayrollVisit } from '../src/shared/payroll';
import { newService, patientInput } from './helpers';

describe('薪資匯出:工具函式', () => {
  it('個案簡稱只留頭尾', () => {
    expect(maskName('王大明')).toBe('王○明');
    expect(maskName('林美')).toBe('林○');
    expect(maskName('歐陽娜娜')).toBe('歐○○娜');
    expect(maskName(' 陳 ')).toBe('陳○');
    expect(maskName('')).toBe('');
  });
  it('起訖時間換算時數', () => {
    expect(hoursBetween('09:00', '10:30')).toBe(1.5);
    expect(hoursBetween('14:00', '14:50')).toBe(0.83);
    expect(hoursBetween('10:00', '09:00')).toBe(0);
    expect(hoursBetween('', '10:00')).toBe(0);
  });
});

describe('薪資匯出:payrollExport', () => {
  it('帶計薪欄位、不帶病歷與完整姓名;更正版只算一次', async () => {
    const svc = newService(new SqliteRepo(':memory:'));
    const p = await svc.createPatient({ ...patientInput, track: 'both', ltc_level: 4, address: '台北市某路 1 號', phone: '0912345678' });

    // 長照:已簽章後又更正(新版改了結束時間並簽章)
    const ltc1 = await svc.createEncounter({ patient_id: p.id, track: 'ltc', service_date: '2026-12-03', start_time: '09:00', end_time: '10:00', service_code: 'CA07' });
    await svc.signEncounter(ltc1.id);
    const ltc2 = await svc.reviseEncounter(ltc1.id);
    await svc.updateEncounter(ltc2.id, { end_time: '10:30' });
    await svc.signEncounter(ltc2.id);

    // 長照:已簽章,又開了更正草稿(草稿不影響已簽章那版)
    const ltc3 = await svc.createEncounter({ patient_id: p.id, track: 'ltc', service_date: '2026-12-05', start_time: '14:00', end_time: '15:00', service_code: 'CA07' });
    await svc.signEncounter(ltc3.id);
    const ltc3b = await svc.reviseEncounter(ltc3.id);
    await svc.updateEncounter(ltc3b.id, { end_time: '16:00' });

    // 自費:已簽章,有一張有效收據與一張作廢收據
    const sp = await svc.createEncounter({ patient_id: p.id, track: 'self_pay', service_date: '2026-12-10', start_time: '10:00', end_time: '11:00' });
    await svc.signEncounter(sp.id);
    await svc.createReceipt({ patient_id: p.id, encounter_id: sp.id, kind: 'receipt', issued_on: '2026-12-10', lines: [{ desc: '治療', amount: 1800 }], method: 'cash' });
    const bad = await svc.createReceipt({ patient_id: p.id, encounter_id: sp.id, kind: 'receipt', issued_on: '2026-12-10', lines: [{ desc: '治療', amount: 1000 }], method: 'cash' });
    await svc.voidReceipt(bad.id, '金額開錯');

    // 自費:未簽章草稿
    await svc.createEncounter({ patient_id: p.id, track: 'self_pay', service_date: '2026-12-12', start_time: '10:00', end_time: '11:00' });
    // 長照:個案未到
    const ns = await svc.createEncounter({ patient_id: p.id, track: 'ltc', service_date: '2026-12-15', start_time: '10:00', end_time: '10:10', service_code: 'CA07' });
    await svc.updateEncounter(ns.id, { no_show: true });
    // 預收課程費:沒有連到訪視
    await svc.createReceipt({ patient_id: p.id, kind: 'receipt', issued_on: '2026-12-20', lines: [{ desc: '課程預收', amount: 5000 }], method: 'transfer' });
    // 其他月份的資料不應出現
    await svc.createEncounter({ patient_id: p.id, track: 'ltc', service_date: '2026-11-30', start_time: '09:00', end_time: '10:00' });
    await svc.createReceipt({ patient_id: p.id, kind: 'receipt', issued_on: '2026-11-20', lines: [{ desc: '舊的', amount: 100 }], method: 'cash' });
    // 里程:一筆刪除、一筆其他月份
    await svc.addTrip({ trip_date: '2026-12-03', km: 12.5, cost: 60, mode: 'scooter' });
    const gone = await svc.addTrip({ trip_date: '2026-12-04', km: 3, cost: 0, mode: 'scooter' });
    await svc.deleteTrip(gone.id);
    await svc.addTrip({ trip_date: '2027-01-02', km: 3, cost: 0, mode: 'scooter' });

    const x = await svc.payrollExport('2026-12');
    expect(x.format).toBe(PAYROLL_FORMAT);
    expect(x.month).toBe('2026-12');
    const visits = x.items.filter((i): i is PayrollVisit => i.kind === 'visit');
    expect(visits.map((v) => v.date)).toEqual(['2026-12-03', '2026-12-05', '2026-12-10', '2026-12-12', '2026-12-15']);

    const [a, b, c, d, e] = visits as [PayrollVisit, PayrollVisit, PayrollVisit, PayrollVisit, PayrollVisit];
    expect(a).toMatchObject({ src: `v:${ltc1.id}`, track: 'ltc', status: 'signed', version: 2, end: '10:30', hours: 1.5, service_code: 'CA07', who: '王○明' });
    expect(b).toMatchObject({ src: `v:${ltc3.id}`, status: 'signed', version: 1, hours: 1 });
    expect(c).toMatchObject({ track: 'self_pay', status: 'signed', amount: 1800 });
    expect(c.receipts.map((r) => [r.amount, r.voided])).toEqual([[1800, false], [1000, true]]);
    expect(d).toMatchObject({ track: 'self_pay', status: 'draft', amount: 0, receipts: [] });
    expect(e).toMatchObject({ status: 'no_show' });

    const loose = x.items.filter((i): i is PayrollLooseReceipt => i.kind === 'receipt');
    expect(loose).toHaveLength(1);
    expect(loose[0]).toMatchObject({ date: '2026-12-20', amount: 5000, method: 'transfer', voided: false, who: '王○明' });

    const trips = x.items.filter((i): i is PayrollTrip => i.kind === 'trip');
    expect(trips).toHaveLength(1);
    expect(trips[0]).toMatchObject({ date: '2026-12-03', km: 12.5, cost: 60, mode: 'scooter' });

    const text = JSON.stringify(x);
    for (const secret of ['王大明', '台北市', '0912345678', '心律不整', patientInput.birth_date]) expect(text).not.toContain(secret);
  });

  it('同一筆再匯出時來源編號不變(薪資計算本用它避免重複計算)', async () => {
    const svc = newService(new SqliteRepo(':memory:'));
    const p = await svc.createPatient(patientInput);
    const e = await svc.createEncounter({ patient_id: p.id, track: 'self_pay', service_date: '2026-12-10', start_time: '10:00', end_time: '11:00' });
    const first = await svc.payrollExport('2026-12');
    await svc.signEncounter(e.id);
    const second = await svc.payrollExport('2026-12');
    expect(first.items[0]?.src).toBe(second.items[0]?.src);
    expect((first.items[0] as PayrollVisit).status).toBe('draft');
    expect((second.items[0] as PayrollVisit).status).toBe('signed');
  });

  it('月份格式錯誤時拒絕', async () => {
    const svc = newService(new SqliteRepo(':memory:'));
    await expect(svc.payrollExport('2026/12')).rejects.toThrow('月份');
  });
});
