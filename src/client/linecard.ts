// LINE 相關畫面:綁定管理(個案頁)、通知與摘要傳送(服務紀錄頁)、動作庫影片網址維護。
// 畫面含個案姓名與健康資料,不寫 log。
import { buildFamilySummary, jargonLeft, summaryToText } from '../shared/family';
import { arriveMessages, chartFlex, departMessages, hepMessages, text } from '../shared/linemsg';
import type { Encounter, Exercise, LineMessage, LineMessageKind, Patient } from '../shared/schema';
import { DEFAULT_RESOURCES, isHttpUrl, parseResources, resourcesToText, type Resource } from '../shared/resources';
import { h } from './dom';
import { STATIC_MODE } from './env';
import type { ViewCtx } from './schedule';

interface LineStatus {
  enabled: boolean;
  reason?: string;
  clinic_name: string;
}

interface LinkInfo {
  id: string;
  role: 'family' | 'patient';
  status: 'active' | 'revoked';
  bound_at: string;
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T | null> {
  if (STATIC_MODE) return null;
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null; // 離線或服務未啟動:LINE 管理不可用,但不影響其他功能
  }
}

const RES_KEY = 'physio.resources';
const RES_ON_KEY = 'physio.resources.on';

/** 運動資源網站清單(存在這台裝置的瀏覽器;未自訂則用預設) */
export function getResources(): Resource[] {
  try {
    const raw = localStorage.getItem(RES_KEY);
    if (raw !== null) return parseResources(raw).resources; // 空字串 = 治療師刪光了,不要退回預設
  } catch {
    /* 無法讀取時用預設 */
  }
  return [...DEFAULT_RESOURCES];
}

export function setResources(text: string | null): void {
  try {
    if (text === null) localStorage.removeItem(RES_KEY);
    else localStorage.setItem(RES_KEY, text);
  } catch {
    /* 略過 */
  }
}

const resourcesOn = (): boolean => {
  try {
    return localStorage.getItem(RES_ON_KEY) !== '0';
  } catch {
    return true;
  }
};

const KIND_LABEL: Record<LineMessageKind, string> = { arrive: '到達通知', depart: '完成通知', summary: '治療摘要', hep: '居家運動', reminder: '預約提醒' };
const STATUS_LABEL = { queued: '待送出', sent: '已送出', skipped: '已略過', failed: '失敗' } as const;
const ROLE_LABEL = { family: '家屬', patient: '本人' } as const;

const CONSENT = '綁定即表示對方同意透過 LINE 接收服務通知與健康相關資訊。LINE 為第三方服務,訊息會經過 LINE 的伺服器。';

// ───────────── 個案頁:綁定管理 ─────────────

export async function patientLineCard(ctx: ViewCtx, p: Patient): Promise<HTMLElement> {
  const status = await getJson<LineStatus>('/api/line/status');
  const card = h('div', { className: 'card' }, h('h2', null, 'LINE 通知'));
  if (!status) {
    card.append(h('p', { className: 'muted' }, STATIC_MODE ? '純本機版無法使用 LINE;請在自己的電腦執行 npm start。' : '無法連線到伺服器,暫時無法管理 LINE 綁定。'));
    return card;
  }
  if (!status.enabled) {
    card.append(
      h('p', { className: 'muted' }, 'LINE 尚未設定。要用 LINE 提醒個案、通知家屬,需要先在電腦上填入 LINE 官方帳號的金鑰(步驟見操作手冊「2.5 通知家屬」)。不用 LINE 也不影響紀錄與排程。'),
      ...(status.reason ? [h('details', { className: 'muted' }, h('summary', null, '技術細節(給協助設定的人看)'), status.reason)] : []),
    );
    return card;
  }
  const links = (await getJson<{ links: LinkInfo[] }>(`/api/line/links?patient_id=${encodeURIComponent(p.id)}`))?.links ?? [];
  const active = links.filter((l) => l.status === 'active');
  const msg = h('div');
  const codeBox = h('div');

  const gen = async (role: 'family' | 'patient'): Promise<void> => {
    msg.replaceChildren();
    const r = await getJson<{ code: string; expires_at: string }>('/api/line/bindcode', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ patient_id: p.id, role }),
    });
    if (!r) {
      msg.replaceChildren(ctx.errorBox('無法產生綁定碼,請確認已連線到伺服器'));
      return;
    }
    codeBox.replaceChildren(
      h('div', { className: 'bindcode' }, r.code),
      h('p', { className: 'muted' }, `請${ROLE_LABEL[role]}加入「${status.clinic_name}」LINE 官方帳號為好友,然後傳送:綁定 ${r.code}`),
      h('p', { className: 'muted' }, `48 小時內有效、只能使用一次。${CONSENT}`),
    );
  };

  card.append(
    active.length === 0 ? h('p', { className: 'muted' }, '尚未綁定。') : '',
    ...active.map((l) =>
      h('div', { className: 'version row' },
        h('span', { className: 'grow' }, `${ROLE_LABEL[l.role]}(${l.bound_at.slice(0, 10)} 綁定)`),
        h('button', { className: 'danger', onclick: () => { if (confirm('確定解除此 LINE 綁定?')) void getJson('/api/line/unlink', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: l.id }) }).then(() => ctx.render()); } }, '解除')),
    ),
    h('div', { className: 'row' },
      h('button', { onclick: () => void gen('family') }, '產生家屬綁定碼'),
      h('button', { onclick: () => void gen('patient') }, '產生本人綁定碼')),
    msg, codeBox,
  );
  return card;
}

// ───────────── 服務紀錄頁:通知、摘要、HEP ─────────────

export async function encounterLineCard(ctx: ViewCtx, p: Patient, e: Encounter): Promise<HTMLElement> {
  const { svc } = ctx;
  const status = await getJson<LineStatus>('/api/line/status');
  const clinic = status?.clinic_name ?? '居家物理治療';
  const linkCount = status?.enabled ? ((await getJson<{ links: LinkInfo[] }>(`/api/line/links?patient_id=${encodeURIComponent(p.id)}`))?.links ?? []).filter((l) => l.status === 'active').length : null;
  const history = await svc.listLineMessages(e.id);
  const msg = h('div');
  const appt = await svc.appointmentForEncounter(e.id);

  const run = async (fn: () => Promise<unknown>): Promise<void> => {
    msg.replaceChildren();
    try {
      await fn();
      void ctx.doSync();
      // server 送出並回寫狀態後,再同步一次以更新畫面上的狀態
      setTimeout(() => void ctx.doSync().then(() => ctx.render()), 3000);
      await ctx.render();
    } catch (err) {
      msg.replaceChildren(ctx.errorBox(ctx.describeError(err)));
    }
  };
  const queue = (kind: LineMessageKind, items: Record<string, unknown>[], expiresInMin?: number): Promise<LineMessage> =>
    svc.queueLine({ patient_id: p.id, encounter_id: e.id, appointment_id: appt?.id ?? null, kind, items, expiresInMin });

  const has = (k: LineMessageKind): boolean => history.some((m) => m.kind === k && (m.status === 'queued' || m.status === 'sent'));
  const card = h('div', { className: 'card' }, h('h2', null, 'LINE 通知'));

  if (status && !status.enabled) card.append(h('p', { className: 'muted' }, 'LINE 尚未設定。按下通知會先存起來,設定好並綁定家屬後才會送出。'));
  else if (linkCount === 0) card.append(h('p', { className: 'precautions' }, '此個案尚未綁定 LINE。請到個案頁產生綁定碼,請家屬加入官方帳號並輸入。'));
  else if (linkCount !== null) card.append(h('p', { className: 'muted' }, `已綁定 ${linkCount} 位收件者。`));

  // 到達 / 完成(簽到、簽退各一則;逾 30 分鐘未送達即不再送出)
  card.append(
    h('div', { className: 'row' },
      h('button', { disabled: has('arrive'), onclick: () => void run(() => queue('arrive', arriveMessages(clinic), 30)) }, has('arrive') ? '✓ 已通知:到達' : '🚪 通知家屬:我到了'),
      h('button', { disabled: has('depart'), onclick: () => void run(() => queue('depart', departMessages(clinic), 30)) }, has('depart') ? '✓ 已通知:完成' : '✅ 通知家屬:服務完成')),
  );

  // 摘要與 HEP(自費、已簽章)
  if (e.track === 'self_pay' && e.signed_at !== null) {
    const input = await svc.familySummaryInput(e.id);
    const rs = getResources();
    let useRes = resourcesOn() && rs.length > 0;
    const make = (): ReturnType<typeof buildFamilySummary> => buildFamilySummary({ ...input, resources: useRes ? rs : [] });
    let summary = make();
    let generated = summaryToText(summary, clinic);
    const area = h('textarea', { value: generated, lang: 'zh-TW', rows: 14 });
    const resCb = h('input', { type: 'checkbox', checked: useRes, disabled: rs.length === 0 });
    resCb.addEventListener('change', () => {
      if (area.value !== generated && !confirm('重新產生摘要會覆蓋你剛才的修改,確定嗎?')) {
        resCb.checked = useRes;
        return;
      }
      useRes = resCb.checked;
      try {
        localStorage.setItem(RES_ON_KEY, useRes ? '1' : '0');
      } catch {
        /* 略過 */
      }
      summary = make();
      generated = summaryToText(summary, clinic);
      area.value = generated;
      paintWarn();
    });
    const warn = h('div', { className: 'muted' });
    const paintWarn = (): void => {
      const left = jargonLeft(area.value);
      warn.textContent = left.length ? `⚠ 仍有疑似專業縮寫:${left.join('、')},請確認家屬看得懂再傳送。` : '';
    };
    area.addEventListener('input', paintWarn);
    paintWarn();

    card.append(
      h('h2', null, '家屬版摘要'),
      h('p', { className: 'muted' }, '由系統以規則轉成白話(未使用 AI)。傳送前請檢查並可直接修改文字;不含臨床推理、風險標記與生命徵象。'),
      area, warn,
      h('label', { className: 'muted' }, resCb, ` 附上運動資源網站(${rs.length} 個,有居家運動處方時才附;可在「動作庫」編輯)`),
      summary.chart ? h('p', { className: 'muted' }, `將另附一張「${summary.chart.title}」數值長條圖。`) : '',
      h('div', { className: 'row' },
        h('button', { className: 'primary', onclick: () => {
          if (!confirm(`確定將摘要傳送給家屬?${linkCount === null ? '' : `(${linkCount} 位收件者)`}\n內容會經過 LINE 伺服器。`)) return;
          void run(() => queue('summary', [text(area.value), ...(summary.chart ? [chartFlex(summary.chart)] : [])]));
        } }, '傳送摘要給家屬'),
        e.signed_at && input.content.plan.hep.length > 0
          ? h('button', { onclick: () => void run(() => queue('hep', hepMessages(clinic, input.content.plan.hep, input.exercises, useRes ? rs : []))) }, '推送居家運動(含示範影片)')
          : ''),
    );
    if (input.content.plan.hep.length > 0) {
      const noVideo = input.content.plan.hep.filter((x) => !(x.video_ref ?? input.exercises.find((ex) => ex.id === x.item_id)?.video_ref));
      if (noVideo.length) card.append(h('p', { className: 'muted' }, `有 ${noVideo.length} 項運動尚未設定示範影片網址,可到「動作庫」補上。`));
    }
  }

  card.append(msg);
  if (history.length) {
    card.append(
      h('h2', null, '傳送紀錄'),
      ...history.map((m) =>
        h('div', { className: 'version' },
          h('span', { className: `badge ${m.status === 'sent' ? 'signed' : m.status === 'queued' ? 'draft' : ''}` }, STATUS_LABEL[m.status]),
          ` ${KIND_LABEL[m.kind]}・${m.created_at.slice(11, 16)}`,
          m.status_detail ? h('div', { className: 'muted' }, m.status_detail) : '',
          m.status === 'failed' || m.status === 'skipped'
            ? h('button', { className: 'chip', onclick: () => void run(() => svc.requeueLine(m.id)) }, '重新傳送')
            : ''),
      ),
    );
  }
  return card;
}

// ───────────── 動作庫:示範影片網址 ─────────────

const CAT = { manual: '徒手', exercise: '運動', functional: '功能性', education: '衛教' } as const;

export async function viewLibrary(ctx: ViewCtx): Promise<void> {
  const list = await ctx.svc.listExercises();
  const msg = h('div');
  const row = (ex: Exercise): HTMLElement => {
    const input = h('input', { type: 'url', value: ex.video_ref ?? '', placeholder: '示範影片網址(https://…)', inputMode: 'url', autocomplete: 'off' });
    input.addEventListener('change', () => {
      msg.replaceChildren();
      const v = input.value.trim();
      if (v !== '' && !/^https?:\/\/\S+$/i.test(v)) {
        msg.replaceChildren(ctx.errorBox('影片網址需以 http:// 或 https:// 開頭'));
        return;
      }
      void ctx.svc.updateExercise(ex.id, { video_ref: v || null }).then(() => ctx.doSync()).catch((e: unknown) => msg.replaceChildren(ctx.errorBox(ctx.describeError(e))));
    });
    return h('div', { className: 'irow' }, h('div', { className: 'top' }, h('span', { className: 'badge' }, CAT[ex.category]), h('span', { className: 'nm' }, ex.name)), input);
  };
  // 運動資源網站:每個網站各自一列(可點開),最後一列可自行新增
  let res = getResources();
  const resMsg = h('div');
  const resSummary = h('summary');
  const resList = h('ul', { className: 'reslist' });
  // 刪除、還原預設不跳確認框(試用版的頁框會擋掉確認框),改成提供「復原」
  const save = (next: Resource[], note: string, undoable = false): void => {
    const prev = res;
    res = next;
    setResources(resourcesToText(res));
    drawRes();
    resMsg.replaceChildren(h('div', { className: 'ok row' }, note,
      undoable ? h('button', { type: 'button', onclick: () => save(prev, '已復原') }, '復原') : null));
  };
  const drawRes = (): void => {
    resSummary.textContent = `運動資源網站(${res.length} 個,附在居家運動訊息最後)`;
    resList.replaceChildren(...(res.length
      ? res.map((r, i) => h('li', null,
          h('div', { className: 'resname' },
            h('a', { href: r.url, target: '_blank', rel: 'noopener noreferrer' }, r.name),
            h('div', { className: 'muted resurl' }, r.url)),
          h('button', { type: 'button', ariaLabel: `刪除 ${r.name}`, onclick: () => save(res.filter((_, j) => j !== i), `已移除「${r.name}」`, true) }, '刪除')))
      : [h('li', { className: 'muted' }, '目前沒有網站,傳送訊息時不會附上。')]));
  };
  const nameIn = h('input', { type: 'text', placeholder: '網站名稱(可不填)', lang: 'zh-TW', autocomplete: 'off' });
  const urlIn = h('input', { type: 'url', placeholder: 'https://…', inputMode: 'url', autocomplete: 'off' });
  const add = (): void => {
    const url = urlIn.value.trim();
    if (!isHttpUrl(url)) { resMsg.replaceChildren(ctx.errorBox('網址需以 http:// 或 https:// 開頭')); urlIn.focus(); return; }
    if (res.some((r) => r.url === url)) { resMsg.replaceChildren(ctx.errorBox('這個網址已經在清單裡了')); return; }
    const name = nameIn.value.trim().replace(/\|/g, '/') || url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
    nameIn.value = ''; urlIn.value = '';
    save([...res, { name, url }], `已新增「${name}」`);
  };
  urlIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  drawRes();
  const resCard = h('details', { className: 'card' },
    resSummary,
    h('p', { className: 'muted' }, '傳送居家運動與治療摘要時,會在最後附上這些網站,讓病人自行搜尋動作示範。訊息會註明「請以治療師示範與指示的動作和次數為準」。點網站名稱可先打開確認內容。此清單存在這台裝置的瀏覽器。'),
    resList,
    h('div', { className: 'resadd' },
      h('div', { className: 'muted' }, '新增網站'),
      nameIn, urlIn,
      h('div', { className: 'row' },
        h('button', { type: 'button', className: 'primary', onclick: add }, '新增'),
        h('button', { type: 'button', onclick: () => save([...DEFAULT_RESOURCES], '已還原預設的 4 個網站', true) }, '還原預設'))),
    resMsg,
  );

  // 搜尋與類別篩選(只在畫面上過濾,不改資料)
  const search = h('input', { type: 'search', placeholder: '搜尋動作名稱', autocomplete: 'off', lang: 'zh-TW' });
  let cat: Exercise['category'] | null = null;
  const listEl = h('div', { className: 'card' });
  const catChips = h('div', { className: 'chips' });
  const draw = (): void => {
    const q = search.value.trim();
    const shown = list.filter((x) => (cat === null || x.category === cat) && (q === '' || x.name.includes(q)));
    listEl.replaceChildren(...(shown.length ? shown.map(row) : [h('p', { className: 'muted' }, '沒有符合的動作。')]));
    catChips.replaceChildren(...([null, 'manual', 'exercise', 'functional', 'education'] as (Exercise['category'] | null)[]).map((k) => {
      const b = h('button', { type: 'button', className: `chip${cat === k ? ' on' : ''}` }, k ? CAT[k] : `全部(${list.length})`);
      b.addEventListener('click', () => { cat = k; draw(); });
      return b;
    }));
  };
  search.addEventListener('input', draw);
  draw();

  // 新增自訂動作
  const nName = h('input', { placeholder: '例:彈力帶髖外展', lang: 'zh-TW' });
  const nCat = h('select', null, (['exercise', 'functional', 'manual', 'education'] as Exercise['category'][]).map((k) => h('option', { value: k }, CAT[k])));
  const nSets = h('input', { type: 'text', inputMode: 'numeric', placeholder: '組數' });
  const nReps = h('input', { type: 'text', inputMode: 'numeric', placeholder: '次數' });
  const nDur = h('input', { placeholder: '時間(選填,例:5 分鐘)', lang: 'zh-TW' });
  const nMsg = h('div');
  const num = (v: string): number | null => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : null);
  const addCard = h('details', { className: 'card' },
    h('summary', null, '＋ 新增自訂動作'),
    h('label', { className: 'f' }, '名稱'), nName,
    h('label', { className: 'f' }, '類別'), nCat,
    h('label', { className: 'f' }, '預設劑量(選填)'),
    h('div', { className: 'grid3' }, nSets, nReps, nDur),
    nMsg,
    h('p', null, h('button', { className: 'primary', onclick: () => {
      nMsg.replaceChildren();
      void ctx.svc.createExercise({ name: nName.value, category: nCat.value as Exercise['category'], sets: num(nSets.value), reps: num(nReps.value), duration: nDur.value })
        .then(() => { void ctx.doSync(); return ctx.render(); })
        .catch((e: unknown) => nMsg.replaceChildren(ctx.errorBox(ctx.describeError(e))));
    } }, '加入動作庫')),
  );

  ctx.layout('動作庫', [
    h('div', { className: 'row' }, h('div', { className: 'grow' }, search), h('a', { className: 'btn', href: '#/phrases' }, 'SOAP 常用句')),
    catChips,
    addCard,
    h('p', { className: 'muted' }, '可為動作貼上示範影片網址(例如 YouTube 不公開連結),推送居家運動時會一併附上。'),
    msg,
    listEl,
    resCard,
  ]);
  await ctx.refreshStatus();
}
