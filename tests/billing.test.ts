import { describe, expect, it } from 'vitest';
import { SqliteRepo } from '../src/server/db';
import { handleSync } from '../src/server/app';
import { effectiveVisits, monthStats, recentMonths, stampTaxFor } from '../src/shared/stats';
import type { Repo } from '../src/shared/repo';
import { newIdb, newService, newSqlite, patientInput } from './helpers';

const backends = [{ name: 'sqlite', make: async () => newSqlite() }, { name: 'indexeddb', make: newIdb }];

async function setup(repo: Repo) {
  const svc = newService(repo);
  const p = await svc.createPatient({ ...patientInput, track: 'both', ltc_level: 4 });
  const self = await svc.createEncounter({ patient_id: p.id, track: 'self_pay', service_date: '2026-10-18', start_time: '14:00', end_time: '14:45' });
  const ltc = await svc.createEncounter({ patient_id: p.id, track: 'ltc', service_date: '2026-10-19', start_time: '14:00', end_time: '14:45' });
  return { svc, p, self, ltc };
}

describe.each(backends)('自費收據($name)', ({ make }) => {
  it('自動編號、試算印花稅;明細加總須等於總額', async () => {
    const h = await make();
    const { svc, p, self } = await setup(h.repo);
    const r1 = await svc.createReceipt({ patient_id: p.id, encounter_id: self.id, kind: 'receipt', issued_on: '2026-10-18', lines: [{ desc: '居家物理治療', amount: 2000 }, { desc: '交通費', amount: 300 }], method: 'cash' });
    expect(r1).toMatchObject({ number: '2026-0001', amount: 2300, stamp_tax: 9, status: 'issued' });
    const r2 = await svc.createReceipt({ patient_id: p.id, kind: 'receipt', issued_on: '2026-11-01', lines: [{ desc: '課程', amount: 1200 }], method: 'transfer' });
    expect(r2.number).toBe('2026-0002');
    expect((await svc.createReceipt({ patient_id: p.id, kind: 'receipt', issued_on: '2027-01-02', lines: [{ desc: '治療', amount: 1000 }], method: 'cash' })).number).toBe('2027-0001');
    // 發票登記:號碼正規化、印花稅 0
    const inv = await svc.createReceipt({ patient_id: p.id, kind: 'invoice', number: 'ab-12345678', issued_on: '2026-10-20', lines: [{ desc: '運動課程 8 堂', amount: 6400 }], method: 'transfer' });
    expect(inv).toMatchObject({ number: 'AB12345678', stamp_tax: 0 });
    await expect(svc.createReceipt({ patient_id: p.id, kind: 'invoice', number: 'AB12345678', issued_on: '2026-10-20', lines: [{ desc: 'x', amount: 1 }], method: 'cash' })).rejects.toThrow('已被使用');
    await expect(svc.createReceipt({ patient_id: p.id, kind: 'receipt', issued_on: '2026-10-20', lines: [], method: 'cash' })).rejects.toThrow('至少要有一個');
    await expect(svc.createReceipt({ patient_id: p.id, kind: 'receipt', issued_on: '2026-10-20', lines: [{ desc: '治療', amount: 10.5 }], method: 'cash' })).rejects.toThrow('整數');
    h.close();
  });

  it('長照服務不可開自費收據(C3)', async () => {
    const h = await make();
    const { svc, p, ltc } = await setup(h.repo);
    await expect(svc.createReceipt({ patient_id: p.id, encounter_id: ltc.id, kind: 'receipt', issued_on: '2026-10-19', lines: [{ desc: '治療', amount: 1000 }], method: 'cash' })).rejects.toThrow('分軌');
    h.close();
  });

  it('開立後不可修改,只能作廢;作廢後完全鎖定', async () => {
    const h = await make();
    const { svc, p } = await setup(h.repo);
    const r = await svc.createReceipt({ patient_id: p.id, kind: 'receipt', issued_on: '2026-10-18', lines: [{ desc: '治療', amount: 2000 }], method: 'cash' });
    const { acceptRowOrThrow } = await import('../src/shared/rules');
    await expect(acceptRowOrThrow(h.repo, 'receipts', { ...r, amount: 1000, items: { lines: [{ desc: '治療', amount: 1000 }] }, stamp_tax: 4, updated_at: '2099-01-01T00:00:00.000+08:00' })).rejects.toThrow('只能作廢');
    await expect(svc.voidReceipt(r.id, ' ')).rejects.toThrow('作廢原因');
    const v = await svc.voidReceipt(r.id, '金額開錯');
    expect(v).toMatchObject({ status: 'voided', void_reason: '金額開錯' });
    await expect(svc.voidReceipt(r.id, '再作廢一次')).rejects.toThrow('已作廢');
    expect(await svc.listReceipts(p.id)).toHaveLength(1); // 作廢不刪除
    h.close();
  });
});

describe('收據與同意紀錄:SQLite 第二道防線', () => {
  it('不可刪除;繞過規則直接改收據金額會被觸發器擋下', async () => {
    const repo = new SqliteRepo(':memory:');
    const { svc, p } = await setup(repo);
    const r = await svc.createReceipt({ patient_id: p.id, kind: 'receipt', issued_on: '2026-10-18', lines: [{ desc: '治療', amount: 2000 }], method: 'cash' });
    const c = await svc.createConsent({ patient_id: p.id, kind: 'line', signer_name: '王小明', signer_relation: '兒子', signed_on: '2026-10-18', method: 'paper' });
    expect(() => repo.db.prepare('DELETE FROM receipts WHERE id = ?').run(r.id)).toThrow('不可刪除');
    expect(() => repo.db.prepare('DELETE FROM consents WHERE id = ?').run(c.id)).toThrow('不可刪除');
    expect(() => repo.db.prepare('UPDATE receipts SET amount = 1 WHERE id = ?').run(r.id)).toThrow('只能作廢');
    await svc.voidReceipt(r.id, '開錯');
    expect(() => repo.db.prepare("UPDATE receipts SET void_reason = 'x' WHERE id = ?").run(r.id)).toThrow('只能作廢');
  });

  it('收據經同步送到伺服器', async () => {
    const server = new SqliteRepo(':memory:');
    const h = await newIdb();
    const { svc, p } = await setup(h.repo);
    const r = await svc.createReceipt({ patient_id: p.id, kind: 'receipt', issued_on: '2026-10-18', lines: [{ desc: '治療', amount: 2000 }], method: 'cash' });
    const changes = [];
    for (const t of ['patients', 'encounters', 'receipts'] as const) for (const row of await h.repo.list(t)) changes.push({ table: t, row });
    const res = await handleSync(server, JSON.parse(JSON.stringify({ since: 0, changes })));
    expect(res.results.every((x) => x.status === 'accepted')).toBe(true);
    expect((await server.get('receipts', r.id))?.amount).toBe(2000);
  });
});

describe.each(backends)('同意紀錄($name)', ({ make }) => {
  it('新增、撤回;撤回後不可改回有效', async () => {
    const h = await make();
    const { svc, p } = await setup(h.repo);
    expect(await svc.hasConsent(p.id, 'line')).toBe(false);
    const c = await svc.createConsent({ patient_id: p.id, kind: 'line', signer_name: '王小明', signer_relation: '兒子', signed_on: '2026-10-18', method: 'paper' });
    expect(await svc.hasConsent(p.id, 'line')).toBe(true);
    await expect(svc.revokeConsent(c.id, '2026-10-01')).rejects.toThrow('早於');
    const r = await svc.revokeConsent(c.id, '2026-10-30');
    expect(await svc.hasConsent(p.id, 'line')).toBe(false);
    const { acceptRowOrThrow } = await import('../src/shared/rules');
    await expect(acceptRowOrThrow(h.repo, 'consents', { ...r, revoked_on: null, updated_at: '2099-01-01T00:00:00.000+08:00' })).rejects.toThrow('新增一筆');
    await expect(svc.createConsent({ patient_id: p.id, kind: 'privacy', signer_name: ' ', signer_relation: '本人', signed_on: '2026-10-18', method: 'paper' })).rejects.toThrow('同意人');
    h.close();
  });
});

describe('營運統計', () => {
  it('人次只算已簽章、更正版只算一次;收入不含作廢', async () => {
    const repo = new SqliteRepo(':memory:');
    const { svc, p, self } = await setup(repo);
    await svc.signEncounter(self.id);
    const v2 = await svc.reviseEncounter(self.id);
    await svc.signEncounter(v2.id);
    await svc.createEncounter({ patient_id: p.id, track: 'self_pay', service_date: '2026-10-25', start_time: '10:00', end_time: '10:45' }); // 草稿
    await svc.createReceipt({ patient_id: p.id, kind: 'receipt', issued_on: '2026-10-18', lines: [{ desc: '治療', amount: 2000 }], method: 'cash' });
    const bad = await svc.createReceipt({ patient_id: p.id, kind: 'receipt', issued_on: '2026-10-18', lines: [{ desc: '治療', amount: 999 }], method: 'cash' });
    await svc.voidReceipt(bad.id, '開錯');

    const [oct, sep] = await svc.statistics(['2026-10', '2026-09']);
    expect(oct).toMatchObject({ visits: 1, visitsSelfPay: 1, visitsLtc: 0, patients: 1, receipts: 1, income: 2000, stampTax: 8, voided: 1, drafts: 2 });
    expect(sep).toMatchObject({ visits: 0, income: 0 });
    expect(effectiveVisits(await repo.list('encounters')).map((e) => e.version)).toEqual([2]);
    expect(monthStats([], [], [], [])).toEqual([]);
  });

  it('月份推算與印花稅試算', () => {
    expect(recentMonths('2026-02', 3)).toEqual(['2026-02', '2026-01', '2025-12']);
    expect(stampTaxFor('receipt', 2300)).toBe(9);
    expect(stampTaxFor('receipt', 249)).toBe(0);
    expect(stampTaxFor('invoice', 10000)).toBe(0);
  });
});
