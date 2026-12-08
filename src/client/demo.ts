// 純本機試用版的「示範資料」卡片:載入/清除。正式版(有伺服器)不顯示。
import { DEMO_PREFIX, loadDemoData } from '../shared/demo';
import { todayTaipei } from '../shared/time';
import { h } from './dom';
import { STATIC_MODE } from './env';
import type { ViewCtx } from './schedule';

const WIPE_KEY = 'physio.wipeOnStart';

/** 啟動時(資料庫開啟前)執行:若使用者要求清除示範資料,就刪掉本機資料庫 */
export async function wipeIfRequested(): Promise<void> {
  try {
    if (localStorage.getItem(WIPE_KEY) !== '1') return;
    localStorage.removeItem(WIPE_KEY);
  } catch {
    return;
  }
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase('physio');
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

export async function demoCard(ctx: ViewCtx): Promise<HTMLElement | null> {
  if (!STATIC_MODE) return null;
  const patients = await ctx.svc.searchPatients('', true);
  const demo = patients.filter((p) => p.name.startsWith(DEMO_PREFIX));
  const msg = h('div');

  if (patients.length === 0) {
    const btn = h('button', { className: 'primary' }, '載入示範資料');
    btn.addEventListener('click', () => {
      btn.disabled = true;
      btn.textContent = '載入中…';
      void loadDemoData(ctx.svc, todayTaipei())
        .then(() => ctx.render())
        .catch((e: unknown) => { btn.disabled = false; btn.textContent = '載入示範資料'; msg.replaceChildren(ctx.errorBox(ctx.describeError(e))); });
    });
    return h('div', { className: 'card' },
      h('h2', null, '想先看看完整的樣子?'),
      h('p', { className: 'muted' }, '一鍵放入 3 位虛構個案(姓名都以「示範-」開頭):含初評、5 次已簽章 SOAP、測驗與理學檢查、收據、今天與之後的行程。試完可以一鍵清除。'),
      msg, btn);
  }

  if (demo.length > 0) {
    const onlyDemo = demo.length === patients.length;
    const btn = h('button', null, '清除示範資料');
    btn.addEventListener('click', () => {
      if (!confirm('會清除這個瀏覽器裡本系統的全部資料(目前都是示範資料),確定嗎?')) return;
      try { localStorage.setItem(WIPE_KEY, '1'); } catch { /* 無法使用 localStorage 時不清除 */ }
      location.hash = '#/';
      location.reload();
    });
    return h('div', { className: 'card' },
      h('p', { className: 'muted' }, `目前有 ${demo.length} 位示範個案(姓名以「示範-」開頭)。`),
      onlyDemo ? btn : h('p', { className: 'muted' }, '你已經新增了自己的個案,為避免誤刪,不提供一鍵清除;示範個案可在個案頁按「結案」收起來。'));
  }
  return null;
}
