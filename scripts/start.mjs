// npm start:檢查 Node 版本 → 必要時自動建置前端 → 啟動服務。
// 目的:讓第一次使用的人不會因為漏掉建置步驟而打不開網頁。
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

/** Node.js 版本是否滿足 node:sqlite 需求(22.13 以上) */
export function nodeOk(version = process.versions.node) {
  const [maj = 0, min = 0] = version.split('.').map(Number);
  return maj > 22 || (maj === 22 && min >= 13);
}

const SOURCES = ['src/client', 'src/shared', 'public', 'index.html', 'vite.config.ts', 'package-lock.json'];
const STAMP = 'dist/.source-hash';

/** 前端原始檔內容的指紋(只看內容,不看檔案時間,避免下載 ZIP、複製檔案或電腦時鐘不準造成誤判) */
export function sourceHash(root = '.') {
  const h = createHash('sha256');
  const walk = (rel) => {
    const p = join(root, rel);
    if (!existsSync(p)) return;
    if (statSync(p).isDirectory()) { for (const f of readdirSync(p).sort()) walk(rel + '/' + f); return; }
    h.update(rel + '\0').update(readFileSync(p)).update('\0');
  };
  for (const rel of SOURCES) walk(rel);
  return h.digest('hex');
}

/** 需要重新建置前端嗎?沒有建置檔,或原始檔內容和上次建置時不同(例:git pull 更新後) */
export function needsBuild(root = '.') {
  if (!existsSync(join(root, 'dist/index.html')) || !existsSync(join(root, STAMP))) return true;
  return readFileSync(join(root, STAMP), 'utf8').trim() !== sourceHash(root);
}

/** 記下這次建置用的原始檔指紋 */
export function writeStamp(root = '.') {
  writeFileSync(join(root, STAMP), sourceHash(root) + '\n');
}

/** 這個檔案是不是被直接執行(路徑含中文、空白或在 Windows 上也要正確判斷) */
export function isMain(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}

if (isMain(import.meta.url)) {
  if (!nodeOk()) {
    console.error(`\n✗ 需要 Node.js 22.13 以上,目前是 v${process.versions.node}。\n  請到 https://nodejs.org 安裝 LTS 版本後重新執行。\n`);
    process.exit(1);
  }
  if (!existsSync('node_modules/vite') || !existsSync('node_modules/tsx')) {
    console.error('\n✗ 尚未安裝相依套件。請先執行:npm install\n');
    process.exit(1);
  }
  if (needsBuild()) {
    console.log(existsSync('dist/index.html') ? '程式有更新(或第一次使用新版啟動方式),正在重新建置畫面(約需 10 秒)…' : '第一次啟動,正在建置前端(約需 10 秒)…');
    const r = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], { stdio: 'inherit' });
    if (r.status !== 0) {
      console.error('\n✗ 前端建置失敗,請把上方錯誤訊息提供給開發者。\n');
      process.exit(1);
    }
    writeStamp();
  }
  const port = process.env.PORT ?? '8787';
  const host = process.env.HOST ?? '127.0.0.1';
  console.log(`\n啟動後請用瀏覽器開啟:http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}\n(關閉請在此視窗按 Ctrl+C)\n`);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', 'tsx', 'src/server/index.ts'], { stdio: 'inherit' });
  child.on('exit', (code) => process.exit(code ?? 0));
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
}
