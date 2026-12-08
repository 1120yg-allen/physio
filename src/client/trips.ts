// 交通里程紀錄(規格外新增,使用者同意):今天頁快速記一筆、每月清單與 CSV。
// 不含個案資料。
import { DUE_LABEL, dueText } from '../shared/due';
import type { TripMode } from '../shared/schema';
import { addDays } from '../shared/schedule';
import { recentMonths } from '../shared/stats';
import { todayTaipei } from '../shared/time';
import { downloadCsv } from './billing';
import { h } from './dom';
import type { ViewCtx } from './schedule';

export const MODE_LABEL: Record<TripMode, string> = { scooter: '機車', car: '汽車', transit: '大眾運輸', other: '其他' };
const MODE_KEY = 'physio.tripMode';

function lastMode(): TripMode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return v && v in MODE_LABEL ? (v as TripMode) : 'scooter';
  } catch {
    return 'scooter';
  }
}

/** 月底日期 */
function monthEnd(month: string): string {
  return addDays(`${addDays(`${month}-28`, 4).slice(0, 7)}-01`, -1);
}

/** 新增一筆的表單(今天頁與里程頁共用) */
function tripForm(ctx: ViewCtx, date: string, onSaved: () => void, withDate: boolean): HTMLElement {
  const dateIn = h('input', { type: 'date', value: date });
  const km = h('input', { type: 'number', min: '0', step: '0.1', inputMode: 'decimal', placeholder: '公里' });
  const cost = h('input', { type: 'number', min: '0', step: '1', inputMode: 'numeric', placeholder: '元(油資、停車、車資)' });
  const mode = h('select', null, ...Object.entries(MODE_LABEL).map(([v, l]) => h('option', { value: v }, l)));
  mode.value = lastMode();
  const note = h('input', { placeholder: '備註(選填,例:上午 3 家)', lang: 'zh-TW' });
  const msg = h('div');
  const save = async (): Promise<void> => {
    msg.replaceChildren();
    try {
      await ctx.svc.addTrip({ trip_date: dateIn.value, km: Number(km.value || 0), cost: Number(cost.value || 0), mode: mode.value as TripMode, note: note.value });
      try { localStorage.setItem(MODE_KEY, mode.value); } catch { /* 只是記住上次的交通方式 */ }
      void ctx.doSync();
      onSaved();
    } catch (e) {
      msg.replaceChildren(ctx.errorBox(ctx.describeError(e)));
    }
  };
  const f = (label: string, el: Node): HTMLElement => h('div', null, h('label', { className: 'f' }, label), el);
  return h('div', null,
    withDate ? h('div', { className: 'grid2' }, f('日期', dateIn), f('交通方式', mode)) : null,
    h('div', { className: 'grid2' }, f('里程(公里)', km), f('費用(元)', cost)),
    withDate ? null : f('交通方式', mode),
    f('備註', note), msg,
    h('button', { className: 'primary', onclick: () => void save() }, '記錄'));
}

/** 今天頁:今天的里程摘要與快速記錄 */
export async function tripTodayCard(ctx: ViewCtx): Promise<HTMLElement> {
  const today = todayTaipei();
  const trips = await ctx.svc.listTrips(today, today);
  const km = trips.reduce((a, t) => a + t.km, 0);
  const cost = trips.reduce((a, t) => a + t.cost, 0);
  return h('details', { className: 'card' },
    h('summary', null, h('strong', null, '交通里程'), h('span', { className: 'muted' }, trips.length ? `  今天 ${Math.round(km * 10) / 10} 公里・${cost} 元` : '  今天尚未記錄')),
    tripForm(ctx, today, () => void ctx.render(), false),
    h('p', null, h('a', { href: '#/trips' }, '查看每月里程與匯出')));
}

/** 今天頁:到期提醒(只有行政期限) */
export async function dueCard(ctx: ViewCtx): Promise<HTMLElement | null> {
  const items = await ctx.svc.dueReminders(todayTaipei());
  if (items.length === 0) return null;
  return h('div', { className: 'card list' },
    h('h2', null, `即將到期(${items.length})`),
    items.slice(0, 8).map((d) => h('a', { className: 'item', href: d.href },
      h('span', { className: 'name' }, d.title),
      h('span', { className: `badge${d.days < 0 ? ' draft' : ''}` }, DUE_LABEL[d.kind]),
      h('div', { className: d.days < 0 ? 'warn-text' : 'muted' }, `${d.date}・${dueText(d.days)}`))),
    items.length > 8 ? h('p', { className: 'muted' }, `另有 ${items.length - 8} 項。`) : null);
}

/** 每月里程清單 */
export async function viewTrips(ctx: ViewCtx, monthArg: string | null): Promise<void> {
  const thisMonth = todayTaipei().slice(0, 7);
  const month = monthArg ?? thisMonth;
  const trips = await ctx.svc.listTrips(`${month}-01`, monthEnd(month));
  const km = Math.round(trips.reduce((a, t) => a + t.km, 0) * 10) / 10;
  const cost = trips.reduce((a, t) => a + t.cost, 0);
  const days = new Set(trips.map((t) => t.trip_date)).size;

  const exportCsv = (): void => downloadCsv(`交通里程-${month}.csv`, [
    ['日期', '交通方式', '里程(公里)', '費用(元)', '備註'],
    ...trips.map((t) => [t.trip_date, MODE_LABEL[t.mode], t.km, t.cost, t.note ?? '']),
    ['合計', '', km, cost, ''],
  ]);
  const del = async (id: string): Promise<void> => {
    if (!confirm('刪除這筆里程紀錄?')) return;
    await ctx.svc.deleteTrip(id);
    void ctx.doSync();
    await ctx.render();
  };

  ctx.layout('交通里程', [
    h('div', { className: 'card' },
      h('div', { className: 'row' },
        h('strong', { className: 'grow' }, `${month.replace('-', ' 年 ')} 月`),
        h('select', { onchange: (e: Event) => { location.hash = `#/trips/${(e.target as HTMLSelectElement).value}`; } },
          recentMonths(thisMonth, 12).map((m) => h('option', { value: m, selected: m === month }, m)))),
      h('div', { className: 'tiles' },
        h('div', { className: 'tile' }, h('div', { className: 'muted' }, '里程'), h('div', { className: 'tile-v' }, `${km} 公里`), h('div', { className: 'muted' }, `${days} 天・${trips.length} 筆`)),
        h('div', { className: 'tile' }, h('div', { className: 'muted' }, '交通費用'), h('div', { className: 'tile-v' }, `${cost.toLocaleString('zh-TW')} 元`))),
      h('p', { className: 'muted' }, '可匯出 CSV 給記帳士參考。系統只做加總,能否列為費用請依稅法與記帳士意見。')),
    h('details', { className: 'card' }, h('summary', null, h('strong', null, '＋ 補記一筆')), tripForm(ctx, todayTaipei(), () => void ctx.render(), true)),
    h('div', { className: 'card list' },
      h('div', { className: 'row' }, h('h2', { className: 'grow' }, `明細(${trips.length})`), trips.length ? h('button', { onclick: exportCsv }, '匯出 CSV') : null),
      trips.length === 0 ? h('p', { className: 'muted' }, '本月沒有里程紀錄。') : null,
      trips.slice().reverse().map((t) => h('div', { className: 'item row' },
        h('div', { className: 'grow' },
          h('span', { className: 'name' }, `${t.trip_date.slice(5)} ${MODE_LABEL[t.mode]} ${t.km} 公里・${t.cost} 元`),
          t.note ? h('div', { className: 'muted' }, t.note) : null),
        h('button', { className: 'mini', onclick: () => void del(t.id) }, '刪除')))),
    h('p', null, h('a', { href: '#/stats' }, '回統計')),
  ], '#/');
  await ctx.refreshStatus();
}
