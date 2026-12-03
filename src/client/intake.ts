// 初評/基本病史(規格外新增,使用者同意)。個案層級資料,只能新增:每次更新都新增一筆,舊的保留為軌跡。
// 全部為特種個資,不寫 log;系統只記錄,不做任何判讀。
import type { Intake, Patient } from '../shared/schema';
import { todayTaipei } from '../shared/time';
import { DomainError } from '../shared/validate';
import { h } from './dom';
import type { ViewCtx } from './schedule';

type TextKey = Exclude<keyof Intake, 'id' | 'patient_id' | 'recorded_on' | 'diagnoses' | 'created_at' | 'updated_at'>;

/** 欄位、標籤、提示;multiline 用多行輸入 */
export const INTAKE_FIELDS: { key: TextKey; label: string; placeholder: string; multiline?: boolean }[] = [
  { key: 'referral_source', label: '轉介來源', placeholder: '例:○○醫院骨科 王醫師;家屬自行聯絡' },
  { key: 'onset', label: '發病/受傷經過', placeholder: '例:2026-08 跌倒後右膝疼痛加劇,9 月起上下樓困難', multiline: true },
  { key: 'problems', label: '主要問題', placeholder: '例:上下樓梯疼痛、步行耐力下降、起身困難', multiline: true },
  { key: 'medical_history', label: '過去病史', placeholder: '例:高血壓、第二型糖尿病、骨質疏鬆', multiline: true },
  { key: 'surgical_history', label: '手術史', placeholder: '例:2019 右髖人工關節置換' },
  { key: 'medications', label: '目前用藥', placeholder: '例:降血壓藥、止痛藥(需要時)', multiline: true },
  { key: 'allergies', label: '過敏', placeholder: '例:無;貼布過敏' },
  { key: 'falls', label: '跌倒史', placeholder: '例:近一年 1 次(浴室)' },
  { key: 'assistive_devices', label: '輔具', placeholder: '例:四腳拐、浴室扶手、便盆椅' },
  { key: 'home_environment', label: '居家環境', placeholder: '例:透天 3 樓、臥室在 2 樓、浴室無扶手', multiline: true },
  { key: 'caregiver', label: '主要照顧者/居住狀況', placeholder: '例:與女兒同住,白天獨處' },
  { key: 'prior_function', label: '病前功能/日常活動', placeholder: '例:可獨立外出買菜、每天散步 30 分鐘', multiline: true },
  { key: 'patient_goals', label: '個案/家屬的目標', placeholder: '例:能自己走到菜市場', multiline: true },
  { key: 'other', label: '其他', placeholder: '', multiline: true },
];

function diagnosisText(i: Intake): string {
  return i.diagnoses.items.map((d) => [d.code, d.label].filter(Boolean).join(' ')).join('\n');
}

/** 唯讀顯示一筆初評資料(個案頁、病歷總覽、列印共用) */
export function intakeReadonly(i: Intake): HTMLElement {
  const rows: HTMLElement[] = [];
  const add = (label: string, v: string | null): void => {
    if (v) rows.push(h('dt', null, label), h('dd', null, v));
  };
  add('診斷', diagnosisText(i));
  for (const f of INTAKE_FIELDS) add(f.label, i[f.key]);
  return h('dl', { className: 'ro' }, ...rows);
}

export async function intakeCard(ctx: ViewCtx, p: Patient): Promise<HTMLElement> {
  const list = await ctx.svc.listIntakes(p.id);
  const latest = list[0];
  if (!latest) {
    return h('div', { className: 'card' },
      h('h2', null, '初評資料'),
      h('p', { className: 'muted' }, '尚未填寫。包含診斷、病史、用藥、跌倒史、居家環境、照顧者與個案目標;填一次,之後每次看診都能參考。'),
      p.archived_at ? null : h('a', { className: 'btn primary', href: `#/patient/${p.id}/intake` }, '填寫初評資料'));
  }
  const dx = latest.diagnoses.items.map((d) => d.label || d.code).join('、');
  return h('div', { className: 'card' },
    h('div', { className: 'row' },
      h('h2', { className: 'grow' }, '初評資料'),
      p.archived_at ? null : h('a', { className: 'btn', href: `#/patient/${p.id}/intake` }, '更新')),
    dx ? h('p', null, h('strong', null, '診斷:'), dx) : null,
    latest.problems ? h('p', null, h('strong', null, '主要問題:'), latest.problems) : null,
    h('details', null,
      h('summary', null, `完整內容(${latest.recorded_on} 記錄${list.length > 1 ? `,共更新 ${list.length} 次` : ''})`),
      intakeReadonly(latest)));
}

export async function viewIntakeForm(ctx: ViewCtx, patientId: string): Promise<void> {
  ctx.setEditing(true);
  const p = await ctx.svc.getPatient(patientId);
  if (!p) throw new DomainError('not_found', '找不到個案');
  const list = await ctx.svc.listIntakes(p.id);
  const cur = list[0] ?? null;
  const msg = h('div');

  const date = h('input', { type: 'date', value: todayTaipei() });
  const dxRows: { code: HTMLInputElement; label: HTMLInputElement }[] = [];
  const dxEl = h('div');
  const addDx = (code = '', label = ''): void => {
    const c = h('input', { value: code, placeholder: 'ICD-10,例:M17.11', autocomplete: 'off' });
    const l = h('input', { value: label, placeholder: '診斷名稱,例:右膝退化性關節炎', lang: 'zh-TW' });
    dxRows.push({ code: c, label: l });
    dxEl.append(h('div', { className: 'dxrow' }, c, l));
  };
  for (const d of cur?.diagnoses.items ?? []) addDx(d.code, d.label);
  if (dxRows.length === 0) addDx();

  const inputs = new Map<TextKey, HTMLInputElement | HTMLTextAreaElement>();
  const fields = INTAKE_FIELDS.map((f) => {
    const el = f.multiline
      ? h('textarea', { value: cur?.[f.key] ?? '', placeholder: f.placeholder, lang: 'zh-TW', rows: 2 })
      : h('input', { value: cur?.[f.key] ?? '', placeholder: f.placeholder, lang: 'zh-TW' });
    inputs.set(f.key, el);
    return h('div', null, h('label', { className: 'f' }, f.label), el);
  });

  const save = async (): Promise<void> => {
    msg.replaceChildren();
    try {
      const data: Partial<Intake> = { recorded_on: date.value, diagnoses: { items: dxRows.map((d) => ({ code: d.code.value, label: d.label.value })) } };
      for (const [k, el] of inputs) (data as Record<string, unknown>)[k] = el.value;
      await ctx.svc.saveIntake(p.id, data);
      void ctx.doSync();
      location.hash = `#/patient/${p.id}`;
    } catch (e) {
      msg.replaceChildren(ctx.errorBox(ctx.describeError(e)));
    }
  };

  ctx.layout(`初評資料:${p.name}`, [
    h('div', { className: 'card' },
      cur ? h('p', { className: 'muted' }, `已帶入 ${cur.recorded_on} 的內容。儲存會新增一筆更新,原內容保留在下方「歷次更新」。`) : h('p', { className: 'muted' }, '只填知道的欄位即可,其餘可之後再補。'),
      h('label', { className: 'f' }, '記錄日期'), date,
      h('label', { className: 'f' }, '診斷(代碼與名稱自行填寫)'), dxEl,
      h('p', null, h('button', { type: 'button', onclick: () => addDx() }, '＋ 加一個診斷')),
      ...fields,
      msg,
      h('div', { className: 'row' }, h('button', { className: 'primary grow', onclick: () => void save() }, '儲存'), h('a', { className: 'btn', href: `#/patient/${p.id}` }, '取消'))),
    list.length ? h('div', { className: 'card' },
      h('h2', null, `歷次更新(${list.length})`),
      list.map((x, i) => h('details', { className: 'version' }, h('summary', null, `${x.recorded_on}${i === 0 ? '(目前)' : ''}・建立 ${x.created_at.slice(0, 16).replace('T', ' ')}`), intakeReadonly(x)))) : null,
  ], `#/patient/${p.id}`);
  await ctx.refreshStatus();
}
