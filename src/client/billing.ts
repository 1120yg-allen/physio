// 自費收據、個案同意紀錄、營運統計畫面(規格外新增,使用者同意)。
// 收據只限自費軌(C3);畫面含個資,不寫 log。統計只做計數與加總,不做臨床判讀。
import type { Consent, ConsentKind, ConsentMethod, Encounter, Patient, PayMethod, Receipt, ReceiptKind } from '../shared/schema';
import { payrollSummary } from '../shared/payroll';
import { recentMonths, stampTaxFor } from '../shared/stats';
import { todayTaipei } from '../shared/time';
import { DomainError } from '../shared/validate';
import { h } from './dom';
import type { ViewCtx } from './schedule';

const KIND_LABEL: Record<ReceiptKind, string> = { receipt: '收據', invoice: '發票登記' };
const METHOD_LABEL: Record<PayMethod, string> = { cash: '現金', transfer: '轉帳', other: '其他' };
export const CONSENT_LABEL: Record<ConsentKind, string> = {
  privacy: '個資蒐集與使用告知',
  line: 'LINE 通知',
  gcal: 'Google 行事曆(完整資訊)',
  photo: '拍照/錄影',
  other: '其他',
};
const CONSENT_METHOD: Record<ConsentMethod, string> = { paper: '紙本簽名', verbal: '口頭同意', line: 'LINE 回覆', other: '其他' };

const money = (n: number): string => `${n.toLocaleString('zh-TW')} 元`;

// ───────────── 收據抬頭(存在這台裝置) ─────────────

export interface Issuer { name: string; address: string; phone: string; therapist: string; license: string; tax_id: string }
const ISSUER_KEY = 'physio.receiptIssuer';
const EMPTY_ISSUER: Issuer = { name: '', address: '', phone: '', therapist: '', license: '', tax_id: '' };

export function getIssuer(): Issuer {
  try {
    return { ...EMPTY_ISSUER, ...(JSON.parse(localStorage.getItem(ISSUER_KEY) ?? '{}') as Partial<Issuer>) };
  } catch {
    return EMPTY_ISSUER;
  }
}
function setIssuer(v: Issuer): void {
  try {
    localStorage.setItem(ISSUER_KEY, JSON.stringify(v));
  } catch {
    /* 無法寫入時略過 */
  }
}

function issuerEditor(onSaved: () => void): HTMLElement {
  const cur = getIssuer();
  const fields: [keyof Issuer, string][] = [['name', '單位/治療所名稱'], ['address', '地址'], ['phone', '電話'], ['therapist', '物理治療師'], ['license', '證書字號'], ['tax_id', '統一編號(選填)']];
  const inputs = new Map(fields.map(([k]) => [k, h('input', { value: cur[k], lang: 'zh-TW' })]));
  return h('details', { className: 'card no-print' },
    h('summary', null, cur.name ? `收據抬頭:${cur.name}(點此修改)` : '收據抬頭尚未設定(點此設定)'),
    h('p', { className: 'muted' }, '印在每張收據上方。存在這台裝置的瀏覽器,換裝置需重新設定。'),
    ...fields.map(([k, label]) => h('div', null, h('label', { className: 'f' }, label), inputs.get(k) as HTMLInputElement)),
    h('p', null, h('button', { className: 'primary', onclick: () => {
      const v = { ...EMPTY_ISSUER };
      for (const [k] of fields) v[k] = (inputs.get(k) as HTMLInputElement).value.trim();
      setIssuer(v);
      onSaved();
    } }, '儲存抬頭')),
  );
}

// ───────────── 個案頁:收費紀錄、同意紀錄 ─────────────

export async function patientReceiptCard(ctx: ViewCtx, p: Patient): Promise<HTMLElement> {
  const list = await ctx.svc.listReceipts(p.id);
  return h('div', { className: 'card list' },
    h('div', { className: 'row' },
      h('h2', { className: 'grow' }, `自費收費(${list.length})`),
      p.archived_at ? null : h('a', { className: 'btn', href: `#/receipt/new/${p.id}` }, '＋ 開收據')),
    list.length === 0 ? h('p', { className: 'muted' }, '尚無收費紀錄。只限自費服務,長照由特約單位核銷。') : null,
    list.map((r) => h('a', { className: 'item', href: `#/receipt/${r.id}` },
      h('span', { className: 'name' }, `${r.issued_on} ${money(r.amount)}`),
      h('span', { className: 'badge' }, `${KIND_LABEL[r.kind]} ${r.number}`),
      r.status === 'voided' ? h('span', { className: 'badge draft' }, '已作廢') : null)),
  );
}

export async function consentCard(ctx: ViewCtx, p: Patient): Promise<HTMLElement> {
  const list = await ctx.svc.listConsents(p.id);
  const msg = h('div');
  const valid = (k: ConsentKind): Consent | undefined => list.find((c) => c.kind === k && c.revoked_on === null);

  const kind = h('select', null, (Object.keys(CONSENT_LABEL) as ConsentKind[]).map((k) => h('option', { value: k }, CONSENT_LABEL[k])));
  const signer = h('input', { value: p.name, placeholder: '同意人姓名', lang: 'zh-TW' });
  const rel = h('input', { value: '本人', placeholder: '關係(本人/子女/配偶…)', lang: 'zh-TW' });
  const date = h('input', { type: 'date', value: todayTaipei() });
  const method = h('select', null, (Object.keys(CONSENT_METHOD) as ConsentMethod[]).map((k) => h('option', { value: k }, CONSENT_METHOD[k])));
  const note = h('input', { placeholder: '備註(選填,例:紙本存放於個案資料夾)', lang: 'zh-TW' });

  const guard = async (fn: () => Promise<unknown>): Promise<void> => {
    msg.replaceChildren();
    try {
      await fn();
      void ctx.doSync();
      await ctx.render();
    } catch (e) {
      msg.replaceChildren(ctx.errorBox(ctx.describeError(e)));
    }
  };

  return h('div', { className: 'card' },
    h('h2', null, '同意紀錄'),
    h('div', { className: 'chips' }, (['privacy', 'line', 'gcal'] as ConsentKind[]).map((k) =>
      h('span', { className: `badge ${valid(k) ? 'signed' : 'draft'}` }, `${CONSENT_LABEL[k]}:${valid(k) ? '已同意' : '未記錄'}`))),
    list.map((c) => h('div', { className: 'version' },
      h('strong', null, CONSENT_LABEL[c.kind]), c.revoked_on ? h('span', { className: 'badge draft' }, `已於 ${c.revoked_on} 撤回`) : null,
      h('div', { className: 'muted' }, `${c.signer_name}(${c.signer_relation})・${c.signed_on}・${CONSENT_METHOD[c.method]}${c.note ? `・${c.note}` : ''}`),
      c.revoked_on ? null : h('button', { className: 'chip', onclick: () => {
        const d = prompt('撤回日期(YYYY-MM-DD)', todayTaipei());
        if (d) void guard(() => ctx.svc.revokeConsent(c.id, d.trim()));
      } }, '記錄撤回'))),
    msg,
    p.archived_at ? null : h('details', null,
      h('summary', null, '＋ 新增同意紀錄'),
      h('p', { className: 'muted' }, '只記錄誰、何時、以什麼方式同意;紙本同意書請自行保存。'),
      h('label', { className: 'f' }, '同意項目'), kind,
      h('div', { className: 'grid2' }, h('div', null, h('label', { className: 'f' }, '同意人'), signer), h('div', null, h('label', { className: 'f' }, '關係'), rel)),
      h('div', { className: 'grid2' }, h('div', null, h('label', { className: 'f' }, '日期'), date), h('div', null, h('label', { className: 'f' }, '方式'), method)),
      h('label', { className: 'f' }, '備註'), note,
      h('p', null, h('button', { className: 'primary', onclick: () => void guard(() => ctx.svc.createConsent({
        patient_id: p.id, kind: kind.value as ConsentKind, signer_name: signer.value, signer_relation: rel.value, signed_on: date.value, method: method.value as ConsentMethod, note: note.value,
      })) }, '儲存'))),
  );
}

// ───────────── 開收據 ─────────────

export async function viewReceiptForm(ctx: ViewCtx, patientId: string, encounterId: string | null): Promise<void> {
  ctx.setEditing(true);
  const p = await ctx.svc.getPatient(patientId);
  if (!p) throw new DomainError('not_found', '找不到個案');
  // 可連結的服務:只列自費、未被取代的紀錄
  const encs = (await ctx.svc.listEncounters(p.id)).filter((e) => e.track === 'self_pay');
  const linked = new Set((await ctx.svc.listReceipts(p.id)).filter((r) => r.status === 'issued').map((r) => r.encounter_id));
  const msg = h('div');

  const kind = h('select', null, h('option', { value: 'receipt' }, '收據(本系統編號,可列印)'), h('option', { value: 'invoice' }, '發票登記(已用發票系統開立,只記號碼)'));
  const invNo = h('input', { placeholder: '發票號碼,例:AB12345678', autocomplete: 'off' });
  const invWrap = h('div', { hidden: true }, h('label', { className: 'f' }, '發票號碼'), invNo);
  const date = h('input', { type: 'date', value: todayTaipei() });
  const encSel = h('select', null, h('option', { value: '' }, '不連結(例如預收課程費)'),
    encs.map((e: Encounter) => h('option', { value: e.id }, `${e.service_date} ${e.start_time}${e.version > 1 ? ` v${e.version}` : ''}${linked.has(e.id) ? '(已開過)' : ''}`)));
  encSel.value = encounterId ?? '';
  const method = h('select', null, (Object.keys(METHOD_LABEL) as PayMethod[]).map((k) => h('option', { value: k }, METHOD_LABEL[k])));
  const payer = h('input', { value: p.name, placeholder: '繳款人', lang: 'zh-TW' });
  const note = h('input', { placeholder: '備註(選填)', lang: 'zh-TW' });
  const total = h('strong');
  const tax = h('input', { type: 'text', inputMode: 'numeric' });
  let taxTouched = false;
  tax.addEventListener('input', () => (taxTouched = true));

  const lineRows: { desc: HTMLInputElement; amount: HTMLInputElement }[] = [];
  const linesEl = h('div');
  const sum = (): number => lineRows.reduce((a, l) => a + (Number(l.amount.value) || 0), 0);
  const refresh = (): void => {
    total.textContent = money(sum());
    if (!taxTouched) tax.value = String(stampTaxFor(kind.value as ReceiptKind, sum()));
  };
  const addLine = (desc = '', amount = ''): void => {
    const d = h('input', { value: desc, placeholder: '項目,例:居家物理治療', lang: 'zh-TW' });
    const a = h('input', { value: amount, type: 'text', inputMode: 'numeric', placeholder: '金額' });
    a.addEventListener('input', refresh);
    lineRows.push({ desc: d, amount: a });
    linesEl.append(h('div', { className: 'grid2 recline' }, d, a));
  };
  addLine('居家物理治療');
  kind.addEventListener('change', () => { invWrap.hidden = kind.value !== 'invoice'; taxTouched = false; refresh(); });
  refresh();

  const save = async (): Promise<void> => {
    msg.replaceChildren();
    try {
      const lines = lineRows.map((l) => {
        const v = l.amount.value.trim();
        if (v !== '' && !/^\d+$/.test(v)) throw new DomainError('invalid', '金額請填整數(新台幣元)');
        return { desc: l.desc.value, amount: Number(v || 0) };
      });
      if (!/^\d+$/.test(tax.value.trim())) throw new DomainError('invalid', '印花稅請填整數');
      const r = await ctx.svc.createReceipt({
        patient_id: p.id, encounter_id: encSel.value || null, kind: kind.value as ReceiptKind, issued_on: date.value,
        lines, method: method.value as PayMethod, payer_name: payer.value, note: note.value,
        stamp_tax: Number(tax.value.trim()), ...(kind.value === 'invoice' ? { number: invNo.value } : {}),
      });
      void ctx.doSync();
      location.hash = `#/receipt/${r.id}`;
    } catch (e) {
      msg.replaceChildren(ctx.errorBox(ctx.describeError(e)));
    }
  };

  ctx.layout(`開收據:${p.name}`, [
    h('div', { className: 'card' },
      h('label', { className: 'f' }, '類型'), kind, invWrap,
      h('div', { className: 'grid2' }, h('div', null, h('label', { className: 'f' }, '開立日期'), date), h('div', null, h('label', { className: 'f' }, '付款方式'), method)),
      h('label', { className: 'f' }, '對應的自費服務'), encSel,
      h('label', { className: 'f' }, '收費明細'), linesEl,
      h('p', null, h('button', { type: 'button', onclick: () => addLine() }, '＋ 加一項')),
      h('p', null, '合計:', total),
      h('div', { className: 'grid2' }, h('div', null, h('label', { className: 'f' }, '繳款人'), payer), h('div', null, h('label', { className: 'f' }, '印花稅(元)'), tax)),
      h('p', { className: 'muted' }, '印花稅依收據金額千分之四試算(未滿 1 元不計),發票為 0。是否適用請向記帳士確認,可直接修改。'),
      h('label', { className: 'f' }, '備註'), note,
      msg,
      h('p', { className: 'muted' }, '開立後內容不可修改;開錯請作廢後重開(作廢的收據會保留)。'),
      h('div', { className: 'row' }, h('button', { className: 'primary grow', onclick: () => void save() }, '開立'), h('a', { className: 'btn', href: `#/patient/${p.id}` }, '取消'))),
  ], `#/patient/${p.id}`);
  await ctx.refreshStatus();
}

// ───────────── 收據檢視/列印/作廢 ─────────────

export async function viewReceipt(ctx: ViewCtx, id: string): Promise<void> {
  const r = await ctx.svc.getReceipt(id);
  if (!r) throw new DomainError('not_found', '找不到收據');
  const p = await ctx.svc.getPatient(r.patient_id);
  const enc = r.encounter_id ? await ctx.svc.getEncounter(r.encounter_id) : null;
  const issuer = getIssuer();
  const msg = h('div');

  const paper = h('div', { className: `card receipt${r.status === 'voided' ? ' voided' : ''}` },
    h('div', { className: 'rc-head' },
      h('h2', null, issuer.name || '(收據抬頭未設定)'),
      h('div', { className: 'muted' }, [issuer.address, issuer.phone, issuer.tax_id ? `統一編號 ${issuer.tax_id}` : ''].filter(Boolean).join('・'))),
    h('h2', { className: 'rc-title' }, r.kind === 'receipt' ? '收 據' : '發票登記'),
    r.status === 'voided' ? h('div', { className: 'issue error' }, `已作廢(${r.voided_at?.slice(0, 10) ?? ''}):${r.void_reason ?? ''}`) : null,
    h('table', { className: 'tbl' },
      h('tr', null, h('th', null, r.kind === 'receipt' ? '收據編號' : '發票號碼'), h('td', null, r.number)),
      h('tr', null, h('th', null, '開立日期'), h('td', null, r.issued_on)),
      h('tr', null, h('th', null, '繳款人'), h('td', null, r.payer_name ?? p?.name ?? '')),
      enc ? h('tr', null, h('th', null, '服務日期'), h('td', null, `${enc.service_date} ${enc.start_time}–${enc.end_time}`)) : null,
      h('tr', null, h('th', null, '付款方式'), h('td', null, METHOD_LABEL[r.method]))),
    h('table', { className: 'tbl' },
      h('tr', null, h('th', null, '項目'), h('th', null, '金額')),
      r.items.lines.map((l) => h('tr', null, h('td', null, l.desc), h('td', null, money(l.amount)))),
      h('tr', null, h('th', null, '合計'), h('th', null, money(r.amount)))),
    r.note ? h('p', null, `備註:${r.note}`) : null,
    r.kind === 'receipt' && r.stamp_tax > 0 ? h('p', { className: 'muted' }, `印花稅 ${money(r.stamp_tax)}`) : null,
    h('p', { className: 'rc-sign' }, `物理治療師:${issuer.therapist || '＿＿＿＿＿＿'}${issuer.license ? `(證書字號 ${issuer.license})` : ''}　　簽章:＿＿＿＿＿＿`),
  );

  const voidIt = async (): Promise<void> => {
    const reason = prompt('作廢原因(例:金額開錯、重複開立)');
    if (reason === null) return;
    msg.replaceChildren();
    try {
      await ctx.svc.voidReceipt(r.id, reason);
      void ctx.doSync();
      await ctx.render();
    } catch (e) {
      msg.replaceChildren(ctx.errorBox(ctx.describeError(e)));
    }
  };

  ctx.layout(`${KIND_LABEL[r.kind]} ${r.number}`, [
    paper,
    msg,
    h('div', { className: 'row no-print' },
      r.kind === 'receipt' ? h('button', { className: 'primary', onclick: () => window.print() }, '🖨 列印 / 存成 PDF') : null,
      r.status === 'issued' ? h('button', { className: 'danger', onclick: () => void voidIt() }, '作廢') : null,
      p ? h('a', { className: 'btn', href: `#/patient/${p.id}` }, '回個案') : null),
    issuerEditor(() => void ctx.render()),
  ], p ? `#/patient/${p.id}` : '#/stats');
  await ctx.refreshStatus();
}

// ───────────── 統計 ─────────────

export function downloadCsv(name: string, rows: (string | number)[][]): void {
  const esc = (v: string | number): string => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const blob = new Blob(['﻿', rows.map((r) => r.map(esc).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
}

/** 統計頁:匯出某月資料給「薪資計算本」(下載檔案或複製文字,不經雲端) */
async function payrollCard(ctx: ViewCtx, month: string): Promise<HTMLElement> {
  const data = await ctx.svc.payrollExport(month);
  const sum = payrollSummary(data);
  const text = JSON.stringify(data);
  const msg = h('div', { className: 'muted' });
  const download = (): void => {
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `薪資匯出-${month}.json` });
    document.body.append(a);
    a.click();
    a.remove();
  };
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      msg.textContent = '已複製。到薪資計算本按「匯入居家紀錄」,貼上後按「讀取」。';
    } catch {
      msg.textContent = '無法自動複製,請改用「下載檔案」。';
    }
  };
  const empty = data.items.length === 0;
  return h('div', { className: 'card' },
    h('h2', null, '匯出給薪資計算本'),
    h('p', null, empty ? '本月沒有訪視、收據或里程紀錄。'
      : `長照 ${sum.ltc} 次・自費 ${sum.selfPay} 次${sum.drafts ? `(其中 ${sum.drafts} 筆未簽章)` : ''}・未連到訪視的收據 ${sum.receipts} 張・里程 ${sum.trips} 筆`),
    h('p', { className: 'muted' }, '只帶日期、起訖時間、長照或自費、服務代碼、簽章狀態、收據金額與里程;個案只帶簡稱(例:王○明),不帶病歷內容、地址與電話。是否計入薪資由你在薪資計算本逐筆決定。'),
    empty ? null : h('div', { className: 'row' },
      h('button', { className: 'primary', onclick: download }, '下載檔案'),
      h('button', { onclick: () => void copy() }, '複製文字')),
    msg);
}

export async function viewStats(ctx: ViewCtx, monthArg: string | null): Promise<void> {
  const thisMonth = todayTaipei().slice(0, 7);
  const month = monthArg ?? thisMonth;
  const months = recentMonths(thisMonth, 12);
  const stats = await ctx.svc.statistics(months);
  const cur = (await ctx.svc.statistics([month]))[0];
  const patients = new Map((await ctx.svc.searchPatients('', true)).map((p) => [p.id, p]));
  const receipts = (await ctx.svc.listReceipts()).filter((r) => r.issued_on.startsWith(month));
  const tripRows = (await ctx.svc.listTrips(`${month}-01`, `${month}-31`));
  const trip = { km: Math.round(tripRows.reduce((a, t) => a + t.km, 0) * 10) / 10, cost: tripRows.reduce((a, t) => a + t.cost, 0) };

  const exportCsv = (): void => downloadCsv(`收費明細-${month}.csv`, [
    ['開立日期', '類型', '編號', '個案', '繳款人', '金額', '印花稅', '付款方式', '狀態', '作廢原因'],
    ...receipts.slice().reverse().map((r) => [r.issued_on, KIND_LABEL[r.kind], r.number, patients.get(r.patient_id)?.name ?? '', r.payer_name ?? '', r.amount, r.stamp_tax, METHOD_LABEL[r.method], r.status === 'voided' ? '已作廢' : '有效', r.void_reason ?? '']),
  ]);

  const tile = (label: string, value: string, sub?: string): HTMLElement =>
    h('div', { className: 'tile' }, h('div', { className: 'muted' }, label), h('div', { className: 'tile-v' }, value), sub ? h('div', { className: 'muted' }, sub) : null);

  ctx.layout('統計', [
    h('div', { className: 'card' },
      h('div', { className: 'row' },
        h('strong', { className: 'grow' }, `${month.replace('-', ' 年 ')} 月`),
        h('select', { onchange: (e: Event) => { location.hash = `#/stats/${(e.target as HTMLSelectElement).value}`; } },
          months.map((m) => h('option', { value: m, selected: m === month }, m)))),
      cur ? h('div', { className: 'tiles' },
        tile('服務人次', String(cur.visits), `自費 ${cur.visitsSelfPay}・長照 ${cur.visitsLtc}`),
        tile('服務個案', String(cur.patients), `新建檔 ${cur.newPatients}`),
        tile('自費收入', money(cur.income), `${cur.receipts} 張${cur.voided ? `・作廢 ${cur.voided}` : ''}`),
        tile('印花稅', money(cur.stampTax)),
        trip ? h('a', { className: 'tile', href: `#/trips/${month}` }, h('div', { className: 'muted' }, '交通里程'), h('div', { className: 'tile-v' }, `${trip.km} 公里`), h('div', { className: 'muted' }, `費用 ${money(trip.cost)}`)) : null,
      ) : null,
      cur && cur.drafts > 0 ? h('p', { className: 'warn-text' }, `本月還有 ${cur.drafts} 筆紀錄未簽章,未簽章的不算入人次。`) : null,
      h('p', { className: 'muted' }, '人次只算已簽章的紀錄;更正版本只算一次。收入只算本系統登記的自費收據/發票,不含長照給付。')),
    h('div', { className: 'card' },
      h('h2', null, '近 12 個月'),
      h('table', { className: 'tbl' },
        h('tr', null, h('th', null, '月份'), h('th', null, '人次'), h('th', null, '自費/長照'), h('th', null, '個案'), h('th', null, '自費收入')),
        stats.map((s) => h('tr', null,
          h('td', null, h('a', { href: `#/stats/${s.month}` }, s.month)), h('td', null, String(s.visits)),
          h('td', null, `${s.visitsSelfPay}/${s.visitsLtc}`), h('td', null, String(s.patients)), h('td', null, s.income.toLocaleString('zh-TW')))))),
    h('div', { className: 'card list' },
      h('div', { className: 'row' }, h('h2', { className: 'grow' }, `${month} 收費明細(${receipts.length})`), receipts.length ? h('button', { onclick: exportCsv }, '匯出 CSV') : null),
      receipts.length === 0 ? h('p', { className: 'muted' }, '本月沒有收費紀錄。') : null,
      receipts.map((r) => h('a', { className: 'item', href: `#/receipt/${r.id}` },
        h('span', { className: 'name' }, `${r.issued_on} ${patients.get(r.patient_id)?.name ?? ''} ${money(r.amount)}`),
        h('span', { className: 'badge' }, `${KIND_LABEL[r.kind]} ${r.number}`),
        r.status === 'voided' ? h('span', { className: 'badge draft' }, '已作廢') : null))),
    await payrollCard(ctx, month),
  ], '#/');
  await ctx.refreshStatus();
}
