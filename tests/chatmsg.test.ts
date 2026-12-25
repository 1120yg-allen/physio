import { describe, expect, it } from 'vitest';
import { ageOn, caseManagerReport, defaultTemplate, familyNote, isChatUrl, supervisorDiscussion, type ChatVisit } from '../src/shared/chatmsg';

const v: ChatVisit = {
  patientName: '陳阿嬤', age: 88, gender: '女', serviceDate: '2026-12-25', startTime: '13:30', endTime: '14:30', track: 'ltc', serviceCode: 'CA07', visitNo: 2,
  goals: ['兩週內扶持下床到椅子移位', '一個月內室內行走 10 公尺'], content: '移位訓練;坐站訓練', guidance: '指導照顧者扶持位置', assist: '部份協助',
  caution: '起身先坐穩', completion: '完成 70%', feedback: '', complaint: '', nextAppointment: '2027-01-01 13:30', therapistName: '王治療師',
};

describe('Google Chat 訊息範本', () => {
  it('個管回報:含代碼、第幾次、目標、指導建議與下次服務;空欄位不出現', () => {
    const t = caseManagerReport(v);
    expect(t).toContain('【專業服務回報】陳阿嬤');
    expect(t).toContain('CA07 第 2 次');
    expect(t).toContain('2. 一個月內室內行走 10 公尺');
    expect(t).toContain('・下次服務:2027-01-01 13:30');
    expect(t).not.toContain('案家回饋');
  });
  it('督導討論:姓名遮蔽,不含完整姓名', () => {
    const t = supervisorDiscussion(v);
    expect(t).toContain('陳○嬤,88 歲,女');
    expect(t).not.toContain('陳阿嬤');
    expect(t).toContain('想討論的問題');
  });
  it('家屬說明:白話,不含服務代碼', () => {
    const t = familyNote(v, '某某物理治療所');
    expect(t).toContain('居家請這樣做');
    expect(t).not.toContain('CA07');
    expect(t).toContain('— 某某物理治療所');
  });
  it('只接受 Google Chat 網址', () => {
    expect(isChatUrl('https://chat.google.com/room/AAAA')).toBe(true);
    expect(isChatUrl('https://mail.google.com/chat/u/0/#chat/space/AAA')).toBe(true);
    expect(isChatUrl('https://mail.google.com/mail/u/0')).toBe(false);
    expect(isChatUrl('http://chat.google.com/room/A')).toBe(false);
    expect(isChatUrl('https://evil.example/chat.google.com')).toBe(false);
    expect(isChatUrl('不是網址')).toBe(false);
  });
  it('依角色挑範本、年齡計算', () => {
    expect(defaultTemplate('case_manager')).toBe('case_manager');
    expect(defaultTemplate('supervisor')).toBe('supervisor');
    expect(defaultTemplate('family')).toBe('family');
    expect(ageOn('1938-12-26', '2026-12-25')).toBe(87);
    expect(ageOn('1938-12-25', '2026-12-25')).toBe(88);
  });
});
