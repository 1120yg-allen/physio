// 長照申報紀錄:依 CB04 復能專業服務紀錄的排版填寫(草稿),以及簽章後的預檢、上傳、申報狀態追蹤。
// 畫面含個案姓名與服務內容,不寫 log。
import {
  ASSIST_LEVELS, CB04_INTERVENTIONS, CB04_LEARNING_ITEMS, CB04_STATUS_ITEMS, CB_MIN_INTERVAL_DAYS, GOAL_LEVEL_OPTIONS, GOAL_RATE_OPTIONS, GUIDANCE_EFFECT_OPTIONS,
  RATING3_LABEL, RATING3_LIST, REABLEMENT_OPTIONS, REFERRAL_MAX_WORKDAYS, carryOver, referralOverdue, cb04BlankFields, composeContent, composeGuidance, workdaysBetween, cb04QualityWarnings, cb04Sections, composeGoal, needsInterval, normalizeCb04, normalizeTime, rocDate,
  type Cb04, type Cb04Goal, type Cb04Vitals, type ContentParts, type GoalParts, type GuidanceParts, type GoalTerm, type Rating3,
} from '../shared/cb04';
import { ASSIST_LEVELS as LTC_ASSIST, GOAL_TERMS, LTC_CODES, LTC_CODE_LIST, SUBMISSION_STATUS, goalIdsOf, guideTargetText as legacyGuideTargetText, visitNumber, canCorrect, canTransition, daysBetween, deadlines, blockedIds, type PrecheckIssue, CHECK_NAMES } from '../shared/ltc';
import type { Encounter, Goal, Location, LtcRecord, Patient, Phrase } from '../shared/schema';
import type { DataService } from '../shared/service';
import { todayTaipei } from '../shared/time';
import { h } from './dom';
import { appendPhrase, phraseBox } from './phrases';
import type { ViewCtx } from './schedule';

const LOC: Record<Location, string> = { home: '居家', facility: '機構', community: '社區' };

export interface LtcDraftForm {
  el: HTMLElement;
  /** 儲存服務代碼/地點與長照申報欄位(含 CB04 排版欄位) */
  save(): Promise<void>;
  /** 目前還沒填的欄位(儲存/簽章前二次確認用) */
  blanks(): string[];
}

/**
 * 儲存前的二次確認:列出沒填的欄位。全部填完直接回 true。
 * 用頁內對話框(不用 confirm(),部分嵌入環境會擋)。
 */
export function confirmBlanks(blanks: string[], action: string, warn?: string): Promise<boolean> {
  if (blanks.length === 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const close = (v: boolean): void => { wrap.remove(); resolve(v); };
    const back = h('button', { type: 'button', className: 'primary' }, '回去補填');
    const go = h('button', { type: 'button' }, `仍要${action}`);
    back.addEventListener('click', () => close(false));
    go.addEventListener('click', () => close(true));
    const wrap = h('div', { className: 'blank-confirm', role: 'dialog' },
      h('div', { className: 'card' },
        h('h2', null, `還有 ${blanks.length} 個欄位沒填`),
        warn ? h('p', { className: 'precautions' }, warn) : null,
        h('ul', null, blanks.map((b) => h('li', null, b))),
        h('div', { className: 'row' }, back, go)));
    document.body.append(wrap);
    back.focus();
  });
}

const field = (label: string, ...els: (Node | null)[]): HTMLElement => h('div', null, h('label', { className: 'f' }, label), ...els);
// 常用句(點一下加入,可再修改)。只是文字片段,不做任何判讀。
const CONTENT_CHIPS = ['評估個案目前能力與居家環境', '與個案、案家討論最希望達成的事', '床↔輪椅移位訓練', '坐站訓練', '室內步行訓練', '上下樓梯訓練', '平衡訓練', '如廁動作訓練', '穿脫衣褲訓練', '肌力訓練', '關節活動度運動', '輔具使用訓練', '翻身與床上移動訓練', '跌倒預防衛教'];
const GUIDE_CHIPS = ['指導照顧者轉位技巧與安全扶持位置', '指導照顧者陪同步行時站在患側後方', '教導每日居家運動(內容與次數見居家運動單)', '建議使用助行器/四腳拐', '建議浴室加裝扶手與止滑墊', '建議床邊加裝扶手、調整床高', '建議移除走道障礙物與電線', '提醒起身先坐穩再站起', '已拍示範影片傳給照顧者', '請照顧者記錄每日練習次數'];

function chips(target: HTMLTextAreaElement | HTMLInputElement, list: readonly string[]): HTMLElement {
  return h('div', { className: 'chips phr' }, ...list.map((t) => h('button', { type: 'button', className: 'chip', onclick: () => { target.value = appendPhrase(target.value, t); target.dispatchEvent(new Event('input', { bubbles: true })); } }, t)));
}

const section = (title: string, ...kids: (Node | null | string)[]): HTMLElement => h('section', { className: 'card sec cb04' }, h('h2', null, title), ...kids);

const CUSTOM = '__custom__';

/**
 * 下拉選單 + 自由輸入:照管系統原有選項、自己加的選項(存在常用句庫的 optField),
 * 最後一項「✎ 自己輸入…」可直接打字,並可「＋存成選項」下次直接選。
 */
function comboSelect(svc: DataService, all: Phrase[], optField: string, defaults: readonly string[], value: string, placeholder: string, onChange: (v: string) => void): HTMLElement {
  const own = (): string[] => all.filter((p) => p.field === optField && !defaults.includes(p.text)).map((p) => p.text);
  const sel = h('select');
  const text = h('input', { type: 'text', placeholder: '自己輸入內容', lang: 'zh-TW', autocomplete: 'off' });
  const save = h('button', { type: 'button', className: 'chip add' }, '＋存成選項');
  const customRow = h('div', { className: 'row combo-custom' }, h('div', { className: 'grow' }, text), save);
  const fill = (cur: string): void => {
    const list = [...defaults, ...own()];
    sel.replaceChildren(
      h('option', { value: '' }, placeholder),
      ...defaults.map((o) => h('option', { value: o }, o)),
      ...own().map((o) => h('option', { value: o }, `${o}(自訂)`)),
      h('option', { value: CUSTOM }, '✎ 自己輸入…'));
    if (!cur) { sel.value = ''; customRow.hidden = true; return; }
    if (list.includes(cur)) { sel.value = cur; customRow.hidden = true; return; }
    sel.value = CUSTOM; text.value = cur; customRow.hidden = false;
  };
  sel.addEventListener('change', () => {
    if (sel.value === CUSTOM) { customRow.hidden = false; text.focus(); onChange(text.value.trim()); return; }
    customRow.hidden = true;
    onChange(sel.value);
  });
  text.addEventListener('input', () => onChange(text.value.trim()));
  save.addEventListener('click', () => {
    const v = text.value.trim();
    if (!v) { save.textContent = '先輸入內容'; return; }
    void svc.addPhrase(optField, v).then((p) => {
      if (!all.some((x) => x.id === p.id)) all.push(p);
      fill(v);
      onChange(v);
      save.textContent = '已存成選項';
      setTimeout(() => { save.textContent = '＋存成選項'; }, 1500);
    });
  });
  fill(value);
  return h('div', { className: 'combo' }, sel, customRow);
}

function textArea(value: string, placeholder: string, onInput: (v: string) => void): HTMLTextAreaElement {
  const a = h('textarea', { value, placeholder, lang: 'zh-TW' });
  a.addEventListener('input', () => onInput(a.value));
  return a;
}

/** 佳/尚可/不佳 三選一(再點一次取消) */
function rating3(value: Rating3 | null, onChange: (v: Rating3 | null) => void): HTMLElement {
  const wrap = h('div', { className: 'seg mini' });
  let cur = value;
  const paint = (): void => { for (const [i, b] of Array.from(wrap.children).entries()) b.classList.toggle('on', RATING3_LIST[i] === cur); };
  for (const r of RATING3_LIST) {
    wrap.append(h('button', { type: 'button', onclick: () => { cur = cur === r ? null : r; paint(); onChange(cur); } }, RATING3_LABEL[r]));
  }
  paint();
  return wrap;
}

/** 是/否 二選一(再點一次取消) */
function yesNo(value: boolean | null, onChange: (v: boolean | null) => void): HTMLElement {
  const wrap = h('div', { className: 'seg mini' });
  let cur = value;
  const opts: [boolean, string][] = [[true, '是'], [false, '否']];
  const paint = (): void => { for (const [i, b] of Array.from(wrap.children).entries()) b.classList.toggle('on', opts[i]![0] === cur); };
  for (const [v, label] of opts) wrap.append(h('button', { type: 'button', onclick: () => { cur = cur === v ? null : v; paint(); onChange(cur); } }, label));
  paint();
  return wrap;
}

function toggleChip(label: string, on: boolean, onChange: (v: boolean) => void): HTMLButtonElement {
  const b = h('button', { type: 'button', className: `chip${on ? ' on' : ''}` }, label);
  b.addEventListener('click', () => { const v = !b.classList.contains('on'); b.classList.toggle('on', v); onChange(v); });
  return b;
}

/** 通用撰寫小幫手:幾個小欄位組成一段文字,「帶入」時接在目標欄後面 */
function writeHelper<K extends string>(title: string, note: string, inputs: readonly { key: K; label: string; placeholder: string }[], compose: (p: Record<K, string>) => string, apply: (text: string) => void): HTMLElement {
  const parts = Object.fromEntries(inputs.map((x) => [x.key, ''])) as Record<K, string>;
  const preview = h('div', { className: 'ref' }, '');
  const useBtn = h('button', { type: 'button', disabled: true }, '帶入');
  const refresh = (): void => {
    const t = compose(parts);
    preview.textContent = t || '填寫後會在這裡組成句子';
    useBtn.disabled = !t;
  };
  const fields = inputs.map((x) => {
    const i = h('input', { type: 'text', placeholder: x.placeholder, lang: 'zh-TW', autocomplete: 'off' });
    i.addEventListener('input', () => { parts[x.key] = i.value; refresh(); });
    return field(x.label, i);
  });
  useBtn.addEventListener('click', () => { const t = compose(parts); if (t) apply(t); });
  refresh();
  return h('details', { className: 'painmap goalhelper' }, h('summary', null, title), h('p', { className: 'muted' }, note), ...fields, preview, useBtn);
}

const appendText = (ta: HTMLTextAreaElement, t: string): void => {
  ta.value = ta.value.trim() ? `${ta.value.trimEnd()}\n${t}` : t;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
};

/** 數字欄位(空白 = null) */
function numInput(value: number | null, placeholder: string, onChange: (v: number | null) => void): HTMLInputElement {
  const i = h('input', { type: 'text', inputMode: 'decimal', value: value === null ? '' : String(value), placeholder, autocomplete: 'off' });
  i.addEventListener('input', () => { const t = i.value.trim(); const n = Number(t); onChange(t === '' || !Number.isFinite(n) ? null : n); });
  return i;
}

/** 照顧目標撰寫小幫手:SMART × GAS × 台灣五要素,組成一句自然語句帶入目標欄 */
function goalHelper(term: GoalTerm, apply: (text: string) => void): HTMLElement {
  const parts: GoalParts = { who: 'patient', activity: '', method: '', assist: '', measure: '' };
  const preview = h('div', { className: 'ref' }, '');
  const useBtn = h('button', { type: 'button', disabled: true }, '帶入這個目標');
  const refresh = (): void => {
    const t = composeGoal(term, parts);
    preview.textContent = t || '填「執行活動」後會在這裡組成句子';
    useBtn.disabled = !t;
  };
  const inp = (key: 'activity' | 'method' | 'measure', placeholder: string): HTMLInputElement => {
    const i = h('input', { type: 'text', placeholder, lang: 'zh-TW', autocomplete: 'off' });
    i.addEventListener('input', () => { parts[key] = i.value; refresh(); });
    return i;
  };
  const who = h('select', null, h('option', { value: 'patient' }, '個案'), h('option', { value: 'caregiver' }, '照顧者'));
  who.addEventListener('change', () => { parts.who = who.value as GoalParts['who']; refresh(); });
  const assist = h('select', null, h('option', { value: '' }, '協助程度…'), ASSIST_LEVELS.map((a) => h('option', { value: a }, a)));
  assist.addEventListener('change', () => { parts.assist = assist.value; refresh(); });
  useBtn.addEventListener('click', () => { const t = composeGoal(term, parts); if (t) apply(t); });
  refresh();
  return h('details', { className: 'painmap goalhelper' },
    h('summary', null, '✎ 目標撰寫小幫手'),
    h('p', { className: 'muted' }, term === 'short'
      ? '短期目標=預期結果(GAS 0 分),4 週內可達成。'
      : '長期目標=超越預期的最佳成果(GAS +2 分),12 週內。協助程度更少、距離或次數更多。'),
    h('div', { className: 'grid2' }, field('對象', who), field('協助程度', assist)),
    field('執行活動(要做什麼)', inp('activity', term === 'short' ? '例:從躺姿轉位到坐姿' : '例:從臥室步行到客廳')),
    field('執行方式/環境(在哪裡、用什麼輔具)', inp('method', '例:扶著床欄、在床邊')),
    field('可測量性(時間、次數、頻率)', inp('measure', '例:每天 2 次,每次 30 秒內完成')),
    preview, useBtn);
}

export async function ltcDraftForm(ctx: ViewCtx, p: Patient, e: Encounter): Promise<LtcDraftForm> {
  const { svc } = ctx;
  const rec = await svc.getLtcRecord(e.id);
  const goals = await svc.listGoals(p.id);
  const staff = await svc.listLtc('ltc_staff');
  const plans = (await svc.listLtc('ltc_plans')).filter((x) => x.patient_id === p.id);
  const phrases = await svc.listPhrases();
  const prev = await svc.previousLtcRecord(p.id, e);
  const prevCb = prev?.record?.cb04 ? normalizeCb04(prev.record.cb04) : null;
  // 已有 CB04 內容就沿用;新紀錄從上一次帶入目標、自付額、指導對象與前次指導
  const c: Cb04 = rec?.cb04 ? normalizeCb04(rec.cb04) : carryOver(prevCb);
  // 用舊版表單(附錄一欄位)開始寫、還沒簽章的草稿:把已填的內容帶進 CB04 排版,不讓它消失
  if (rec && !rec.cb04) {
    const keys = new Set((rec.guide_targets ?? '').split(',').filter(Boolean));
    if (keys.size) {
      c.guide_target.patient = keys.has('patient');
      c.guide_target.family = keys.has('caregiver');
      c.guide_target.family_note = rec.caregiver_name ?? '';
      c.guide_target.other = keys.has('other') || keys.has('aide');
      c.guide_target.other_note = [keys.has('aide') ? '居服員' : '', rec.guide_other ?? ''].filter(Boolean).join('、');
    }
    if (rec.guidance_summary) c.guidance = rec.guidance_summary;
    if (rec.review_last) c.prev_guidance = [c.prev_guidance, rec.review_last].filter(Boolean).join('\n');
  }

  // ── 專業人員與申報(原系統欄位) ──
  const code = h('select', null, h('option', { value: '' }, '選擇服務代碼…'), LTC_CODE_LIST.map((x) => h('option', { value: x }, `${x} ${LTC_CODES[x]!.name}`)));
  code.value = e.service_code ?? (prev?.encounter.service_code ?? '');
  const loc = h('select', null, (['home', 'facility', 'community'] as Location[]).map((l) => h('option', { value: l }, LOC[l])));
  loc.value = e.location ?? 'home';
  const staffSel = h('select', null, h('option', { value: '' }, staff.length ? '選擇服務人員…' : '尚未建立人員資料'), staff.map((s) => h('option', { value: s.id }, `${s.name}(Level ${s.ltc_level})`)));
  staffSel.value = rec?.staff_id ?? (prev?.record?.staff_id ?? (staff.length === 1 ? (staff[0]?.id ?? '') : ''));
  const quota = h('input', { type: 'month', value: rec?.quota_month ?? svc.defaultQuotaMonth(e.service_date) });
  // 對應個案治療目標(可複選,供目標進度追蹤與匯出)
  const picked = new Set(goalIdsOf(rec));
  const goalLabel = (g: Goal): string => (g.term && GOAL_TERMS[g.term] ? `[${GOAL_TERMS[g.term]}] ${g.description}` : g.description);
  const goalBoxes = goals.map((g) => {
    const cb = h('input', { type: 'checkbox', value: g.id, checked: picked.has(g.id) });
    return { cb, el: h('label', { className: 'goalpick' }, cb, ` ${goalLabel(g)}`) };
  });
  const careGoal = h('div', { className: 'goalpicks' }, ...(goalBoxes.length ? goalBoxes.map((b) => b.el) : [h('span', { className: 'muted' }, '此個案尚未設定治療目標')]),
    h('a', { href: `#/patient/${p.id}`, className: 'muted' }, '到個案頁新增目標'));
  // 第幾次服務(附錄一「第[ ]次」)
  const allEnc = await svc.listEncounters(p.id);
  const activePlan = plans.find((x) => x.status === 'active' && x.start_date <= e.service_date && x.end_date >= e.service_date);
  const visitInfo = h('div', { className: 'ref' });
  const refreshVisit = (): void => {
    visitInfo.textContent = code.value ? `本次為 ${code.value} 第 ${visitNumber(allEnc, { ...e, service_code: code.value }, activePlan?.start_date ?? null)} 次服務${activePlan ? `(計畫 ${activePlan.start_date} 起)` : ''};依指引同一目標以 12 次、6 個月內為原則。` : '';
  };
  code.addEventListener('change', refreshVisit);
  refreshVisit();

  const warnings: HTMLElement[] = [];
  if (staff.length === 0) warnings.push(h('p', { className: 'precautions' }, '尚未建立服務人員資料,預檢「人員資格」會無法通過。請到「長照核銷 → 設定」新增。'));

  // ── 訪視詳情 ──
  const prevDate = prev?.encounter.service_date ?? null;
  const plan = plans.find((x) => x.start_date <= e.service_date && (x.end_date === null || x.end_date >= e.service_date)) ?? plans[plans.length - 1];
  const intervalLine = h('div', { className: 'ref' });
  const paintInterval = (): void => {
    const lines: string[] = [];
    if (prevDate) {
      lines.push(`個案前次訪視日期:${rocDate(prevDate)}(${prevDate})`);
      if (needsInterval(code.value || null)) {
        const gap = daysBetween(prevDate, e.service_date);
        lines.push(gap < CB_MIN_INTERVAL_DAYS ? `⚠ 與上次只隔 ${gap} 天,${code.value} 須間隔至少 ${CB_MIN_INTERVAL_DAYS} 日` : `與上次間隔 ${gap} 天(須至少 ${CB_MIN_INTERVAL_DAYS} 日)`);
      }
    } else lines.push('個案前次訪視日期:無(第一次訪視)');
    if (plan?.end_date) lines.push(`期程到期日:${rocDate(plan.end_date)}(${plan.end_date})`);
    if (e.no_show) lines.push('本次已標記「訪視未遇」');
    intervalLine.replaceChildren(...lines.map((l) => h('div', { className: l.startsWith('⚠') ? 'precautions' : '' }, l)));
  };
  code.addEventListener('change', paintInterval);
  paintInterval();

  const copay = h('input', { type: 'text', inputMode: 'numeric', value: c.copay === null ? '' : String(c.copay), placeholder: '例:240' });
  copay.addEventListener('input', () => { const n = Number(copay.value.trim()); c.copay = copay.value.trim() === '' || !Number.isFinite(n) ? null : n; });
  let completion = rec?.completion ?? '';
  const gt = c.guide_target;
  const famNote = h('input', { type: 'text', value: gt.family_note, placeholder: '稱謂,例:女兒', lang: 'zh-TW' });
  famNote.addEventListener('input', () => { gt.family_note = famNote.value; });
  const otherNote = h('input', { type: 'text', value: gt.other_note, placeholder: '其他對象', lang: 'zh-TW' });
  otherNote.addEventListener('input', () => { gt.other_note = otherNote.value; });

  // 照會時效:第一次訪視才填照會日期
  const referralBox = h('div');
  if (!prevDate || c.referral_date) {
    const refDate = h('input', { type: 'date', value: c.referral_date });
    const delay = textArea(c.delay_note, '例:個案住院中,出院後才能訪視', (v) => { c.delay_note = v; });
    delay.rows = 2;
    const delayBox = field('照會逾時說明 *', delay);
    const info = h('div', { className: 'ref' });
    const paintRef = (): void => {
      const n = c.referral_date ? workdaysBetween(c.referral_date, e.service_date) : 0;
      const over = n > REFERRAL_MAX_WORKDAYS;
      delayBox.hidden = !over;
      info.className = over ? 'precautions' : 'ref';
      info.textContent = c.referral_date
        ? `照會後第 ${n} 個工作天訪視${over ? `,超過 ${REFERRAL_MAX_WORKDAYS} 個工作天,請寫逾時說明` : ''}(只扣週末,國定假日請自行判斷)`
        : '第一次訪視:填照會日期,超過 7 個工作天會提醒你寫逾時說明';
    };
    refDate.addEventListener('input', () => { c.referral_date = refDate.value; paintRef(); });
    paintRef();
    referralBox.append(field('照會日期', refDate), info, delayBox);
  }

  const secVisit = section('訪視詳情',
    intervalLine,
    visitInfo,
    referralBox,
    h('div', { className: 'grid2' },
      field('自付額(元)', copay),
      field('復能目標達成情形', comboSelect(svc, phrases, 'ltc_opt_completion', REABLEMENT_OPTIONS, completion, '選擇達成情形…', (v) => { completion = v; }))),
    field('指導對象 *',
      h('div', { className: 'chips' },
        toggleChip('個案', gt.patient, (v) => { gt.patient = v; }),
        toggleChip('家屬', gt.family, (v) => { gt.family = v; }), famNote,
        toggleChip('外看', gt.caregiver, (v) => { gt.caregiver = v; }),
        toggleChip('其他', gt.other, (v) => { gt.other = v; }), otherNote)),
  );

  // ── 生活化目標設定 ──
  const prevHint = (v: string): HTMLElement | null => (v ? h('div', { className: 'muted' }, `上次:${v}`) : null);
  const goalRows = (term: GoalTerm, list: Cb04Goal[], prevList: Cb04Goal[] | null): HTMLElement[] =>
    list.map((g, i) => {
      const ta = textArea(g.text, `目標 ${i + 1}`, (v) => { g.text = v; });
      ta.rows = 2;
      const pg = prevList?.[i];
      const same = !!pg && !!g.text.trim() && pg.text.trim() === g.text.trim();
      return h('div', { className: 'irow' },
        h('div', { className: 'top' }, h('span', { className: 'nm' }, `目標 ${i + 1}`)),
        ta,
        h('div', { className: 'grid2' },
          field('達成率', comboSelect(svc, phrases, 'ltc_opt_rate', GOAL_RATE_OPTIONS, g.rate, '選擇達成率…', (v) => { g.rate = v; }), prevHint(same ? pg!.rate : '')),
          field('完成程度(已完成__%)', comboSelect(svc, phrases, 'ltc_opt_level', GOAL_LEVEL_OPTIONS, g.level, '選擇完成程度…', (v) => { g.level = v; }), prevHint(same ? pg!.level : ''))),
        goalHelper(term, (t) => { ta.value = t; g.text = t; }));
    });
  const fromGoals = goals.length
    ? (() => {
        const sel = h('select', null, h('option', { value: '' }, '＋ 從個案治療目標帶入短期目標…'), goals.map((g) => h('option', { value: g.id }, g.description)));
        sel.addEventListener('change', () => {
          const g = goals.find((x) => x.id === sel.value);
          const slot = c.short_goals.findIndex((x) => !x.text.trim());
          if (g && slot >= 0) {
            c.short_goals[slot]!.text = g.description;
            const ta = shortBox.querySelectorAll('textarea')[slot];
            if (ta) ta.value = g.description;
          }
          sel.value = '';
        });
        return sel;
      })()
    : null;
  const shortBox = h('div', null, ...goalRows('short', c.short_goals, prevCb?.short_goals ?? null));
  const secGoals = section('生活化目標設定',
    h('p', { className: 'muted' }, '目標要可量化(次數、距離、時間),寫成你的專業功能性目標,不要直接抄 A 個管的目標。「達成率」是照管系統的下拉選項;「完成程度」會在複製時自動加在目標後面「(已完成__%)」。'),
    prevCb ? h('p', { className: 'muted' }, '目標已從上次紀錄帶入,達成率和完成程度請依這次狀況重新選擇。') : null,
    h('h3', null, '短期目標(1 個月)'), shortBox, fromGoals,
    h('h3', null, '長期目標(3 個月)'), ...goalRows('long', c.long_goals, prevCb?.long_goals ?? null),
    field('對應個案治療目標(可複選,供目標進度追蹤)', careGoal),
  );

  // ── 個案狀態評估 ──
  const vt = c.vitals;
  const setV = (k: keyof Cb04Vitals) => (v: number | null): void => { vt[k] = v; };
  const statusNote = textArea(c.status_note, '例:今天精神較上次好,能自行坐起', (v) => { c.status_note = v; });
  statusNote.rows = 2;
  const secStatus = section('個案狀態評估',
    h('div', { className: 'grid2' }, CB04_STATUS_ITEMS.map((x) => field(x.label, rating3(c.status[x.key], (v) => { c.status[x.key] = v; })))),
    field('補充說明(選填)', statusNote),
    h('h3', null, '客觀量測(選填)'),
    h('div', { className: 'grid2' },
      field('血壓 收縮壓', numInput(vt.bp_sys, '例:120', setV('bp_sys'))),
      field('血壓 舒張壓', numInput(vt.bp_dia, '例:80', setV('bp_dia'))),
      field('心跳(次/分)', numInput(vt.hr, '例:72', setV('hr'))),
      field('血氧(%)', numInput(vt.spo2, '例:98', setV('spo2'))),
      field('疼痛(0–10)', numInput(vt.pain, '例:3', setV('pain')))));

  // ── 本次服務內容 ──
  const content = textArea(rec?.executed_content ?? '', '請填寫詳細服務內容:這次評估發現什麼、做了哪些訓練(項目、次數)、個案當下的反應與表現,讓第三者看得懂', () => undefined);
  content.rows = 6;
  const feedback = textArea(rec?.feedback ?? '', '個案、家屬這次的反應、感受或狀況變化(每次都不同)', () => undefined);
  feedback.rows = 2;
  const contentHelper = writeHelper<keyof ContentParts>('✎ 服務內容撰寫小幫手', '分三段寫,第三者比較看得懂:評估發現 → 做了什麼 → 個案反應。',
    [
      { key: 'finding', label: '評估發現', placeholder: '例:右膝伸直角度 -10 度,坐到站需扶扶手' },
      { key: 'done', label: '執行內容(項目、次數)', placeholder: '例:坐到站訓練 10 下 × 2 組,股四頭肌等長收縮' },
      { key: 'response', label: '個案反應', placeholder: '例:第二組後段速度變慢,需口頭提醒膝蓋對齊腳尖' },
    ], composeContent, (t) => appendText(content, t));
  const assist = h('select', null, h('option', { value: '' }, '選擇協助程度…'), Object.entries(LTC_ASSIST).map(([k, v]) => h('option', { value: k }, v)));
  assist.value = rec?.assist_level ?? '';
  const secContent = section('本次服務內容 *', content, chips(content, CONTENT_CHIPS), phraseBox(svc, phrases, 'ltc_content', content), contentHelper,
    field('目標活動的協助程度', assist),
    field('個案/案家回饋 *(複製時會接在服務內容後面)', feedback));

  // ── 照顧者/個案學習成效、前次指導追蹤 ──
  const prevG = textArea(c.prev_guidance, prevCb ? '' : '上次的指導內容(第一次訪視可留白)', (v) => { c.prev_guidance = v; });
  prevG.rows = 3;
  const learnNote = textArea(c.learning_note, '例:女兒能正確示範扶持轉位', (v) => { c.learning_note = v; });
  learnNote.rows = 2;
  const secLearn = section('照顧者/個案學習成效',
    h('div', { className: 'grid2' }, CB04_LEARNING_ITEMS.map((x) => field(x.label, rating3(c.learning[x.key], (v) => { c.learning[x.key] = v; })))),
    field('補充說明(選填)', learnNote),
    field('前次指導追蹤', prevG, prevCb?.guidance ? h('div', { className: 'muted' }, '已帶入上次的「指導建議」') : null),
    field('指導追蹤成效', comboSelect(svc, phrases, 'ltc_opt_effect', GUIDANCE_EFFECT_OPTIONS, c.guidance_effect, '選擇成效…', (v) => { c.guidance_effect = v; })),
  );

  // ── 介入項目 ──
  const other = h('input', { type: 'text', value: c.intervention_other, placeholder: '請填寫其他介入項目內容', lang: 'zh-TW' });
  other.addEventListener('input', () => { c.intervention_other = other.value; });
  const setIv = (codeV: string, on: boolean): void => {
    c.interventions = on ? [...new Set([...c.interventions, codeV])] : c.interventions.filter((x) => x !== codeV);
    c.interventions.sort();
  };
  // 自訂介入項目:存在常用句庫(ltc_opt_intervention),下次直接勾;本次勾的記在 c.custom_interventions
  const setCustom = (label: string, on: boolean): void => {
    c.custom_interventions = on ? [...new Set([...c.custom_interventions, label])] : c.custom_interventions.filter((x) => x !== label);
  };
  const ownIv = (): string[] => [...new Set([
    ...phrases.filter((p) => p.field === 'ltc_opt_intervention').map((p) => p.text),
    ...c.custom_interventions,
  ])];
  const customChips = h('div', { className: 'chips' }, ownIv().map((t) => toggleChip(t, c.custom_interventions.includes(t), (v) => setCustom(t, v))));
  const newIv = h('input', { type: 'text', placeholder: '例:呼吸訓練、吞嚥衛教', lang: 'zh-TW', autocomplete: 'off' });
  const addIv = h('button', { type: 'button' }, '＋新增');
  const doAddIv = (): void => {
    const t = newIv.value.trim();
    if (!t) return;
    newIv.value = '';
    if (!c.custom_interventions.includes(t)) {
      setCustom(t, true);
      if (![...customChips.children].some((b) => b.textContent === t)) customChips.append(toggleChip(t, true, (v) => setCustom(t, v)));
      else for (const b of customChips.children) if (b.textContent === t) b.classList.add('on');
    }
    void svc.addPhrase('ltc_opt_intervention', t).then((p) => { if (!phrases.some((x) => x.id === p.id)) phrases.push(p); });
    newIv.dispatchEvent(new Event('input', { bubbles: true }));
  };
  addIv.addEventListener('click', doAddIv);
  newIv.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); doAddIv(); } });
  const secIv = section('介入項目(請勾選)',
    h('div', { className: 'chips' }, CB04_INTERVENTIONS.map((x) => toggleChip(`${x.code} ${x.label}`, c.interventions.includes(x.code), (v) => setIv(x.code, v)))),
    field('38 其他問題處理', other),
    h('h3', null, '我的介入項目'),
    h('p', { className: 'muted' }, '表單清單以外的項目可以自己加,加過的會留著,下次直接勾。可在「常用句與選項」頁刪除。'),
    customChips,
    h('div', { className: 'row' }, h('div', { className: 'grow' }, newIv), addIv));

  // ── 指導紀錄 ──
  const guidance = textArea(c.guidance, '請填寫指導內容與建議', (v) => { c.guidance = v; });
  guidance.rows = 4;
  const guideHelper = writeHelper<keyof GuidanceParts>('✎ 指導建議小幫手', '查核要求指導建議要有細節:做什麼、多久做一次、誰協助、注意事項。',
    [
      { key: 'what', label: '做什麼', placeholder: '例:練習坐到站' },
      { key: 'freq', label: '頻率', placeholder: '例:每天 3 回,每回 10 下' },
      { key: 'who', label: '誰協助', placeholder: '例:女兒' },
      { key: 'caution', label: '注意事項', placeholder: '例:起身前先往前移臀部,頭暈就休息' },
    ], composeGuidance, (t) => appendText(guidance, t));
  const caution = h('input', { value: rec?.caution ?? '', placeholder: '注意事項(例:血壓高於 160 先休息)', lang: 'zh-TW' });
  const secGuide = section('指導紀錄', field('指導建議 *', guidance, chips(guidance, GUIDE_CHIPS), phraseBox(svc, phrases, 'ltc_guidance', guidance)), guideHelper,
    field('注意事項', caution));

  // ── 我的欄位(自訂) ──
  // 欄位名稱存在常用句庫(ltc_opt_field),每次紀錄都會出現;值只存在這筆紀錄
  for (const p of phrases.filter((x) => x.field === 'ltc_opt_field')) if (!c.extra.some((x) => x.name === p.text)) c.extra.push({ name: p.text, value: '' });
  const extraBox = h('div');
  const extraRow = (x: { name: string; value: string }): HTMLElement => {
    const ta = textArea(x.value, `填寫${x.name}`, (v) => { x.value = v; });
    ta.rows = 1;
    const hide = h('button', { type: 'button', className: 'chip-x', ariaLabel: `這次不填「${x.name}」` }, '✕');
    const row = field(x.name, ta, hide);
    hide.addEventListener('click', () => { c.extra = c.extra.filter((y) => y !== x); row.remove(); });
    return row;
  };
  extraBox.append(...c.extra.map(extraRow));
  const newField = h('input', { type: 'text', placeholder: '例:步行距離、TUG 秒數、血糖', lang: 'zh-TW', autocomplete: 'off' });
  const addField = h('button', { type: 'button' }, '＋新增欄位');
  const doAddField = (): void => {
    const name = newField.value.trim();
    if (!name) return;
    newField.value = '';
    if (!c.extra.some((x) => x.name === name)) { const x = { name, value: '' }; c.extra.push(x); extraBox.append(extraRow(x)); }
    void svc.addPhrase('ltc_opt_field', name).then((p) => { if (!phrases.some((y) => y.id === p.id)) phrases.push(p); });
  };
  addField.addEventListener('click', doAddField);
  newField.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); doAddField(); } });
  const secExtra = section('我的欄位(自訂)',
    h('p', { className: 'muted' }, '照管系統沒有、但你想記的項目可以自己加。加過的欄位每次紀錄都會出現,按 ✕ 是這次不填;要永久移除請到「常用句與選項」頁。'),
    extraBox,
    h('div', { className: 'row' }, h('div', { className: 'grow' }, newField), addField));

  // ── 下次訪視、結案 ──
  const nvDate = h('input', { type: 'date', value: c.next_visit.date });
  nvDate.addEventListener('input', () => { c.next_visit.date = nvDate.value; });
  const nvTime = h('input', { type: 'text', inputMode: 'numeric', value: c.next_visit.time, placeholder: '例:1530 → 15:30', maxLength: 5 });
  nvTime.addEventListener('input', () => { c.next_visit.time = normalizeTime(nvTime.value); });
  nvTime.addEventListener('change', () => { nvTime.value = normalizeTime(nvTime.value); c.next_visit.time = nvTime.value; });
  const closeSum = textArea(c.close_summary, '結案報告:服務期間做了什麼、目標達成情形、結案原因與後續建議', (v) => { c.close_summary = v; });
  closeSum.rows = 4;
  const closeBox = field('結案報告 *', closeSum);
  closeBox.hidden = c.close_case !== true;
  const ack = h('input', { value: rec?.family_ack ?? '', placeholder: '案家確認人(姓名/關係)', lang: 'zh-TW' });
  const secNext = section('下次訪視與結案',
    h('div', { className: 'grid2' }, field('下次訪視日期', nvDate), field('時間', nvTime)),
    h('div', { className: 'grid2' }, field('是否結案', yesNo(c.close_case, (v) => { c.close_case = v; closeBox.hidden = v !== true; })), field('輔評', yesNo(c.aux_eval, (v) => { c.aux_eval = v; }))),
    closeBox,
    field('案家確認人', ack),
    h('p', { className: 'muted' }, '收據、契約書、簽名等文件請在照管系統上傳;本系統只保存紀錄內容。'));

  const secStaff = section('專業人員與申報',
    ...warnings,
    h('div', { className: 'grid2' }, field('服務代碼 *', code), field('地點', loc)),
    h('div', { className: 'grid2' }, field('服務人員 *', staffSel), field('申報年月 *(須晚於服務年月)', quota)));

  // ── 查核提醒(依照管查核常見不符合原因;不擋儲存) ──
  const prevForCheck = prev?.record ? { r: prev.record, c: prevCb } : null;
  const qBox = h('div');
  const paintQuality = (): void => {
    const list = cb04QualityWarnings({ executed_content: content.value, feedback: feedback.value }, c, prevForCheck);
    qBox.replaceChildren(list.length
      ? h('ul', { className: 'precautions' }, list.map((w) => h('li', null, w)))
      : h('p', { className: 'ok' }, '✓ 沒有發現查核常見問題'));
  };
  const secCheck = section('查核提醒', h('p', { className: 'muted' }, '依照管查核常見不符合原因檢查,只提醒、不擋儲存。'), qBox);

  const el = h('div', { className: 'cb04form' }, secStaff, secVisit, secGoals, secStatus, secContent, secLearn, secIv, secGuide, secExtra, secNext, secCheck);
  let qTimer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (): void => { clearTimeout(qTimer); qTimer = setTimeout(paintQuality, 300); };
  el.addEventListener('input', schedule);
  el.addEventListener('change', schedule);
  el.addEventListener('click', schedule);
  paintQuality();

  return {
    el,
    save: async () => {
      await svc.updateEncounter(e.id, { service_code: code.value || null, location: (loc.value || null) as Location | null });
      await svc.saveLtcRecord(e.id, {
        care_goal_id: null, goal_ids: goalBoxes.filter((b) => b.cb.checked).map((b) => b.cb.value),
        staff_id: staffSel.value || null, executed_content: content.value.trim() || null,
        completion: completion.trim() || null, feedback: feedback.value.trim() || null, quota_month: quota.value || null,
        // 附錄一欄位同步寫一份,讓摘要、Google Chat 範本、匯出等既有功能照常讀得到
        guide_targets: [gt.patient ? 'patient' : '', gt.family || gt.caregiver ? 'caregiver' : '', gt.other ? 'other' : ''].filter(Boolean).join(',') || null,
        caregiver_name: [gt.family_note.trim(), gt.caregiver ? '外看' : ''].filter(Boolean).join('、') || null,
        guide_other: gt.other ? (gt.other_note.trim() || null) : null,
        guidance_summary: c.guidance.trim() || null,
        assist_level: assist.value || null,
        review_last: [c.prev_guidance.trim(), c.guidance_effect ? `指導追蹤成效:${c.guidance_effect}` : ''].filter(Boolean).join('\n') || null,
        caution: caution.value.trim() || null,
        family_ack: ack.value.trim() || null,
        cb04: c,
      });
    },
    blanks: () => {
      const miss = cb04BlankFields({ executed_content: content.value, feedback: feedback.value, completion }, c);
      if (referralOverdue(c, e.service_date) && !c.delay_note.trim()) miss.push('照會逾時說明');
      if (!code.value) miss.unshift('服務代碼');
      if (!staffSel.value) miss.unshift('服務人員');
      return miss;
    },
  };
}

/** CB04 排版的唯讀內容(簽章後、歷程總覽、列印共用);copy 為 true 時每段附「複製」按鈕,方便貼到照管系統 */
export function cb04Readonly(e: Encounter, r: LtcRecord, opts: { copy: boolean; goalText?: string }): HTMLElement {
  const c = normalizeCb04(r.cb04);
  const box = h('div', { className: 'ro cb04ro' });
  const meta = [
    e.service_code ? `${e.service_code} ${LTC_CODES[e.service_code]?.name ?? ''}` : null,
    `服務日期 ${rocDate(e.service_date)} ${e.start_time}–${e.end_time}`,
    c.copay !== null ? `自付額 $${c.copay}` : null,
  ].filter(Boolean).join(' · ');
  box.append(h('div', { className: 'muted' }, meta));
  for (const s of cb04Sections(r, c)) {
    const btn = opts.copy
      ? h('button', { type: 'button', className: 'chip no-print', onclick: () => {
          void navigator.clipboard?.writeText(s.text).then(() => { btn!.textContent = '已複製'; setTimeout(() => { btn!.textContent = '複製'; }, 1200); });
        } }, '複製')
      : null;
    box.append(h('dt', null, s.label, btn ? ' ' : '', btn), h('dd', null, s.text, s.hint ? h('div', { className: 'muted' }, s.hint) : null));
  }
  if (opts.goalText) box.append(h('dt', null, '對應治療目標'), h('dd', null, opts.goalText));
  if (r.assist_level) box.append(h('dt', null, '協助程度'), h('dd', null, LTC_ASSIST[r.assist_level] ?? r.assist_level));
  if (r.caution) box.append(h('dt', null, '注意事項'), h('dd', null, r.caution));
  if (r.family_ack) box.append(h('dt', null, '案家確認人'), h('dd', null, r.family_ack));
  if (r.quota_month) box.append(h('dt', null, '申報年月'), h('dd', null, r.quota_month));
  return box;
}

const SEV = { error: '✗', warn: '⚠', notice: 'ℹ' } as const;

export function issueList(issues: PrecheckIssue[]): HTMLElement {
  if (issues.length === 0) return h('p', { className: 'ok' }, '✓ 預檢全部通過');
  return h('div', null, ...issues.map((i) => h('div', { className: `issue ${i.severity}` }, h('strong', null, `${SEV[i.severity]} #${i.check} ${CHECK_NAMES[i.check] ?? ''}`), h('div', null, i.message))));
}

/** 簽章後:紀錄內容、預檢、上傳(標記 FA100)與申報狀態追蹤 */
export async function ltcLockedCard(ctx: ViewCtx, p: Patient, e: Encounter, isLatest: boolean): Promise<HTMLElement> {
  const { svc } = ctx;
  const rec = await svc.getLtcRecord(e.id);
  const allGoals = await svc.listGoals(p.id);
  const goalDesc = goalIdsOf(rec).map((id) => allGoals.find((g) => g.id === id)?.description).filter(Boolean).join('、');
  const staff = rec?.staff_id ? (await svc.listLtc('ltc_staff')).find((s) => s.id === rec.staff_id) : undefined;
  const msg = h('div');
  const run = async (fn: () => Promise<unknown>): Promise<void> => {
    msg.replaceChildren();
    try {
      await fn();
      void ctx.doSync();
      await ctx.render();
    } catch (err) {
      msg.replaceChildren(ctx.errorBox(ctx.describeError(err)));
    }
  };

  const card = h('div', { className: 'card' }, h('h2', null, rec?.cb04 ? '服務紀錄(CB04 排版)' : '長照服務紀錄'));
  const row = (k: string, v: string | null | undefined): HTMLElement | '' => (v ? h('div', null, h('span', { className: 'muted' }, `${k}:`), v) : '');
  if (rec?.cb04) {
    card.append(
      row('服務人員', staff ? `${staff.name}(Level ${staff.ltc_level})` : null),
      h('p', { className: 'muted no-print' }, '每段旁的「複製」可把內容貼到照管系統對應欄位。'),
      cb04Readonly(e, rec, { copy: true, goalText: goalDesc || undefined }),
    );
  } else {
    card.append(
      row('服務代碼', e.service_code ? `${e.service_code} ${LTC_CODES[e.service_code]?.name ?? ''}` : null),
      row('服務人員', staff ? `${staff.name}(Level ${staff.ltc_level})` : null),
      row('照顧目標', goalDesc),
      row('服務指導對象', legacyGuideTargetText(rec)),
      row('回顧上次介入成效', rec?.review_last),
      row('服務內容', rec?.executed_content),
      row('協助程度', rec?.assist_level ? LTC_ASSIST[rec.assist_level] : null),
      row('指導建議摘要', rec?.guidance_summary),
      row('注意事項', rec?.caution),
      row('完成度', rec?.completion), row('回饋', rec?.feedback), row('案家確認人', rec?.family_ack), row('申報年月', rec?.quota_month),
    );
  }

  if (!isLatest) {
    card.append(h('p', { className: 'muted' }, '這是已被取代的舊版本,僅供查閱。'));
    return card;
  }

  if (e.status === 'signed') {
    const { issues } = await svc.runPrecheck({ encounterIds: [e.id] });
    const blocked = blockedIds(issues).size > 0;
    const dl = deadlines([{ encounter: e, record: rec }], todayTaipei())[0];
    card.append(
      h('h2', null, '上傳前預檢'),
      issueList(issues),
      dl ? h('p', { className: 'muted' }, `6 個月死線:${dl.deadline}(剩 ${dl.days_left} 天)`) : '',
      h('div', { className: 'row' },
        h('button', { className: 'primary', disabled: blocked, onclick: () => { if (confirm('確定標記為「已上傳 FA100」?\n標記後內容不可直接修改。')) void run(() => svc.markSubmitted([e.id])); } }, blocked ? '預檢未通過,無法標記上傳' : '標記為已上傳(FA100)')),
      h('p', { className: 'muted' }, '本系統不會自動上傳到照管系統;請先在照管系統完成上傳,再回來標記。'),
    );
  } else if (e.status === 'submitted' && rec) {
    const s = rec.submission_status;
    const next = SUBMISSION_STATUS[s + 1];
    card.append(
      h('h2', null, '申報狀態'),
      h('p', null, h('span', { className: 'badge submitted' }, `${s}・${SUBMISSION_STATUS[s]}`), canCorrect(s) ? h('span', { className: 'muted' }, ' 目前可修正') : h('span', { className: 'muted' }, s === 6 ? ' 已結案' : ' 狀態 2 之後須洽縣市承辦退件才能修正')),
      h('ol', { className: 'steps' }, SUBMISSION_STATUS.map((n, i) => h('li', { className: i < s ? 'done' : i === s ? 'cur' : '' }, `${i} ${n}`))),
      h('div', { className: 'row' },
        next && canTransition(s, s + 1) ? h('button', { className: 'primary', onclick: () => void run(() => ctx.svc.advanceSubmission(e.id, s + 1)) }, `照管系統已進到「${next}」`) : '',
        canTransition(s, 1) ? h('button', { className: 'danger', onclick: () => { if (confirm('縣市承辦已退件?狀態將回到 1(待通知收件),之後可建立新版本修正。')) void run(() => ctx.svc.advanceSubmission(e.id, 1)); } }, '縣市承辦已退件') : ''),
    );
  }
  card.append(msg);
  return card;
}

