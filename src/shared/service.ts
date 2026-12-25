// 本機業務服務:個案 CRUD、服務紀錄、簽章與版本。
// 所有寫入都經 acceptRow,與 server 套用同一套規則。
// 本檔函式處理的皆為特種個資(個案健康資料),不得將參數或回傳值寫入 log。
import type { Repo } from './repo';
import { acceptRowOrThrow, assertSignable, Rejection } from './rules';
import { SEED_EXERCISES, SEED_PHRASES, SEED_TESTS } from './seed';
import { dueItems, type DueItem } from './due';
import type { FamilyInput, TrendPt } from './family';
import { addDays, appointmentsOn, dateOf, makeIso, MAX_RECURRING, recurringDates, timeOf } from './schedule';
import { trendFor } from './trend';
import { blockedIds, canCorrect, canTransition, ltcMissingFields, nextMonth, monthOf, precheck, type LtcContext, type LtcItem, type PrecheckIssue } from './ltc';
import type { TableRows } from './schema';
import type { Appointment, Consent, Intake, Phrase, Trip, TripMode, ConsentKind, ConsentMethod, Encounter, EncounterTrack, Exercise, PayMethod, Receipt, ReceiptKind, Favorite, Goal, LineMessage, LineMessageKind, LtcRecord, Location, Patient, SoapNote, TestDef } from './schema';
import { emptySoap, parseSoap, pickPreviousEncounter, prefillFromPrevious, serializeSoap, soapMissing, type SoapContent } from './soap';
import { nowTaipei, todayTaipei, toTaipeiIso } from './time';
import { monthStats, stampTaxFor, type MonthStats } from './stats';
import { buildPayrollExport, type PayrollExport } from './payroll';
import { DomainError } from './validate';

export interface ServiceDeps {
  repo: Repo;
  /** 產生 uuid;預設 crypto.randomUUID */
  newId?: () => string;
  /** 取得現在時間(ISO 8601 + 時區);預設台北時間 */
  now?: () => string;
  /** 簽章時是否檢查內容完整性(自費:主訴 + 至少一項 O 內容)。預設 true */
  enforceContent?: boolean;
}

export type NewPatientInput = Pick<Patient, 'name' | 'birth_date' | 'track' | 'referral_required'> &
  Partial<Omit<Patient, 'id' | 'created_at' | 'updated_at' | 'archived_at'>>;

export type PatientPatch = Partial<Omit<Patient, 'id' | 'created_at' | 'updated_at' | 'archived_at'>>;

export interface NewEncounterInput {
  patient_id: string;
  track: EncounterTrack;
  service_date: string;
  start_time: string;
  end_time: string;
  service_code?: string | null;
  location?: Location | null;
}

export type EncounterPatch = Partial<
  Pick<Encounter, 'service_date' | 'start_time' | 'end_time' | 'service_code' | 'location' | 'no_show' | 'no_show_photo' | 'gps'>
>;

type LtcTable = 'ltc_contracts' | 'ltc_staff' | 'ltc_plans' | 'ltc_quotas' | 'ltc_suspensions';

export class DataService {
  private readonly repo: Repo;
  private readonly newId: () => string;
  private readonly now: () => string;
  private readonly enforceContent: boolean;

  constructor(deps: ServiceDeps) {
    this.enforceContent = deps.enforceContent ?? true;
    this.repo = deps.repo;
    this.newId = deps.newId ?? (() => crypto.randomUUID());
    this.now = deps.now ?? nowTaipei;
  }

  // ───────────── 個案 ─────────────

  /** 新增個案(含禁忌症 precautions 等特種個資) */
  async createPatient(input: NewPatientInput): Promise<Patient> {
    const t = this.now();
    const row: Patient = {
      id: this.newId(),
      name: input.name,
      birth_date: input.birth_date,
      gender: input.gender ?? null,
      phone: input.phone ?? null,
      address: input.address ?? null,
      emergency_contact: input.emergency_contact ?? null,
      track: input.track,
      ltc_level: input.ltc_level ?? null,
      referral_doc: input.referral_doc ?? null,
      referral_required: input.referral_required,
      precautions: input.precautions ?? null,
      history_note: input.history_note ?? null,
      chat_contacts: null,
      created_at: t,
      updated_at: t,
      archived_at: null,
    };
    await acceptRowOrThrow(this.repo, 'patients', row);
    return row;
  }

  async updatePatient(id: string, patch: PatientPatch): Promise<Patient> {
    const cur = await this.mustGetPatient(id);
    const row: Patient = { ...cur, ...patch, updated_at: this.laterThan(cur.updated_at) };
    await acceptRowOrThrow(this.repo, 'patients', row);
    return row;
  }

  /** 結案:設定 archived_at,資料保留(法定保存十年,不刪除)。 */
  async archivePatient(id: string): Promise<Patient> {
    const cur = await this.mustGetPatient(id);
    if (cur.archived_at) return cur;
    const t = this.laterThan(cur.updated_at);
    const row: Patient = { ...cur, archived_at: t, updated_at: t };
    await acceptRowOrThrow(this.repo, 'patients', row);
    return row;
  }

  async reopenPatient(id: string): Promise<Patient> {
    const cur = await this.mustGetPatient(id);
    const row: Patient = { ...cur, archived_at: null, updated_at: this.laterThan(cur.updated_at) };
    await acceptRowOrThrow(this.repo, 'patients', row);
    return row;
  }

  getPatient(id: string): Promise<Patient | null> {
    return this.repo.get('patients', id);
  }

  /** 查詢個案;query 比對姓名/電話(子字串),includeArchived=false 時排除結案。 */
  async searchPatients(query = '', includeArchived = false): Promise<Patient[]> {
    const q = query.trim().toLowerCase();
    const all = await this.repo.list('patients');
    return all
      .filter((p) => includeArchived || p.archived_at === null)
      .filter((p) => q === '' || p.name.toLowerCase().includes(q) || (p.phone ?? '').includes(q))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
  }

  // ───────────── 服務紀錄 ─────────────

  /** 建立空白服務紀錄(草稿 v1)。 */
  async createEncounter(input: NewEncounterInput): Promise<Encounter> {
    const t = this.now();
    const row: Encounter = {
      id: this.newId(),
      patient_id: input.patient_id,
      track: input.track,
      service_date: input.service_date,
      start_time: input.start_time,
      end_time: input.end_time,
      service_code: input.service_code ?? null,
      location: input.location ?? null,
      status: 'draft',
      signed_at: null,
      version: 1,
      supersedes_id: null,
      no_show: null,
      no_show_photo: null,
      gps: null,
      created_at: t,
      updated_at: t,
    };
    await acceptRowOrThrow(this.repo, 'encounters', row);
    return row;
  }

  /** 修改草稿。已簽章者拒絕(須走 reviseEncounter)。 */
  async updateEncounter(id: string, patch: EncounterPatch): Promise<Encounter> {
    const cur = await this.mustGetEncounter(id);
    if (cur.signed_at !== null) throw new DomainError('locked', '紀錄已簽章鎖定,修改請建立新版本');
    const row: Encounter = { ...cur, ...patch, updated_at: this.laterThan(cur.updated_at) };
    await acceptRowOrThrow(this.repo, 'encounters', row);
    return row;
  }

  /** 儲存自費 SOAP(1:1,有則更新)。已簽章拒絕。 */
  async saveSoapNote(encounterId: string, content: Pick<SoapNote, 'subjective' | 'objective' | 'assessment' | 'plan'>): Promise<SoapNote> {
    const enc = await this.mustGetEncounter(encounterId);
    this.assertEditable(enc);
    const cur = await this.repo.getByEncounter('soap_notes', encounterId);
    const t = this.now();
    const row: SoapNote = {
      id: cur?.id ?? this.newId(),
      encounter_id: encounterId,
      subjective: content.subjective,
      objective: content.objective,
      assessment: content.assessment,
      plan: content.plan,
      created_at: cur?.created_at ?? t,
      updated_at: cur ? this.laterThan(cur.updated_at) : t,
    };
    await acceptRowOrThrow(this.repo, 'soap_notes', row);
    return row;
  }

  /** 儲存長照申報紀錄(1:1,有則更新)。已簽章拒絕。 */
  async saveLtcRecord(
    encounterId: string,
    content: Pick<LtcRecord, 'care_goal_id' | 'staff_id' | 'executed_content' | 'completion' | 'feedback' | 'quota_month'> &
      Partial<Pick<LtcRecord, 'guide_targets' | 'caregiver_name' | 'guide_other' | 'guidance_summary' | 'assist_level' | 'review_last' | 'caution' | 'family_ack'>> &
      { goal_ids?: string[]; cb04?: LtcRecord['cb04'] },
  ): Promise<LtcRecord> {
    const enc = await this.mustGetEncounter(encounterId);
    this.assertEditable(enc);
    const cur = await this.repo.getByEncounter('ltc_records', encounterId);
    const t = this.now();
    const { goal_ids, ...rest } = content;
    // 多個目標:第一個寫入 care_goal_id(預檢、匯出沿用),全部寫入 care_goal_ids
    const ids = goal_ids ? [...new Set(goal_ids.filter(Boolean))] : null;
    const row: LtcRecord = {
      id: cur?.id ?? this.newId(),
      encounter_id: encounterId,
      ...rest,
      ...(ids ? { care_goal_id: ids[0] ?? null, care_goal_ids: ids.length ? ids.join(',') : null } : {}),
      staff_id: content.staff_id,
      // 未提供 cb04 時保留原值(舊版呼叫端只送舊欄位)
      cb04: content.cb04 === undefined ? (cur?.cb04 ?? null) : content.cb04,
      submission_status: cur?.submission_status ?? 0,
      created_at: cur?.created_at ?? t,
      updated_at: cur ? this.laterThan(cur.updated_at) : t,
    };
    await acceptRowOrThrow(this.repo, 'ltc_records', row);
    return row;
  }

  /**
   * 簽章:設定 signed_at、狀態轉為 signed,此後鎖定不可覆寫(C2)。
   * 簽章前提:結束時間須晚於開始時間。
   */
  async signEncounter(id: string): Promise<Encounter> {
    const cur = await this.mustGetEncounter(id);
    if (cur.signed_at !== null) throw new DomainError('locked', '此紀錄已簽章');
    try {
      assertSignable(cur);
    } catch (e) {
      if (e instanceof Rejection) throw new DomainError(e.reject, e.message);
      throw e;
    }
    if (this.enforceContent && cur.track === 'ltc') {
      const miss = ltcMissingFields(cur, await this.repo.getByEncounter('ltc_records', cur.id));
      if (miss.length > 0) throw new DomainError('incomplete', `簽章前請先填寫:${miss.join('、')}`);
    }
    if (this.enforceContent && cur.track === 'self_pay') {
      const missing = soapMissing(parseSoap(await this.repo.getByEncounter('soap_notes', cur.id)));
      if (missing.length > 0) throw new DomainError('incomplete', `簽章前請先填寫:${missing.join('、')}`);
    }
    const t = this.laterThan(cur.updated_at);
    const row: Encounter = { ...cur, status: 'signed', signed_at: t, updated_at: t };
    await acceptRowOrThrow(this.repo, 'encounters', row);
    return row;
  }

  /**
   * 修改已簽章紀錄:不覆寫原版本,建立新版本草稿(version + 1、supersedes_id 指向前版),
   * 並複製前版的 SOAP/長照內容供編輯。原版本與其時間戳完整保留(C2 版本軌跡)。
   */
  async reviseEncounter(id: string): Promise<Encounter> {
    const prev = await this.mustGetEncounter(id);
    if (prev.signed_at === null) throw new DomainError('conflict', '草稿可直接修改,不需建立新版本');
    if (prev.status === 'submitted') {
      const lr = prev.track === 'ltc' ? await this.repo.getByEncounter('ltc_records', prev.id) : null;
      if (!lr || !canCorrect(lr.submission_status)) {
        throw new DomainError('conflict', '已送出申報的紀錄僅在狀態 1(待通知收件)可修正;狀態 2 之後須洽縣市承辦退件');
      }
    }
    if (await this.repo.getSuperseder(prev.id)) {
      throw new DomainError('fork', '此版本已有後續版本,請修改最新版本');
    }
    const t = this.now();
    const next: Encounter = {
      ...prev,
      id: this.newId(),
      status: 'draft',
      signed_at: null,
      version: prev.version + 1,
      supersedes_id: prev.id,
      created_at: t,
      updated_at: t,
    };
    await acceptRowOrThrow(this.repo, 'encounters', next);

    const soap = await this.repo.getByEncounter('soap_notes', prev.id);
    if (soap) {
      await acceptRowOrThrow(this.repo, 'soap_notes', { ...soap, id: this.newId(), encounter_id: next.id, created_at: t, updated_at: t });
    }
    const ltc = await this.repo.getByEncounter('ltc_records', prev.id);
    if (ltc) {
      await acceptRowOrThrow(this.repo, 'ltc_records', { ...ltc, id: this.newId(), encounter_id: next.id, submission_status: 0, created_at: t, updated_at: t });
    }
    return next;
  }

  /** 某個案的所有服務紀錄(含歷史版本),依服務日期、版本排序。 */
  async listEncounters(patientId: string): Promise<Encounter[]> {
    const list = await this.repo.listEncountersByPatient(patientId);
    return list.sort((a, b) => b.service_date.localeCompare(a.service_date) || b.start_time.localeCompare(a.start_time) || b.version - a.version || b.created_at.localeCompare(a.created_at));
  }

  /** 版本鏈:從任一版本出發,回傳由 v1 到最新版的完整串列。 */
  async versionChain(id: string): Promise<Encounter[]> {
    let cur = await this.mustGetEncounter(id);
    while (cur.supersedes_id) {
      const prev = await this.repo.get('encounters', cur.supersedes_id);
      if (!prev) break;
      cur = prev;
    }
    const chain: Encounter[] = [cur];
    for (let next = await this.repo.getSuperseder(cur.id); next; next = await this.repo.getSuperseder(next.id)) {
      chain.push(next);
    }
    return chain;
  }

  getEncounter(id: string): Promise<Encounter | null> {
    return this.repo.get('encounters', id);
  }

  getSoapNote(encounterId: string): Promise<SoapNote | null> {
    return this.repo.getByEncounter('soap_notes', encounterId);
  }

  getLtcRecord(encounterId: string): Promise<LtcRecord | null> {
    return this.repo.getByEncounter('ltc_records', encounterId);
  }

  // ───────────── 自費回診(快速模式) ─────────────

  /**
   * 開始一次自費回診:建立草稿並帶入上次治療的介入/觀察/HEP(複製上次治療)。
   * 沒有上次紀錄時為空白 SOAP。
   */
  async startVisit(input: Omit<NewEncounterInput, 'track'>): Promise<{ encounter: Encounter; soap: SoapNote; prefilled: boolean }> {
    const encounter = await this.createEncounter({ ...input, track: 'self_pay' });
    const prev = pickPreviousEncounter(await this.repo.listEncountersByPatient(input.patient_id), encounter.id);
    const prevNote = prev ? await this.repo.getByEncounter('soap_notes', prev.id) : null;
    const content = prevNote ? prefillFromPrevious(parseSoap(prevNote)) : emptySoap();
    const soap = await this.saveSoapNote(encounter.id, serializeSoap(content));
    return { encounter, soap, prefilled: prevNote !== null };
  }

  /** 儲存結構化 SOAP 內容 */
  saveSoapContent(encounterId: string, content: SoapContent): Promise<SoapNote> {
    return this.saveSoapNote(encounterId, serializeSoap(content));
  }

  /** 讀取結構化 SOAP 內容(無紀錄時回傳空白結構) */
  async getSoapContent(encounterId: string): Promise<SoapContent> {
    return parseSoap(await this.repo.getByEncounter('soap_notes', encounterId));
  }

  /** 該個案「上一次」自費紀錄的 SOAP 內容(供顯示上次數值對照) */
  async previousSoapContent(patientId: string, excludeEncounterId: string): Promise<{ encounter: Encounter; content: SoapContent } | null> {
    const prev = pickPreviousEncounter(await this.repo.listEncountersByPatient(patientId), excludeEncounterId);
    if (!prev) return null;
    return { encounter: prev, content: await this.getSoapContent(prev.id) };
  }

  /** 該個案「上一次」長照紀錄(各版本鏈的最新版、服務日期早於或等於本次),供 CB04 帶入目標與前次指導 */
  async previousLtcRecord(patientId: string, current: Encounter): Promise<{ encounter: Encounter; record: LtcRecord | null } | null> {
    const all = await this.repo.listEncountersByPatient(patientId);
    const superseded = new Set(all.map((e) => e.supersedes_id).filter((x): x is string => x !== null));
    // 同一版本鏈(更正中的新版本)不算「上一次」
    const chain = new Set((await this.versionChain(current.id)).map((e) => e.id));
    const prev = all
      .filter((e) => e.track === 'ltc' && !chain.has(e.id) && !superseded.has(e.id) && !e.no_show && e.service_date <= current.service_date
        && (e.service_date < current.service_date || e.start_time < current.start_time || (e.start_time === current.start_time && e.created_at < current.created_at)))
      .sort((a, b) => b.service_date.localeCompare(a.service_date) || b.start_time.localeCompare(a.start_time) || b.created_at.localeCompare(a.created_at))[0];
    if (!prev) return null;
    return { encounter: prev, record: await this.repo.getByEncounter('ltc_records', prev.id) };
  }

  // ───────────── 排程 ─────────────

  /** 新增行程。到宅地址預設帶入個案地址。 */
  async createAppointment(input: {
    patient_id: string;
    track: EncounterTrack;
    date: string;
    start: string;
    end: string;
    location_text?: string | null;
    note?: string | null;
  }): Promise<Appointment> {
    const patient = await this.mustGetPatient(input.patient_id);
    const t = this.now();
    const row: Appointment = {
      id: this.newId(),
      patient_id: input.patient_id,
      title: null,
      track: input.track,
      start_at: makeIso(input.date, input.start),
      end_at: makeIso(input.date, input.end),
      location_text: input.location_text === undefined ? patient.address : input.location_text,
      status: 'scheduled',
      encounter_id: null,
      note: input.note ?? null,
      created_at: t,
      updated_at: t,
    };
    await acceptRowOrThrow(this.repo, 'appointments', row);
    return row;
  }

  /**
   * 重複預約(規格外新增,使用者同意):同一時段,依星期幾連續建立多筆行程。
   * 筆數與時間先檢查,不合就整批不建立。
   */
  async createRecurringAppointments(input: Parameters<DataService['createAppointment']>[0] & { weekdays: number[]; weeks: number }): Promise<Appointment[]> {
    const dates = recurringDates(input.date, input.weekdays, input.weeks);
    if (dates.length > MAX_RECURRING) throw new DomainError('too_many', `一次最多建立 ${MAX_RECURRING} 筆,目前會建立 ${dates.length} 筆;請減少週數或星期`);
    if (input.start >= input.end) throw new DomainError('invalid_time', '結束時間需晚於開始時間');
    const { weekdays: _w, weeks: _n, ...base } = input;
    const out: Appointment[] = [];
    for (const date of dates) out.push(await this.createAppointment({ ...base, date }));
    return out;
  }

  /** 一次建立多個日期的行程(日曆勾選、每週/隔週、每月第幾週都會先算成日期再呼叫) */
  async createAppointmentsOnDates(input: Omit<Parameters<DataService['createAppointment']>[0], 'date'> & { dates: string[] }): Promise<Appointment[]> {
    const dates = [...new Set(input.dates)].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    if (dates.length === 0) throw new DomainError('required', '請至少選一個日期');
    if (dates.length > MAX_RECURRING) throw new DomainError('too_many', `一次最多建立 ${MAX_RECURRING} 筆,目前選了 ${dates.length} 筆;請縮短期間或少選幾天`);
    if (input.start >= input.end) throw new DomainError('invalid_time', '結束時間需晚於開始時間');
    const { dates: _d, ...base } = input;
    const out: Appointment[] = [];
    for (const date of dates) out.push(await this.createAppointment({ ...base, date }));
    return out;
  }

  /** 修改行程(改期、改地點、指定個案…)。已連結服務紀錄的行程不可改個案。 */
  async updateAppointment(
    id: string,
    patch: { patient_id?: string | null; track?: EncounterTrack; date?: string; start?: string; end?: string; location_text?: string | null; note?: string | null },
  ): Promise<Appointment> {
    const cur = await this.mustGetAppointment(id);
    if (patch.patient_id !== undefined && patch.patient_id !== cur.patient_id && cur.encounter_id !== null) {
      throw new DomainError('conflict', '行程已開啟服務紀錄,不可更換個案');
    }
    const date = patch.date ?? dateOf(cur.start_at);
    const row: Appointment = {
      ...cur,
      patient_id: patch.patient_id === undefined ? cur.patient_id : patch.patient_id,
      track: patch.track ?? cur.track,
      start_at: makeIso(date, patch.start ?? timeOf(cur.start_at)),
      end_at: makeIso(date, patch.end ?? timeOf(cur.end_at)),
      location_text: patch.location_text === undefined ? cur.location_text : patch.location_text,
      note: patch.note === undefined ? cur.note : patch.note,
      updated_at: this.laterThan(cur.updated_at),
    };
    await acceptRowOrThrow(this.repo, 'appointments', row);
    return row;
  }

  async cancelAppointment(id: string): Promise<Appointment> {
    return this.setAppointmentStatus(id, 'cancelled');
  }

  async restoreAppointment(id: string): Promise<Appointment> {
    return this.setAppointmentStatus(id, 'scheduled');
  }

  private async setAppointmentStatus(id: string, status: Appointment['status']): Promise<Appointment> {
    const cur = await this.mustGetAppointment(id);
    if (cur.status === status) return cur;
    if (status === 'cancelled' && cur.encounter_id !== null) {
      throw new DomainError('conflict', '行程已開啟服務紀錄,不可取消(病歷依法保存)');
    }
    const row: Appointment = { ...cur, status, updated_at: this.laterThan(cur.updated_at) };
    await acceptRowOrThrow(this.repo, 'appointments', row);
    return row;
  }

  /** 日期區間(含)內的行程,含已取消者(由呼叫端決定是否顯示) */
  async listAppointments(fromDate: string, toDate: string): Promise<Appointment[]> {
    return (await this.repo.list('appointments'))
      .filter((a) => {
        const d = dateOf(a.start_at);
        return d >= fromDate && d <= toDate;
      })
      .sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  }

  getAppointment(id: string): Promise<Appointment | null> {
    return this.repo.get('appointments', id);
  }

  /**
   * 從行程一鍵開啟服務紀錄:個案、軌別、日期、起訖時間自動帶入;自費走快速模式(帶入上次治療)。
   * 已開啟過則直接回傳既有紀錄,不會重複建立。
   */
  async startFromAppointment(id: string): Promise<{ encounter: Encounter; created: boolean; prefilled: boolean }> {
    const a = await this.mustGetAppointment(id);
    if (a.status === 'cancelled') throw new DomainError('conflict', '行程已取消');
    if (a.patient_id === null) throw new DomainError('conflict', '請先為此行程指定個案');
    if (a.encounter_id !== null) {
      const existing = await this.mustGetEncounter(a.encounter_id);
      return { encounter: existing, created: false, prefilled: false };
    }
    const base = { patient_id: a.patient_id, service_date: dateOf(a.start_at), start_time: timeOf(a.start_at), end_time: timeOf(a.end_at) };
    let encounter: Encounter;
    let prefilled = false;
    if (a.track === 'self_pay') {
      ({ encounter, prefilled } = await this.startVisit(base));
    } else {
      encounter = await this.createEncounter({ ...base, track: 'ltc', location: 'home' });
    }
    await acceptRowOrThrow(this.repo, 'appointments', { ...a, encounter_id: encounter.id, updated_at: this.laterThan(a.updated_at) });
    return { encounter, created: true, prefilled };
  }

  /** 某日行程(依時間排序,不含已取消) */
  async appointmentsOnDate(date: string): Promise<Appointment[]> {
    return appointmentsOn(await this.listAppointments(date, date), date);
  }

  // ───────────── LINE 外送 ─────────────

  /**
   * 排入一則 LINE 外送(離線也可排入,同步到 server 後由 server 送出)。
   * 到達/完成通知同一服務各只能有一則(失敗或略過者可重送)。
   */
  async queueLine(input: {
    patient_id: string;
    encounter_id?: string | null;
    appointment_id?: string | null;
    kind: LineMessageKind;
    items: Record<string, unknown>[];
    /** 幾分鐘內有效;逾時 server 不再送出 */
    expiresInMin?: number;
  }): Promise<LineMessage> {
    if (input.encounter_id && (input.kind === 'arrive' || input.kind === 'depart')) {
      const dup = (await this.listLineMessages(input.encounter_id)).find((m) => m.kind === input.kind && (m.status === 'queued' || m.status === 'sent'));
      if (dup) throw new DomainError('duplicate', input.kind === 'arrive' ? '已送出過「到達」通知' : '已送出過「完成」通知');
    }
    const t = this.now();
    const row: LineMessage = {
      id: this.newId(),
      patient_id: input.patient_id,
      encounter_id: input.encounter_id ?? null,
      appointment_id: input.appointment_id ?? null,
      kind: input.kind,
      payload: { items: input.items },
      expires_at: input.expiresInMin ? toTaipeiIso(new Date(Date.parse(t) + input.expiresInMin * 60_000)) : null,
      status: 'queued',
      status_detail: null,
      attempts: 0,
      sent_at: null,
      created_at: t,
      updated_at: t,
    };
    await acceptRowOrThrow(this.repo, 'line_messages', row);
    return row;
  }

  async listLineMessages(encounterId: string): Promise<LineMessage[]> {
    return (await this.repo.list('line_messages')).filter((m) => m.encounter_id === encounterId).sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  /** 失敗/略過的訊息改回待送(已送出者不可重送) */
  async requeueLine(id: string): Promise<LineMessage> {
    const cur = await this.repo.get('line_messages', id);
    if (!cur) throw new DomainError('not_found', '找不到訊息');
    if (cur.status === 'sent') throw new DomainError('locked', '訊息已送出,不可重送');
    const row: LineMessage = { ...cur, status: 'queued', status_detail: null, attempts: 0, updated_at: this.laterThan(cur.updated_at) };
    await acceptRowOrThrow(this.repo, 'line_messages', row);
    return row;
  }

  /** 與某服務連結的行程(供通知關聯) */
  async appointmentForEncounter(encounterId: string): Promise<Appointment | null> {
    return (await this.repo.list('appointments')).find((a) => a.encounter_id === encounterId) ?? null;
  }

  // ───────────── 自費收據(規格外新增;只限自費軌,C3) ─────────────

  /** 下一個收據編號:該年度最大流水號 + 1(例:2026-0007) */
  async nextReceiptNumber(year: string): Promise<string> {
    const max = (await this.repo.list('receipts'))
      .filter((r) => r.kind === 'receipt' && r.number.startsWith(`${year}-`))
      .reduce((m, r) => Math.max(m, Number(r.number.slice(5)) || 0), 0);
    return `${year}-${String(max + 1).padStart(4, '0')}`;
  }

  async createReceipt(input: {
    patient_id: string; encounter_id?: string | null; kind: ReceiptKind; issued_on: string;
    lines: { desc: string; amount: number }[]; method: PayMethod; payer_name?: string | null; note?: string | null;
    /** 發票登記:發票號碼;收據:省略則自動編號 */
    number?: string; stamp_tax?: number;
  }): Promise<Receipt> {
    const lines = input.lines.map((l) => ({ desc: l.desc.trim(), amount: l.amount })).filter((l) => l.desc !== '' || l.amount !== 0);
    const amount = lines.reduce((a, l) => a + l.amount, 0);
    const number = input.kind === 'receipt' ? (input.number?.trim() || (await this.nextReceiptNumber(input.issued_on.slice(0, 4)))) : (input.number ?? '').trim().toUpperCase().replace('-', '');
    if (input.kind === 'invoice' && !number) throw new DomainError('required', '請填寫發票號碼');
    const t = this.now();
    const row: Receipt = {
      id: this.newId(), patient_id: input.patient_id, encounter_id: input.encounter_id ?? null, kind: input.kind, number,
      issued_on: input.issued_on, items: { lines }, amount, stamp_tax: input.stamp_tax ?? stampTaxFor(input.kind, amount),
      method: input.method, payer_name: input.payer_name?.trim() || null, note: input.note?.trim() || null,
      status: 'issued', void_reason: null, voided_at: null, created_at: t, updated_at: t,
    };
    await acceptRowOrThrow(this.repo, 'receipts', row);
    return row;
  }

  /** 作廢收據:原紀錄保留,只標記作廢原因與時間 */
  async voidReceipt(id: string, reason: string): Promise<Receipt> {
    const cur = await this.repo.get('receipts', id);
    if (!cur) throw new DomainError('not_found', '找不到收據');
    if (!reason.trim()) throw new DomainError('required', '請填寫作廢原因');
    const t = this.laterThan(cur.updated_at);
    const row: Receipt = { ...cur, status: 'voided', void_reason: reason.trim(), voided_at: t, updated_at: t };
    await acceptRowOrThrow(this.repo, 'receipts', row);
    return row;
  }

  getReceipt(id: string): Promise<Receipt | null> {
    return this.repo.get('receipts', id);
  }

  /** 收據清單(新→舊);可限定個案 */
  async listReceipts(patientId: string | null = null): Promise<Receipt[]> {
    return (await this.repo.list('receipts'))
      .filter((r) => patientId === null || r.patient_id === patientId)
      .sort((a, b) => (b.issued_on + b.created_at).localeCompare(a.issued_on + a.created_at));
  }

  // ───────────── 個案同意紀錄(規格外新增) ─────────────

  async createConsent(input: { patient_id: string; kind: ConsentKind; signer_name: string; signer_relation: string; signed_on: string; method: ConsentMethod; note?: string | null }): Promise<Consent> {
    if (!input.signer_name.trim() || !input.signer_relation.trim()) throw new DomainError('required', '請填寫同意人與關係');
    const t = this.now();
    const row: Consent = {
      id: this.newId(), patient_id: input.patient_id, kind: input.kind, signer_name: input.signer_name.trim(), signer_relation: input.signer_relation.trim(),
      signed_on: input.signed_on, method: input.method, note: input.note?.trim() || null, revoked_on: null, created_at: t, updated_at: t,
    };
    await acceptRowOrThrow(this.repo, 'consents', row);
    return row;
  }

  async revokeConsent(id: string, revokedOn: string): Promise<Consent> {
    const cur = await this.repo.get('consents', id);
    if (!cur) throw new DomainError('not_found', '找不到同意紀錄');
    const row: Consent = { ...cur, revoked_on: revokedOn, updated_at: this.laterThan(cur.updated_at) };
    await acceptRowOrThrow(this.repo, 'consents', row);
    return row;
  }

  async listConsents(patientId: string): Promise<Consent[]> {
    return (await this.repo.list('consents')).filter((c) => c.patient_id === patientId).sort((a, b) => b.signed_on.localeCompare(a.signed_on));
  }

  /** 某類同意目前是否有效(有紀錄且未撤回) */
  async hasConsent(patientId: string, kind: ConsentKind): Promise<boolean> {
    return (await this.listConsents(patientId)).some((c) => c.kind === kind && c.revoked_on === null);
  }

  // ───────────── 初評/基本病史(規格外新增) ─────────────

  /** 新增一筆初評資料(更新也是新增一筆;最新為準,舊的保留) */
  async saveIntake(patientId: string, input: Partial<Omit<Intake, 'id' | 'patient_id' | 'created_at' | 'updated_at'>>): Promise<Intake> {
    const t = this.now();
    const txt = (v: string | null | undefined): string | null => (v ?? '').trim() || null;
    const row: Intake = {
      id: this.newId(), patient_id: patientId, recorded_on: input.recorded_on ?? t.slice(0, 10),
      diagnoses: { items: (input.diagnoses?.items ?? []).map((d) => ({ code: d.code.trim().toUpperCase(), label: d.label.trim() })).filter((d) => d.code || d.label) },
      referral_source: txt(input.referral_source), onset: txt(input.onset), problems: txt(input.problems),
      medical_history: txt(input.medical_history), surgical_history: txt(input.surgical_history), medications: txt(input.medications),
      allergies: txt(input.allergies), falls: txt(input.falls), assistive_devices: txt(input.assistive_devices),
      home_environment: txt(input.home_environment), caregiver: txt(input.caregiver), prior_function: txt(input.prior_function),
      patient_goals: txt(input.patient_goals), other: txt(input.other), created_at: t, updated_at: t,
    };
    await acceptRowOrThrow(this.repo, 'intakes', row);
    return row;
  }

  /** 歷次初評資料(新→舊) */
  async listIntakes(patientId: string): Promise<Intake[]> {
    return (await this.repo.list('intakes')).filter((x) => x.patient_id === patientId).sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async latestIntake(patientId: string): Promise<Intake | null> {
    return (await this.listIntakes(patientId))[0] ?? null;
  }

  // ───────────── 營運統計 ─────────────

  async statistics(months: string[]): Promise<MonthStats[]> {
    return monthStats(months, await this.repo.list('encounters'), await this.repo.list('patients'), await this.repo.list('receipts'));
  }

  // ───────────── 薪資匯出(規格外新增) ─────────────

  /** 某月給「薪資計算本」的匯出資料:訪視(每次服務一版)、未連到訪視的收據、交通里程。不含病歷內容與完整姓名。 */
  async payrollExport(month: string): Promise<PayrollExport> {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new DomainError('invalid', '月份格式不正確');
    const patients = new Map((await this.repo.list('patients')).map((p) => [p.id, p.name]));
    return buildPayrollExport({
      month,
      exportedAt: this.now(),
      encounters: await this.repo.list('encounters'),
      receipts: await this.repo.list('receipts'),
      trips: await this.repo.list('trips'),
      patientName: (id) => patients.get(id) ?? '',
    });
  }

  /** 新增自訂動作(治療師自建,與內建動作同樣可用於介入與居家運動處方) */
  async createExercise(input: { name: string; category: Exercise['category']; sets?: number | null; reps?: number | null; duration?: string | null; video_ref?: string | null }): Promise<Exercise> {
    const name = input.name.trim();
    if (!name) throw new DomainError('required', '請填寫動作名稱');
    if ((await this.repo.list('exercises')).some((x) => x.name === name)) throw new DomainError('duplicate', `動作庫已有「${name}」`);
    const t = this.now();
    const row: Exercise = {
      id: this.newId(), name, category: input.category, region: null, video_ref: input.video_ref?.trim() || null,
      default_dose: { sets: input.sets ?? null, reps: input.reps ?? null, resistance: null, duration: input.duration?.trim() || null },
      created_at: t, updated_at: t,
    };
    await acceptRowOrThrow(this.repo, 'exercises', row);
    return row;
  }

  /** 找出同姓名、同生日的既有個案(含已結案),新增個案前用來提醒重複建檔。含個資,僅在本機比對。 */
  async findDuplicatePatients(name: string, birthDate: string, excludeId: string | null = null): Promise<Patient[]> {
    const n = name.replace(/\s+/g, '');
    if (!n || !birthDate) return [];
    return (await this.repo.list('patients')).filter((p) => p.id !== excludeId && p.birth_date === birthDate && p.name.replace(/\s+/g, '') === n);
  }

  /**
   * 今日總覽:今天的行程(不含已取消)、所有未簽章草稿(依日期新→舊)。
   * 只整理既有資料,不做任何臨床判讀。
   */
  async todayOverview(today: string): Promise<{
    appointments: { appointment: Appointment; patient: Patient | null; encounter: Encounter | null }[];
    drafts: { encounter: Encounter; patient: Patient | null }[];
  }> {
    const patients = new Map((await this.repo.list('patients')).map((p) => [p.id, p]));
    const encounters = await this.repo.list('encounters');
    const encById = new Map(encounters.map((e) => [e.id, e]));
    const appointments = (await this.listAppointments(today, today))
      .filter((a) => a.status !== 'cancelled')
      .map((a) => ({ appointment: a, patient: a.patient_id ? (patients.get(a.patient_id) ?? null) : null, encounter: a.encounter_id ? (encById.get(a.encounter_id) ?? null) : null }));
    const drafts = encounters
      .filter((e) => e.status === 'draft')
      .sort((a, b) => (b.service_date + b.start_time).localeCompare(a.service_date + a.start_time))
      .map((e) => ({ encounter: e, patient: patients.get(e.patient_id) ?? null }));
    return { appointments, drafts };
  }

  /** 修改動作庫項目(例如維護示範影片網址) */
  async updateExercise(id: string, patch: Partial<Pick<Exercise, 'name' | 'video_ref' | 'region'>>): Promise<Exercise> {
    const cur = await this.repo.get('exercises', id);
    if (!cur) throw new DomainError('not_found', '找不到動作');
    const row: Exercise = { ...cur, ...patch, updated_at: this.laterThan(cur.updated_at) };
    await acceptRowOrThrow(this.repo, 'exercises', row);
    return row;
  }

  /**
   * 組出家屬版摘要所需資料:上次(日期早於本次者)SOAP、各測驗至本次為止的趨勢、目標、下次預約。
   */
  async familySummaryInput(encounterId: string): Promise<FamilyInput> {
    const enc = await this.mustGetEncounter(encounterId);
    const patient = await this.mustGetPatient(enc.patient_id);
    const content = await this.getSoapContent(encounterId);

    const all = await this.repo.listEncountersByPatient(enc.patient_id);
    const superseded = new Set(all.map((e) => e.supersedes_id).filter((x): x is string => x !== null));
    // 「上一次」:日期、開始時間較早者;同一時間點時以建立先後為準
    const key = (e: Encounter): string => `${e.service_date}T${e.start_time}|${e.created_at}`;
    const earlier = all
      .filter((e) => e.track === 'self_pay' && e.id !== enc.id && !superseded.has(e.id) && key(e) < key(enc))
      .sort((a, b) => key(b).localeCompare(key(a)));
    const prev = earlier[0] ? await this.getSoapContent(earlier[0].id) : null;

    const trends = new Map<string, TrendPt[]>();
    for (const m of content.objective.measures) {
      const pts = (await trendFor(this.repo, enc.patient_id, m.test_id)).filter((p) => p.date <= enc.service_date);
      trends.set(m.test_id, pts.slice(-5).map((p) => ({ date: p.date, value: p.value })));
    }

    const upcoming = (await this.listAppointments(enc.service_date, addDays(enc.service_date, 90)))
      .filter((a) => a.patient_id === enc.patient_id && a.status === 'scheduled' && a.encounter_id !== enc.id && Date.parse(a.start_at) > Date.parse(`${enc.service_date}T${enc.end_time}:00+08:00`))
      .sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at))[0];

    return {
      patientName: patient.name,
      serviceDate: enc.service_date,
      content,
      prev,
      tests: await this.listTests(),
      exercises: await this.listExercises(),
      goals: await this.listGoals(enc.patient_id),
      trends,
      nextAppointment: upcoming ? { date: dateOf(upcoming.start_at), time: timeOf(upcoming.start_at) } : null,
    };
  }

  // ───────────── 長照核銷 ─────────────

  /** 新增長照設定資料(特約、人員、計畫、額度、暫停);規則檢查與簽章資料相同,在 acceptRow 內 */
  async createLtc<K extends LtcTable>(table: K, data: Omit<TableRows[K], 'id' | 'created_at' | 'updated_at'>): Promise<TableRows[K]> {
    const t = this.now();
    const row = { ...data, id: this.newId(), created_at: t, updated_at: t } as unknown as TableRows[K];
    await acceptRowOrThrow(this.repo, table, row);
    return row;
  }

  async updateLtc<K extends LtcTable>(table: K, id: string, patch: Partial<Omit<TableRows[K], 'id' | 'created_at' | 'updated_at'>>): Promise<TableRows[K]> {
    const cur = await this.repo.get(table, id);
    if (!cur) throw new DomainError('not_found', '找不到資料');
    const row = { ...cur, ...patch, updated_at: this.laterThan((cur as { updated_at: string }).updated_at) } as unknown as TableRows[K];
    await acceptRowOrThrow(this.repo, table, row);
    return row;
  }

  listLtc<K extends LtcTable>(table: K): Promise<TableRows[K][]> {
    return this.repo.list(table);
  }

  /** 標記中途結案/移居(之後須在照管系統完成 FA400) */
  closePlan(planId: string, status: 'closed_early' | 'moved', closedAt: string): Promise<TableRows['ltc_plans']> {
    return this.updateLtc('ltc_plans', planId, { status, closed_at: closedAt });
  }

  /** 記錄已在照管系統完成 FA400 提前結案設定 */
  markFa400Done(planId: string, date: string): Promise<TableRows['ltc_plans']> {
    return this.updateLtc('ltc_plans', planId, { fa400_done_at: date });
  }

  /** 全部長照服務(各版本鏈只取最新版)與其申報紀錄 */
  async ltcItems(): Promise<LtcItem[]> {
    const all = await this.repo.list('encounters');
    const superseded = new Set(all.map((e) => e.supersedes_id).filter((x): x is string => x !== null));
    const items: LtcItem[] = [];
    for (const e of all) {
      if (e.track !== 'ltc' || superseded.has(e.id)) continue;
      items.push({ encounter: e, record: await this.repo.getByEncounter('ltc_records', e.id) });
    }
    return items.sort((a, b) => a.encounter.service_date.localeCompare(b.encounter.service_date) || a.encounter.start_time.localeCompare(b.encounter.start_time));
  }

  async ltcContext(): Promise<LtcContext> {
    return {
      contracts: await this.repo.list('ltc_contracts'),
      staff: await this.repo.list('ltc_staff'),
      plans: await this.repo.list('ltc_plans'),
      quotas: await this.repo.list('ltc_quotas'),
      suspensions: await this.repo.list('ltc_suspensions'),
      patients: await this.repo.list('patients'),
    };
  }

  /**
   * 核銷預檢:候選 = 已簽章、尚未送出的長照紀錄(最新版);已送出者計入額度與重複判斷。
   * encounterIds 有值時只檢查指定紀錄。
   */
  async runPrecheck(opts: { today?: string; encounterIds?: string[] } = {}): Promise<{ issues: PrecheckIssue[]; candidates: LtcItem[] }> {
    const items = await this.ltcItems();
    const ids = opts.encounterIds ? new Set(opts.encounterIds) : null;
    const all = items.filter((i) => i.encounter.status === 'signed');
    const submitted = items.filter((i) => i.encounter.status === 'submitted');
    // 額度與重複判斷一律以「全部待上傳紀錄」一起計算(依服務日期先後分配額度),再只回報被選取的那幾筆;
    // 否則單獨檢查第 3 筆時會漏算前兩筆而誤判通過
    const issues = precheck({ today: opts.today ?? todayTaipei(), candidates: all, submitted, context: await this.ltcContext() });
    return ids ? { issues: issues.filter((i) => i.encounter_id === null || ids.has(i.encounter_id)), candidates: all.filter((i) => ids.has(i.encounter.id)) } : { issues, candidates: all };
  }

  /**
   * 標記為「已上傳 FA100」:預檢有任何錯誤即拒絕(上傳後才發現錯誤,一筆就燒掉半天)。
   * 成功後服務狀態轉為 submitted,申報狀態從 0(待審核)開始追蹤。
   */
  async markSubmitted(encounterIds: string[], today?: string): Promise<Encounter[]> {
    const { issues, candidates } = await this.runPrecheck({ today, encounterIds });
    if (candidates.length !== encounterIds.length) throw new DomainError('conflict', '只有已簽章、尚未送出的長照紀錄可以上傳');
    const blocked = blockedIds(issues);
    if (blocked.size > 0) throw new DomainError('precheck_failed', `預檢未通過:${blocked.size} 筆有錯誤,請先修正再上傳`);
    const out: Encounter[] = [];
    for (const c of candidates) {
      const row: Encounter = { ...c.encounter, status: 'submitted', updated_at: this.laterThan(c.encounter.updated_at) };
      await acceptRowOrThrow(this.repo, 'encounters', row);
      out.push(row);
    }
    return out;
  }

  /** 記錄照管系統的申報狀態(0→…→6 只能前進一格;退件 2–5 → 1) */
  async advanceSubmission(encounterId: string, to: number): Promise<LtcRecord> {
    const enc = await this.mustGetEncounter(encounterId);
    const rec = await this.repo.getByEncounter('ltc_records', encounterId);
    if (!rec) throw new DomainError('not_found', '找不到長照申報紀錄');
    if (enc.status !== 'submitted') throw new DomainError('conflict', '請先送出申報,才能記錄申報狀態');
    if (!canTransition(rec.submission_status, to)) throw new DomainError('invalid', '申報狀態只能前進一格;退件(狀態 2–5)才可回到 1');
    const row: LtcRecord = { ...rec, submission_status: to, updated_at: this.laterThan(rec.updated_at) };
    await acceptRowOrThrow(this.repo, 'ltc_records', row);
    return row;
  }

  /** 預設申報年月:服務年月的次月 */
  defaultQuotaMonth(serviceDate: string): string {
    return nextMonth(monthOf(serviceDate));
  }

  // ───────────── 字典表、目標、常用清單 ─────────────

  /** 植入預設測驗庫與動作庫;已存在的項目(含使用者修改過的)不覆蓋。 */
  async seedDictionaries(): Promise<void> {
    for (const t of SEED_TESTS) if (!(await this.repo.get('tests', t.id))) await acceptRowOrThrow(this.repo, 'tests', t);
    for (const e of SEED_EXERCISES) if (!(await this.repo.get('exercises', e.id))) await acceptRowOrThrow(this.repo, 'exercises', e);
    for (const p of SEED_PHRASES) if (!(await this.repo.get('phrases', p.id))) await acceptRowOrThrow(this.repo, 'phrases', p);
  }

  // ───────────── SOAP 常用句(規格外新增)─────────────

  /** 某欄位(或全部)未刪除的常用句,依排序 */
  async listPhrases(field?: string): Promise<Phrase[]> {
    return (await this.repo.list('phrases'))
      .filter((p) => !p.deleted && (field === undefined || p.field === field))
      .sort((a, b) => a.field.localeCompare(b.field) || a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at));
  }

  /** 新增常用句;同欄位已有相同文字就直接回傳既有的 */
  async addPhrase(field: string, text: string): Promise<Phrase> {
    const t0 = text.trim();
    if (!t0) throw new DomainError('required', '常用句不可空白');
    if (t0.length > 200) throw new DomainError('too_long', '常用句請在 200 字以內');
    const same = (await this.listPhrases(field)).find((p) => p.text === t0);
    if (same) return same;
    const t = this.now();
    const row: Phrase = { id: this.newId(), field, text: t0, sort_order: (await this.listPhrases(field)).length, deleted: false, created_at: t, updated_at: t };
    await acceptRowOrThrow(this.repo, 'phrases', row);
    return row;
  }

  async deletePhrase(id: string): Promise<void> {
    const cur = await this.repo.get('phrases', id);
    if (!cur || cur.deleted) return;
    await acceptRowOrThrow(this.repo, 'phrases', { ...cur, deleted: true, updated_at: this.laterThan(cur.updated_at) });
  }

  /** 到期提醒(行政期限):診斷證明、目標期限、長照計畫/合約/人員資格 */
  async dueReminders(today: string): Promise<DueItem[]> {
    return dueItems(today, {
      patients: await this.repo.list('patients'),
      goals: await this.repo.list('goals'),
      plans: await this.repo.list('ltc_plans'),
      contracts: await this.repo.list('ltc_contracts'),
      staff: await this.repo.list('ltc_staff'),
    });
  }

  // ───────────── 交通里程(規格外新增)─────────────

  async addTrip(input: { trip_date: string; km: number; cost: number; mode: TripMode; note?: string | null }): Promise<Trip> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.trip_date)) throw new DomainError('invalid_date', '請填寫日期');
    if (!Number.isFinite(input.km) || input.km < 0) throw new DomainError('invalid', '里程請填 0 以上的數字');
    if (!Number.isInteger(input.cost) || input.cost < 0) throw new DomainError('invalid', '費用請填 0 以上的整數');
    if (input.km === 0 && input.cost === 0) throw new DomainError('required', '請填寫里程或費用');
    const t = this.now();
    const row: Trip = { id: this.newId(), trip_date: input.trip_date, km: Math.round(input.km * 10) / 10, cost: input.cost, mode: input.mode, note: input.note?.trim() || null, deleted: false, created_at: t, updated_at: t };
    await acceptRowOrThrow(this.repo, 'trips', row);
    return row;
  }

  async deleteTrip(id: string): Promise<void> {
    const cur = await this.repo.get('trips', id);
    if (!cur || cur.deleted) return;
    await acceptRowOrThrow(this.repo, 'trips', { ...cur, deleted: true, updated_at: this.laterThan(cur.updated_at) });
  }

  /** 期間內(含頭尾)未刪除的里程紀錄,依日期 */
  async listTrips(from: string, to: string): Promise<Trip[]> {
    return (await this.repo.list('trips'))
      .filter((x) => !x.deleted && x.trip_date >= from && x.trip_date <= to)
      .sort((a, b) => a.trip_date.localeCompare(b.trip_date) || a.created_at.localeCompare(b.created_at));
  }

  listTests(): Promise<TestDef[]> {
    return this.repo.list('tests').then((r) => r.sort((a, b) => a.code.localeCompare(b.code)));
  }

  listExercises(): Promise<Exercise[]> {
    return this.repo.list('exercises').then((r) => r.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant')));
  }

  async createGoal(input: Pick<Goal, 'patient_id' | 'description'> & Partial<Pick<Goal, 'baseline_value' | 'target_value' | 'deadline' | 'test_id' | 'term'>>): Promise<Goal> {
    const t = this.now();
    const row: Goal = {
      id: this.newId(),
      patient_id: input.patient_id,
      description: input.description,
      baseline_value: input.baseline_value ?? null,
      target_value: input.target_value ?? null,
      deadline: input.deadline ?? null,
      test_id: input.test_id ?? null,
      ...(input.term ? { term: input.term } : {}),
      created_at: t,
      updated_at: t,
    };
    await acceptRowOrThrow(this.repo, 'goals', row);
    return row;
  }

  listGoals(patientId: string): Promise<Goal[]> {
    // 依期程(短 → 中 → 長 → 未設定)再依建立時間排序
    const rank = (t: string | null | undefined): number => ({ short: 0, mid: 1, long: 2 })[t ?? ''] ?? 3;
    return this.repo.list('goals').then((r) => r.filter((g) => g.patient_id === patientId).sort((a, b) => rank(a.term) - rank(b.term) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)));
  }

  /**
   * 加入/移出個人常用清單。同步協定不支援刪除,因此以固定 id + sort_order < 0 表示「已移出」,
   * 多台裝置對同一項目的操作以最後寫入為準。
   */
  async setFavorite(kind: Favorite['kind'], refId: string, on: boolean): Promise<void> {
    const id = `fav-${kind}-${refId}`;
    const cur = await this.repo.get('favorites', id);
    const t = this.now();
    if (!cur && !on) return;
    const active = (await this.listFavorites(kind)).length;
    const row: Favorite = {
      id,
      kind,
      ref_id: refId,
      sort_order: on ? (cur && cur.sort_order >= 0 ? cur.sort_order : active) : -1,
      created_at: cur?.created_at ?? t,
      updated_at: cur ? this.laterThan(cur.updated_at) : t,
    };
    await acceptRowOrThrow(this.repo, 'favorites', row);
  }

  /** 個人常用清單(依排序),僅含啟用中的項目 */
  async listFavorites(kind: Favorite['kind']): Promise<Favorite[]> {
    return (await this.repo.list('favorites')).filter((f) => f.kind === kind && f.sort_order >= 0).sort((a, b) => a.sort_order - b.sort_order);
  }

  // ───────────── 內部 ─────────────

  private assertEditable(enc: Encounter): void {
    if (enc.signed_at !== null) throw new DomainError('locked', '紀錄已簽章鎖定,修改請建立新版本');
  }

  /** 產生嚴格晚於 prev 的時間戳,避免同毫秒寫入被當成舊資料。 */
  private laterThan(prev: string): string {
    const t = this.now();
    if (Date.parse(t) > Date.parse(prev)) return t;
    return toTaipeiIso(new Date(Date.parse(prev) + 1));
  }

  private async mustGetAppointment(id: string): Promise<Appointment> {
    const a = await this.repo.get('appointments', id);
    if (!a) throw new DomainError('not_found', '找不到行程');
    return a;
  }

  private async mustGetPatient(id: string): Promise<Patient> {
    const p = await this.repo.get('patients', id);
    if (!p) throw new DomainError('not_found', '找不到個案');
    return p;
  }

  private async mustGetEncounter(id: string): Promise<Encounter> {
    const e = await this.repo.get('encounters', id);
    if (!e) throw new DomainError('not_found', '找不到服務紀錄');
    return e;
  }
}
