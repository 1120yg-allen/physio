// 進度報告/結案摘要(規格外新增,使用者同意):給醫師、家屬或個管的一頁式摘要。
// 只彙整已簽章紀錄的數字與治療師自己寫的文字,不做判讀、不給建議。
// 內容為特種個資:只在畫面顯示或由使用者自行列印,不寫 log、不上傳。
import { ageOn } from '../shared/norms';
import { examFirstLast, fmtDiff, inRange, interventionCounts, numberFirstLast, type FirstLast } from '../shared/report';
import type { Encounter, Exercise, TestDef } from '../shared/schema';
import { examHistory, type SoapContent } from '../shared/soap';
import { todayTaipei } from '../shared/time';
import { goalProgressFor, testsUsedBy, trendFor } from '../shared/trend';
import { DomainError } from '../shared/validate';
import { getIssuer } from './billing';
import { h } from './dom';
import type { ViewCtx } from './schedule';

const KIND = { progress: '進度報告', discharge: '結案摘要' } as const;
type Kind = keyof typeof KIND;
const TRACK_P = { self_pay: '自費', ltc: '長照', both: '自費+長照' } as const;

interface Visit { enc: Encounter; content: SoapContent | null }

function firstLastTable(head: string, rows: FirstLast<string>[]): HTMLElement {
  return h('div', { className: 'tblwrap' }, h('table', { className: 'tbl exam' },
    h('tr', null, h('th', null, head), h('th', null, '第一次'), h('th', null, '最近一次')),
    rows.map((r) => h('tr', null, h('td', null, r.label), h('td', null, `${r.first}(${r.firstDate.slice(5)})`), h('td', null, r.last === null ? '–' : `${r.last}(${(r.lastDate ?? '').slice(5)})`)))));
}

export async function viewReport(ctx: ViewCtx, patientId: string): Promise<void> {
  const { svc } = ctx;
  const p = await svc.getPatient(patientId);
  if (!p) throw new DomainError('not_found', '找不到個案');
  const tests: TestDef[] = await svc.listTests();
  const exercises: Exercise[] = await svc.listExercises();
  const exName = (id: string): string => exercises.find((e) => e.id === id)?.name ?? id;
  const goals = await svc.listGoals(patientId);
  const intake = await svc.latestIntake(patientId);
  const repo = (svc as unknown as { repo: Parameters<typeof trendFor>[0] }).repo;

  // 每條版本鏈取最新版本;只收已簽章(含已申報)的紀錄
  const all = await svc.listEncounters(patientId);
  const visits: Visit[] = [];
  for (const rt of all.filter((e) => e.supersedes_id === null)) {
    const chain = await svc.versionChain(rt.id);
    const latest = chain[chain.length - 1] as Encounter;
    if (latest.status === 'draft') continue;
    visits.push({ enc: latest, content: latest.track === 'self_pay' ? await svc.getSoapContent(latest.id) : null });
  }
  visits.sort((a, b) => a.enc.service_date.localeCompare(b.enc.service_date) || a.enc.start_time.localeCompare(b.enc.start_time));
  const drafts = all.filter((e) => e.status === 'draft').length;

  // ── 報告設定(不列印) ──
  const kindSel = h('select', null, h('option', { value: 'progress' }, KIND.progress), h('option', { value: 'discharge' }, KIND.discharge));
  if (p.archived_at) kindSel.value = 'discharge';
  const fromIn = h('input', { type: 'date', value: visits[0]?.enc.service_date ?? '' });
  const toIn = h('input', { type: 'date', value: todayTaipei() });
  const toWhom = h('input', { placeholder: '例:○○醫院復健科 王醫師;家屬', lang: 'zh-TW' });
  const extra = h('textarea', { rows: 4, lang: 'zh-TW', placeholder: '想補充給對方的話(例:建議持續居家運動、下次回診可評估…)。只印在這份報告上,不會儲存。' });
  const out = h('div');
  const f = (label: string, el: Node): HTMLElement => h('div', null, h('label', { className: 'f' }, label), el);

  const render = async (): Promise<void> => {
    const kind = kindSel.value as Kind;
    const from = fromIn.value;
    const to = toIn.value;
    const inR = visits.filter((v) => inRange(v.enc.service_date, from, to));
    const soap = inR.filter((v): v is Visit & { content: SoapContent } => v.content !== null);
    const issuer = getIssuer();
    const age = ageOn(p.birth_date, to || todayTaipei());
    const sections: (HTMLElement | null)[] = [];
    const sec = (title: string, ...kids: (Node | string | null)[]): HTMLElement => h('div', { className: 'card' }, h('h2', null, title), ...kids);

    // 診斷與目標
    if (intake) {
      const dx = intake.diagnoses.items.map((d) => [d.code, d.label].filter(Boolean).join(' ')).filter(Boolean).join('、');
      const kv = (k: string, v: string | null): HTMLElement | null => (v ? h('p', null, h('strong', null, `${k}:`), v) : null);
      sections.push(sec('診斷與問題', kv('診斷', dx || null), kv('主要問題', intake.problems), kv('個案/家屬目標', intake.patient_goals)));
    }

    // 測驗結果(含疼痛 NPRS)
    const measureRows: (FirstLast<number> & { diff: number | null; unit: string })[] = [];
    const nprs = numberFirstLast('疼痛 NPRS', soap.filter((v) => v.content.subjective.nprs.score !== null).map((v) => ({ date: v.enc.service_date, value: v.content.subjective.nprs.score as number })));
    if (nprs) measureRows.push({ ...nprs, unit: '/10' });
    for (const tid of await testsUsedBy(repo, patientId)) {
      const t = tests.find((x) => x.id === tid);
      if (!t) continue;
      const pts = (await trendFor(repo, patientId, tid)).filter((x) => inRange(x.date, from, to) && inR.some((v) => v.enc.id === x.encounter_id));
      const r = numberFirstLast(t.name, pts);
      if (r) measureRows.push({ ...r, unit: t.unit });
    }
    if (measureRows.length) {
      sections.push(sec('測驗結果',
        h('div', { className: 'tblwrap' }, h('table', { className: 'tbl exam' },
          h('tr', null, h('th', null, '項目'), h('th', null, '第一次'), h('th', null, '最近一次'), h('th', null, '差值')),
          measureRows.map((r) => h('tr', null, h('td', null, `${r.label}(${r.unit})`), h('td', null, `${r.first}(${r.firstDate.slice(5)})`), h('td', null, r.last === null ? '–' : `${r.last}(${(r.lastDate ?? '').slice(5)})`), h('td', null, fmtDiff(r.diff)))))),
        h('p', { className: 'muted' }, '差值 = 最近一次 − 第一次;數值方向的意義依各測驗而定。')));
    }

    // 治療目標
    if (goals.length) {
      const rows: HTMLElement[] = [];
      for (const g of goals) {
        const { current, pct } = await goalProgressFor(repo, g);
        rows.push(h('tr', null, h('td', null, g.description), h('td', null, `${g.baseline_value ?? '–'}`), h('td', null, `${current ?? '–'}`), h('td', null, `${g.target_value ?? '–'}`), h('td', null, pct === null ? '–' : `${pct}%`)));
      }
      sections.push(sec('治療目標', h('div', { className: 'tblwrap' }, h('table', { className: 'tbl exam' },
        h('tr', null, h('th', null, '目標'), h('th', null, '基準'), h('th', null, '目前'), h('th', null, '目標值'), h('th', null, '達成')), ...rows))));
    }

    // 理學檢查第一次 vs 最近一次
    const exam = examHistory(soap.map((v) => ({ date: v.enc.service_date, content: v.content })));
    const rom = examFirstLast(exam.dates, exam.rom);
    const mmt = examFirstLast(exam.dates, exam.mmt);
    if (rom.length || mmt.length) {
      sections.push(sec('理學檢查',
        rom.length ? firstLastTable('關節活動度', rom) : null,
        mmt.length ? firstLastTable('徒手肌力(MMT)', mmt) : null,
        h('p', { className: 'muted' }, '角度單位為度;* 為測量時疼痛。')));
    }

    // 介入與居家運動
    const ints = interventionCounts(soap.map((v) => v.content), exName);
    const last = soap[soap.length - 1]?.content ?? null;
    const hep = last?.plan.hep.map((i) => exName(i.item_id)) ?? [];
    if (ints.length || hep.length) {
      sections.push(sec('治療內容',
        ints.length ? h('p', null, h('strong', null, '期間內的介入:'), ints.slice(0, 12).map((i) => `${i.name}(${i.count} 次)`).join('、')) : null,
        hep.length ? h('p', null, h('strong', null, '目前居家運動:'), hep.join('、')) : null));
    }

    // 治療師最近一次的評估與計畫(原文)
    if (last && (last.assessment.clinical_reasoning || last.plan.next_focus || last.plan.referral || last.plan.frequency_change)) {
      const kv = (k: string, v: string | null): HTMLElement | null => (v ? h('p', null, h('strong', null, `${k}:`), v) : null);
      sections.push(sec(`治療師評估(${soap[soap.length - 1]?.enc.service_date ?? ''})`,
        kv('評估', last.assessment.clinical_reasoning), kv('後續重點', last.plan.next_focus), kv('頻率調整', last.plan.frequency_change), kv('轉介/照會', last.plan.referral)));
    }

    if (extra.value.trim()) sections.push(sec('補充說明', h('p', { className: 'prewrap' }, extra.value.trim())));

    const ltcCount = inR.filter((v) => v.enc.track === 'ltc').length;
    out.replaceChildren(
      h('div', { className: 'print-title' },
        issuer.name ? h('div', null, [issuer.name, issuer.address, issuer.phone].filter(Boolean).join('・')) : null,
        h('h1', null, `物理治療${KIND[kind]}`),
        toWhom.value.trim() ? h('div', null, `致:${toWhom.value.trim()}`) : null),
      h('div', { className: 'card' },
        h('h2', null, p.name),
        h('div', { className: 'muted' }, [p.gender === 'male' ? '男' : p.gender === 'female' ? '女' : null, `${age} 歲`, TRACK_P[p.track], p.ltc_level ? `長照等級 ${p.ltc_level}` : null].filter(Boolean).join(' · ')),
        h('p', null, `報告期間 ${from || '—'} 至 ${to || '—'};服務 ${inR.length} 次${ltcCount ? `(其中長照 ${ltcCount} 次)` : ''}${kind === 'discharge' && p.archived_at ? `;結案日 ${p.archived_at.slice(0, 10)}` : ''}`)),
      ...(inR.length === 0 ? [h('p', { className: 'muted' }, '此期間沒有已簽章的紀錄。')] : sections.filter((x): x is HTMLElement => x !== null)),
      h('div', { className: 'card print-sign' },
        h('p', null, `物理治療師:${issuer.therapist || '＿＿＿＿＿＿'}${issuer.license ? `(證書字號 ${issuer.license})` : ''}`),
        h('p', null, `簽章:＿＿＿＿＿＿＿＿　　日期:${todayTaipei()}`),
        h('p', { className: 'muted' }, '本報告由已簽章的服務紀錄彙整,數值為測量結果原值。')));
    document.title = `${p.name}-${KIND[kind]}-${todayTaipei()}`;
  };

  for (const el of [kindSel, fromIn, toIn]) el.addEventListener('change', () => void render());
  for (const el of [toWhom, extra]) el.addEventListener('input', () => void render());

  ctx.layout(`${p.name} 報告`, [
    h('div', { className: 'card no-print' },
      h('div', { className: 'grid2' }, f('報告類型', kindSel), f('給誰(選填)', toWhom)),
      h('div', { className: 'grid2' }, f('期間起', fromIn), f('期間迄', toIn)),
      f('補充說明(選填)', extra),
      drafts ? h('p', { className: 'muted' }, `有 ${drafts} 筆草稿未簽章,不會列入報告。`) : null,
      h('p', { className: 'precautions' }, '報告含個案病歷資料,交付前請確認對方有權取得。'),
      h('div', { className: 'row' }, h('button', { className: 'primary', onclick: () => window.print() }, '🖨 列印 / 另存為 PDF'), h('a', { className: 'btn', href: `#/patient/${patientId}` }, '返回'))),
    out,
  ], `#/patient/${patientId}`);
  await render();
  await ctx.refreshStatus();
}
