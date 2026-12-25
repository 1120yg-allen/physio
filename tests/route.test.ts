import { describe, expect, it } from 'vitest';
import { addMinutes, appleLegUrl, googleRouteUrl, routeLegs, suggestSlots } from '../src/shared/route';

const params = (u: string) => new URL(u).searchParams;

describe('Google 地圖路線連結', () => {
  it('起點 → 各站 → 回到起點', () => {
    const p = params(googleRouteUrl('臺北市家', ['A 路 1 號', 'B 路 2 號'], true));
    expect(p.get('origin')).toBe('臺北市家');
    expect(p.get('destination')).toBe('臺北市家');
    expect(p.get('waypoints')).toBe('A 路 1 號|B 路 2 號');
    expect(p.get('travelmode')).toBe('driving');
  });
  it('不回起點:最後一站是終點;沒填起點就從目前位置出發', () => {
    const p = params(googleRouteUrl('', ['A', 'B', 'C'], false));
    expect(p.get('origin')).toBeNull();
    expect(p.get('destination')).toBe('C');
    expect(p.get('waypoints')).toBe('A|B');
  });
  it('只有一站、空白地址會略過', () => {
    const p = params(googleRouteUrl('家', [' ', 'A'], false));
    expect(p.get('destination')).toBe('A');
    expect(p.get('waypoints')).toBeNull();
  });
  it('超過 11 站會分段,段與段首尾相接', () => {
    const stops = Array.from({ length: 14 }, (_, i) => `站${i + 1}`);
    const legs = routeLegs('家', stops, true);
    expect(legs.length).toBe(2);
    expect(params(legs[0]!).get('destination')).toBe('站10');
    expect(params(legs[1]!).get('origin')).toBe('站10');
    expect(params(legs[1]!).get('destination')).toBe('家');
    expect(routeLegs('家', ['A', 'B'], true).length).toBe(1);
  });
  it('Apple 地圖逐站導航', () => {
    const p = params(appleLegUrl('家', 'A 路'));
    expect(p.get('saddr')).toBe('家');
    expect(p.get('daddr')).toBe('A 路');
  });
});

describe('空檔建議', () => {
  it('避開既有行程並預留交通時間', () => {
    const s = suggestSlots([{ start: '09:00', end: '10:00' }, { start: '13:30', end: '14:30' }], 60, { dayStart: '08:00', dayEnd: '18:00', bufferMin: 30, limit: 10 });
    expect(s).toContain('10:30');
    expect(s).not.toContain('08:00'); // 08:00–09:00 與 09:00 的行程之間沒有交通時間
    expect(s).not.toContain('12:30'); // 12:30–13:30 太接近 13:30
    expect(s).toContain('15:00');
    expect(s).not.toContain('17:30'); // 會超過 18:00
  });
  it('沒有行程時從一天開始建議;最多回傳 limit 個', () => {
    expect(suggestSlots([], 50, { limit: 2 })).toEqual(['08:00', '08:30']);
  });
  it('排滿就沒有建議', () => {
    expect(suggestSlots([{ start: '07:00', end: '19:00' }], 60)).toEqual([]);
  });
  it('時間加減', () => {
    expect(addMinutes('09:40', 50)).toBe('10:30');
  });
});

describe('加分鐘不跨日', () => {
  it('23:30 + 60 分鐘 → 23:59', () => {
    expect(addMinutes('23:30', 60)).toBe('23:59');
  });
});
