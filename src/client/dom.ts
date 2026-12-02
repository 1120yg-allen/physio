// 極簡 DOM 建構工具:一律以 textContent 寫入文字,避免個案資料被當成 HTML 解析(XSS)。
type Child = Node | string | null | false | undefined;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Partial<Omit<HTMLElementTagNameMap[K], 'children' | 'style'>> | null,
  ...kids: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) Object.assign(el, props);
  for (const k of kids.flat()) {
    if (k === null || k === false || k === undefined) continue;
    el.append(typeof k === 'string' ? document.createTextNode(k) : k);
  }
  return el;
}

/** 把使用者輸入正規化為 24 小時制 HH:MM(例:930 → 09:30、1400 → 14:00、9 → 09:00);無法辨識回傳 null */
export function normalizeTime(raw: string): string | null {
  const v = raw.trim().replace(/[:：.．\s]/g, '');
  if (!/^\d{1,4}$/.test(v)) return null;
  const hh = v.length <= 2 ? Number(v) : Number(v.slice(0, v.length - 2));
  const mm = v.length <= 2 ? 0 : Number(v.slice(-2));
  if (hh > 23 || mm > 59) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * 24 小時制時間欄位。原生 type=time 在 iPad 中文介面會顯示「下午 5:27」,與系統其他地方不一致,
 * 改用數字鍵盤輸入,離開欄位時自動補成 HH:MM;格式錯誤時標紅且保留原字,不會靜默改值。
 */
export function timeInput(value: string, disabled = false): HTMLInputElement {
  const el = h('input', { type: 'text', inputMode: 'numeric', value, disabled, placeholder: '例:14:00', maxLength: 5, autocomplete: 'off', className: 'time24' });
  el.addEventListener('blur', () => {
    if (el.value.trim() === '') return;
    const n = normalizeTime(el.value);
    if (n) el.value = n;
    el.classList.toggle('bad', n === null);
  });
  return el;
}

/** 讀取 timeInput 的值(尚未離開欄位時也先正規化) */
export function timeValue(el: HTMLInputElement): string {
  return normalizeTime(el.value) ?? el.value.trim();
}
