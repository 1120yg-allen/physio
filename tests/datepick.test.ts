import { describe, expect, it } from 'vitest';
import { addMonths, monthGrid, sameDayMonthsLater, monthlyNthDates, weeklyDates } from '../src/shared/schedule';
import { newService, newSqlite, patientInput } from './helpers';

describe('排程:多日期規則', () => {
  it('每週與隔週,到指定結束日', () => {
    // 2027-01-04 是週一
    expect(weeklyDates('2027-01-04', '2027-01-20', [3])).toEqual(['2027-01-06', '2027-01-13', '2027-01-20']);
    expect(weeklyDates('2027-01-04', '2027-02-01', [1, 3], 2)).toEqual(['2027-01-04', '2027-01-06', '2027-01-18', '2027-01-20', '2027-02-01']);
    // 起始日在週中:同一週剩下的天也算第 1 週
    expect(weeklyDates('2027-01-07', '2027-01-25', [1, 5], 2)).toEqual(['2027-01-08', '2027-01-18', '2027-01-22']);
    expect(weeklyDates('2027-01-04', '2027-01-01', [1])).toEqual([]);
    expect(weeklyDates('2027-01-04', '2027-02-01', [])).toEqual([]);
  });
  it('每月第 1、2 個星期三與最後一個星期五', () => {
    expect(monthlyNthDates('2027-01-01', '2027-02-28', [3], [1, 2])).toEqual(['2027-01-06', '2027-01-13', '2027-02-03', '2027-02-10']);
    expect(monthlyNthDates('2027-01-01', '2027-02-28', [5], [-1])).toEqual(['2027-01-29', '2027-02-26']);
    // 起始日之前的不算
    expect(monthlyNthDates('2027-01-10', '2027-01-31', [3], [1, 2])).toEqual(['2027-01-13']);
  });
  it('月曆格子週一開始、補滿整週;月份加減', () => {
    const g = monthGrid('2027-02'); // 2027-02-01 是週一
    expect(g[0]).toBe('2027-02-01');
    expect(g.length % 7).toBe(0);
    expect(g.filter(Boolean)).toHaveLength(28);
    const j = monthGrid('2027-01'); // 2027-01-01 是週五 → 前面空 4 格
    expect(j.slice(0, 5)).toEqual([null, null, null, null, '2027-01-01']);
    expect(addMonths('2027-12', 1)).toBe('2028-01');
    expect(addMonths('2027-01', -1)).toBe('2026-12');
    expect(sameDayMonthsLater('2027-01-31', 1)).toBe('2027-02-28');
    expect(sameDayMonthsLater('2027-01-15', 3)).toBe('2027-04-15');
  });
  it('依勾選日期建立行程:去重、排序、上限與必填', async () => {
    const svc = newService(newSqlite().repo);
    const p = await svc.createPatient(patientInput);
    const base = { patient_id: p.id, track: 'self_pay' as const, start: '10:00', end: '11:00', location_text: null, note: null };
    const made = await svc.createAppointmentsOnDates({ ...base, dates: ['2027-01-13', '2027-01-06', '2027-01-13'] });
    expect(made.map((a) => a.start_at.slice(0, 10))).toEqual(['2027-01-06', '2027-01-13']);
    await expect(svc.createAppointmentsOnDates({ ...base, dates: [] })).rejects.toThrow('至少選一個日期');
    const many = Array.from({ length: 61 }, (_, i) => `2027-${String(Math.floor(i / 28) + 3).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`);
    await expect(svc.createAppointmentsOnDates({ ...base, dates: many })).rejects.toThrow('最多');
  });
});
