// Google Chat 溝通:產生可貼到 Google Chat 的文字(個管回報、督導討論、家屬說明)。
// 系統不連 Google、不自動傳送;治療師預覽、修改後自行複製貼上。只整理已填寫的內容,不做任何判讀。
import { maskName } from './payroll';

export type ChatRole = 'family' | 'patient' | 'case_manager' | 'supervisor' | 'other';
export const CHAT_ROLES: Record<ChatRole, string> = { family: '家屬', patient: '個案本人', case_manager: '個管(A 單位)', supervisor: '督導', other: '其他' };

export interface ChatContact {
  role: ChatRole;
  name: string;
  /** Google Chat 對話或聊天室連結(選填);沒有就只開啟 Google Chat 首頁 */
  url: string | null;
}

/** 只接受 Google Chat 的網址,避免貼錯成其他網站 */
export function isChatUrl(s: string): boolean {
  try {
    const u = new URL(s.trim());
    return u.protocol === 'https:' && (u.hostname === 'chat.google.com' || (u.hostname === 'mail.google.com' && u.pathname.startsWith('/chat')));
  } catch {
    return false;
  }
}

export const CHAT_HOME = 'https://chat.google.com/';

export interface ChatVisit {
  patientName: string;
  /** 年齡(歲),督導討論用 */
  age: number | null;
  gender: string | null;
  serviceDate: string;
  startTime: string;
  endTime: string;
  track: 'ltc' | 'self_pay';
  serviceCode: string | null;
  /** 第幾次服務(長照) */
  visitNo: number | null;
  goals: string[];
  /** 本次服務內容 / 介入 */
  content: string;
  /** 指導建議(長照指導建議摘要;自費為居家運動與下次重點) */
  guidance: string;
  assist: string;
  caution: string;
  completion: string;
  feedback: string;
  /** 主訴(自費) */
  complaint: string;
  nextAppointment: string | null;
  therapistName: string;
}

const lines = (...xs: (string | null | false | undefined)[]): string => xs.filter((x): x is string => typeof x === 'string' && x.trim() !== '').join('\n');
const item = (label: string, v: string | null | undefined): string | null => (v && v.trim() ? `・${label}:${v.trim()}` : null);
const when = (v: ChatVisit): string => `${v.serviceDate} ${v.startTime}–${v.endTime}`;

/** 給個管(A 單位)的服務回報 */
export function caseManagerReport(v: ChatVisit): string {
  return lines(
    `【專業服務回報】${v.patientName}`,
    item('服務時間', when(v)),
    item('服務項目', v.serviceCode ? `${v.serviceCode}${v.visitNo ? ` 第 ${v.visitNo} 次` : ''}` : null),
    v.goals.length ? `・照顧目標:\n${v.goals.map((g, i) => `  ${i + 1}. ${g}`).join('\n')}` : null,
    item('服務內容', v.content),
    item('協助程度', v.assist),
    item('指導建議', v.guidance),
    item('完成度', v.completion),
    item('注意事項', v.caution),
    item('案家回饋', v.feedback),
    item('下次服務', v.nextAppointment),
    v.therapistName ? `— ${v.therapistName}` : null,
  );
}

/** 給督導的個案討論(去識別:姓名遮蔽,不含地址、電話、生日) */
export function supervisorDiscussion(v: ChatVisit): string {
  const who = [maskName(v.patientName), v.age !== null ? `${v.age} 歲` : null, v.gender].filter(Boolean).join(',');
  return lines(
    `【個案討論】${who}(${v.track === 'ltc' ? `長照${v.serviceCode ? ` ${v.serviceCode}` : ''}` : '自費'})`,
    item('日期', v.serviceDate),
    item('主訴', v.complaint),
    v.goals.length ? `・目標:${v.goals.join(';')}` : null,
    item('本次處置', v.content),
    item('協助程度', v.assist),
    item('指導建議', v.guidance),
    item('完成度', v.completion),
    '・想討論的問題:(請填寫)',
  );
}

/** 給家屬/個案:白話的本次重點與居家建議(不含內部代碼) */
export function familyNote(v: ChatVisit, clinicName: string): string {
  return lines(
    `${v.patientName}您好,${v.serviceDate} 的服務已完成。`,
    v.guidance ? `居家請這樣做:\n${v.guidance}` : null,
    v.caution ? `注意:${v.caution}` : null,
    v.nextAppointment ? `下次服務:${v.nextAppointment}` : null,
    `有任何狀況請隨時回覆。${clinicName ? `— ${clinicName}` : ''}`,
  );
}

export type ChatTemplate = 'case_manager' | 'supervisor' | 'family';
export const TEMPLATE_LABEL: Record<ChatTemplate, string> = { case_manager: '個管服務回報', supervisor: '督導個案討論(去識別)', family: '家屬/個案說明' };

/** 依收件人角色挑預設範本 */
export function defaultTemplate(role: ChatRole): ChatTemplate {
  return role === 'case_manager' ? 'case_manager' : role === 'supervisor' ? 'supervisor' : 'family';
}

export function renderTemplate(t: ChatTemplate, v: ChatVisit, clinicName: string): string {
  return t === 'case_manager' ? caseManagerReport(v) : t === 'supervisor' ? supervisorDiscussion(v) : familyNote(v, clinicName);
}

/** 年齡(以服務日計) */
export function ageOn(birth: string, date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birth) || !/^\d{4}-\d{2}-\d{2}/.test(date)) return null;
  const [by, bm, bd] = birth.split('-').map(Number) as [number, number, number];
  const [y, m, d] = date.slice(0, 10).split('-').map(Number) as [number, number, number];
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}
