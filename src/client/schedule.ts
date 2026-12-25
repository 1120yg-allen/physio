// 排程畫面:日/週檢視、新增/編輯行程、從行程一鍵開啟服務紀錄、同日地址排序提示。
// 畫面含個案姓名與地址(個資),不寫 log。
import type { Appointment, Encounter, EncounterTrack, Patient } from '../shared/schema';
import { addDays, addressOrder, appointmentsOn, dateOf, MAX_RECURRING, addMonths, monthGrid, sameDayMonthsLater, monthlyNthDates, weeklyDates, overlappingIds, timeOf, weekDates, weekdayLabel } from '../shared/schedule';
import { addMinutes, appleLegUrl, minutesBetween, routeLegs, suggestSlots } from '../shared/route';
import type { DataService } from '../shared/service';
import { todayTaipei } from '../shared/time';
import { DomainError } from '../shared/validate';
import { h, timeInput, timeValue } from './dom';
import { STATIC_MODE } from './env';
import { mapLink } from './today';

export interface ViewCtx {
  svc: DataService;
  layout(title: string, body: (Node | null)[], back?: string): void;
  render(): Promise<void>;
  doSync(): Promise<void>;
  describeError(e: unknown): string;
  errorBox(msg: string): HTMLElement;
  setEditing(v: boolean): void;
  /** 從行程開啟服務紀錄後的處理(記錄計時起點、預設模式) */
  onVisitStarted(encounterId: string, prefilled: boolean): void;
  refreshStatus(): Promise<void>;
}

const TRACK: Record<EncounterTrack, string> = { self_pay: '自費', ltc: '長照' };
const ENC_STATUS = { draft: '草稿', signed: '已簽章', submitted: '已送出申報' } as const;

interface GcalStatus {
  enabled: boolean;
  setup_available: boolean;
  client_configured: boolean;
  authorized: boolean;
  reason?: string;
  privacy: string;
  running: boolean;
  last_run_at: string | null;
  last_ok: boolean | null;
  last_error: string | null;
}

async function fetchGcalStatus(): Promise<GcalStatus | null> {
  if (STATIC_MODE) return null;
  try {
    const res = await fetch('/api/gcal/status', { signal: AbortSignal.timeout(3000) });
    return res.ok ? ((await res.json()) as GcalStatus) : null;
  } catch {
    return null; // 離線或服務未回應:排程仍可正常使用
  }
}

const ORIGIN_KEY = 'physio.route.origin';
const BACK_KEY = 'physio.route.back';
function getPref(k: string, d: string): string {
  try {
    return localStorage.getItem(k) ?? d;
  } catch {
    return d;
  }
}
function setPref(k: string, v: string): void {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* 無法儲存就只在這次有效 */
  }
}

export function scheduleViews(ctx: ViewCtx): {
  viewSchedule(mode: 'day' | 'week', date: string): Promise<void>;
  viewAppointmentForm(id: string | null, date: string): Promise<void>;
} {
  const { svc } = ctx;

  async function patientMap(): Promise<Map<string, Patient>> {
    return new Map((await svc.searchPatients('', true)).map((p) => [p.id, p]));
  }

  async function encounterMap(list: Appointment[]): Promise<Map<string, Encounter>> {
    const m = new Map<string, Encounter>();
    for (const a of list) {
      if (!a.encounter_id) continue;
      const e = await svc.getEncounter(a.encounter_id);
      if (e) m.set(a.id, e);
    }
    return m;
  }

  function card(a: Appointment, patients: Map<string, Patient>, encs: Map<string, Encounter>, overlaps: Set<string>, msg: HTMLElement): HTMLElement {
    const p = a.patient_id ? patients.get(a.patient_id) : undefined;
    const enc = encs.get(a.id);
    const cancelled = a.status === 'cancelled';
    const act = async (fn: () => Promise<void>): Promise<void> => {
      msg.replaceChildren();
      try {
        await fn();
        void ctx.doSync();
      } catch (e) {
        msg.replaceChildren(ctx.errorBox(ctx.describeError(e)));
      }
    };
    const start = (): Promise<void> =>
      act(async () => {
        const r = await svc.startFromAppointment(a.id);
        if (r.created) ctx.onVisitStarted(r.encounter.id, r.prefilled);
        location.hash = `#/encounter/${r.encounter.id}`;
      });

    return h('div', { className: `appt${cancelled ? ' cancelled' : ''}` },
      h('div', { className: 'appt-time' }, `${timeOf(a.start_at)}`, h('span', { className: 'muted' }, `–${timeOf(a.end_at)}`)),
      h('div', { className: 'appt-main' },
        h('div', null,
          h('strong', null, p ? p.name : (a.title ?? '未指定個案')),
          h('span', { className: 'badge' }, TRACK[a.track]),
          !p ? h('span', { className: 'badge draft' }, '未指定個案') : null,
          cancelled ? h('span', { className: 'badge' }, '已取消') : null,
          enc ? h('span', { className: `badge ${enc.status}` }, `紀錄${ENC_STATUS[enc.status]}`) : null,
          overlaps.has(a.id) ? h('span', { className: 'badge draft' }, '⚠ 時間重疊') : null,
        ),
        a.location_text ? h('div', { className: 'muted' }, a.location_text) : null,
        a.note ? h('div', { className: 'muted' }, a.note) : null,
        p?.precautions ? h('div', { className: 'muted warn-text' }, '⚠ 有禁忌症/注意事項') : null,
        h('div', { className: 'row appt-actions' },
          cancelled
            ? h('button', { onclick: () => void act(async () => { await svc.restoreAppointment(a.id); await ctx.render(); }) }, '恢復行程')
            : [
                enc
                  ? h('a', { className: 'btn primary', href: `#/encounter/${enc.id}` }, '開啟紀錄')
                  : h('button', { className: 'primary', onclick: () => void start() }, p ? '▶ 開始服務' : '指定個案後開始'),
                a.location_text ? mapLink(a.location_text) : null,
                h('a', { className: 'btn', href: `#/schedule/edit/${a.id}` }, '編輯'),
                enc ? null : h('button', { className: 'danger', onclick: () => { if (confirm('確定取消此行程?')) void act(async () => { await svc.cancelAppointment(a.id); await ctx.render(); }); } }, '取消'),
              ],
        ),
      ),
    );
  }

  /** 當日路線:出發點自填、順序可調整,一鍵開 Google 地圖看整天路線(只給建議,不改行程時間) */
  function routeCard(day: Appointment[], patients: Map<string, Patient>): HTMLElement | null {
    const live = day.filter((a) => a.status !== 'cancelled');
    if (live.length === 0) return null;
    const addrOf = (a: Appointment): string => (a.location_text ?? (a.patient_id ? patients.get(a.patient_id)?.address : null) ?? '').trim();
    const nameOf = (a: Appointment): string => (a.patient_id ? (patients.get(a.patient_id)?.name ?? '') : (a.title ?? '未指定個案'));
    let order = [...live];
    const originIn = h('input', { value: getPref(ORIGIN_KEY, ''), placeholder: '例:你家或工作室地址(只存在這台裝置)', lang: 'zh-TW', autocomplete: 'street-address' });
    const backCb = h('input', { type: 'checkbox', checked: getPref(BACK_KEY, '1') === '1' });
    const listEl = h('ol', { className: 'route' });
    const linksEl = h('div', { className: 'row' });
    const noteEl = h('div');

    const draw = (): void => {
      const origin = originIn.value.trim();
      const stops = order.map(addrOf);
      listEl.replaceChildren(...order.map((a, i) => {
        const move = (d: -1 | 1): void => {
          const j = i + d;
          if (j < 0 || j >= order.length) return;
          const next = [...order];
          [next[i], next[j]] = [next[j] as Appointment, next[i] as Appointment];
          order = next;
          draw();
        };
        const prev = i === 0 ? origin : stops[i - 1] ?? '';
        const addr = stops[i] ?? '';
        return h('li', null,
          h('div', { className: 'grow' },
            h('strong', null, `${timeOf(a.start_at)} ${nameOf(a)}`),
            h('div', { className: addr ? 'muted' : 'warn-text' }, addr || '沒有地址,請到行程或個案資料補上')),
          addr ? h('a', { className: 'btn', href: appleLegUrl(prev, addr), target: '_blank', rel: 'noopener noreferrer', ariaLabel: `Apple 地圖導航到 ${nameOf(a)}` }, '導航') : null,
          h('button', { type: 'button', disabled: i === 0, ariaLabel: '往前移', onclick: () => move(-1) }, '↑'),
          h('button', { type: 'button', disabled: i === order.length - 1, ariaLabel: '往後移', onclick: () => move(1) }, '↓'));
      }));
      const withAddr = stops.filter(Boolean);
      const legs = withAddr.length ? routeLegs(origin, withAddr, backCb.checked) : [];
      linksEl.replaceChildren(...legs.map((u, i) => h('a', { className: 'btn primary', href: u, target: '_blank', rel: 'noopener noreferrer' }, legs.length > 1 ? `Google 地圖路線(第 ${i + 1} 段)` : '在 Google 地圖看整天路線')));
      const sameAsTime = order.every((a, i) => a.id === live[i]?.id);
      noteEl.replaceChildren(
        !origin ? h('p', { className: 'muted' }, '沒填出發地址時,Google 地圖會從你目前的位置出發。') : '',
        sameAsTime ? '' : h('p', { className: 'muted' }, '目前的順序和行程時間不同。這裡只是試排路線,不會改行程;確定要換再到各行程按「編輯」調整時間。'),
      );
    };
    originIn.addEventListener('change', () => { setPref(ORIGIN_KEY, originIn.value.trim()); draw(); });
    backCb.addEventListener('change', () => { setPref(BACK_KEY, backCb.checked ? '1' : '0'); draw(); });
    draw();

    return h('details', { className: 'card', open: true },
      h('summary', null, `今日路線建議(${live.length} 站)`),
      h('label', { className: 'f' }, '出發地址'), originIn,
      h('label', { className: 'muted' }, backCb, ' 最後回到出發地'),
      listEl,
      h('div', { className: 'row' },
        h('button', { type: 'button', onclick: () => { order = [...live]; draw(); } }, '依時間'),
        live.length > 1 ? h('button', { type: 'button', onclick: () => { order = addressOrder(live); draw(); } }, '依地址相近') : null),
      linksEl, noteEl,
      h('p', { className: 'muted' }, '按下地圖按鈕時,出發地與各站地址(不含姓名)才會交給 Google 或 Apple 地圖,由地圖計算車程。實際怎麼排由你決定。'));
  }

  /** 呼叫伺服器的 JSON 端點;錯誤時回傳伺服器給的中文說明 */
  async function api(path: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
    try {
      const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(60_000) });
      return { ok: res.ok, data: (await res.json()) as Record<string, unknown> };
    } catch {
      return { ok: false, data: { error: '無法連線到伺服器' } };
    }
  }

  /** Google 行事曆卡片:依目前狀態顯示「設定 → 連結 → 同步/中斷」 */
  function gcalCard(g: GcalStatus | null, msg: HTMLElement): HTMLElement {
    // 已連結時直接顯示;尚未連結時收合,不擋在行程前面
    const connected = g?.enabled === true;
    const card: HTMLElement = connected
      ? h('div', { className: 'card' }, h('h2', null, 'Google 行事曆'))
      : h('details', { className: 'card' }, h('summary', null, g === null ? 'Google 行事曆(無法使用)' : 'Google 行事曆(尚未連結,點開設定)'));
    const fail = (data: Record<string, unknown>): void => msg.replaceChildren(ctx.errorBox(String(data.error ?? '操作失敗')));

    if (g === null) {
      card.append(h('p', { className: 'muted' }, STATIC_MODE ? '純本機版無法使用 Google 行事曆同步。請在自己的電腦執行 npm start 使用完整版。' : '無法取得狀態(離線或伺服器未啟動)。'));
      return card;
    }

    if (g.enabled) {
      card.append(
        h('p', { className: 'muted' }, `已連結。隱私等級:${g.privacy === 'full' ? '完整(含姓名、地址、備註)' : '最小(只顯示遮罩姓名與時段)'}。${g.last_run_at ? `上次同步 ${g.last_run_at.slice(0, 16).replace('T', ' ')}:${g.last_ok ? '成功' : `失敗 — ${g.last_error ?? ''}`}` : '尚未同步。'}`),
        h('div', { className: 'row' },
          h('button', { onclick: () => void (async () => { await api('/api/gcal/sync'); await ctx.doSync(); await ctx.render(); })() }, '立即同步 Google'),
          h('button', { className: 'danger', onclick: () => { if (confirm('確定中斷與 Google 的連結?\n(Google 上的「居家物治排程」行事曆與事件會保留,可自行刪除)')) void api('/api/gcal/disconnect').then((r) => (r.ok ? ctx.render() : fail(r.data))); } }, '中斷連結')),
      );
      return card;
    }

    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
    const idIn = h('input', { placeholder: '用戶端 ID(以 .apps.googleusercontent.com 結尾)', autocomplete: 'off' });
    const secIn = h('input', { type: 'password', placeholder: '用戶端密鑰', autocomplete: 'off' });
    const form = h('div', null,
      h('details', null,
        h('summary', null, '怎麼取得用戶端 ID 與密鑰?(第一次需要,約 5 分鐘)'),
        h('ol', { className: 'muted' },
          h('li', null, '開啟 console.cloud.google.com,用你的 Google 帳號登入,建立一個專案。'),
          h('li', null, '搜尋並啟用「Google Calendar API」。'),
          h('li', null, '到「OAuth 同意畫面」:使用者類型選「外部」,填應用程式名稱,並在「測試使用者」加入你自己的 Gmail。'),
          h('li', null, '到「憑證」→ 建立憑證 → OAuth 用戶端 ID → 應用程式類型選「電腦版應用程式」。'),
          h('li', null, '建立後會顯示「用戶端 ID」與「用戶端密鑰」,複製貼到下面。')),
        h('p', { className: 'muted' }, '密鑰只存放在你這台電腦的資料目錄(權限 600),不會上傳到任何地方。')),
      h('label', { className: 'f' }, '用戶端 ID'), idIn,
      h('label', { className: 'f' }, '用戶端密鑰'), secIn,
      h('p', null, h('button', { className: 'primary', onclick: () => void api('/api/gcal/client', { client_id: idIn.value, client_secret: secIn.value }).then((r) => (r.ok ? ctx.render() : fail(r.data))) }, '儲存')),
    );

    if (!g.client_configured) {
      card.append(h('p', { className: 'muted' }, `尚未設定。連結 Google 前,需要先取得 Google 的「用戶端 ID」與「密鑰」。`), form);
      return card;
    }

    // 已有用戶端設定,尚未連結
    card.append(
      h('p', { className: 'muted' }, '已設定用戶端。按下方按鈕會前往 Google 登入並同意授權;完成後會自動建立專用行事曆「居家物治排程」(只同步這一個,讀不到你其他行事曆)。'),
      local ? '' : h('p', { className: 'precautions' }, `目前網址是 ${location.host}。Google 授權只能在「執行伺服器的那台電腦」上完成,請改用 http://127.0.0.1:埠號 開啟本系統再按連結。`),
      h('div', { className: 'row' },
        h('button', { className: 'primary', onclick: () => void api('/api/gcal/connect').then((r) => { if (r.ok && typeof r.data.url === 'string') location.href = r.data.url; else fail(r.data); }) }, '🔗 連結 Google 帳號'),
        h('button', { onclick: (e: Event) => { (e.currentTarget as HTMLElement).replaceWith(form); } }, '重設用戶端 ID/密鑰')),
    );
    return card;
  }

  async function viewSchedule(mode: 'day' | 'week', date: string): Promise<void> {
    const dates = mode === 'day' ? [date] : weekDates(date);
    const all = await svc.listAppointments(dates[0] as string, dates[dates.length - 1] as string);
    const patients = await patientMap();
    const encs = await encounterMap(all);
    const overlaps = overlappingIds(all);
    const msg = h('div');
    const step = mode === 'day' ? 1 : 7;
    const nav = (d: string, label: string): HTMLElement => h('a', { className: 'btn', href: `#/schedule/${mode}/${d}` }, label);

    const title = mode === 'day' ? `${date}(${weekdayLabel(date)})` : `${dates[0]} – ${dates[6]}`;
    const gcalEl = gcalCard(await fetchGcalStatus(), msg);

    const sections = dates.map((d) => {
      const day = appointmentsOn(all, d, true);
      const isToday = d === todayTaipei();
      return h('div', { className: 'card' },
        mode === 'week'
          ? h('div', { className: 'row' },
              h('h2', { className: 'grow' }, `${d.slice(5)}(${weekdayLabel(d)})${isToday ? ' · 今天' : ''}`),
              h('span', { className: 'muted' }, `${day.filter((a) => a.status !== 'cancelled').length} 個行程`),
              h('a', { className: 'btn', href: `#/schedule/day/${d}` }, '當日'),
              h('a', { className: 'btn', href: `#/schedule/new/${d}` }, '＋'))
          : null,
        day.length === 0 && mode === 'day' ? h('p', { className: 'muted' }, '沒有行程') : null,
        ...day.map((a) => card(a, patients, encs, overlaps, msg)),
      );
    });

    ctx.layout('排程', [
      h('div', { className: 'card' },
        h('div', { className: 'row' },
          nav(addDays(date, -step), '‹'), nav(todayTaipei(), '今天'), nav(addDays(date, step), '›'),
          h('strong', { className: 'grow sched-title' }, title),
          h('div', { className: 'seg' },
            h('a', { className: `btn${mode === 'day' ? ' on' : ''}`, href: `#/schedule/day/${date}` }, '日'),
            h('a', { className: `btn${mode === 'week' ? ' on' : ''}`, href: `#/schedule/week/${date}` }, '週')),
          h('a', { className: 'btn primary', href: `#/schedule/new/${mode === 'day' ? date : todayTaipei()}` }, '＋ 新增行程'))),
      msg,
      ...sections,
      mode === 'day' ? routeCard(appointmentsOn(all, date), patients) : null,
      gcalEl,
    ]);
    await ctx.refreshStatus();
  }

  async function viewAppointmentForm(id: string | null, date: string): Promise<void> {
    ctx.setEditing(true);
    const cur = id ? await svc.getAppointment(id) : null;
    if (id && !cur) throw new DomainError('not_found', '找不到行程');
    const patients = (await svc.searchPatients()).filter((p) => !p.archived_at || p.id === cur?.patient_id);
    const msg = h('div');
    const locked = cur?.encounter_id != null;

    const patientSel = h('select', { disabled: locked }, h('option', { value: '' }, cur && !cur.patient_id ? '(未指定個案)' : '選擇個案…'), patients.map((p) => h('option', { value: p.id }, `${p.name}(${p.track === 'both' ? '自費+長照' : TRACK[p.track]})`)));
    patientSel.value = cur?.patient_id ?? '';
    const dateIn = h('input', { type: 'date', value: cur ? dateOf(cur.start_at) : date });
    const startIn = timeInput(cur ? timeOf(cur.start_at) : '14:00');
    const endIn = timeInput(cur ? timeOf(cur.end_at) : '15:00');
    const trackSel = h('select', { disabled: locked }, h('option', { value: 'self_pay' }, '自費'), h('option', { value: 'ltc' }, '長照'));
    trackSel.value = cur?.track ?? 'self_pay';
    const loc = h('input', { value: cur?.location_text ?? '', placeholder: '到宅地址(預設帶入個案地址)', lang: 'zh-TW' });
    const note = h('input', { value: cur?.note ?? '', placeholder: '備註(選填)', lang: 'zh-TW' });
    let locTouched = cur !== null;

    // 多個日期(只有新增時):先用規則(每週/隔週、每月第幾個星期幾)產生,再在月曆上點選增減。沒選任何日期就是單次。
    type RepeatMode = 'weekly' | 'monthly' | 'manual';
    let mode: RepeatMode = 'weekly';
    const picked = new Set<number>(); // 星期幾
    const nths = new Set<number>(); // 每月第幾個
    const added = new Set<string>(); // 月曆上手動加的
    const removed = new Set<string>(); // 月曆上手動拿掉的
    const today = todayTaipei();
    const untilIn = h('input', { type: 'date', value: addDays(dateIn.value || today, 8 * 7 - 1) });
    const everySel = h('select', null, h('option', { value: '1' }, '每週'), h('option', { value: '2' }, '隔週'), h('option', { value: '3' }, '每 3 週'), h('option', { value: '4' }, '每 4 週'));
    const repeatInfo = h('p', { className: 'muted' });
    const ruleDates = (): string[] => {
      const start = dateIn.value || today;
      if (mode === 'weekly') return weeklyDates(start, untilIn.value, [...picked], Number(everySel.value));
      if (mode === 'monthly') return monthlyNthDates(start, untilIn.value, [...picked], [...nths]);
      return [];
    };
    const repeatDates = (): string[] => {
      const set = new Set(ruleDates());
      for (const d of added) set.add(d);
      for (const d of removed) set.delete(d);
      return [...set].sort();
    };

    // 月曆
    let calMonth = (dateIn.value || today).slice(0, 7);
    const calTitle = h('strong');
    const calGrid = h('div', { className: 'cal', role: 'grid' });
    const busy = new Map<string, number>();
    const loadBusy = async (): Promise<void> => {
      const cells = monthGrid(calMonth).filter((d): d is string => d !== null);
      const list = await svc.listAppointments(cells[0]!, cells[cells.length - 1]!);
      busy.clear();
      for (const x of list) if (x.status !== 'cancelled') { const d = dateOf(x.start_at); busy.set(d, (busy.get(d) ?? 0) + 1); }
    };
    const drawCal = (): void => {
      const [y, m] = calMonth.split('-');
      calTitle.textContent = `${y} 年 ${Number(m)} 月`;
      const chosen = new Set(repeatDates());
      calGrid.replaceChildren(
        ...['一', '二', '三', '四', '五', '六', '日'].map((w) => h('div', { className: 'calhead' }, w)),
        ...monthGrid(calMonth).map((d) => {
          if (!d) return h('div', { className: 'calempty' });
          const on = chosen.has(d);
          const n = busy.get(d) ?? 0;
          const b = h('button', { type: 'button', className: `calday${on ? ' on' : ''}${d === today ? ' today' : ''}`, disabled: d < today, ariaPressed: String(on), title: n ? `這天已有 ${n} 個行程` : '' },
            h('span', null, String(Number(d.slice(8)))), n ? h('small', null, `${n} 行程`) : null);
          b.addEventListener('click', () => {
            const inRule = ruleDates().includes(d);
            if (on) { if (inRule) removed.add(d); added.delete(d); }
            else { if (inRule) removed.delete(d); else added.add(d); }
            refreshRepeat();
          });
          return b;
        }));
    };
    const goMonth = async (n: number): Promise<void> => { calMonth = addMonths(calMonth, n); await loadBusy(); drawCal(); };

    const refreshRepeat = (jump = false): void => {
      const ds = repeatDates();
      // 改規則後,若目前月曆這個月沒有任何選到的日期,跳到第一個選到的月份
      if (jump && ds.length > 0 && !ds.some((d) => d.startsWith(calMonth))) {
        calMonth = ds[0]!.slice(0, 7);
        void loadBusy().then(drawCal);
      }
      drawCal();
      if (ds.length === 0) { repeatInfo.textContent = '還沒選日期:儲存時只建立上面「日期」那一天的單次行程。'; return; }
      const head = ds.slice(0, 8).map((d) => `${d.slice(5)}(${weekdayLabel(d).slice(1)})`).join('、');
      repeatInfo.textContent = ds.length > MAX_RECURRING
        ? `選了 ${ds.length} 筆,超過一次上限 ${MAX_RECURRING} 筆,請縮短期間或少選幾天。`
        : `將建立 ${ds.length} 筆:${head}${ds.length > 8 ? `… 到 ${ds[ds.length - 1]}` : ''}`;
    };
    const toggleBtn = (label: string, set: Set<number>, v: number): HTMLButtonElement => {
      const btn = h('button', { type: 'button', ariaPressed: 'false' }, label);
      btn.addEventListener('click', () => {
        if (set.has(v)) set.delete(v); else set.add(v);
        btn.classList.toggle('on', set.has(v));
        btn.setAttribute('aria-pressed', String(set.has(v)));
        refreshRepeat(true);
      });
      return btn;
    };
    const dayBtns = [1, 2, 3, 4, 5, 6, 0].map((d) => toggleBtn(['日', '一', '二', '三', '四', '五', '六'][d] as string, picked, d));
    const nthBtns = [1, 2, 3, 4, -1].map((n) => toggleBtn(n === -1 ? '最後' : `第 ${n}`, nths, n));
    const weeklyRow = h('div', { className: 'row' }, everySel);
    const monthlyRow = h('div', null, h('label', { className: 'f' }, '每月第幾個(例:第 1、第 2 = 每月第一、二個星期三)'), h('div', { className: 'seg days', role: 'group', ariaLabel: '每月第幾個' }, ...nthBtns));
    const ruleBox = h('div', null,
      h('label', { className: 'f' }, '星期幾'),
      h('div', { className: 'seg days', role: 'group', ariaLabel: '重複的星期' }, ...dayBtns),
      weeklyRow, monthlyRow,
      h('div', { className: 'row untilrow' }, h('span', null, '從上面的日期到'), untilIn),
      h('div', { className: 'chips' },
        ...[['到月底', 0], ['1 個月', 1], ['2 個月', 2], ['3 個月', 3], ['半年', 6]].map(([lbl, n]) => h('button', { type: 'button', className: 'chip', onclick: () => {
          const start = dateIn.value || today;
          untilIn.value = n === 0 ? monthGrid(start.slice(0, 7)).filter((x): x is string => x !== null).pop()! : addDays(sameDayMonthsLater(start, n as number), -1);
          refreshRepeat(true);
        } }, lbl as string))));
    const modeBtns = ([['weekly', '每週/隔週'], ['monthly', '每月第幾週'], ['manual', '自己點日期']] as [RepeatMode, string][]).map(([m, lbl]) => {
      const btn = h('button', { type: 'button', className: m === mode ? 'on' : '' }, lbl);
      btn.addEventListener('click', () => {
        mode = m;
        modeBtns.forEach((x, i) => x.classList.toggle('on', (['weekly', 'monthly', 'manual'] as RepeatMode[])[i] === m));
        ruleBox.hidden = m === 'manual';
        weeklyRow.hidden = m !== 'weekly';
        monthlyRow.hidden = m !== 'monthly';
        if (m === 'monthly' && untilIn.value < addDays(dateIn.value || today, 80)) untilIn.value = addDays(dateIn.value || today, 91);
        if (m === 'manual' && repeatDates().length === 0 && dateIn.value) added.add(dateIn.value);
        refreshRepeat(true);
      });
      return btn;
    });
    monthlyRow.hidden = true;
    everySel.addEventListener('change', () => refreshRepeat(true));
    untilIn.addEventListener('change', () => refreshRepeat(true));
    dateIn.addEventListener('change', () => {
      if (dateIn.value && dateIn.value.slice(0, 7) !== calMonth) { calMonth = dateIn.value.slice(0, 7); void loadBusy().then(drawCal); }
      refreshRepeat();
    });
    const clearAll = (): void => {
      picked.clear(); nths.clear(); added.clear(); removed.clear();
      [...dayBtns, ...nthBtns].forEach((x) => { x.classList.remove('on'); x.setAttribute('aria-pressed', 'false'); });
      refreshRepeat();
    };
    const repeatCard = cur ? null : h('details', { className: 'repeat' },
      h('summary', null, '重複預約/多個日期'),
      h('div', { className: 'seg', role: 'group', ariaLabel: '選日期的方式' }, ...modeBtns),
      ruleBox,
      h('div', { className: 'calnav' },
        h('button', { type: 'button', ariaLabel: '上個月', onclick: () => void goMonth(-1) }, '‹'), calTitle,
        h('button', { type: 'button', ariaLabel: '下個月', onclick: () => void goMonth(1) }, '›')),
      calGrid,
      h('p', { className: 'muted' }, '月曆上點一下可加入或取消那一天;數字下方的「行程」是那天已經排了幾個。'),
      repeatInfo,
      h('div', { className: 'row' }, h('button', { type: 'button', onclick: clearAll }, '清除所有選擇')));
    if (!cur) void loadBusy().then(() => refreshRepeat());

    loc.addEventListener('input', () => (locTouched = true));
    patientSel.addEventListener('change', () => {
      const p = patients.find((x) => x.id === patientSel.value);
      if (!p) return;
      if (!locTouched) loc.value = p.address ?? '';
      if (p.track !== 'both') trackSel.value = p.track;
    });

    // 建議時間:依當天其他行程,前後各留交通時間,列出可以排的開始時間
    const slotEl = h('div', { className: 'chips' });
    const refreshSlots = async (): Promise<void> => {
      const d = dateIn.value;
      if (!d) { slotEl.replaceChildren(); return; }
      const dur = Math.max(minutesBetween(timeValue(startIn), timeValue(endIn)), 30);
      const others = (await svc.listAppointments(d, d)).filter((a) => a.status !== 'cancelled' && a.id !== cur?.id && dateOf(a.start_at) === d);
      const slots = suggestSlots(others.map((a) => ({ start: timeOf(a.start_at), end: timeOf(a.end_at) })), dur);
      slotEl.replaceChildren(...(slots.length
        ? slots.map((t) => h('button', { type: 'button', className: 'chip', onclick: () => { startIn.value = t; endIn.value = addMinutes(t, dur); } }, `${t}–${addMinutes(t, dur)}`))
        : [h('span', { className: 'muted' }, '這天 08:00–18:00 已經排滿(含前後 30 分鐘交通時間)。')]));
    };
    dateIn.addEventListener('change', () => void refreshSlots());
    void refreshSlots();

    const save = async (): Promise<void> => {
      msg.replaceChildren();
      try {
        const base = { date: dateIn.value, start: timeValue(startIn), end: timeValue(endIn), track: trackSel.value as EncounterTrack, location_text: loc.value.trim() || null, note: note.value.trim() || null };
        if (cur) {
          await svc.updateAppointment(cur.id, { ...base, ...(locked ? {} : { patient_id: patientSel.value || null }) });
        } else {
          if (!patientSel.value) throw new DomainError('required', '請選擇個案');
          const dates = repeatDates();
          if (dates.length > 0) {
            const { date: _d, ...rest } = base;
            const made = await svc.createAppointmentsOnDates({ ...rest, patient_id: patientSel.value, dates });
            void ctx.doSync();
            location.hash = `#/schedule/week/${made[0]?.start_at.slice(0, 10) ?? dateIn.value}`;
            return;
          }
          await svc.createAppointment({ ...base, patient_id: patientSel.value });
        }
        void ctx.doSync();
        location.hash = `#/schedule/day/${dateIn.value}`;
      } catch (e) {
        msg.replaceChildren(ctx.errorBox(ctx.describeError(e)));
      }
    };
    const f = (label: string, el: Node): HTMLElement => h('div', null, h('label', { className: 'f' }, label), el);

    ctx.layout(cur ? '編輯行程' : '新增行程', [
      h('div', { className: 'card' },
        locked ? h('p', { className: 'muted' }, '此行程已開啟服務紀錄,個案與軌別不可更換。') : null,
        f('個案', patientSel),
        h('div', { className: 'grid2' }, f('日期', dateIn), f('軌別', trackSel)),
        h('div', { className: 'grid2' }, f('開始', startIn), f('結束', endIn)),
        f('建議時間(當天空檔,前後留 30 分鐘交通;點一下帶入)', slotEl),
        f('地址', loc), f('備註', note), repeatCard, msg,
        h('div', { className: 'row' }, h('button', { className: 'primary grow', onclick: () => void save() }, '儲存'), h('a', { className: 'btn', href: `#/schedule/day/${cur ? dateOf(cur.start_at) : date}` }, '取消')),
      ),
    ], `#/schedule/day/${cur ? dateOf(cur.start_at) : date}`);
    await ctx.refreshStatus();
  }

  return { viewSchedule, viewAppointmentForm };
}
