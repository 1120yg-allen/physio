import { describe, expect, it } from 'vitest';
import { SqliteRepo } from '../src/server/db';
import { acceptRowOrThrow } from '../src/shared/rules';
import { emptySoap, examHistory, mmtText, parseSoap, prefillFromPrevious, romText, soapMissing, type SoapContent } from '../src/shared/soap';
import { newIdb, newService, newSqlite, patientInput } from './helpers';

function withExam(fill: (c: SoapContent) => void): SoapContent {
  const c = emptySoap();
  fill(c);
  return c;
}

describe('SOAP 擴充:疼痛描述、ROM、MMT、步態、平衡', () => {
  it('舊紀錄讀入時自動補上新欄位(相容)', () => {
    const c = parseSoap({ subjective: { chief_complaint: '膝痛', nprs: { score: 5, site: ['r_knee'] } }, objective: { interventions: [] }, assessment: null, plan: null });
    expect(c.subjective.pain_detail).toEqual({ quality: [], aggravating: '', easing: '', pattern: '' });
    expect(c.objective).toMatchObject({ rom: [], mmt: [], gait: '', balance: '' });
  });

  it('快速模式帶入上次量過的項目,但數值清空(舊值不冒充新值)', () => {
    const prev = withExam((c) => {
      c.objective.rom.push({ joint: 'knee', motion: '屈曲', mode: 'A', left: 120, right: 95, mid: null, pain: true });
      c.objective.mmt.push({ muscle: '膝伸肌(股四頭肌)', left: '5', right: '4-' });
    });
    const next = prefillFromPrevious(prev);
    expect(next.objective.rom).toEqual([{ joint: 'knee', motion: '屈曲', mode: 'A', left: null, right: null, mid: null, pain: false }]);
    expect(next.objective.mmt).toEqual([{ muscle: '膝伸肌(股四頭肌)', left: null, right: null }]);
  });

  it('簽章最低條件:有數值的 ROM/MMT 或步態/平衡描述可算 O 段一項;空列不算', () => {
    const base = (f: (c: SoapContent) => void): string[] => soapMissing(withExam((c) => { c.subjective.chief_complaint = '膝痛'; f(c); }));
    expect(base(() => undefined)).toEqual(['介入、測驗或觀察(至少一項)']);
    expect(base((c) => c.objective.rom.push({ joint: 'knee', motion: '屈曲', mode: 'A', left: null, right: null, mid: null, pain: false }))).toHaveLength(1);
    expect(base((c) => c.objective.rom.push({ joint: 'knee', motion: '屈曲', mode: 'A', left: null, right: 95, mid: null, pain: false }))).toEqual([]);
    expect(base((c) => c.objective.mmt.push({ muscle: '髖外展肌', left: '4', right: null }))).toEqual([]);
    expect(base((c) => { c.objective.gait = '右側減痛步態'; })).toEqual([]);
  });

  it('顯示文字', () => {
    expect(romText({ joint: 'knee', motion: '屈曲', mode: 'P', left: 120, right: 95, mid: null, pain: true })).toBe('膝 屈曲(PROM)左 120° 右 95°(疼痛)');
    expect(romText({ joint: 'neck', motion: '左旋轉', mode: 'A', left: null, right: null, mid: 60, pain: false })).toBe('頸 左旋轉(AROM)60°');
    expect(mmtText({ muscle: '髖外展肌', left: '4', right: null })).toBe('髖外展肌 左 4 右 –');
  });

  it('歷次理學檢查對照表:依項目與側別成列、日期為欄,未測為 null', () => {
    const v1 = withExam((c) => {
      c.objective.rom.push({ joint: 'knee', motion: '屈曲', mode: 'A', left: 120, right: 90, mid: null, pain: true });
      c.objective.mmt.push({ muscle: '髖外展肌', left: '4', right: '3+' });
    });
    const v2 = withExam((c) => c.objective.rom.push({ joint: 'knee', motion: '屈曲', mode: 'A', left: null, right: 100, mid: null, pain: false }));
    const none = emptySoap();
    const t = examHistory([{ date: '2026-10-01', content: v1 }, { date: '2026-10-05', content: none }, { date: '2026-10-08', content: v2 }]);
    expect(t.dates).toEqual(['2026-10-01', '2026-10-08']);
    expect(t.rom).toEqual([
      { label: '膝 屈曲(AROM)左', values: ['120°*', null] },
      { label: '膝 屈曲(AROM)右', values: ['90°*', '100°'] },
    ]);
    expect(t.mmt).toEqual([{ label: '髖外展肌 左', values: ['4', null] }, { label: '髖外展肌 右', values: ['3+', null] }]);
  });
});

const backends = [{ name: 'sqlite', make: async () => newSqlite() }, { name: 'indexeddb', make: newIdb }];

describe.each(backends)('初評資料($name)', ({ make }) => {
  it('每次更新新增一筆、最新為準;不可修改', async () => {
    const h = await make();
    const svc = newService(h.repo);
    const p = await svc.createPatient(patientInput);
    expect(await svc.latestIntake(p.id)).toBeNull();
    const a = await svc.saveIntake(p.id, { recorded_on: '2026-10-01', diagnoses: { items: [{ code: 'm17.11', label: ' 右膝退化性關節炎 ' }, { code: '', label: '' }] }, problems: '上下樓梯痛', falls: '  ' });
    expect(a.diagnoses.items).toEqual([{ code: 'M17.11', label: '右膝退化性關節炎' }]);
    expect(a.falls).toBeNull();
    const b = await svc.saveIntake(p.id, { recorded_on: '2026-11-01', diagnoses: a.diagnoses, problems: '步行耐力下降' });
    expect((await svc.latestIntake(p.id))?.id).toBe(b.id);
    expect((await svc.listIntakes(p.id)).map((x) => x.recorded_on)).toEqual(['2026-11-01', '2026-10-01']);
    await expect(acceptRowOrThrow(h.repo, 'intakes', { ...a, problems: '改寫', updated_at: '2099-01-01T00:00:00.000+08:00' })).rejects.toThrow('不可修改');
    await expect(svc.saveIntake('no-such', { diagnoses: { items: [] } })).rejects.toThrow('個案不存在');
    h.close();
  });
});

describe('初評資料:SQLite 第二道防線', () => {
  it('直接改、刪都會被觸發器擋下', async () => {
    const repo = new SqliteRepo(':memory:');
    const svc = newService(repo);
    const p = await svc.createPatient(patientInput);
    const a = await svc.saveIntake(p.id, { diagnoses: { items: [] }, problems: '膝痛' });
    expect(() => repo.db.prepare("UPDATE intakes SET problems = 'x' WHERE id = ?").run(a.id)).toThrow('不可修改');
    expect(() => repo.db.prepare('DELETE FROM intakes WHERE id = ?').run(a.id)).toThrow('不可刪除');
  });
});

describe('時間顯示', () => {
  it('伺服器見證時間(UTC)與本機時間戳都顯示為台北時間', async () => {
    const { fmtTs } = await import('../src/client/witness');
    expect(fmtTs('2026-12-03T15:51:43.782Z')).toBe('2026-12-03 23:51:43');
    expect(fmtTs('2026-12-03T23:51:41.997+08:00')).toBe('2026-12-03 23:51:41');
    expect(fmtTs('不是時間')).toBe('不是時間');
  });
});
