// Google Chat 溝通:個案頁管理聯絡窗口;已簽章的服務紀錄可產生回報文字,複製後開啟 Google Chat 貼上。
// 系統不連 Google、不自動傳送,也不讀取任何 Google 資料。畫面含個案資料,不寫 log。
import { ageOn, CHAT_HOME, CHAT_ROLES, defaultTemplate, isChatUrl, renderTemplate, TEMPLATE_LABEL, type ChatContact, type ChatRole, type ChatTemplate, type ChatVisit } from '../shared/chatmsg';
import { ASSIST_LEVELS, goalIdsOf, visitNumber } from '../shared/ltc';
import type { Encounter, Patient } from '../shared/schema';
import { addDays, dateOf, timeOf } from '../shared/schedule';
import { h } from './dom';
import type { ViewCtx } from './schedule';

const SUP_KEY = 'physio.gchat.supervisor';
const SIGN_KEY = 'physio.gchat.signature';
const NOTICE = 'Google Chat 是 Google 的服務,貼上的內容會經過 Google 的伺服器。傳給家屬前請確認對方同意以此方式聯絡;傳給督導請用去識別的範本。';

function readJson<T>(k: string, d: T): T {
  try {
    const raw = localStorage.getItem(k);
    return raw ? (JSON.parse(raw) as T) : d;
  } catch {
    return d;
  }
}
function writeStr(k: string, v: string | null): void {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* 無法儲存就只在這次有效 */
  }
}

/** 這台裝置設定的督導(所有個案共用) */
export function getSupervisor(): ChatContact | null {
  const s = readJson<ChatContact | null>(SUP_KEY, null);
  return s && s.name ? { role: 'supervisor', name: s.name, url: s.url && isChatUrl(s.url) ? s.url : null } : null;
}
const getSignature = (): string => readJson<string>(SIGN_KEY, '');

export function contactsOf(p: Patient): ChatContact[] {
  return (p.chat_contacts?.list ?? []).filter((c) => c && c.name).map((c) => ({ role: (c.role in CHAT_ROLES ? c.role : 'other') as ChatRole, name: c.name, url: c.url && isChatUrl(c.url) ? c.url : null }));
}

/** 個案頁:Google Chat 聯絡窗口 */
export function patientChatCard(ctx: ViewCtx, p: Patient): HTMLElement {
  const msg = h('div');
  let list = contactsOf(p);
  const listEl = h('ul', { className: 'reslist' });
  const save = async (next: ChatContact[], note: string): Promise<void> => {
    msg.replaceChildren();
    try {
      await ctx.svc.updatePatient(p.id, { chat_contacts: { list: next } });
      list = next;
      void ctx.doSync();
      draw();
      msg.replaceChildren(h('div', { className: 'ok' }, note));
    } catch (e) {
      msg.replaceChildren(ctx.errorBox(ctx.describeError(e)));
    }
  };
  const draw = (): void => {
    listEl.replaceChildren(...(list.length
      ? list.map((c, i) => h('li', null,
          h('div', { className: 'resname' },
            c.url ? h('a', { href: c.url, target: '_blank', rel: 'noopener noreferrer' }, `${CHAT_ROLES[c.role]}:${c.name}`) : h('strong', null, `${CHAT_ROLES[c.role]}:${c.name}`),
            h('div', { className: 'muted resurl' }, c.url ?? '沒有對話連結(會開啟 Google Chat 首頁)')),
          h('button', { type: 'button', onclick: () => void save(list.filter((_, j) => j !== i), `已移除「${c.name}」`) }, '刪除')))
      : [h('li', { className: 'muted' }, '尚未設定。可加入家屬、個管(A 單位)等。')]));
  };
  draw();
  const role = h('select', null, (Object.keys(CHAT_ROLES) as ChatRole[]).filter((r) => r !== 'supervisor').map((r) => h('option', { value: r }, CHAT_ROLES[r])));
  const name = h('input', { placeholder: '稱呼(例:女兒 王小美、林個管)', lang: 'zh-TW' });
  const url = h('input', { type: 'url', inputMode: 'url', placeholder: 'Google Chat 對話連結(選填,https://chat.google.com/…)', autocomplete: 'off' });
  const add = (): void => {
    const u = url.value.trim();
    if (!name.value.trim()) { msg.replaceChildren(ctx.errorBox('請填稱呼')); return; }
    if (u && !isChatUrl(u)) { msg.replaceChildren(ctx.errorBox('連結需是 Google Chat 的網址(chat.google.com 或 mail.google.com/chat)')); return; }
    const c: ChatContact = { role: role.value as ChatRole, name: name.value.trim(), url: u || null };
    name.value = ''; url.value = '';
    void save([...list, c], `已新增「${c.name}」`);
  };
  return h('details', { className: 'card' },
    h('summary', null, `Google Chat 聯絡窗口(${list.length})`),
    h('p', { className: 'muted' }, '設定後,在已簽章的服務紀錄可一鍵產生回報文字並開啟 Google Chat。對話連結:在 Google Chat 打開與對方的對話,複製網址列貼上。'),
    listEl,
    h('div', { className: 'resadd' }, h('div', { className: 'grid2' }, role, name), url, h('div', { className: 'row' }, h('button', { type: 'button', className: 'primary', onclick: add }, '新增'))),
    msg);
}

/** 由服務紀錄整理出訊息需要的內容 */
async function visitFor(ctx: ViewCtx, p: Patient, e: Encounter): Promise<ChatVisit> {
  const { svc } = ctx;
  const goals = await svc.listGoals(p.id);
  const all = await svc.listEncounters(p.id);
  const appts = (await svc.listAppointments(addDays(e.service_date, 1), addDays(e.service_date, 90)))
    .filter((a) => a.patient_id === p.id && a.status !== 'cancelled').sort((a, b) => a.start_at.localeCompare(b.start_at));
  const next = appts[0] ? `${dateOf(appts[0].start_at)} ${timeOf(appts[0].start_at)}` : null;
  const base: ChatVisit = {
    patientName: p.name, age: ageOn(p.birth_date, e.service_date), gender: p.gender === 'male' ? '男' : p.gender === 'female' ? '女' : null,
    serviceDate: e.service_date, startTime: e.start_time, endTime: e.end_time, track: e.track, serviceCode: e.service_code, visitNo: null,
    goals: [], content: '', guidance: '', assist: '', caution: '', completion: '', feedback: '', complaint: '', nextAppointment: next, therapistName: getSignature(),
  };
  if (e.track === 'ltc') {
    const r = await svc.getLtcRecord(e.id);
    const staff = r?.staff_id ? (await svc.listLtc('ltc_staff')).find((s) => s.id === r.staff_id) : undefined;
    const plan = (await svc.listLtc('ltc_plans')).find((x) => x.patient_id === p.id && x.start_date <= e.service_date && x.end_date >= e.service_date);
    return {
      ...base, visitNo: e.service_code ? visitNumber(all, e, plan?.start_date ?? null) : null,
      goals: goalIdsOf(r).map((id) => goals.find((g) => g.id === id)?.description ?? '').filter(Boolean),
      content: r?.executed_content ?? '', guidance: r?.guidance_summary ?? '', assist: r?.assist_level ? (ASSIST_LEVELS[r.assist_level] ?? '') : '',
      caution: r?.caution ?? '', completion: r?.completion ?? '', feedback: r?.feedback ?? '', therapistName: getSignature() || staff?.name || '',
    };
  }
  const c = await svc.getSoapContent(e.id);
  const ex = new Map((await svc.listExercises()).map((x) => [x.id, x.name]));
  const dose = (d: { sets: number | null; reps: number | null; duration: string | null }): string => [d.sets && d.reps ? `${d.sets} 組×${d.reps} 下` : '', d.duration ?? ''].filter(Boolean).join(' ');
  const hep = c.plan.hep.map((x) => `${ex.get(x.item_id) ?? '運動'}${dose(x.dose) ? ` ${dose(x.dose)}` : ''}`);
  return {
    ...base,
    goals: goals.map((g) => g.description),
    complaint: c.subjective.chief_complaint,
    content: c.objective.interventions.map((x) => ex.get(x.item_id) ?? '').filter(Boolean).join('、'),
    guidance: [hep.length ? `居家運動:${hep.join('、')}` : '', c.plan.next_focus ? `下次重點:${c.plan.next_focus}` : ''].filter(Boolean).join('\n'),
  };
}

/** 已簽章的服務紀錄:產生文字 → 複製 → 開啟 Google Chat */
export async function encounterChatCard(ctx: ViewCtx, p: Patient, e: Encounter): Promise<HTMLElement | null> {
  if (e.signed_at === null) return null;
  const visit = await visitFor(ctx, p, e);
  const sup = getSupervisor();
  const people: ChatContact[] = [...contactsOf(p), ...(sup ? [sup] : []), { role: 'other', name: '其他(只開啟 Google Chat)', url: null }];
  const who = h('select', null, people.map((c, i) => h('option', { value: String(i) }, c.role === 'other' && !c.url ? c.name : `${CHAT_ROLES[c.role]}:${c.name}`)));
  const tplSel = h('select', null, (Object.keys(TEMPLATE_LABEL) as ChatTemplate[]).map((t) => h('option', { value: t }, TEMPLATE_LABEL[t])));
  const text = h('textarea', { rows: 9, lang: 'zh-TW' });
  const msg = h('div');
  const fill = (): void => { text.value = renderTemplate(tplSel.value as ChatTemplate, visit, getSignature()); };
  const pickDefault = (): void => { const c = people[Number(who.value)]; if (c) tplSel.value = defaultTemplate(c.role); fill(); };
  who.addEventListener('change', pickDefault);
  tplSel.addEventListener('change', fill);
  pickDefault();

  const copy = async (): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text.value);
      return true;
    } catch {
      text.focus();
      text.select();
      return false;
    }
  };
  const open = async (): Promise<void> => {
    const ok = await copy();
    const c = people[Number(who.value)];
    window.open(c?.url ?? CHAT_HOME, '_blank', 'noopener');
    msg.replaceChildren(h('div', { className: ok ? 'ok' : 'precautions' }, ok ? '已複製,在 Google Chat 的輸入框貼上(長按 → 貼上,或 Ctrl/⌘+V)即可。' : '瀏覽器不允許自動複製,文字已全選,請手動複製後到 Google Chat 貼上。'));
  };

  // 這台裝置的共用設定:督導、署名
  const supName = h('input', { value: sup?.name ?? '', placeholder: '督導稱呼', lang: 'zh-TW' });
  const supUrl = h('input', { type: 'url', value: sup?.url ?? '', placeholder: '督導的 Google Chat 對話連結(選填)', autocomplete: 'off' });
  const sign = h('input', { value: getSignature(), placeholder: '署名(例:王小明 物理治療師)', lang: 'zh-TW' });
  const saveSettings = (): void => {
    const u = supUrl.value.trim();
    if (u && !isChatUrl(u)) { msg.replaceChildren(ctx.errorBox('督導連結需是 Google Chat 的網址')); return; }
    writeStr(SUP_KEY, supName.value.trim() ? JSON.stringify({ role: 'supervisor', name: supName.value.trim(), url: u || null }) : null);
    writeStr(SIGN_KEY, sign.value.trim() ? JSON.stringify(sign.value.trim()) : null);
    void ctx.render();
  };

  return h('div', { className: 'card' },
    h('h2', null, 'Google Chat 溝通'),
    h('div', { className: 'grid2' }, h('div', null, h('label', { className: 'f' }, '傳給'), who), h('div', null, h('label', { className: 'f' }, '範本'), tplSel)),
    h('label', { className: 'f' }, '內容(可直接修改)'), text,
    h('div', { className: 'row' },
      h('button', { type: 'button', className: 'primary', onclick: () => void open() }, '複製並開啟 Google Chat'),
      h('button', { type: 'button', onclick: () => void copy().then((ok) => msg.replaceChildren(h('div', { className: ok ? 'ok' : 'precautions' }, ok ? '已複製' : '請手動複製(文字已全選)'))) }, '只複製'),
      h('button', { type: 'button', onclick: fill }, '重新產生')),
    msg,
    h('p', { className: 'muted' }, NOTICE),
    contactsOf(p).length === 0 ? h('p', { className: 'muted' }, h('a', { href: `#/patient/${p.id}` }, '到個案頁設定家屬、個管的 Google Chat 聯絡窗口 →')) : null,
    h('details', null, h('summary', null, '督導與署名(這台裝置)'), supName, supUrl, sign, h('p', null, h('button', { type: 'button', onclick: saveSettings }, '儲存設定'))));
}
