// 長照申報紀錄:填寫表單(草稿)與簽章後的預檢、上傳、申報狀態追蹤。
// 畫面含個案姓名與服務內容,不寫 log。
import { ASSIST_LEVELS, GOAL_TERMS, GUIDE_TARGETS, LTC_CODES, LTC_CODE_LIST, SUBMISSION_STATUS, goalIdsOf, guideTargetText, visitNumber, canCorrect, canTransition, deadlines, blockedIds, type PrecheckIssue, CHECK_NAMES } from '../shared/ltc';
import type { Encounter, Location, Patient } from '../shared/schema';
import { todayTaipei } from '../shared/time';
import { h } from './dom';
import { appendPhrase } from './phrases';
import type { ViewCtx } from './schedule';

const LOC: Record<Location, string> = { home: '居家', facility: '機構', community: '社區' };

export interface LtcDraftForm {
  el: HTMLElement;
  /** 儲存服務代碼/地點與長照申報欄位 */
  save(): Promise<void>;
}

const field = (label: string, ...els: (Node | null)[]): HTMLElement => h('div', null, h('label', { className: 'f' }, label), ...els);

// 常用句(點一下加入,可再修改)。只是文字片段,不做任何判讀。
const CONTENT_CHIPS = ['評估個案目前能力與居家環境', '與個案、案家討論最希望達成的事', '床↔輪椅移位訓練', '坐站訓練', '室內步行訓練', '上下樓梯訓練', '平衡訓練', '如廁動作訓練', '穿脫衣褲訓練', '肌力訓練', '關節活動度運動', '輔具使用訓練', '翻身與床上移動訓練', '跌倒預防衛教'];
const GUIDE_CHIPS = ['指導照顧者轉位技巧與安全扶持位置', '指導照顧者陪同步行時站在患側後方', '教導每日居家運動(內容與次數見居家運動單)', '建議使用助行器/四腳拐', '建議浴室加裝扶手與止滑墊', '建議床邊加裝扶手、調整床高', '建議移除走道障礙物與電線', '提醒起身先坐穩再站起', '已拍示範影片傳給照顧者', '請照顧者記錄每日練習次數'];

function chips(target: HTMLTextAreaElement | HTMLInputElement, list: readonly string[]): HTMLElement {
  return h('div', { className: 'chips phr' }, ...list.map((t) => h('button', { type: 'button', className: 'chip', onclick: () => { target.value = appendPhrase(target.value, t); target.dispatchEvent(new Event('input', { bubbles: true })); } }, t)));
}

export async function ltcDraftForm(ctx: ViewCtx, p: Patient, e: Encounter): Promise<LtcDraftForm> {
  const { svc } = ctx;
  const rec = await svc.getLtcRecord(e.id);
  const goals = await svc.listGoals(p.id);
  const staff = await svc.listLtc('ltc_staff');

  const code = h('select', null, h('option', { value: '' }, '選擇服務代碼…'), LTC_CODE_LIST.map((c) => h('option', { value: c }, `${c} ${LTC_CODES[c]!.name}`)));
  code.value = e.service_code ?? '';
  const loc = h('select', null, (['home', 'facility', 'community'] as Location[]).map((l) => h('option', { value: l }, LOC[l])));
  loc.value = e.location ?? 'home';
  const staffSel = h('select', null, h('option', { value: '' }, staff.length ? '選擇服務人員…' : '尚未建立人員資料'), staff.map((s) => h('option', { value: s.id }, `${s.name}(Level ${s.ltc_level})`)));
  staffSel.value = rec?.staff_id ?? (staff.length === 1 ? (staff[0]?.id ?? '') : '');
  // 照顧目標可複選:一次服務常同時處理好幾個目標
  const picked = new Set(goalIdsOf(rec));
  const goalBoxes = goals.map((g) => {
    const cb = h('input', { type: 'checkbox', value: g.id, checked: picked.has(g.id) });
    return { cb, el: h('label', { className: 'goalpick' }, cb, ` ${g.description}`) };
  });
  const goal = h('div', { className: 'goalpicks' }, ...(goalBoxes.length ? goalBoxes.map((b) => b.el) : [h('span', { className: 'muted' }, '此個案尚未設定目標')]),
    h('a', { href: `#/patient/${p.id}`, className: 'muted' }, '到個案頁新增目標'));
  // 第幾次服務、上次的指導建議(回顧上次介入成效用)
  const allEnc = await svc.listEncounters(p.id);
  const plan = (await svc.listLtc('ltc_plans')).find((x) => x.patient_id === p.id && x.status === 'active' && x.start_date <= e.service_date && x.end_date >= e.service_date);
  const superseded = new Set(allEnc.map((x) => x.supersedes_id).filter(Boolean));
  const prevEnc = allEnc.filter((x) => x.track === 'ltc' && x.id !== e.id && x.id !== e.supersedes_id && !superseded.has(x.id) && x.signed_at && `${x.service_date} ${x.start_time}` < `${e.service_date} ${e.start_time}`)
    .sort((a, b) => `${b.service_date} ${b.start_time}`.localeCompare(`${a.service_date} ${a.start_time}`))[0];
  const prevRec = prevEnc ? await svc.getLtcRecord(prevEnc.id) : null;
  const visitInfo = h('p', { className: 'muted' });
  const refreshVisit = (): void => {
    visitInfo.textContent = code.value ? `本次為 ${code.value} 第 ${visitNumber(allEnc, { ...e, service_code: code.value }, plan?.start_date ?? null)} 次服務${plan ? `(計畫 ${plan.start_date} 起)` : ''};依指引同一目標以 12 次、6 個月內為原則。` : '';
  };
  code.addEventListener('change', refreshVisit);
  refreshVisit();

  // 服務指導對象
  const targets = new Set((rec?.guide_targets ?? '').split(',').filter(Boolean));
  const targetBoxes = Object.entries(GUIDE_TARGETS).map(([k, label]) => {
    const cb = h('input', { type: 'checkbox', value: k, checked: targets.has(k) });
    return { cb, el: h('label', { className: 'goalpick' }, cb, ` ${label}`) };
  });
  const caregiverIn = h('input', { value: rec?.caregiver_name ?? prevRec?.caregiver_name ?? '', placeholder: '照顧者姓名/關係(例:女兒 王小美)', lang: 'zh-TW' });
  const otherIn = h('input', { value: rec?.guide_other ?? '', placeholder: '其他對象說明', lang: 'zh-TW' });
  const assist = h('select', null, h('option', { value: '' }, '選擇協助程度…'), Object.entries(ASSIST_LEVELS).map(([k, v]) => h('option', { value: k }, v)));
  assist.value = rec?.assist_level ?? '';

  const content = h('textarea', { value: rec?.executed_content ?? '', placeholder: '本次服務內容(做了哪些評估與訓練)', lang: 'zh-TW', rows: 3 });
  const guidance = h('textarea', { value: rec?.guidance_summary ?? '', placeholder: '給個案/照顧者的指導與建議(輔具、環境、居家練習)', lang: 'zh-TW', rows: 3 });
  const review = h('textarea', { value: rec?.review_last ?? '', placeholder: '案家這段期間的執行情形、和上次比較、遇到的阻礙', lang: 'zh-TW', rows: 2 });
  const caution = h('input', { value: rec?.caution ?? '', placeholder: '注意事項(例:血壓高於 160 先休息)', lang: 'zh-TW' });
  const completion = h('input', { value: rec?.completion ?? '', placeholder: '完成度,例:完成 80%', lang: 'zh-TW' });
  const feedback = h('input', { value: rec?.feedback ?? '', placeholder: '個案/家屬回饋(選填)', lang: 'zh-TW' });
  const ack = h('input', { value: rec?.family_ack ?? '', placeholder: '案家確認人(姓名/關係)', lang: 'zh-TW' });
  const quota = h('input', { type: 'month', value: rec?.quota_month ?? svc.defaultQuotaMonth(e.service_date) });

  const warnings: (HTMLElement | string)[] = [];
  if (staff.length === 0) warnings.push(h('p', { className: 'precautions' }, '尚未建立服務人員資料,預檢「人員資格」會無法通過。請到「長照核銷 → 設定」新增。'));
  if (goals.length === 0) warnings.push(h('p', { className: 'precautions' }, '此個案尚未設定治療目標,長照紀錄需要選擇照顧目標。請到個案頁「治療目標」新增。'));

  const goalLabel = (g: { description: string; term?: string | null }): string => (g.term && GOAL_TERMS[g.term] ? `[${GOAL_TERMS[g.term]}] ${g.description}` : g.description);
  goalBoxes.forEach((b, i) => { const g = goals[i]; if (g) b.el.lastChild!.textContent = ` ${goalLabel(g)}`; });

  const el = h('div', { className: 'card' },
    h('h2', null, '長照服務紀錄'),
    h('p', { className: 'muted' }, '欄位依衛福部「長照專業服務操作指引」附錄一服務紀錄表。'),
    ...warnings,
    h('div', { className: 'grid2' }, field('服務代碼 *', code), field('地點', loc)),
    visitInfo,
    h('div', { className: 'grid2' }, field('服務人員 *', staffSel), field('申報年月 *(須晚於服務年月)', quota)),
    field('照顧目標 *(可複選)', goal),
    field('服務指導對象', h('div', { className: 'goalpicks two' }, ...targetBoxes.map((b) => b.el)), caregiverIn, otherIn),
    prevRec?.guidance_summary ? h('div', { className: 'ref' }, h('strong', null, `上次(${prevEnc?.service_date})指導建議:`), prevRec.guidance_summary) : null,
    field('回顧上次介入成效', review),
    field('本次服務內容 *', content, chips(content, CONTENT_CHIPS)),
    field('目標活動的協助程度', assist),
    field('指導建議摘要 *(照管平台 C 碼必填)', guidance, chips(guidance, GUIDE_CHIPS)),
    field('注意事項', caution),
    h('div', { className: 'grid2' }, field('完成度 *', completion), field('回饋', feedback)),
    field('案家確認人', ack),
  );

  return {
    el,
    save: async () => {
      await svc.updateEncounter(e.id, { service_code: code.value || null, location: (loc.value || null) as Location | null });
      await svc.saveLtcRecord(e.id, {
        care_goal_id: null, goal_ids: goalBoxes.filter((b) => b.cb.checked).map((b) => b.cb.value), staff_id: staffSel.value || null, executed_content: content.value.trim() || null,
        completion: completion.value.trim() || null, feedback: feedback.value.trim() || null, quota_month: quota.value || null,
        guide_targets: targetBoxes.filter((b) => b.cb.checked).map((b) => b.cb.value).join(',') || null,
        caregiver_name: caregiverIn.value.trim() || null, guide_other: otherIn.value.trim() || null,
        guidance_summary: guidance.value.trim() || null, assist_level: assist.value || null,
        review_last: review.value.trim() || null, caution: caution.value.trim() || null, family_ack: ack.value.trim() || null,
      });
    },
  };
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

  const card = h('div', { className: 'card' }, h('h2', null, '長照服務紀錄'));
  const row = (k: string, v: string | null | undefined): HTMLElement | '' => (v ? h('div', null, h('span', { className: 'muted' }, `${k}:`), v) : '');
  card.append(
    row('服務代碼', e.service_code ? `${e.service_code} ${LTC_CODES[e.service_code]?.name ?? ''}` : null),
    row('服務人員', staff ? `${staff.name}(Level ${staff.ltc_level})` : null),
    row('照顧目標', goalDesc),
    row('服務指導對象', guideTargetText(rec)),
    row('回顧上次介入成效', rec?.review_last),
    row('服務內容', rec?.executed_content),
    row('協助程度', rec?.assist_level ? ASSIST_LEVELS[rec.assist_level] : null),
    row('指導建議摘要', rec?.guidance_summary),
    row('注意事項', rec?.caution),
    row('完成度', rec?.completion), row('回饋', rec?.feedback), row('案家確認人', rec?.family_ack), row('申報年月', rec?.quota_month),
  );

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

