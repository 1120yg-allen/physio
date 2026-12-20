// SOAP 常用句(規格外新增,使用者同意):欄位下方一排可點的片語,點一下就帶入。
// 片語是治療師自己的用語庫,不含個案資料。
import type { Phrase } from '../shared/schema';
import { PHRASE_FIELDS } from '../shared/seed';
import type { DataService } from '../shared/service';
import { h } from './dom';
import type { ViewCtx } from './schedule';

/** 把片語加進輸入框:空白就直接填入,已有內容就用「,」接在後面 */
export function appendPhrase(current: string, phrase: string): string {
  const cur = current.trimEnd();
  if (!cur) return phrase;
  if (cur.includes(phrase)) return cur;
  return /[,,;;。、]$/.test(cur) ? `${cur}${phrase}` : `${cur},${phrase}`;
}

/**
 * 在輸入框下方加一排常用句。點片語會觸發 input 事件(沿用原本的自動儲存);
 * 「＋存成常用句」把目前輸入框的內容存進片語庫。
 */
export function phraseBox(svc: DataService, all: Phrase[], field: string, input: HTMLInputElement | HTMLTextAreaElement): HTMLElement {
  const row = h('div', { className: 'phrases', role: 'group', ariaLabel: `${PHRASE_FIELDS[field] ?? field}常用句` });
  const chip = (p: Phrase): HTMLElement => h('button', {
    type: 'button', className: 'chip',
    onclick: () => {
      input.value = appendPhrase(input.value, p.text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    },
  }, p.text);
  const save = h('button', { type: 'button', className: 'chip add', title: '把輸入框目前的內容存成常用句' }, '＋存成常用句');
  save.addEventListener('click', () => {
    const v = input.value.trim();
    if (!v) { save.textContent = '先在上面輸入內容'; return; }
    void svc.addPhrase(field, v).then((p) => {
      if (!all.some((x) => x.id === p.id)) { all.push(p); save.before(chip(p)); }
      save.textContent = '已存';
      setTimeout(() => { save.textContent = '＋存成常用句'; }, 1500);
    });
  });
  row.append(...all.filter((p) => p.field === field).map(chip), save);
  return h('div', null, input, row);
}

/** 常用句管理頁:依欄位列出,可新增、刪除 */
export async function viewPhrases(ctx: ViewCtx): Promise<void> {
  const list = await ctx.svc.listPhrases();
  const cards = Object.entries(PHRASE_FIELDS).map(([field, label]) => {
    const items = list.filter((p) => p.field === field);
    const add = h('input', { placeholder: `新增「${label}」常用句`, lang: 'zh-TW' });
    const msg = h('div');
    const doAdd = async (): Promise<void> => {
      msg.replaceChildren();
      try {
        await ctx.svc.addPhrase(field, add.value);
        void ctx.doSync();
        await ctx.render();
      } catch (e) {
        msg.replaceChildren(ctx.errorBox(ctx.describeError(e)));
      }
    };
    add.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) void doAdd(); });
    return h('div', { className: 'card' },
      h('h2', null, `${label}(${items.length})`),
      h('div', { className: 'phrases wrap' }, ...items.map((p) => h('span', { className: 'chip' }, p.text,
        h('button', { type: 'button', className: 'chip-x', ariaLabel: `刪除「${p.text}」`, onclick: () => void ctx.svc.deletePhrase(p.id).then(() => { void ctx.doSync(); return ctx.render(); }) }, '✕')))),
      h('div', { className: 'row' }, h('div', { className: 'grow' }, add), h('button', { onclick: () => void doAdd() }, '新增')),
      msg);
  });
  ctx.layout('常用句與選項', [
    h('p', { className: 'muted' }, '寫紀錄時,欄位下方會出現這些片語,點一下就帶入。也可以在寫紀錄時按「＋存成常用句」直接加入。「長照選項」是長照紀錄下拉選單裡,照管系統原有選項之外你自己加的選項。'),
    ...cards,
  ], '#/library');
  await ctx.refreshStatus();
}
