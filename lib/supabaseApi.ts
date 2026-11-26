// Supabase 데이터 계층 — 행(snake_case) ↔ 앱(camelCase) 매핑 + CRUD.
// RLS가 접근을 강제하므로 select('*')만 해도 관리자는 전체, 일반 사용자는 본인 것만 반환됨.
import { supabase } from './supabase';
import { DEFAULT_LEAVE_POLICY, DEFAULT_WORK_POLICY } from './config';
import {
  AttendanceRecord,
  Confirmation,
  LeaveAdjustment,
  LeavePolicy,
  LeaveRequest,
  User,
  WorkPolicy,
  Workplace,
  Holiday,
  MealAllowance,
  AwayLog,
  AnomalyReview,
  AttendanceReport,
  LocationConsent,
} from './types';

function sb() {
  if (!supabase) throw new Error('Supabase가 설정되지 않았습니다.');
  return supabase;
}

// ---------- 매퍼 ----------
function recToRow(r: AttendanceRecord, userId: string) {
  return {
    id: r.id,
    user_id: userId,
    date: r.date,
    planned_start: r.plannedStart ?? null,
    check_in: r.checkIn ?? null,
    check_out: r.checkOut ?? null,
    type: r.type,
    trip_segment: r.type === 'TRIP' ? r.tripSegment ?? 'FULL' : null,
    trip_status: r.type === 'TRIP' ? r.tripStatus ?? 'REQUESTED' : null,
    trip_note: r.tripNote ?? null,
    trip_decided_by: r.tripDecidedBy ?? null,
    trip_decided_at: r.tripDecidedAt ?? null,
    workplace_id: r.workplaceId ?? null,
    workplace_name: r.workplaceName ?? null,
    in_lat: r.inLocation?.lat ?? null,
    in_lng: r.inLocation?.lng ?? null,
    in_accuracy: r.inLocation?.accuracy ?? null,
    in_verified: r.inVerified ?? null,
    out_lat: r.outLocation?.lat ?? null,
    out_lng: r.outLocation?.lng ?? null,
    out_accuracy: r.outLocation?.accuracy ?? null,
    out_verified: r.outVerified ?? null,
    pending: r.pending ?? false,
    approved_by: r.approvedBy ?? null,
    approved_at: r.approvedAt ?? null,
    note: r.note ?? null,
    hash: r.hash ?? null,
    prev_hash: r.prevHash ?? null,
    updated_at: r.updatedAt,
  };
}
function recFromRow(row: any): AttendanceRecord {
  return {
    id: row.id,
    userId: row.user_id,
    date: row.date,
    plannedStart: row.planned_start || undefined,
    checkIn: row.check_in || undefined,
    checkOut: row.check_out || undefined,
    type: row.type || 'WORK',
    // 출장 컬럼(supabase/trip.sql)이 아직 없는 DB에서도 동작하도록 전부 선택값으로 읽는다.
    tripSegment: row.trip_segment === 'AM' ? 'AM' : row.trip_segment === 'PM' ? 'PM' : row.trip_segment === 'FULL' ? 'FULL' : undefined,
    tripStatus:
      row.trip_status === 'APPROVED' ? 'APPROVED' : row.trip_status === 'REJECTED' ? 'REJECTED' : row.trip_status === 'REQUESTED' ? 'REQUESTED' : undefined,
    tripNote: row.trip_note || undefined,
    tripDecidedBy: row.trip_decided_by || undefined,
    tripDecidedAt: row.trip_decided_at || undefined,
    workplaceId: row.workplace_id || undefined,
    workplaceName: row.workplace_name || undefined,
    inLocation: row.in_lat != null ? { lat: row.in_lat, lng: row.in_lng, accuracy: row.in_accuracy ?? undefined } : undefined,
    outLocation: row.out_lat != null ? { lat: row.out_lat, lng: row.out_lng, accuracy: row.out_accuracy ?? undefined } : undefined,
    inVerified: row.in_verified ?? undefined,
    outVerified: row.out_verified ?? undefined,
    pending: row.pending ?? undefined,
    approvedBy: row.approved_by || undefined,
    approvedAt: row.approved_at || undefined,
    note: row.note || undefined,
    updatedAt: row.updated_at || new Date().toISOString(),
    hash: row.hash || undefined,
    prevHash: row.prev_hash || undefined,
  };
}
function leaveToRow(l: LeaveRequest, userId: string) {
  return {
    id: l.id,
    user_id: userId,
    date: l.date,
    hours: l.hours,
    segment: l.segment,
    category: l.category ?? 'ANNUAL',
    start_time: l.startTime ?? null,
    end_time: l.endTime ?? null,
    reason: l.reason ?? null,
    status: l.status,
    requested_at: l.requestedAt,
    decided_at: l.decidedAt ?? null,
    decided_by: l.decidedBy ?? null,
    decision_note: l.decisionNote ?? null,
    hash: l.hash ?? null,
    prev_hash: l.prevHash ?? null,
  };
}
function leaveFromRow(row: any): LeaveRequest {
  return {
    id: row.id,
    userId: row.user_id,
    date: row.date,
    hours: Number(row.hours), // numeric 열(관리자 소수 시간) — 문자열로 와도 숫자로
    segment: row.segment,
    category: row.category === 'PAID' ? 'PAID' : row.category === 'UNPAID' ? 'UNPAID' : 'ANNUAL',
    startTime: row.start_time || undefined,
    endTime: row.end_time || undefined,
    reason: row.reason || undefined,
    status: row.status,
    requestedAt: row.requested_at,
    decidedAt: row.decided_at || undefined,
    decidedBy: row.decided_by || undefined,
    decisionNote: row.decision_note || undefined,
    hash: row.hash || undefined,
    prevHash: row.prev_hash || undefined,
  };
}
function confToRow(c: Confirmation, userId: string) {
  return {
    id: c.id,
    user_id: userId,
    week_start: c.weekStart,
    week_end: c.weekEnd,
    signature: c.signature,
    auth_method: c.authMethod ?? null,
    total_worked_minutes: c.totalWorkedMinutes,
    summary_hash: c.summaryHash ?? null,
    hash: c.hash ?? null,
    prev_hash: c.prevHash ?? null,
    confirmed_at: c.confirmedAt,
  };
}
function confFromRow(row: any): Confirmation {
  return {
    id: row.id,
    userId: row.user_id,
    weekStart: row.week_start,
    weekEnd: row.week_end,
    signature: row.signature || '',
    authMethod: row.auth_method === 'PASSWORD' ? 'PASSWORD' : row.auth_method === 'NAME' ? 'NAME' : undefined,
    totalWorkedMinutes: row.total_worked_minutes || 0,
    recordHashes: [],
    summaryHash: row.summary_hash || '',
    confirmedAt: row.confirmed_at,
    hash: row.hash || undefined,
    prevHash: row.prev_hash || undefined,
  };
}

// ---------- 프로필 ----------
export async function fetchProfile(userId: string): Promise<User | null> {
  const { data } = await sb().from('profiles').select('*').eq('id', userId).maybeSingle();
  if (!data) return null;
  return {
    id: data.id,
    name: data.name,
    empNo: data.emp_no || undefined,
    hireDate: data.hire_date || undefined,
    resignDate: data.resign_date || undefined,
    isAdmin: !!data.is_admin,
    createdAt: data.created_at,
  };
}

export interface ProfileBrief {
  name: string;
  empNo?: string;
  hireDate?: string;
  resignDate?: string;
  isAdmin?: boolean;
  archived?: boolean;
}
export async function fetchProfilesMap(): Promise<Record<string, ProfileBrief>> {
  let { data, error } = await sb().from('profiles').select('id,name,emp_no,hire_date,resign_date,is_admin,archived_at');
  // supabase/resign_date.sql 적용 전 DB 하위호환 — 퇴사일 없이 다시 읽는다.
  if (error) ({ data } = await sb().from('profiles').select('id,name,emp_no,hire_date,is_admin,archived_at'));
  const map: Record<string, ProfileBrief> = {};
  (data || []).forEach(
    (p: any) =>
      (map[p.id] = {
        name: p.name,
        empNo: p.emp_no || undefined,
        hireDate: p.hire_date || undefined,
        resignDate: p.resign_date || undefined,
        isAdmin: !!p.is_admin,
        archived: !!p.archived_at,
      })
  );
  return map;
}

// 직원 퇴사 처리(퇴사일 + 아카이브) / 복구(아카이브만 해제 — 퇴사일은 남겨 집계를 퇴사일까지로 묶는다)
export async function setProfileArchived(userId: string, archived: boolean, resignDate?: string) {
  const row: Record<string, unknown> = { archived_at: archived ? new Date().toISOString() : null };
  if (archived) row.resign_date = resignDate || null;
  const { error } = await sb().from('profiles').update(row).eq('id', userId);
  if (error) throw error;
}

export async function updateProfileRow(userId: string, patch: Partial<User>) {
  const row: any = {};
  if (patch.name !== undefined) row.name = patch.name;
  if (patch.empNo !== undefined) row.emp_no = patch.empNo || null;
  if (patch.hireDate !== undefined) row.hire_date = patch.hireDate || null;
  if (patch.resignDate !== undefined) row.resign_date = patch.resignDate || null;
  if (patch.isAdmin !== undefined) row.is_admin = patch.isAdmin;
  const { error } = await sb().from('profiles').update(row).eq('id', userId);
  if (error) throw error;
}

// ---------- 근태 기록 ----------
export async function fetchRecords(): Promise<AttendanceRecord[]> {
  const { data } = await sb().from('records').select('*').order('date', { ascending: false });
  return (data || []).map(recFromRow);
}
export async function upsertRecord(r: AttendanceRecord, userId: string) {
  const row = recToRow(r, userId) as Record<string, unknown>;
  const { error } = await sb().from('records').upsert(row, { onConflict: 'id' });
  if (!error) return;
  // 나중에 추가된 컬럼(supabase/trip.sql · location_accuracy.sql)이 아직 적용되지 않은 DB 하위호환 —
  // 그 필드만 빼고 재시도해서 출퇴근 기록 자체는 절대 실패하지 않게 한다.
  const msg = error.message || '';
  const missing = [
    ...(/trip_/.test(msg) ? ['trip_segment', 'trip_status', 'trip_note', 'trip_decided_by', 'trip_decided_at'] : []),
    ...(/_accuracy/.test(msg) ? ['in_accuracy', 'out_accuracy'] : []),
  ];
  if (missing.length) {
    const legacy = { ...row };
    missing.forEach((k) => delete legacy[k]);
    const { error: e2 } = await sb().from('records').upsert(legacy, { onConflict: 'id' });
    if (!e2) {
      console.warn(`records: ${missing.join(', ')} 컬럼이 없습니다 — npm run db:migrate 로 supabase/ 마이그레이션을 적용하세요.`);
      return;
    }
    throw e2;
  }
  throw error;
}
export async function deleteRecordsOf(userId: string) {
  await sb().from('records').delete().eq('user_id', userId);
}

// ---------- 연차 ----------
export async function fetchLeaves(): Promise<LeaveRequest[]> {
  const { data } = await sb().from('leaves').select('*').order('date', { ascending: false });
  return (data || []).map(leaveFromRow);
}
export async function upsertLeave(l: LeaveRequest, userId: string) {
  const { error } = await sb().from('leaves').upsert(leaveToRow(l, userId), { onConflict: 'id' });
  if (error) throw error;
}
export async function deleteLeave(id: string) {
  const { error } = await sb().from('leaves').delete().eq('id', id);
  if (error) throw error;
}

// ---------- 확인(전자서명) ----------
export async function fetchConfirmations(): Promise<Confirmation[]> {
  const { data } = await sb().from('confirmations').select('*');
  return (data || []).map(confFromRow);
}
export async function upsertConfirmation(c: Confirmation, userId: string) {
  // (user_id, week_start) 자연키로 upsert → 같은 주 재서명 시 unique 위반으로 조용히 실패하던 문제 제거.
  const { error } = await sb()
    .from('confirmations')
    .upsert(confToRow(c, userId), { onConflict: 'user_id,week_start' });
  if (error) throw error;
}
export async function deleteConfirmation(id: string) {
  const { error } = await sb().from('confirmations').delete().eq('id', id);
  if (error) throw error;
}

// ---------- 근무지 ----------
export async function fetchWorkplaces(): Promise<Workplace[]> {
  const { data } = await sb().from('workplaces').select('*').order('name');
  return (data || []).map((w: any) => ({ id: w.id, name: w.name, lat: w.lat, lng: w.lng, radius: w.radius }));
}
export async function insertWorkplace(w: Workplace) {
  const { error } = await sb().from('workplaces').insert({ id: w.id, name: w.name, lat: w.lat, lng: w.lng, radius: w.radius });
  if (error) throw error;
}
export async function deleteWorkplace(id: string) {
  const { error } = await sb().from('workplaces').delete().eq('id', id);
  if (error) throw error;
}

// ---------- 공휴일 ----------
export async function fetchHolidays(): Promise<Holiday[]> {
  const { data } = await sb().from('company_holidays').select('*').order('day');
  return (data || []).map((h: any) => ({ day: h.day, name: h.name }));
}
export async function insertHoliday(h: Holiday) {
  const { error } = await sb().from('company_holidays').upsert({ day: h.day, name: h.name }, { onConflict: 'day' });
  if (error) throw error;
}
export async function deleteHoliday(day: string) {
  const { error } = await sb().from('company_holidays').delete().eq('day', day);
  if (error) throw error;
}

// ---------- 위치정보 동의 ----------
export async function fetchConsents(): Promise<LocationConsent[]> {
  const { data } = await sb().from('location_consents').select('*');
  return (data || []).map((c: any) => ({ userId: c.user_id, agreedAt: c.agreed_at, ip: c.ip || undefined, userAgent: c.user_agent || undefined, version: c.version || undefined }));
}

// ---------- 근태 승인(관리자) ----------
export async function adminApproveRecord(id: string, approvedBy: string) {
  const { error } = await sb()
    .from('records')
    .update({ pending: false, approved_by: approvedBy, approved_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw error;
}
export async function adminDeleteRecord(id: string) {
  const { error } = await sb().from('records').delete().eq('id', id);
  if (error) throw error;
}

// ---------- 출장 인정(관리자) ----------
// 승인(APPROVED)하면 그 날 출장 구간만큼 근로시간이 인정된다. 불인정(REJECTED)이면 실근로만 인정.
export async function adminDecideTrip(id: string, status: 'APPROVED' | 'REJECTED', decidedBy: string) {
  const { error } = await sb()
    .from('records')
    .update({ trip_status: status, trip_decided_by: decidedBy, trip_decided_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw error;
}

// ---------- 저녁식대 ----------
export async function fetchMeals(): Promise<MealAllowance[]> {
  const { data } = await sb().from('meal_allowances').select('*').order('date', { ascending: false });
  return (data || []).map((m: any) => ({ id: m.id, userId: m.user_id, date: m.date, amount: Number(m.amount) || 0, note: m.note || undefined, createdAt: m.created_at }));
}
export async function upsertMeal(m: MealAllowance, userId: string) {
  const { error } = await sb()
    .from('meal_allowances')
    .upsert({ id: m.id, user_id: userId, date: m.date, amount: m.amount, note: m.note ?? null }, { onConflict: 'user_id,date' });
  if (error) throw error;
}
export async function deleteMeal(id: string) {
  const { error } = await sb().from('meal_allowances').delete().eq('id', id);
  if (error) throw error;
}

// ---------- 무단이탈(관리자 기록) ----------
export async function fetchAwayLogs(): Promise<AwayLog[]> {
  const { data } = await sb().from('away_logs').select('*').order('date', { ascending: false });
  return (data || []).map((a: any) => ({
    id: a.id,
    userId: a.user_id,
    date: a.date,
    startTime: a.start_time || undefined,
    endTime: a.end_time || undefined,
    minutes: Number(a.minutes) || 0,
    note: a.note || undefined,
    createdBy: a.created_by || undefined,
    createdAt: a.created_at || undefined,
  }));
}
export async function upsertAwayLog(a: AwayLog, userId: string) {
  const { error } = await sb()
    .from('away_logs')
    .upsert(
      {
        id: a.id,
        user_id: userId,
        date: a.date,
        start_time: a.startTime ?? null,
        end_time: a.endTime ?? null,
        minutes: a.minutes,
        note: a.note ?? null,
        created_by: a.createdBy ?? null,
      },
      { onConflict: 'id' }
    );
  if (error) throw error;
}
export async function deleteAwayLog(id: string) {
  const { error } = await sb().from('away_logs').delete().eq('id', id);
  if (error) throw error;
}

// ---------- 이상징후 관리자 확인 ----------
// anomaly_reviews 테이블(supabase/anomaly_review.sql)이 아직 없거나 권한이 없으면
// 조용히 빈 목록으로 동작한다(기능이 없던 상태와 동일 — 앱이 깨지지 않게).
// 테이블이 없거나 권한이 없으면 null — 호출부가 로컬 캐시를 그대로 유지하도록(빈 배열로 덮어쓰지 않게).
export async function fetchAnomalyReviews(): Promise<AnomalyReview[] | null> {
  const { data, error } = await sb().from('anomaly_reviews').select('*');
  if (error) {
    console.warn('anomaly_reviews fetch (supabase/anomaly_review.sql 적용 필요?)', error.message);
    return null;
  }
  return (data || []).map((r: any) => ({
    id: r.id,
    userId: r.user_id,
    date: r.date,
    reviewedBy: r.reviewed_by || undefined,
    reviewedAt: r.reviewed_at || undefined,
    note: r.note || undefined,
  }));
}
export async function upsertAnomalyReview(r: AnomalyReview) {
  const { error } = await sb()
    .from('anomaly_reviews')
    .upsert(
      {
        id: r.id,
        user_id: r.userId,
        date: r.date,
        reviewed_by: r.reviewedBy ?? null,
        reviewed_at: r.reviewedAt ?? new Date().toISOString(),
        note: r.note ?? null,
      },
      { onConflict: 'user_id,date' }
    );
  if (error) throw error;
}
export async function deleteAnomalyReview(userId: string, date: string) {
  const { error } = await sb().from('anomaly_reviews').delete().eq('user_id', userId).eq('date', date);
  if (error) throw error;
}

// ---------- 출퇴근 실패 보고 ----------
// attendance_reports(supabase/attendance_reports.sql)가 아직 없거나 권한이 없으면 null — 캐시를 그대로 둔다.
function reportFromRow(r: any): AttendanceReport {
  return {
    id: r.id,
    userId: r.user_id,
    date: r.date,
    kind: r.kind,
    attemptedAt: r.attempted_at,
    reason: r.reason,
    detail: r.detail || undefined,
    point: r.lat != null && r.lng != null ? { lat: r.lat, lng: r.lng, accuracy: r.accuracy ?? undefined } : undefined,
    within: r.within ?? undefined,
    workplaceName: r.workplace_name || undefined,
    distance: r.distance_m ?? undefined,
    message: r.message || undefined,
    status: r.status,
    decidedBy: r.decided_by || undefined,
    decidedAt: r.decided_at || undefined,
    decisionNote: r.decision_note || undefined,
    createdAt: r.created_at || undefined,
  };
}
export async function fetchReports(): Promise<AttendanceReport[] | null> {
  const { data, error } = await sb().from('attendance_reports').select('*').order('created_at', { ascending: false });
  if (error) {
    console.warn('attendance_reports fetch (supabase/attendance_reports.sql 적용 필요?)', error.message);
    return null;
  }
  return (data || []).map(reportFromRow);
}
export async function insertReport(r: AttendanceReport): Promise<AttendanceReport> {
  const { data, error } = await sb()
    .from('attendance_reports')
    .insert({
      id: r.id,
      user_id: r.userId,
      date: r.date,
      kind: r.kind,
      attempted_at: r.attemptedAt,
      reason: r.reason,
      detail: r.detail ?? null,
      lat: r.point?.lat ?? null,
      lng: r.point?.lng ?? null,
      accuracy: r.point?.accuracy ?? null,
      within: r.within ?? null,
      workplace_name: r.workplaceName ?? null,
      distance_m: r.distance != null && isFinite(r.distance) ? r.distance : null,
      message: r.message ?? null,
    })
    .select('*')
    .single();
  if (error) throw error;
  return reportFromRow(data);
}
export async function cancelReport(id: string) {
  const { error } = await sb().from('attendance_reports').update({ status: 'CANCELED' }).eq('id', id);
  if (error) throw error;
}
export async function decideReport(id: string, status: 'APPROVED' | 'REJECTED', by: string, note?: string) {
  const { error } = await sb()
    .from('attendance_reports')
    .update({ status, decided_by: by, decided_at: new Date().toISOString(), decision_note: note ?? null })
    .eq('id', id);
  if (error) throw error;
}

// ---------- 정책 ----------
export async function fetchPolicies(): Promise<{ workPolicy: WorkPolicy; leavePolicy: LeavePolicy }> {
  const { data } = await sb().from('app_settings').select('*').eq('id', 1).maybeSingle();
  return {
    workPolicy: { ...DEFAULT_WORK_POLICY, ...((data?.work_policy as object) || {}) },
    leavePolicy: { ...DEFAULT_LEAVE_POLICY, ...((data?.leave_policy as object) || {}) },
  };
}
export async function savePolicies(patch: { workPolicy?: WorkPolicy; leavePolicy?: LeavePolicy }) {
  const row: any = { id: 1, updated_at: new Date().toISOString() };
  if (patch.workPolicy) row.work_policy = patch.workPolicy;
  if (patch.leavePolicy) row.leave_policy = patch.leavePolicy;
  const { error } = await sb().from('app_settings').upsert(row, { onConflict: 'id' });
  if (error) throw error;
}

// ---------- 연차 조정 ----------
export async function fetchAdjustments(): Promise<LeaveAdjustment[]> {
  const { data } = await sb().from('leave_adjustments').select('*');
  return (data || []).map((a: any) => ({ userId: a.user_id, hours: Number(a.hours), note: a.note || undefined, at: a.at }));
}
export async function insertAdjustment(userId: string, hours: number, note: string, createdBy: string) {
  const { error } = await sb().from('leave_adjustments').insert({ user_id: userId, hours, note, created_by: createdBy });
  if (error) throw error;
}
