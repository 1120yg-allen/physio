// 今日總覽(首頁)與同步衝突處理。
// 畫面含個案姓名與地址(個資),不寫 log;只整理既有資料,不做任何臨床判讀。
import { parseSoap } from '../shared/soap';
import { timeOf } from '../shared/schedule';
import type { AnyRow, Encounter, Patient, SoapNote, TableName } from '../shared/schema';
import { todayTaipei } from '../shared/time';
import { h } from './dom';
import { STATIC_MODE } from './env';
import { demoCard } from './demo';
import { dueCard, tripTodayCard } from './trips';
import type { IdbRepo, OutboxItem } from './idb';
import type { ViewCtx } from './schedule';
import { soapReadonly } from './soapview';
import { lastBackupLabel } from './backup';
import { ltcBanner } from './ltcview';

const TRACK = { self_pay: '自費', ltc: '長照' } as const;
const ENC_STATUS = { draft: '草稿', signed: '已簽章', submitted: '已送出申報' } as const;

/** 備份超過幾天沒有新檔案就提醒 */
export const BACKUP_STALE_DAYS = 3;

/** 地圖導航連結:按下時才會把地址交給地圖服務(iPad/iPhone 開啟 Apple 地圖) */
export function mapLink(address: string): HTMLAnchorElement {
  return h('a', { className: 'btn', href: `https://maps.apple.com/?daddr=${encodeURIComponent(address)}`, target: '_blank', rel: 'noopener noreferrer' }, '🧭 導航');
}

interface ServerStatus {
  backup_last: string | null;
  backup_configured: boolean;
  witness_total: number;
  witness_problems: number;
}

async function fetchServerStatus(): Promise<ServerStatus | null> {
  if (STATIC_MODE || !navigator.onLine) return null;
  try {
    const r = await fetch('api/status', { signal: AbortSignal.timeout(3000) });
    return r.ok ? ((await r.json()) as ServerStatus) : null;
  } catch {
    return null;
  }
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00+08:00`) - Date.parse(`${a}T00:00:00+08:00`)) / 86_400_000);
}

/** 備份與資料完整性提醒;沒有問題時回傳 null(不佔版面) */
async function healthNotices(repo: IdbRepo): Promise<HTMLElement | null> {
  const today = todayTaipei();
  const lines: (Node | string)[] = [];
  const conflicts = (await repo.listOutbox()).filter((i) => i.rejected).length;
  if (conflicts > 0) lines.push(h('div', null, `有 ${conflicts} 筆資料同步衝突待處理 `, h('a', { href: '#/conflicts' }, '前往處理')));
  if (STATIC_MODE) {
    const label = lastBackupLabel();
    const m = /(\d{4}-\d{2}-\d{2})/.exec(label);
    if (!m || daysBetween(m[1] as string, today) >= BACKUP_STALE_DAYS) lines.push(h('div', null, `純本機版:${label},建議現在匯出一份備份 `, h('a', { href: '#/backup' }, '匯出備份')));
  } else {
    const st = await fetchServerStatus();
    if (st) {
      if (st.backup_configured && (!st.backup_last || daysBetween(st.backup_last, today) >= BACKUP_STALE_DAYS)) {
        lines.push(h('div', null, st.backup_last ? `伺服器最近一次自動備份是 ${st.backup_last},已超過 ${BACKUP_STALE_DAYS} 天。請確認電腦上的服務有在執行,或手動執行 npm run backup。` : '伺服器尚無任何備份。請在電腦上執行 npm run backup。'));
      }
      if (st.witness_problems > 0) lines.push(h('div', null, '簽章見證鏈驗證有問題(可能有簽章後的紀錄被直接改動)。請在電腦上執行 npm run verify 查看細節,並先不要覆蓋舊備份。'));
    }
  }
  if (lines.length === 0) return null;
  return h('div', { className: 'precautions', role: 'status' }, h('b', null, '⚠ 需要留意'), ...lines);
}

export async function viewToday(ctx: ViewCtx, repo: IdbRepo, timing: string | null): Promise<void> {
  const today = todayTaipei();
  const { appointments, drafts } = await ctx.svc.todayOverview(today);
  const msg = h('div');

  const start = async (appointmentId: string): Promise<void> => {
    msg.replaceChildren();
    try {
      const r = await ctx.svc.startFromAppointment(appointmentId);
      if (r.created) ctx.onVisitStarted(r.encounter.id, r.prefilled);
      void ctx.doSync();
      location.hash = `#/encounter/${r.encounter.id}`;
    } catch (e) {
      msg.replaceChildren(ctx.errorBox(ctx.describeError(e)));
    }
  };

  const apptRows = appointments.map(({ appointment: a, patient: p, encounter: enc }) =>
    h('div', { className: 'appt' },
      h('div', { className: 'appt-time' }, timeOf(a.start_at), h('span', { className: 'muted' }, `–${timeOf(a.end_at)}`)),
      h('div', { className: 'appt-main' },
        h('div', null,
          p ? h('a', { href: `#/patient/${p.id}` }, h('strong', null, p.name)) : h('strong', null, a.title ?? '未指定個案'),
          h('span', { className: 'badge' }, TRACK[a.track]),
          enc ? h('span', { className: `badge ${enc.status}` }, `紀錄${ENC_STATUS[enc.status]}`) : null),
        a.location_text ? h('div', { className: 'muted' }, a.location_text) : null,
        p?.precautions ? h('div', { className: 'muted warn-text' }, '⚠ 有禁忌症/注意事項') : null,
        h('div', { className: 'row appt-actions' },
          enc
            ? h('a', { className: `btn${enc.status === 'draft' ? ' primary' : ''}`, href: `#/encounter/${enc.id}` }, enc.status === 'draft' ? '繼續紀錄' : '查看紀錄')
            : p ? h('button', { className: 'primary', onclick: () => void start(a.id) }, '▶ 開始服務') : h('a', { className: 'btn', href: `#/schedule/edit/${a.id}` }, '指定個案'),
          a.location_text ? mapLink(a.location_text) : null),
      ),
    ));

  const draftRows = drafts.map(({ encounter: e, patient: p }) => {
    const overdue = e.service_date < today;
    return h('a', { className: 'item', href: `#/encounter/${e.id}` },
      h('span', { className: 'name' }, p?.name ?? '(個案資料尚未同步)'),
      h('span', { className: 'badge' }, TRACK[e.track]),
      e.version > 1 ? h('span', { className: 'badge' }, `更正版 v${e.version}`) : null,
      overdue ? h('span', { className: 'badge draft' }, `${daysBetween(e.service_date, today)} 天前,尚未簽章`) : null,
      h('div', { className: 'muted' }, `${e.service_date} ${e.start_time}`));
  });

  ctx.layout(`今天 ${today.slice(5).replace('-', '/')}`, [
    await healthNotices(repo),
    await demoCard(ctx),
    await ltcBanner(ctx),
    await dueCard(ctx),
    h('div', { className: 'card' },
      h('div', { className: 'row' },
        h('h2', { className: 'grow' }, `今日行程(${appointments.length})`),
        h('a', { className: 'btn', href: `#/schedule/new/${today}` }, '＋ 行程')),
      msg,
      appointments.length === 0 ? h('p', { className: 'muted' }, '今天沒有行程。') : null,
      ...apptRows),
    h('div', { className: 'card list' },
      h('h2', null, `未簽章紀錄(${drafts.length})`),
      drafts.length === 0
        ? h('p', { className: 'muted' }, '全部都簽章了。')
        : h('p', { className: 'muted' }, '紀錄要簽章才會鎖定。超過當天未簽的會標示天數,請盡早完成。'),
      ...draftRows),
    await tripTodayCard(ctx),
    h('div', { className: 'row' },
      h('a', { className: 'btn primary grow', href: '#/patient/new' }, '＋ 新增個案'),
      h('a', { className: 'btn grow', href: '#/patients' }, '找個案'),
      h('a', { className: 'btn grow', href: '#/stats' }, '統計')),
    timing ? h('p', { className: 'muted' }, timing) : null,
  ]);
  await ctx.refreshStatus();
}

// ───────────── 同步衝突處理 ─────────────

const TABLE_LABEL: Partial<Record<TableName, string>> = {
  patients: '個案資料', encounters: '服務紀錄', soap_notes: 'SOAP 內容', ltc_records: '長照申報紀錄',
  appointments: '行程', goals: '治療目標', exercises: '動作庫', favorites: '常用項目', line_messages: 'LINE 訊息',
};

/** 找出這筆資料屬於哪位個案、哪一天(給人看的描述) */
async function describe(ctx: ViewCtx, repo: IdbRepo, item: OutboxItem, row: AnyRow | null): Promise<{ title: string; link: string | null }> {
  const label = TABLE_LABEL[item.table] ?? item.table;
  const r = row as Record<string, unknown> | null;
  let enc: Encounter | null = null;
  let patient: Patient | null = null;
  if (item.table === 'patients') patient = row as Patient | null;
  else if (item.table === 'encounters') enc = row as Encounter | null;
  else if (r && typeof r.encounter_id === 'string') enc = await ctx.svc.getEncounter(r.encounter_id);
  if (!patient) {
    const pid = enc?.patient_id ?? (r && typeof r.patient_id === 'string' ? r.patient_id : null);
    patient = pid ? await repo.get('patients', pid) : null;
  }
  const parts = [label, patient?.name, enc ? `${enc.service_date} ${enc.start_time}` : null].filter(Boolean);
  return { title: parts.join('・'), link: enc ? `#/encounter/${enc.id}` : patient ? `#/patient/${patient.id}` : null };
}

/** 本機版本的內容(讓治療師在改用伺服器版本前,先抄下自己寫的內容) */
async function localContent(ctx: ViewCtx, item: OutboxItem, row: AnyRow | null): Promise<HTMLElement> {
  if (!row) return h('p', { className: 'muted' }, '本機已沒有這筆資料。');
  if (item.table === 'soap_notes') return soapReadonly(parseSoap(row as SoapNote), await ctx.svc.listTests(), await ctx.svc.listExercises());
  const skip = new Set(['id', 'created_at', 'updated_at', 'patient_id', 'encounter_id', 'supersedes_id']);
  return h('dl', { className: 'ro' }, Object.entries(row as unknown as Record<string, unknown>)
    .filter(([k, v]) => !skip.has(k) && v !== null && v !== '')
    .flatMap(([k, v]) => [h('dt', null, k), h('dd', null, typeof v === 'object' ? JSON.stringify(v) : String(v))]));
}

export async function viewConflicts(ctx: ViewCtx, repo: IdbRepo): Promise<void> {
  const items = (await repo.listOutbox()).filter((i) => i.rejected);
  const msg = h('div');
  const act = async (fn: () => Promise<void>): Promise<void> => {
    msg.replaceChildren();
    try {
      await fn();
      await ctx.doSync();
      await ctx.render();
    } catch (e) {
      msg.replaceChildren(ctx.errorBox(e instanceof Error ? e.message : '操作失敗'));
    }
  };

  const cards: HTMLElement[] = [];
  for (const item of items) {
    const row = await repo.getRowForOutbox(item);
    const d = await describe(ctx, repo, item, row ?? item.server_row ?? null);
    cards.push(h('div', { className: 'card' },
      h('h2', null, d.title),
      h('div', { className: 'issue error' }, `伺服器拒絕的原因:${item.rejected ?? ''}`),
      d.link ? h('p', null, h('a', { href: d.link }, '開啟這筆資料')) : null,
      h('details', null, h('summary', null, '查看本機版本的內容(改用伺服器版本前,可先抄下)'), await localContent(ctx, item, row)),
      h('div', { className: 'row' },
        item.server_row
          ? h('button', { className: 'primary', onclick: () => { if (confirm('確定放棄本機這筆修改,改用伺服器上的版本?\n(本機修改會被覆蓋;若需要,請先抄下上方內容)')) void act(() => repo.acceptServerVersion(item)); } }, '改用伺服器版本')
          : null,
        h('button', { onclick: () => void act(() => repo.retryRejected(item.key)) }, '再送一次')),
    ));
  }

  ctx.layout('同步衝突', [
    h('div', { className: 'card' },
      h('p', null, '這些資料在本機有修改,但伺服器不接受(通常是另一台裝置已經先簽章,或資料順序不一致)。本機資料不會自動丟棄,請逐筆決定:'),
      h('ul', { className: 'muted' },
        h('li', null, '改用伺服器版本:放棄本機這筆修改。已簽章紀錄要更正,請之後在該紀錄「建立新版本」再補上。'),
        h('li', null, '再送一次:本機資料不變,下次同步重新送出(適用於相關資料剛同步到、或暫時性錯誤)。'))),
    msg,
    items.length === 0 ? h('div', { className: 'ok' }, '目前沒有待處理的衝突。') : null,
    ...cards,
  ], '#/');
  await ctx.refreshStatus();
}
