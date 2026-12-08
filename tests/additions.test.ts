import { describe, expect, it } from 'vitest';
import { hasDemoData, loadDemoData } from '../src/shared/demo';
import { examFirstLast, fmtDiff, inRange, interventionCounts, numberFirstLast } from '../src/shared/report';
import { recurringDates } from '../src/shared/schedule';
import { DataService } from '../src/shared/service';
import { emptySoap } from '../src/shared/soap';
import { trendFor } from '../src/shared/trend';
import { fakeClock, newIdb, newService, newSqlite, patientInput, seqIds } from './helpers';

describe('重複預約', () => {
  it('依星期幾產生日期,從起始日開始', () => {
    // 2026-12-07 是週一
    expect(recurringDates('2026-12-07', [2, 4], 2)).toEqual(['2026-12-08', '2026-12-10', '2026-12-15', '2026-12-17']);
    expect(recurringDates('2026-12-07', [], 8)).toEqual(['2026-12-07']);
    expect(recurringDates('2026-12-07', [1], 3)).toEqual(['2026-12-07', '2026-12-14', '2026-12-21']);
  });

  for (const make of [newSqlite, newIdb]) {
    it(`一次建立多筆行程,超過上限整批不建立(${make.name})`, async () => {
      const r = await make();
      const svc = newService(r.repo);
      const p = await svc.createPatient(patientInput);
      const made = await svc.createRecurringAppointments({ patient_id: p.id, track: 'self_pay', date: '2026-12-07', start: '10:00', end: '10:50', weekdays: [2, 4], weeks: 4 });
      expect(made).toHaveLength(8);
      expect(made.every((a) => a.start_at.endsWith('T10:00:00+08:00'))).toBe(true);
      await expect(svc.createRecurringAppointments({ patient_id: p.id, track: 'self_pay', date: '2026-12-07', start: '10:00', end: '10:50', weekdays: [0, 1, 2, 3, 4, 5, 6], weeks: 26 })).rejects.toThrow(/最多/);
      await expect(svc.createRecurringAppointments({ patient_id: p.id, track: 'self_pay', date: '2026-12-07', start: '11:00', end: '10:00', weekdays: [1], weeks: 2 })).rejects.toThrow(/結束時間/);
      expect(await svc.listAppointments('2026-12-01', '2027-06-30')).toHaveLength(8);
      r.close();
    });
  }
});

describe('進度報告', () => {
  it('第一次與最近一次、差值', () => {
    expect(numberFirstLast('TUG', [{ date: '2026-11-01', value: 18 }, { date: '2026-11-08', value: 15.5 }, { date: '2026-11-15', value: 13 }])).toMatchObject({ first: 18, last: 13, diff: -5, firstDate: '2026-11-01', lastDate: '2026-11-15' });
    expect(numberFirstLast('TUG', [{ date: '2026-11-01', value: 18 }])).toMatchObject({ last: null, diff: null });
    expect(numberFirstLast('TUG', [])).toBeNull();
    expect([fmtDiff(3), fmtDiff(-1.5), fmtDiff(0), fmtDiff(null)]).toEqual(['+3', '−1.5', '0', '–']);
  });

  it('理學檢查只取有值的第一次與最後一次', () => {
    const rows = examFirstLast(['11-01', '11-08', '11-15'], [
      { label: '膝 屈曲(AROM)右', values: [null, '100°', '120°'] },
      { label: '膝 伸直(AROM)右', values: ['-10°', null, null] },
      { label: '空白', values: [null, null, null] },
    ]);
    expect(rows).toEqual([
      { label: '膝 屈曲(AROM)右', firstDate: '11-08', first: '100°', lastDate: '11-15', last: '120°' },
      { label: '膝 伸直(AROM)右', firstDate: '11-01', first: '-10°', lastDate: null, last: null },
    ]);
  });

  it('介入次數:同一次重複只算一次,依次數排序', () => {
    const a = emptySoap();
    a.objective.interventions = [{ category: 'exercise', item_id: 'x', dose: { sets: 1, reps: 1, resistance: null, duration: null } }, { category: 'exercise', item_id: 'x', dose: { sets: 2, reps: 1, resistance: null, duration: null } }];
    const b = emptySoap();
    b.objective.interventions = [{ category: 'exercise', item_id: 'x', dose: { sets: 1, reps: 1, resistance: null, duration: null } }, { category: 'manual', item_id: 'y', dose: { sets: null, reps: null, resistance: null, duration: null } }];
    expect(interventionCounts([a, b], (id) => id.toUpperCase())).toEqual([{ name: 'X', count: 2 }, { name: 'Y', count: 1 }]);
  });

  it('期間判斷含頭尾,空白表示不限', () => {
    expect(inRange('2026-11-01', '2026-11-01', '2026-11-30')).toBe(true);
    expect(inRange('2026-12-01', '2026-11-01', '2026-11-30')).toBe(false);
    expect(inRange('2020-01-01', '', '')).toBe(true);
  });
});

describe('示範資料', () => {
  it('在正式簽章檢查下可完整載入,且不會重複載入', async () => {
    const r = await newIdb();
    // 用預設的內容完整性檢查(enforceContent 預設 true),確認示範 SOAP 都符合簽章條件
    const svc = new DataService({ repo: r.repo, newId: seqIds(), now: fakeClock('2026-12-08T08:00:00+08:00') });
    await svc.seedDictionaries();
    await loadDemoData(svc, '2026-12-08');
    expect(await hasDemoData(svc)).toBe(true);
    const ps = await svc.searchPatients('', true);
    expect(ps).toHaveLength(3);
    expect(ps.every((p) => p.name.startsWith('示範-'))).toBe(true);
    const a = ps.find((p) => p.name.includes('陳大同'))!;
    const encs = await svc.listEncounters(a.id);
    expect(encs).toHaveLength(5);
    expect(encs.every((e) => e.status === 'signed')).toBe(true);
    expect(await trendFor(r.repo, a.id, 'test-tug')).toHaveLength(5);
    expect((await svc.listReceipts(a.id))).toHaveLength(5);
    expect((await svc.appointmentsOnDate('2026-12-08')).length).toBe(2);
    await loadDemoData(svc, '2026-12-08');
    expect(await svc.searchPatients('', true)).toHaveLength(3);
    r.close();
  });
});
