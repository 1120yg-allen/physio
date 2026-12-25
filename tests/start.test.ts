import { describe, expect, it } from 'vitest';
// @ts-expect-error:純 JS 腳本,無型別宣告
import { isMain, needsBuild, nodeOk, writeStamp } from '../scripts/start.mjs';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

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
  const setup = () => {
    const d = mkdtempSync(join(tmpdir(), 'nb-'));
    mkdirSync(join(d, 'src/client'), { recursive: true });
    writeFileSync(join(d, 'src/client/a.ts'), 'v1');
    return d;
  };
  const build = (d: string) => {
    mkdirSync(join(d, 'dist'), { recursive: true });
    writeFileSync(join(d, 'dist/index.html'), '');
    writeStamp(d);
  };

  it('第一次:沒有建置檔要建置;建置後不用再建', () => {
    const d = setup();
    try {
      expect(needsBuild(d)).toBe(true);
      build(d);
      expect(needsBuild(d)).toBe(false);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  it('內容變了就重建,即使新檔案的時間比建置檔舊(例:下載 ZIP 覆蓋)', () => {
    const d = setup();
    try {
      build(d);
      writeFileSync(join(d, 'src/client/a.ts'), 'v2');
      const old = new Date('2020-01-01');
      utimesSync(join(d, 'src/client/a.ts'), old, old);
      expect(needsBuild(d)).toBe(true);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  it('只動到檔案時間、內容沒變(例:複製資料夾、時鐘不準)不重建', () => {
    const d = setup();
    try {
      build(d);
      const future = new Date(Date.now() + 365 * 86400_000);
      utimesSync(join(d, 'src/client/a.ts'), future, future);
      expect(needsBuild(d)).toBe(false);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  it('新增檔案也會觸發重建;舊版沒有指紋檔時視為需要建置', () => {
    const d = setup();
    try {
      build(d);
      writeFileSync(join(d, 'src/client/b.ts'), '');
      expect(needsBuild(d)).toBe(true);
      build(d);
      rmSync(join(d, 'dist/.source-hash'));
      expect(needsBuild(d)).toBe(true);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

describe('判斷是否直接執行', () => {
  it('路徑含中文與空白時仍判斷正確', () => {
    const d = mkdtempSync(join(tmpdir(), '我的 資料夾-'));
    try {
      const f = join(d, 'start.mjs');
      writeFileSync(f, '');
      expect(isMain(pathToFileURL(f).href, f)).toBe(true);
      expect(isMain(pathToFileURL(f).href, join(d, 'other.mjs'))).toBe(false);
      expect(isMain(pathToFileURL(f).href, undefined)).toBe(false);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
