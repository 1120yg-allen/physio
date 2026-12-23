import { describe, expect, it } from 'vitest';
// @ts-expect-error:純 JS 腳本,無型別宣告
import { needsBuild, nodeOk } from '../scripts/start.mjs';

describe('啟動腳本', () => {
  it('Node 版本檢查:22.13 以上才通過', () => {
    expect(nodeOk('22.13.0')).toBe(true);
    expect(nodeOk('22.22.0')).toBe(true);
    expect(nodeOk('24.0.0')).toBe(true);
    expect(nodeOk('22.12.9')).toBe(false);
    expect(nodeOk('20.18.0')).toBe(false);
    expect(nodeOk('18.0.0')).toBe(false);
  });
});

describe('更新後自動重新建置畫面', () => {
  it('沒有建置檔、或原始檔比建置檔新時需要建置', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const d = mkdtempSync(join(tmpdir(), 'nb-'));
    try {
      mkdirSync(join(d, 'src/client'), { recursive: true });
      writeFileSync(join(d, 'src/client/a.ts'), '');
      expect(needsBuild(d)).toBe(true);
      mkdirSync(join(d, 'dist'));
      writeFileSync(join(d, 'dist/index.html'), '');
      const old = new Date(Date.now() - 60_000);
      utimesSync(join(d, 'src/client/a.ts'), old, old);
      expect(needsBuild(d)).toBe(false);
      writeFileSync(join(d, 'src/client/a.ts'), 'changed'); // 模擬 git pull 帶來新程式
      utimesSync(join(d, 'dist/index.html'), old, old);
      expect(needsBuild(d)).toBe(true);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});
