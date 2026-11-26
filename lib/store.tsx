// 앱 전역 상태 — Supabase Auth + Postgres(RLS) 백엔드. localStorage는 오프라인 캐시.
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_SETTINGS, STORAGE_KEYS, MEAL_DAILY_LIMIT, CONSENT_VERSION } from './config';
import { getItem, setItem } from './storage';
import {
  AttendanceRecord,
  AttendanceType,
  Confirmation,
  GeoPoint,
  LeaveAdjustment,
  LeaveRequest,
  LeaveSegment,
  LeaveCategory,
  LeaveUnit,
  TripSegment,
  TripStatus,
  Settings,
  User,
  Workplace,
  WorkPolicy,
  LeavePolicy,
  Holiday,
  MealAllowance,
  AwayLog,
  AnomalyReview,
  LocationConsent,
  AttemptLog,
  AttendanceReport,
} from './types';
import { chainHash } from './hash';
import { confIntegrityHash, confirmationCovering } from './confirmation';
import { isFailedAttempt, pruneAttempts, reportApprovalPlan, REPORT_REASON_LABELS } from './attemptLog';
import { PeriodKind, PeriodDay, PeriodClearPlan } from './period';
import { dateKey, ceilTimeToStep, timeHM, hmToMinutes } from './time';
import { supabase, isSupabaseConfigured, makeTempClient } from './supabase';
import * as liveApi from './supabaseApi';

// 관리자 '근로자 화면 미리보기'용 — 읽기(fetch*)는 실제로 하고, 쓰기는 전부 아무 일도 하지 않는다.
// 미리보기에서 누른 출퇴근·휴가 신청·서명 등은 화면(로컬 상태)에만 남고 서버에는 가지 않는다.
const sandboxApi = Object.fromEntries(
  Object.entries(liveApi).map(([k, v]) => [k, k.startsWith('fetch') || typeof v !== 'function' ? v : async () => undefined])
) as unknown as typeof liveApi;

function uid(prefix: string): string {
  return `${prefix}_${new Date().getTime().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
}

// 디버그/테스트 전용 계정(name='test'). 로그인은 되지만 직원 목록·집계·선택 UI에서 항상 제외한다.
export function isTestAccount(p: { name?: string }): boolean {
  return (p.name || '').trim().toLowerCase() === 'test';
}
// 직원 계정 여부. 관리자 전용 계정(관리자 권한 + 입사일 없음)과 테스트 계정은 직원이 아니므로
// 직원 선택/목록/입력 UI에서 제외한다. (근무하는 직원이 관리자 권한을 받은 경우엔
// 입사일이 있으므로 계속 직원으로 취급된다.)
export function isEmployeeAccount(p: { isAdmin?: boolean; hireDate?: string; name?: string }): boolean {
  return !isTestAccount(p) && !(p.isAdmin && !p.hireDate);
}
// 현재 재직 중인 직원(관리자 전용 계정·테스트·아카이브(퇴사) 제외) — 활성 목록/선택/집계용.
export function isActiveEmployee(p: { isAdmin?: boolean; hireDate?: string; archived?: boolean; name?: string }): boolean {
  return isEmployeeAccount(p) && !p.archived;
}

interface CreateEmployeeArgs {
  email: string;
  password: string;
  name: string;
  empNo?: string;
  hireDate?: string;
}
interface AuthResult {
  ok: boolean;
  error?: string;
  needConfirm?: boolean;
}

interface StoreValue {
  ready: boolean;
  needsConfig: boolean;
  authed: boolean;
  busy: boolean;
  user: User | null; // 미리보기 중이면 그 직원(관리자 아님으로 보임)
  // 관리자 '근로자 화면 미리보기' — 고른 직원의 화면·데이터를 보되 서버에는 아무것도 저장하지 않는다.
  previewAs: string | null;
  startPreview: (userId: string) => void;
  stopPreview: () => Promise<void>;
  settings: Settings;
  records: AttendanceRecord[];
  leaves: LeaveRequest[];
  adjustments: LeaveAdjustment[];
  confirmations: Confirmation[];
  profilesById: Record<string, { name: string; empNo?: string; hireDate?: string; resignDate?: string; isAdmin?: boolean; archived?: boolean }>;
  holidays: Holiday[];
  holidaySet: Set<string>;
  meals: MealAllowance[];
  awayLogs: AwayLog[];
  // 이상징후 관리자 확인 — key `${userId}|${date}`
  anomalyReviews: AnomalyReview[];
  anomalyReviewKeys: Set<string>;
  consents: LocationConsent[];
  adminUnlocked: boolean;

  login: (name: string, password: string) => Promise<AuthResult>;
  adminCreateEmployee: (a: CreateEmployeeArgs) => Promise<AuthResult>;
  logout: () => Promise<void>;
  changePassword: (newPw: string) => Promise<AuthResult>;
  verifyPassword: (password: string) => Promise<boolean>;
  passwordChanged: boolean; // 초기 비밀번호에서 변경했는지
  updateProfile: (patch: Partial<User>) => Promise<void>;
  adminUpdateProfile: (userId: string, patch: { name?: string; empNo?: string; hireDate?: string; resignDate?: string; isAdmin?: boolean }) => Promise<void>;
  adminArchiveEmployee: (userId: string, archived: boolean, resignDate?: string) => Promise<void>;
  adminDeleteEmployee: (userId: string) => Promise<{ ok: boolean; error?: string }>;
  refresh: () => Promise<void>;

  // 반환값: true=서버 저장 성공(또는 로컬 전용 모드), false=서버 저장 실패(미저장 대기열에 넣고 자동 재시도)
  checkIn: (args: {
    type: AttendanceType;
    tripSegment?: TripSegment; // 출장 구간(종일/오전/오후) — type='TRIP'일 때
    point?: GeoPoint;
    workplace?: Workplace | null;
    within?: boolean;
    pending?: boolean;
    at?: number; // 버튼을 누른 시각(epoch ms). 위치 확인에 걸린 몇 초가 출근 시각에 더해지지 않게 한다.
  }) => Promise<boolean>;
  checkOut: (args: { point?: GeoPoint; within?: boolean; at?: number }) => Promise<boolean>;
  unsynced: AttendanceRecord[]; // 서버 저장 실패로 재전송 대기 중인 기록
  resyncRecords: () => Promise<void>; // 미저장 기록 수동 재전송
  clearAllRecords: () => Promise<void>;
  adminApproveAttendance: (recordId: string) => Promise<void>;
  adminRejectAttendance: (recordId: string) => Promise<void>;
  // 관리자: 출장 인정(승인) / 불인정 — 승인해야 출장 구간이 근로시간으로 인정된다.
  adminDecideTrip: (recordId: string, approve: boolean) => Promise<void>;
  // 관리자 대리 편집(직원 근태)
  adminSaveRecord: (
    userId: string,
    date: string,
    fields: {
      checkIn?: string | null;
      checkOut?: string | null;
      plannedStart?: string;
      type?: AttendanceType;
      tripSegment?: TripSegment;
      tripStatus?: TripStatus;
      tripNote?: string;
      note?: string;
    }
  ) => Promise<void>;
  adminDeleteRecord: (id: string) => Promise<void>;

  requestLeave: (req: { date: string; hours: LeaveUnit; segment: LeaveSegment; category?: LeaveCategory; startTime?: string; endTime?: string; reason?: string }) => Promise<void>;
  cancelLeave: (id: string) => Promise<void>;
  decideLeave: (id: string, approve: boolean, note?: string) => Promise<void>;
  // 관리자 대리 편집(직원 연차)
  // 관리자는 시간 제한 없음(1.5h, 40분 …) — 직원 신청만 2/4/6/8h 단위
  adminAddLeave: (userId: string, req: { date: string; hours: number; segment: LeaveSegment; category?: LeaveCategory; startTime?: string; endTime?: string; reason?: string }) => Promise<void>;
  adminDeleteLeave: (id: string) => Promise<void>;
  // 관리자 기간 등록/취소(휴가·출장) — planPeriod/planPeriodClear 결과를 한 번에 반영. 서버 저장 실패 건수를 돌려준다.
  adminApplyPeriod: (userId: string, kind: PeriodKind, days: PeriodDay[], note?: string) => Promise<{ saved: number; failed: number }>;
  adminClearPeriod: (userId: string, plan: PeriodClearPlan) => Promise<{ saved: number; failed: number }>;
  // 근무 중 실시간 외출(중간 연차) — 시작/복귀/취소
  startOuting: () => Promise<void>;
  endOuting: () => Promise<void>;
  cancelOuting: () => Promise<void>;
  addAdjustment: (userId: string, hours: number, note?: string) => Promise<void>;

  addConfirmation: (c: Omit<Confirmation, 'id' | 'prevHash' | 'hash'>) => Promise<void>;
  removeConfirmation: (id: string) => Promise<void>;

  addWorkplace: (wp: Omit<Workplace, 'id'>) => Promise<void>;
  removeWorkplace: (id: string) => Promise<void>;
  adminAddHoliday: (day: string, name: string) => Promise<void>;
  adminRemoveHoliday: (day: string) => Promise<void>;
  adminSyncHolidays: (fromYear: number, toYear: number) => Promise<{ ok: boolean; count?: number; error?: string }>;
  setMeal: (date: string, amount: number, note?: string) => Promise<void>;
  removeMeal: (id: string) => Promise<void>;
  // 관리자: 무단이탈 기록 추가/삭제
  adminAddAway: (userId: string, a: { date: string; startTime?: string; endTime?: string; minutes: number; note?: string }) => Promise<void>;
  adminDeleteAway: (id: string) => Promise<void>;
  // 관리자: 이상징후 확인 처리 / 되돌리기 (표시만 가라앉힘 — 점수·집계는 그대로)
  adminReviewAnomaly: (userId: string, date: string, note?: string) => Promise<void>;
  adminUnreviewAnomaly: (userId: string, date: string) => Promise<void>;
  recordConsent: () => Promise<{ ok: boolean; error?: string }>;
  updateWorkPolicy: (patch: Partial<WorkPolicy>) => Promise<void>;
  updateLeavePolicy: (patch: Partial<LeavePolicy>) => Promise<void>;

  // 근무 중 출장 전환 — 회사에 출근했다가 출장을 나갈 때(오후/종일). 관리자 승인 대기로 들어간다.
  switchToTrip: (segment: TripSegment, note?: string) => Promise<boolean>;
  cancelTrip: () => Promise<boolean>; // 승인 전 출장을 일반 근무로 되돌림
  // 출퇴근 시도 기록(기기에만) · 실패 보고
  attempts: AttemptLog[]; // 지금 사용자의 시도 기록(최신순)
  logAttempt: (a: Omit<AttemptLog, 'id' | 'userId' | 'date'>) => void;
  reports: AttendanceReport[]; // 직원=본인 보고, 관리자=전체
  submitReport: (attemptId: string, message?: string) => Promise<{ ok: boolean; error?: string }>;
  cancelReport: (id: string) => Promise<void>;
  adminDecideReport: (id: string, approve: boolean, note?: string) => Promise<{ ok: boolean; error?: string }>;
}

const Ctx = createContext<StoreValue | null>(null);
export function useStore(): StoreValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useStore must be used within StoreProvider');
  return v;
}

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [authed, setAuthed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [authUser, setUser] = useState<User | null>(null); // 실제 로그인 사용자
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [unsynced, setUnsynced] = useState<AttendanceRecord[]>([]);
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [adjustments, setAdjustments] = useState<LeaveAdjustment[]>([]);
  const [confirmations, setConfirmations] = useState<Confirmation[]>([]);
  const [profilesById, setProfilesById] = useState<Record<string, { name: string; empNo?: string; hireDate?: string; resignDate?: string; isAdmin?: boolean; archived?: boolean }>>({});
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [meals, setMeals] = useState<MealAllowance[]>([]);
  const [awayLogs, setAwayLogs] = useState<AwayLog[]>([]);
  const [anomalyReviews, setAnomalyReviews] = useState<AnomalyReview[]>([]);
  const [consents, setConsents] = useState<LocationConsent[]>([]);
  // 출퇴근 시도 기록(이 기기, 모든 사용자 항목) — 서버가 아니라 기기에 남긴다(서버 장애 때도 남아야 하므로)
  const [deviceAttempts, setDeviceAttempts] = useState<AttemptLog[]>([]);
  const attemptsRef = useRef<AttemptLog[]>([]);
  const [reports, setReports] = useState<AttendanceReport[]>([]);
  // 초기 비밀번호에서 한 번이라도 변경했는지 (auth user_metadata.password_changed)
  const [passwordChanged, setPasswordChanged] = useState(true);

  // 관리자 '근로자 화면 미리보기' — 고른 직원으로 보이게(user) 하고 서버 쓰기는 막는다(api = sandbox).
  // 새로고침하면 풀린다(저장하지 않음). 실제 로그인은 authUser 그대로.
  const [previewAs, setPreviewAs] = useState<string | null>(null);
  const previewProfile = previewAs && authUser?.isAdmin ? profilesById[previewAs] : undefined;
  const previewing = !!previewProfile;
  const user = useMemo<User | null>(
    () =>
      previewAs && previewProfile
        ? {
            id: previewAs,
            name: previewProfile.name,
            empNo: previewProfile.empNo,
            hireDate: previewProfile.hireDate,
            resignDate: previewProfile.resignDate,
            isAdmin: false,
            createdAt: '',
          }
        : authUser,
    [authUser, previewAs, previewProfile]
  );
  const api = previewing ? sandboxApi : liveApi;

  const needsConfig = !isSupabaseConfigured;

  // 오프라인 캐시 로드(즉시 페인트용)
  useEffect(() => {
    (async () => {
      const [u, cRec, cLv, cConf, cSet, cAdj, cHol, cMeal, cCon] = await Promise.all([
        getItem<User>(STORAGE_KEYS.USER),
        getItem<AttendanceRecord[]>(STORAGE_KEYS.RECORDS),
        getItem<LeaveRequest[]>(STORAGE_KEYS.LEAVES),
        getItem<Confirmation[]>(STORAGE_KEYS.CONFIRMATIONS),
        getItem<Settings>(STORAGE_KEYS.SETTINGS),
        getItem<LeaveAdjustment[]>(STORAGE_KEYS.LEAVE_ADJUSTMENTS),
        getItem<Holiday[]>(STORAGE_KEYS.HOLIDAYS),
        getItem<MealAllowance[]>(STORAGE_KEYS.MEALS),
        getItem<LocationConsent[]>(STORAGE_KEYS.CONSENTS),
      ]);
      if (u) setUser(u);
      if (cRec) setRecords(cRec);
      if (cLv) setLeaves(cLv);
      if (cHol) setHolidays(cHol);
      if (cMeal) setMeals(cMeal);
      if (cCon) setConsents(cCon);
      if (cConf) setConfirmations(cConf);
      if (cSet) setSettings({ ...DEFAULT_SETTINGS, ...cSet });
      if (cAdj) setAdjustments(cAdj);
      const cAway = await getItem<AwayLog[]>(STORAGE_KEYS.AWAY);
      if (cAway) setAwayLogs(cAway);
      const cReview = await getItem<AnomalyReview[]>(STORAGE_KEYS.ANOMALY_REVIEWS);
      if (cReview) setAnomalyReviews(cReview);
      const cAtt = await getItem<AttemptLog[]>(STORAGE_KEYS.ATTEMPT_LOG);
      if (cAtt) {
        attemptsRef.current = cAtt;
        setDeviceAttempts(cAtt);
      }
      const cRep = await getItem<AttendanceReport[]>(STORAGE_KEYS.REPORTS);
      if (cRep) setReports(cRep);

      if (!supabase) {
        setReady(true);
        return;
      }
      const { data } = await supabase.auth.getSession();
      if (data.session?.user) {
        await loadAll(data.session.user.id).catch(() => {});
        setPasswordChanged(!!data.session.user.user_metadata?.password_changed);
        setAuthed(true);
      }
      setReady(true);

      supabase.auth.onAuthStateChange(async (event, session) => {
        if (event === 'SIGNED_IN' && session?.user) {
          await loadAll(session.user.id).catch(() => {});
          setPasswordChanged(!!session.user.user_metadata?.password_changed);
          setAuthed(true);
        } else if (event === 'SIGNED_OUT') {
          setAuthed(false);
          setUser(null);
          setRecords([]);
          setLeaves([]);
          setConfirmations([]);
          setAdjustments([]);
          setMeals([]);
          setAwayLogs([]);
          setAnomalyReviews([]);
          setReports([]);
          setConsents([]);
        }
      });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadAll(userId: string) {
    const [me, pmap, recs, lvs, confs, wps, pol, adjs, hols, mealsData, consentsData, awayData, reviewData, reportData] = await Promise.all([
      api.fetchProfile(userId),
      api.fetchProfilesMap(),
      api.fetchRecords(),
      api.fetchLeaves(),
      api.fetchConfirmations(),
      api.fetchWorkplaces(),
      api.fetchPolicies(),
      api.fetchAdjustments(),
      api.fetchHolidays().catch(() => [] as Holiday[]),
      api.fetchMeals().catch(() => [] as MealAllowance[]),
      api.fetchConsents().catch(() => [] as LocationConsent[]),
      api.fetchAwayLogs().catch(() => [] as AwayLog[]),
      api.fetchAnomalyReviews().catch(() => null),
      api.fetchReports().catch(() => null),
    ]);
    const recs2 = recs.map((r) => ({ ...r, userName: pmap[r.userId]?.name, empNo: pmap[r.userId]?.empNo }));
    const lvs2 = lvs.map((l) => ({ ...l, userName: pmap[l.userId]?.name, empNo: pmap[l.userId]?.empNo }));
    const meals2 = mealsData.map((m) => ({ ...m, userName: pmap[m.userId]?.name }));
    const away2 = awayData.map((a) => ({ ...a, userName: pmap[a.userId]?.name }));
    const nextSettings: Settings = { workplaces: wps, workPolicy: pol.workPolicy, leavePolicy: pol.leavePolicy };
    setUser(me);
    setProfilesById(pmap);
    setRecords(recs2);
    setLeaves(lvs2);
    setConfirmations(confs);
    setSettings(nextSettings);
    setAdjustments(adjs);
    setHolidays(hols);
    setMeals(meals2);
    setAwayLogs(away2);
    // reviewData=null → 테이블 미적용/권한 없음. 로컬 캐시를 지우지 않고 그대로 둔다.
    if (reviewData) setAnomalyReviews(reviewData);
    // reportData=null → attendance_reports 미적용/권한 없음. 캐시 유지.
    const reports2 = reportData ? reportData.map((r) => ({ ...r, userName: pmap[r.userId]?.name })) : null;
    if (reports2) setReports(reports2);
    setConsents(consentsData);
    // 캐시
    if (me) await setItem(STORAGE_KEYS.USER, me);
    await setItem(STORAGE_KEYS.CONSENTS, consentsData);
    await setItem(STORAGE_KEYS.MEALS, meals2);
    await setItem(STORAGE_KEYS.AWAY, away2);
    if (reviewData) await setItem(STORAGE_KEYS.ANOMALY_REVIEWS, reviewData);
    if (reports2) await setItem(STORAGE_KEYS.REPORTS, reports2);
    await setItem(STORAGE_KEYS.HOLIDAYS, hols);
    await setItem(STORAGE_KEYS.RECORDS, recs2);
    await setItem(STORAGE_KEYS.LEAVES, lvs2);
    await setItem(STORAGE_KEYS.CONFIRMATIONS, confs);
    await setItem(STORAGE_KEYS.SETTINGS, nextSettings);
    await setItem(STORAGE_KEYS.LEAVE_ADJUSTMENTS, adjs);
  }

  // 항상 실제 로그인 사용자로 다시 읽는다(loadAll이 user를 그 프로필로 덮어쓰므로 미리보기 대상 id를 넘기면 안 됨).
  // 미리보기 중이면 로컬에만 남아 있던 연습 기록도 이걸로 사라진다.
  const refresh = async () => {
    if (supabase && authUser) await loadAll(authUser.id).catch(() => {});
  };

  const startPreview = (userId: string) => {
    if (!authUser?.isAdmin || !profilesById[userId]) return;
    setPreviewAs(userId);
  };
  const stopPreview = async () => {
    setPreviewAs(null);
    await refresh();
  };

  // ---- auth ----
  // 직원 로그인: 이름 → (서버 함수로) 이메일 조회 → 비밀번호 인증
  const login = async (name: string, password: string): Promise<AuthResult> => {
    if (!supabase) return { ok: false, error: '백엔드가 설정되지 않았습니다.' };
    setBusy(true);
    try {
      const { data: email, error: rerr } = await supabase.rpc('login_email_for_name', { p_name: name.trim() });
      if (rerr) return { ok: false, error: rerr.message };
      if (!email) return { ok: false, error: '이름을 찾을 수 없거나 동명이인이 있습니다. 관리자에게 문의하세요.' };
      const { error } = await supabase.auth.signInWithPassword({ email: email as string, password });
      if (error) return { ok: false, error: '비밀번호가 올바르지 않습니다.' };
      return { ok: true };
    } finally {
      setBusy(false);
    }
  };

  // 관리자: 신규 직원 계정 생성. Edge Function이 service 권한으로 생성하며 호출자가 관리자인지 서버에서 검증.
  // (공개 가입 OFF 상태에서도 동작 → 일반 직원은 계정을 만들 수 없음)
  const adminCreateEmployee = async (a: CreateEmployeeArgs): Promise<AuthResult> => {
    if (!supabase) return { ok: false, error: '백엔드가 설정되지 않았습니다.' };
    const dupe = Object.values(profilesById).some((p) => (p.name || '').trim() === a.name.trim());
    if (dupe) return { ok: false, error: '같은 이름의 직원이 이미 있습니다. 이름을 구분해서 입력하세요.' };
    const { data, error } = await supabase.functions.invoke('create-employee', {
      body: {
        email: a.email.trim(),
        password: a.password,
        name: a.name.trim(),
        emp_no: a.empNo?.trim() || '',
        hire_date: a.hireDate || '',
      },
    });
    if (error) return { ok: false, error: '직원 등록 함수를 호출하지 못했습니다. (Edge Function 배포 확인)' };
    if (data && (data as any).ok === false) return { ok: false, error: (data as any).error || '등록 실패' };
    await refresh(); // 새 직원이 목록에 반영되도록
    return { ok: true };
  };

  const logout = async () => {
    setPreviewAs(null);
    if (supabase) await supabase.auth.signOut();
    setAuthed(false);
    setUser(null);
  };

  const changePassword = async (newPw: string): Promise<AuthResult> => {
    if (previewing) return { ok: false, error: '미리보기 중에는 비밀번호를 바꿀 수 없습니다(관리자 계정 비밀번호가 바뀝니다).' };
    if (!supabase) return { ok: false, error: '백엔드 미설정' };
    const { error } = await supabase.auth.updateUser({ password: newPw, data: { password_changed: true } });
    if (error) return { ok: false, error: error.message };
    setPasswordChanged(true);
    return { ok: true };
  };

  // 현재 로그인 사용자의 비밀번호 확인. 임시 클라이언트로 재인증해 본 세션에 영향 없음.
  const verifyPassword = async (password: string): Promise<boolean> => {
    if (!supabase) return false;
    const { data } = await supabase.auth.getUser();
    const email = data.user?.email;
    if (!email) return false;
    const temp = makeTempClient();
    if (!temp) return false;
    const { error } = await temp.auth.signInWithPassword({ email, password });
    await temp.auth.signOut().catch(() => {});
    return !error;
  };

  const updateProfile = async (patch: Partial<User>) => {
    if (!user || previewing) return;
    const u = { ...user, ...patch };
    setUser(u);
    await setItem(STORAGE_KEYS.USER, u);
    if (supabase) await api.updateProfileRow(user.id, patch).catch(() => {});
  };

  // 관리자: 다른 직원(또는 본인)의 프로필 수정 (입사일/권한 등). RLS + 트리거가 is_admin 변경을 관리자만 허용.
  const adminUpdateProfile = async (
    userId: string,
    patch: { name?: string; empNo?: string; hireDate?: string; resignDate?: string; isAdmin?: boolean }
  ) => {
    if (supabase) await api.updateProfileRow(userId, patch).catch((e) => console.warn('admin profile', e));
    setProfilesById((prev) => ({
      ...prev,
      [userId]: {
        name: patch.name ?? prev[userId]?.name ?? '',
        empNo: patch.empNo ?? prev[userId]?.empNo,
        hireDate: patch.hireDate ?? prev[userId]?.hireDate,
        // 퇴사일은 ''로 지울 수 있다(계속 근무·재입사)
        resignDate: patch.resignDate !== undefined ? patch.resignDate || undefined : prev[userId]?.resignDate,
        isAdmin: patch.isAdmin ?? prev[userId]?.isAdmin,
        archived: prev[userId]?.archived,
      },
    }));
    if (userId === user?.id) {
      const u = { ...user!, ...patch };
      setUser(u);
      await setItem(STORAGE_KEYS.USER, u);
    }
  };

  // 관리자: 직원 퇴사 처리(퇴사일 지정 + 아카이브) / 복구 — 데이터는 보존, 활성 목록에서만 제외.
  // 복구는 아카이브만 풀고 퇴사일은 남긴다 → 근태·연차 집계는 계속 퇴사일까지만.
  const adminArchiveEmployee: StoreValue['adminArchiveEmployee'] = async (userId, archived, resignDate) => {
    setProfilesById((prev) => {
      const cur = prev[userId] || { name: '' };
      return { ...prev, [userId]: { ...cur, archived, resignDate: archived ? resignDate : cur.resignDate } };
    });
    if (supabase) await api.setProfileArchived(userId, archived, resignDate).catch((e) => console.warn('archive', e));
  };
  // 관리자: 직원 영구 삭제 (Edge Function → auth 사용자 삭제, 관련 데이터 CASCADE)
  const adminDeleteEmployee: StoreValue['adminDeleteEmployee'] = async (userId) => {
    if (!supabase) return { ok: false, error: '백엔드 미설정' };
    const { data, error } = await supabase.functions.invoke('delete-employee', { body: { userId } });
    if (error) return { ok: false, error: '삭제 함수 호출 실패 (Edge Function 배포 확인)' };
    if (data && (data as any).ok === false) return { ok: false, error: (data as any).error || '삭제 실패' };
    await refresh();
    return { ok: true };
  };

  // ---- helpers ----
  const myRecords = () => records.filter((r) => r.userId === user?.id);
  const myLeavesArr = () => leaves.filter((l) => l.userId === user?.id);
  const myConfs = () => confirmations.filter((c) => c.userId === user?.id);
  const lastHash = (arr: { hash?: string }[]) => (arr.length ? arr[arr.length - 1].hash || '' : '');

  // 미저장(동기화 실패) 대기열 관리 — 저장소가 진실의 원천
  async function addUnsynced(rec: AttendanceRecord) {
    const q = (await getItem<AttendanceRecord[]>(STORAGE_KEYS.UNSYNCED_RECORDS)) || [];
    const next = [...q.filter((r) => r.id !== rec.id), rec];
    await setItem(STORAGE_KEYS.UNSYNCED_RECORDS, next);
    setUnsynced(next);
  }
  async function removeUnsynced(id: string) {
    const q = (await getItem<AttendanceRecord[]>(STORAGE_KEYS.UNSYNCED_RECORDS)) || [];
    const next = q.filter((r) => r.id !== id);
    if (next.length !== q.length) {
      await setItem(STORAGE_KEYS.UNSYNCED_RECORDS, next);
      setUnsynced(next);
    }
  }
  // 미저장 기록 재전송(로드 시 1회 + 대기열 있으면 주기적으로). 성공분만 큐에서 제거.
  async function resyncRecords() {
    if (!supabase || !user || previewing) return;
    const q = (await getItem<AttendanceRecord[]>(STORAGE_KEYS.UNSYNCED_RECORDS)) || [];
    if (!q.length) return;
    const remaining: AttendanceRecord[] = [];
    for (const rec of q) {
      if (rec.userId !== user.id) { remaining.push(rec); continue; } // 다른 사용자 것은 보존
      try { await api.upsertRecord(rec, user.id); } catch { remaining.push(rec); }
    }
    await setItem(STORAGE_KEYS.UNSYNCED_RECORDS, remaining);
    setUnsynced(remaining);
  }

  // 로컬 낙관적 반영 후 서버 저장. 성공=true, 실패=false(대기열에 넣고 자동 재시도).
  async function persistRecord(rec: AttendanceRecord): Promise<boolean> {
    setRecords((prev) => {
      const others = prev.filter((r) => r.id !== rec.id);
      return [...others, rec];
    });
    if (!(supabase && user)) return true; // 백엔드 없음(로컬 전용) — 실패할 서버가 없음
    try {
      await api.upsertRecord(rec, user.id);
      await removeUnsynced(rec.id); // 이전 실패분이 있었다면 해소
      return true;
    } catch (e) {
      console.warn('record sync', e);
      await addUnsynced(rec);
      return false;
    }
  }

  // ---- attendance ----
  const checkIn: StoreValue['checkIn'] = async ({ type, tripSegment, point, workplace, within, pending, at }) => {
    if (!user) return false;
    // 출근 시각 = 버튼을 누른 순간(초 단위로 30분 적용이 갈리므로 위치 확인 대기시간을 넣지 않는다)
    const nowMsVal = at ?? new Date().getTime();
    const d = dateKey(nowMsVal);
    const nowIso = new Date(nowMsVal).toISOString();
    const existing = records.find((r) => r.userId === user.id && r.date === d);
    const base0: AttendanceRecord =
      existing || {
        id: uid('rec'),
        userId: user.id,
        userName: user.name,
        empNo: user.empNo,
        date: d,
        type,
        updatedAt: nowIso,
      };
    const step = settings.workPolicy.clockInStepMinutes || 30;
    const plannedStart = base0.plannedStart || ceilTimeToStep(nowMsVal, step);
    const rec: AttendanceRecord = {
      ...base0,
      type,
      // 출장은 관리자 승인 전까지 인정 대기. 일반 근무로 찍으면 출장 정보는 지운다.
      tripSegment: type === 'TRIP' ? tripSegment ?? base0.tripSegment ?? 'FULL' : undefined,
      tripStatus: type === 'TRIP' ? base0.tripStatus ?? 'REQUESTED' : undefined,
      checkIn: base0.checkIn || nowIso,
      plannedStart,
      inLocation: point,
      inVerified: within,
      pending: base0.pending || !!pending,
      workplaceId: workplace?.id,
      workplaceName: workplace?.name,
      updatedAt: nowIso,
    };
    rec.prevHash = lastHash(myRecords().filter((r) => r.id !== rec.id));
    rec.hash = chainHash(rec.prevHash, rec as any);
    return await persistRecord(rec);
  };

  const checkOut: StoreValue['checkOut'] = async ({ point, within, at }) => {
    if (!user) return false;
    const atMs = at ?? new Date().getTime(); // 퇴근 시각도 버튼을 누른 순간
    const d = dateKey(atMs);
    const existing = records.find((r) => r.userId === user.id && r.date === d);
    if (!existing) return true; // 출근 기록이 없으면 할 일 없음(실패 아님)
    const nowIso = new Date().toISOString();
    const rec: AttendanceRecord = {
      ...existing,
      checkOut: new Date(atMs).toISOString(),
      outLocation: point,
      outVerified: within,
      updatedAt: nowIso,
    };
    rec.prevHash = lastHash(myRecords().filter((r) => r.id !== rec.id));
    rec.hash = chainHash(rec.prevHash, rec as any);
    return await persistRecord(rec);
  };

  const clearAllRecords = async () => {
    setRecords((prev) => prev.filter((r) => r.userId !== user?.id));
    if (supabase && user) await api.deleteRecordsOf(user.id).catch(() => {});
  };

  // 관리자: 근무지 밖 출근(승인 대기) 처리
  const adminApproveAttendance = async (recordId: string) => {
    const by = user?.name || 'admin';
    setRecords((prev) => prev.map((r) => (r.id === recordId ? { ...r, pending: false, approvedBy: by, approvedAt: new Date().toISOString() } : r)));
    if (supabase) await api.adminApproveRecord(recordId, by).catch((e) => console.warn('approve rec', e));
  };
  const adminRejectAttendance = async (recordId: string) => {
    setRecords((prev) => prev.filter((r) => r.id !== recordId));
    if (supabase) await api.adminDeleteRecord(recordId).catch((e) => console.warn('reject rec', e));
  };

  // 관리자: 출장 인정(승인) / 불인정.
  // 승인하면 그 날 출장 구간(종일 8h · 오전/오후 4h)만큼 근로시간으로 인정되어
  // 근로부족·조기퇴근·코어타임 미충족 판정에서 제외된다(기록 자체는 그대로).
  const adminDecideTrip: StoreValue['adminDecideTrip'] = async (recordId, approve) => {
    const by = user?.name || 'admin';
    const at = new Date().toISOString();
    const status: TripStatus = approve ? 'APPROVED' : 'REJECTED';
    setRecords((prev) => prev.map((r) => (r.id === recordId ? { ...r, tripStatus: status, tripDecidedBy: by, tripDecidedAt: at } : r)));
    if (supabase) await api.adminDecideTrip(recordId, status, by).catch((e) => console.warn('decide trip', e));
  };

  // 관리자 대리 편집: 직원 근무기록 추가/수정 (대상 직원 id로 저장)
  const adminSaveRecord: StoreValue['adminSaveRecord'] = async (targetUserId, date, fields) => {
    const targetName = profilesById[targetUserId]?.name;
    const existing = records.find((r) => r.userId === targetUserId && r.date === date);
    const nowIso = new Date().toISOString();
    const nextType: AttendanceType = fields.type ?? existing?.type ?? 'WORK';
    const nextTripStatus: TripStatus | undefined =
      nextType === 'TRIP' ? fields.tripStatus ?? existing?.tripStatus ?? 'REQUESTED' : undefined;
    const rec: AttendanceRecord = {
      ...existing,
      id: existing?.id || uid('rec'),
      userId: targetUserId,
      userName: targetName,
      date,
      type: nextType,
      // 근무로 되돌리면 출장 정보는 모두 지운다(잔여 승인 상태가 남지 않게).
      tripSegment: nextType === 'TRIP' ? fields.tripSegment ?? existing?.tripSegment ?? 'FULL' : undefined,
      tripStatus: nextTripStatus,
      tripNote: nextType === 'TRIP' ? fields.tripNote ?? existing?.tripNote : undefined,
      tripDecidedBy: nextTripStatus === 'REQUESTED' ? undefined : nextType === 'TRIP' ? user?.name : undefined,
      tripDecidedAt: nextTripStatus === 'REQUESTED' ? undefined : nextType === 'TRIP' ? nowIso : undefined,
      checkIn: fields.checkIn === null ? undefined : fields.checkIn ?? existing?.checkIn,
      checkOut: fields.checkOut === null ? undefined : fields.checkOut ?? existing?.checkOut,
      plannedStart: fields.plannedStart ?? existing?.plannedStart,
      pending: false,
      note: fields.note !== undefined ? fields.note : existing?.note ?? '관리자 수정',
      updatedAt: nowIso,
    };
    const chain = records.filter((r) => r.userId === targetUserId && r.id !== rec.id);
    rec.prevHash = lastHash(chain);
    rec.hash = chainHash(rec.prevHash, rec as any);
    setRecords((prev) => [...prev.filter((r) => r.id !== rec.id), rec]);
    if (supabase) await api.upsertRecord(rec, targetUserId).catch((e) => console.warn('admin save rec', e));
  };
  const adminDeleteRecord: StoreValue['adminDeleteRecord'] = async (id) => {
    setRecords((prev) => prev.filter((r) => r.id !== id));
    if (supabase) await api.adminDeleteRecord(id).catch((e) => console.warn('admin del rec', e));
  };

  // ---- 근무 중 출장 전환 ----
  // 회사에 평소처럼 출근(반경 확인)한 뒤 출장을 나가는 경우. 출근 시각·위치는 그대로 두고 출장(승인 대기)으로 바꾼다.
  const switchToTrip: StoreValue['switchToTrip'] = async (segment, note) => {
    if (!user) return false;
    const existing = records.find((r) => r.userId === user.id && r.date === dateKey());
    if (!existing?.checkIn || existing.checkOut || existing.type === 'TRIP') return false;
    const nowIso = new Date().toISOString();
    const rec: AttendanceRecord = {
      ...existing,
      type: 'TRIP',
      tripSegment: segment,
      tripStatus: 'REQUESTED',
      tripNote: note?.trim() || undefined,
      tripDecidedBy: undefined,
      tripDecidedAt: undefined,
      updatedAt: nowIso,
    };
    rec.prevHash = lastHash(myRecords().filter((r) => r.id !== rec.id));
    rec.hash = chainHash(rec.prevHash, rec as any);
    return await persistRecord(rec);
  };
  // 승인 전 출장 취소 → 일반 근무. 반경 안에서 출근한 게 아니면(출장 모드 출근) 근무지 밖 출근 승인 대기로 돌린다.
  const cancelTrip: StoreValue['cancelTrip'] = async () => {
    if (!user) return false;
    const existing = records.find((r) => r.userId === user.id && r.date === dateKey());
    if (!existing || existing.type !== 'TRIP' || (existing.tripStatus ?? 'REQUESTED') !== 'REQUESTED') return false;
    const nowIso = new Date().toISOString();
    const rec: AttendanceRecord = {
      ...existing,
      type: 'WORK',
      tripSegment: undefined,
      tripStatus: undefined,
      tripNote: undefined,
      tripDecidedBy: undefined,
      tripDecidedAt: undefined,
      pending: !!existing.pending || !existing.inVerified,
      updatedAt: nowIso,
    };
    rec.prevHash = lastHash(myRecords().filter((r) => r.id !== rec.id));
    rec.hash = chainHash(rec.prevHash, rec as any);
    return await persistRecord(rec);
  };

  // ---- 출퇴근 시도 기록 · 실패 보고 ----
  function saveAttempts(next: AttemptLog[]) {
    attemptsRef.current = next;
    setDeviceAttempts(next);
    setItem(STORAGE_KEYS.ATTEMPT_LOG, next).catch(() => {});
  }
  const logAttempt: StoreValue['logAttempt'] = (a) => {
    if (!user || previewing) return; // 미리보기는 남기지 않음(관리자 기기에 직원 기록이 쌓이지 않게)
    const entry: AttemptLog = { ...a, id: uid('att'), userId: user.id, date: dateKey(Date.parse(a.at)) };
    saveAttempts(pruneAttempts([entry, ...attemptsRef.current], dateKey()));
  };
  const submitReport: StoreValue['submitReport'] = async (attemptId, message) => {
    if (!user) return { ok: false, error: '로그인이 필요합니다.' };
    const a = attemptsRef.current.find((x) => x.id === attemptId && x.userId === user.id);
    if (!a || !isFailedAttempt(a)) return { ok: false, error: '보고할 수 있는 시도가 아닙니다.' };
    const draft: AttendanceReport = {
      id: uid('rpt'),
      userId: user.id,
      userName: user.name,
      date: a.date,
      kind: a.kind,
      attemptedAt: a.at,
      reason: a.result,
      detail: a.detail,
      point: a.point,
      within: a.within,
      workplaceName: a.workplaceName,
      distance: a.distance,
      message: message?.trim() || undefined,
      status: 'REQUESTED',
      createdAt: new Date().toISOString(),
    };
    try {
      const saved = (await api.insertReport(draft)) || draft; // 미리보기(sandbox)는 저장 없이 화면에만
      setReports((prev) => [{ ...saved, userName: user.name }, ...prev.filter((r) => r.id !== saved.id)]);
      saveAttempts(attemptsRef.current.map((x) => (x.id === a.id ? { ...x, reportId: saved.id } : x)));
      return { ok: true };
    } catch (e: any) {
      return {
        ok: false,
        error: `보고를 보내지 못했습니다 (${e?.message || '서버 연결 오류'}). 시도 기록은 이 기기에 남아 있으니 잠시 후 다시 보고해 주세요.`,
      };
    }
  };
  const cancelReport: StoreValue['cancelReport'] = async (id) => {
    setReports((prev) => prev.map((r) => (r.id === id && r.status === 'REQUESTED' ? { ...r, status: 'CANCELED' } : r)));
    if (supabase) await api.cancelReport(id).catch((e) => console.warn('cancel report', e));
  };
  // 관리자: 보고 승인 → 그 시각으로 출근/퇴근 기록 반영(주간 서명 잠금이면 불가) / 반려 → 기록은 그대로
  const adminDecideReport: StoreValue['adminDecideReport'] = async (id, approve, note) => {
    const rep = reports.find((r) => r.id === id);
    if (!rep) return { ok: false, error: '보고를 찾을 수 없습니다.' };
    if (rep.status !== 'REQUESTED') return { ok: false, error: '이미 처리된 보고입니다.' };
    const by = user?.name || 'admin';
    const nowIso = new Date().toISOString();
    let savedRec: AttendanceRecord | null = null;
    if (approve) {
      if (confirmationCovering(confirmations, rep.userId, rep.date))
        return { ok: false, error: '확인·서명으로 잠긴 주간이라 기록을 바꿀 수 없습니다. 직원이 [이력]에서 서명을 해제해야 합니다.' };
      const existing = records.find((r) => r.userId === rep.userId && r.date === rep.date);
      const plan = reportApprovalPlan(rep, existing, settings.workPolicy.clockInStepMinutes || 30);
      if (plan.error) return { ok: false, error: plan.error };
      if (plan.changes) {
        const f = plan.fields;
        const base: AttendanceRecord = existing || {
          id: uid('rec'),
          userId: rep.userId,
          userName: profilesById[rep.userId]?.name,
          date: rep.date,
          type: 'WORK',
          updatedAt: nowIso,
        };
        const rec: AttendanceRecord = {
          ...base,
          ...(rep.kind === 'IN'
            ? {
                checkIn: f.checkIn,
                plannedStart: f.plannedStart,
                inLocation: f.inLocation ?? base.inLocation,
                inVerified: f.inVerified,
                // 출근을 관리자가 인정한 것이므로 근무지 밖 승인 대기도 함께 푼다
                pending: false,
                approvedBy: base.pending ? by : base.approvedBy,
                approvedAt: base.pending ? nowIso : base.approvedAt,
              }
            : { checkOut: f.checkOut, outLocation: f.outLocation ?? base.outLocation, outVerified: f.outVerified }),
          note: `${rep.kind === 'IN' ? '출근' : '퇴근'} 보고 승인(${REPORT_REASON_LABELS[rep.reason]}) · ${by}`,
          updatedAt: nowIso,
        };
        rec.prevHash = lastHash(records.filter((r) => r.userId === rep.userId && r.id !== rec.id));
        rec.hash = chainHash(rec.prevHash, rec as any);
        try {
          await api.upsertRecord(rec, rep.userId);
        } catch (e: any) {
          return { ok: false, error: `기록을 저장하지 못했습니다 — ${e?.message || '서버 오류'}` };
        }
        savedRec = rec;
      }
    }
    const done = savedRec;
    if (done) setRecords((prev) => [...prev.filter((r) => r.id !== done.id), done]);
    try {
      await api.decideReport(id, approve ? 'APPROVED' : 'REJECTED', by, note?.trim() || undefined);
    } catch (e: any) {
      return { ok: false, error: `처리 결과를 저장하지 못했습니다 — ${e?.message || '서버 오류'}` };
    }
    setReports((prev) =>
      prev.map((r) =>
        r.id === id
          ? { ...r, status: approve ? 'APPROVED' : 'REJECTED', decidedBy: by, decidedAt: nowIso, decisionNote: note?.trim() || undefined }
          : r
      )
    );
    return { ok: true };
  };

  // ---- leave ----
  const requestLeave: StoreValue['requestLeave'] = async (req) => {
    if (!user) return;
    const lv: LeaveRequest = {
      id: uid('lv'),
      userId: user.id,
      userName: user.name,
      empNo: user.empNo,
      date: req.date,
      hours: req.hours,
      segment: req.segment,
      category: req.category ?? 'ANNUAL',
      startTime: req.startTime,
      endTime: req.endTime,
      reason: req.reason,
      status: 'REQUESTED',
      requestedAt: new Date().toISOString(),
    };
    lv.prevHash = lastHash(myLeavesArr());
    lv.hash = chainHash(lv.prevHash, lv as any);
    setLeaves((prev) => [...prev, lv]);
    if (supabase && user) await api.upsertLeave(lv, user.id).catch((e) => console.warn('leave sync', e));
  };

  const cancelLeave = async (id: string) => {
    const target = leaves.find((l) => l.id === id);
    if (!target || !user) return;
    const upd: LeaveRequest = { ...target, status: 'CANCELED', decidedAt: new Date().toISOString() };
    setLeaves((prev) => prev.map((l) => (l.id === id ? upd : l)));
    if (supabase) await api.upsertLeave(upd, target.userId).catch(() => {});
  };

  const decideLeave = async (id: string, approve: boolean, note?: string) => {
    const target = leaves.find((l) => l.id === id);
    if (!target) return;
    const upd: LeaveRequest = {
      ...target,
      status: approve ? 'APPROVED' : 'REJECTED',
      decidedAt: new Date().toISOString(),
      decidedBy: user?.name,
      decisionNote: note,
    };
    setLeaves((prev) => prev.map((l) => (l.id === id ? upd : l)));
    if (supabase) await api.upsertLeave(upd, target.userId).catch((e) => console.warn('decide sync', e));
  };

  // 관리자 대리 편집: 직원 연차 등록(즉시 승인) / 삭제
  const adminAddLeave: StoreValue['adminAddLeave'] = async (targetUserId, req) => {
    const nowIso = new Date().toISOString();
    const lv: LeaveRequest = {
      id: uid('lv'),
      userId: targetUserId,
      userName: profilesById[targetUserId]?.name,
      date: req.date,
      hours: req.hours,
      segment: req.segment,
      category: req.category ?? 'ANNUAL',
      startTime: req.startTime,
      endTime: req.endTime,
      reason: req.reason ?? '관리자 등록',
      status: 'APPROVED',
      requestedAt: nowIso,
      decidedAt: nowIso,
      decidedBy: user?.name,
    };
    const chain = leaves.filter((l) => l.userId === targetUserId);
    lv.prevHash = lastHash(chain);
    lv.hash = chainHash(lv.prevHash, lv as any);
    setLeaves((prev) => [...prev, lv]);
    if (supabase) await api.upsertLeave(lv, targetUserId).catch((e) => console.warn('admin add leave', e));
  };
  const adminDeleteLeave: StoreValue['adminDeleteLeave'] = async (id) => {
    setLeaves((prev) => prev.filter((l) => l.id !== id));
    if (supabase) await api.deleteLeave(id).catch((e) => console.warn('admin del leave', e));
  };

  // 관리자 기간 등록: 근무일마다 종일 휴가(즉시 승인) 또는 종일 출장(인정)을 넣는다.
  // 한 번에 여러 건이라 해시 체인을 이어 붙이고, 서버 저장에 실패한 건은 화면에서도 되돌린다.
  const adminApplyPeriod: StoreValue['adminApplyPeriod'] = async (targetUserId, kind, days, note) => {
    const targetName = profilesById[targetUserId]?.name;
    const by = user?.name;
    const nowIso = new Date().toISOString();
    const todo = days.filter((d) => !d.skip);
    let failed = 0;
    if (kind === 'TRIP') {
      const ids = new Set(todo.map((d) => d.record?.id).filter(Boolean));
      let prev = lastHash(records.filter((r) => r.userId === targetUserId && !ids.has(r.id)));
      const made = todo.map((d, i) => {
        const base = d.record;
        const rec: AttendanceRecord = {
          ...base,
          id: base?.id || `${uid('rec')}_${i}`,
          userId: targetUserId,
          userName: targetName,
          date: d.date,
          type: 'TRIP',
          tripSegment: 'FULL',
          tripStatus: 'APPROVED',
          tripNote: note || base?.tripNote,
          tripDecidedBy: by,
          tripDecidedAt: nowIso,
          pending: false,
          note: base?.note ?? '관리자 기간 등록',
          updatedAt: nowIso,
        };
        rec.prevHash = prev;
        rec.hash = chainHash(prev, rec as any);
        prev = rec.hash;
        return rec;
      });
      const madeIds = new Set(made.map((r) => r.id));
      setRecords((p) => [...p.filter((r) => !madeIds.has(r.id)), ...made]);
      if (supabase) {
        const bad: string[] = [];
        for (const rec of made) {
          try {
            await api.upsertRecord(rec, targetUserId);
          } catch (e) {
            console.warn('period trip', e);
            bad.push(rec.id);
          }
        }
        failed = bad.length;
        if (bad.length) {
          // 실패한 날은 원래 기록(없었으면 없음)으로 되돌린다.
          const originals = todo.map((d) => d.record).filter((r): r is AttendanceRecord => !!r && bad.includes(r.id));
          setRecords((p) => [...p.filter((r) => !bad.includes(r.id)), ...originals]);
        }
      }
      return { saved: made.length - failed, failed };
    }

    let prev = lastHash(leaves.filter((l) => l.userId === targetUserId));
    const made = todo.map((d, i) => {
      const lv: LeaveRequest = {
        id: `${uid('lv')}_${i}`,
        userId: targetUserId,
        userName: targetName,
        date: d.date,
        hours: 8,
        segment: 'FULL',
        category: kind,
        reason: note || '관리자 기간 등록',
        status: 'APPROVED',
        requestedAt: nowIso,
        decidedAt: nowIso,
        decidedBy: by,
      };
      lv.prevHash = prev;
      lv.hash = chainHash(prev, lv as any);
      prev = lv.hash;
      return lv;
    });
    setLeaves((p) => [...p, ...made]);
    if (supabase) {
      const bad: string[] = [];
      for (const lv of made) {
        try {
          await api.upsertLeave(lv, targetUserId);
        } catch (e) {
          console.warn('period leave', e);
          bad.push(lv.id);
        }
      }
      failed = bad.length;
      if (bad.length) setLeaves((p) => p.filter((l) => !bad.includes(l.id)));
    }
    return { saved: made.length - failed, failed };
  };

  // 관리자 기간 취소: 종일 휴가 삭제 / 출근 기록 없는 출장 삭제 / 출근 기록 있는 출장은 근무로 되돌림.
  const adminClearPeriod: StoreValue['adminClearPeriod'] = async (targetUserId, plan) => {
    const nowIso = new Date().toISOString();
    const reverted = plan.tripReverts.map((r) => {
      const rec: AttendanceRecord = {
        ...r,
        type: 'WORK',
        tripSegment: undefined,
        tripStatus: undefined,
        tripNote: undefined,
        tripDecidedBy: undefined,
        tripDecidedAt: undefined,
        updatedAt: nowIso,
      };
      return rec;
    });
    let prev = lastHash(records.filter((r) => r.userId === targetUserId && !plan.tripReverts.some((x) => x.id === r.id)));
    reverted.forEach((rec) => {
      rec.prevHash = prev;
      rec.hash = chainHash(prev, rec as any);
      prev = rec.hash;
    });
    const total = plan.leaveIds.length + plan.tripDeletes.length + reverted.length;
    const gone = new Set([...plan.tripDeletes, ...reverted.map((r) => r.id)]);
    setRecords((p) => [...p.filter((r) => !gone.has(r.id)), ...reverted]);
    setLeaves((p) => p.filter((l) => !plan.leaveIds.includes(l.id)));
    if (!supabase) return { saved: total, failed: 0 };
    let failed = 0;
    const attempt = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (e) {
        console.warn('period clear', e);
        failed += 1;
      }
    };
    for (const id of plan.leaveIds) await attempt(() => api.deleteLeave(id));
    for (const id of plan.tripDeletes) await attempt(() => api.adminDeleteRecord(id));
    for (const rec of reverted) await attempt(() => api.upsertRecord(rec, targetUserId));
    // 일부라도 실패하면 서버 상태를 다시 읽어 화면을 맞춘다.
    if (failed && user) await loadAll(user.id).catch(() => {});
    return { saved: total - failed, failed };
  };

  // 근무 중 외출(중간 연차): 진행 중인 외출 = 오늘자 CUSTOM·종료없음·승인대기
  const openOuting = () => {
    const d = dateKey();
    return leaves.find(
      (l) => l.userId === user?.id && l.date === d && l.segment === 'CUSTOM' && !l.endTime && l.status === 'REQUESTED'
    );
  };
  const startOuting = async () => {
    if (!user || openOuting()) return;
    const lv: LeaveRequest = {
      id: uid('lv'),
      userId: user.id,
      userName: user.name,
      empNo: user.empNo,
      date: dateKey(),
      hours: 2,
      segment: 'CUSTOM',
      category: 'ANNUAL',
      startTime: timeHM(Date.now()),
      reason: '외출(중간 연차)',
      status: 'REQUESTED',
      requestedAt: new Date().toISOString(),
    };
    lv.prevHash = lastHash(myLeavesArr());
    lv.hash = chainHash(lv.prevHash, lv as any);
    setLeaves((prev) => [...prev, lv]);
    if (supabase) await api.upsertLeave(lv, user.id).catch((e) => console.warn('outing start', e));
  };
  const endOuting = async () => {
    if (!user) return;
    const open = openOuting();
    if (!open) return;
    const endHM = timeHM(Date.now());
    const diffMin = Math.max(0, hmToMinutes(endHM) - hmToMinutes(open.startTime || endHM));
    const hours = Math.min(8, Math.max(2, Math.ceil(diffMin / 120) * 2)) as LeaveUnit; // 2시간 단위 올림
    const upd: LeaveRequest = { ...open, endTime: endHM, hours };
    upd.hash = chainHash(upd.prevHash || '', upd as any);
    setLeaves((prev) => prev.map((l) => (l.id === open.id ? upd : l)));
    if (supabase) await api.upsertLeave(upd, user.id).catch((e) => console.warn('outing end', e));
  };
  const cancelOuting = async () => {
    if (!user) return;
    const open = openOuting();
    if (!open) return;
    setLeaves((prev) => prev.filter((l) => l.id !== open.id));
    if (supabase) await api.deleteLeave(open.id).catch((e) => console.warn('outing cancel', e));
  };

  const addAdjustment = async (userId: string, hours: number, note?: string) => {
    const adj: LeaveAdjustment = { userId, hours, note, at: new Date().toISOString() };
    setAdjustments((prev) => [...prev, adj]);
    if (supabase && user) await api.insertAdjustment(userId, hours, note || '', user.id).catch((e) => console.warn('adj sync', e));
  };

  // ---- confirmation ----
  const addConfirmation: StoreValue['addConfirmation'] = async (c) => {
    if (!user) return;
    const conf: Confirmation = { ...c, id: uid('cf') } as Confirmation;
    conf.totalWorkedMinutes = Math.round(conf.totalWorkedMinutes || 0); // DB integer 컬럼과 일치시켜 해시 재현성 보장
    conf.prevHash = lastHash(myConfs());
    // 저장 필드만으로 계산하는 무결성 해시 → 읽을 때 재현·대조 가능(변조 감지).
    conf.hash = confIntegrityHash(conf);
    setConfirmations((prev) => [...prev.filter((c) => !(c.userId === conf.userId && c.weekStart === conf.weekStart)), conf]);
    if (supabase) await api.upsertConfirmation(conf, user.id).catch((e) => console.warn('conf sync', e));
  };

  // 본인 주간 확인 해제(서명 취소) — 그 주가 다시 편집 가능해진다. 관리자는 해제할 수 없다(RLS: 본인만).
  const removeConfirmation: StoreValue['removeConfirmation'] = async (id) => {
    setConfirmations((prev) => prev.filter((c) => c.id !== id));
    if (supabase) await api.deleteConfirmation(id).catch((e) => console.warn('conf delete', e));
  };

  // ---- workplaces / policy (admin) ----
  const addWorkplace = async (wp: Omit<Workplace, 'id'>) => {
    const full: Workplace = { ...wp, id: uid('wp') };
    setSettings((prev) => ({ ...prev, workplaces: [...prev.workplaces, full] }));
    if (supabase) await api.insertWorkplace(full).catch((e) => console.warn('wp add', e));
  };
  const removeWorkplace = async (id: string) => {
    setSettings((prev) => ({ ...prev, workplaces: prev.workplaces.filter((w) => w.id !== id) }));
    if (supabase) await api.deleteWorkplace(id).catch((e) => console.warn('wp del', e));
  };
  const adminAddHoliday = async (day: string, name: string) => {
    setHolidays((prev) => {
      const next = [...prev.filter((h) => h.day !== day), { day, name }].sort((a, b) => (a.day < b.day ? -1 : 1));
      setItem(STORAGE_KEYS.HOLIDAYS, next);
      return next;
    });
    if (supabase) await api.insertHoliday({ day, name }).catch((e) => console.warn('holiday add', e));
  };
  const adminRemoveHoliday = async (day: string) => {
    setHolidays((prev) => {
      const next = prev.filter((h) => h.day !== day);
      setItem(STORAGE_KEYS.HOLIDAYS, next);
      return next;
    });
    if (supabase) await api.deleteHoliday(day).catch((e) => console.warn('holiday del', e));
  };
  // 관리자: 공공데이터포털 특일정보 API에서 공휴일을 가져와 DB에 반영(Edge Function).
  const adminSyncHolidays = async (fromYear: number, toYear: number) => {
    if (!supabase) return { ok: false, error: '백엔드가 설정되지 않았습니다.' };
    const { data, error } = await supabase.functions.invoke('sync-holidays', { body: { fromYear, toYear } });
    if (error) return { ok: false, error: '공휴일 동기화 함수를 호출하지 못했습니다. (Edge Function 배포 확인)' };
    if (data && (data as any).ok === false) return { ok: false, error: (data as any).error || '동기화 실패' };
    // 서버 반영분을 다시 로드
    const hols = await api.fetchHolidays().catch(() => holidays);
    setHolidays(hols);
    await setItem(STORAGE_KEYS.HOLIDAYS, hols);
    return { ok: true, count: (data as any)?.count };
  };

  // 저녁식대 기록(하루 1건, 한도 적용). 같은 날짜면 갱신.
  const setMeal = async (date: string, amount: number, note?: string) => {
    if (!user) return;
    const amt = Math.max(0, Math.min(Math.round(amount) || 0, MEAL_DAILY_LIMIT));
    const existing = meals.find((m) => m.userId === user.id && m.date === date);
    const m: MealAllowance = {
      id: existing?.id || uid('meal'),
      userId: user.id,
      userName: user.name,
      date,
      amount: amt,
      note: note?.trim() || undefined,
      createdAt: existing?.createdAt,
    };
    setMeals((prev) => {
      const next = [...prev.filter((x) => x.id !== m.id), m];
      setItem(STORAGE_KEYS.MEALS, next);
      return next;
    });
    if (supabase) await api.upsertMeal(m, user.id).catch((e) => console.warn('meal sync', e));
  };
  const removeMeal = async (id: string) => {
    setMeals((prev) => {
      const next = prev.filter((m) => m.id !== id);
      setItem(STORAGE_KEYS.MEALS, next);
      return next;
    });
    if (supabase) await api.deleteMeal(id).catch((e) => console.warn('meal del', e));
  };

  // 관리자: 무단이탈 기록 추가/삭제
  const adminAddAway: StoreValue['adminAddAway'] = async (targetUserId, a) => {
    const rec: AwayLog = {
      id: uid('away'),
      userId: targetUserId,
      userName: profilesById[targetUserId]?.name,
      date: a.date,
      startTime: a.startTime,
      endTime: a.endTime,
      minutes: Math.max(0, Math.round(a.minutes) || 0),
      note: a.note,
      createdBy: user?.name,
      createdAt: new Date().toISOString(),
    };
    setAwayLogs((prev) => {
      const next = [...prev, rec];
      setItem(STORAGE_KEYS.AWAY, next);
      return next;
    });
    if (supabase) await api.upsertAwayLog(rec, targetUserId).catch((e) => console.warn('away add', e));
  };
  const adminDeleteAway: StoreValue['adminDeleteAway'] = async (id) => {
    setAwayLogs((prev) => {
      const next = prev.filter((x) => x.id !== id);
      setItem(STORAGE_KEYS.AWAY, next);
      return next;
    });
    if (supabase) await api.deleteAwayLog(id).catch((e) => console.warn('away del', e));
  };

  // 관리자: 이상징후(지각·코어위반·부족·미기록) 확인 처리.
  // 확인해도 근태점수·집계 숫자는 그대로고, 관리자 화면의 경고 표시만 가라앉는다.
  const adminReviewAnomaly: StoreValue['adminReviewAnomaly'] = async (targetUserId, date, note) => {
    const row: AnomalyReview = {
      id: uid('arv'),
      userId: targetUserId,
      date,
      reviewedBy: user?.name,
      reviewedAt: new Date().toISOString(),
      note,
    };
    setAnomalyReviews((prev) => {
      const next = [...prev.filter((r) => !(r.userId === targetUserId && r.date === date)), row];
      setItem(STORAGE_KEYS.ANOMALY_REVIEWS, next);
      return next;
    });
    if (supabase) await api.upsertAnomalyReview(row).catch((e) => console.warn('anomaly review', e));
  };
  const adminUnreviewAnomaly: StoreValue['adminUnreviewAnomaly'] = async (targetUserId, date) => {
    setAnomalyReviews((prev) => {
      const next = prev.filter((r) => !(r.userId === targetUserId && r.date === date));
      setItem(STORAGE_KEYS.ANOMALY_REVIEWS, next);
      return next;
    });
    if (supabase) await api.deleteAnomalyReview(targetUserId, date).catch((e) => console.warn('anomaly unreview', e));
  };

  // 위치정보 수집·이용 동의 기록 (IP는 Edge Function이 서버에서 캡처)
  const recordConsent = async () => {
    if (previewing && user) {
      setConsents((prev) => [...prev.filter((c) => c.userId !== user.id), { userId: user.id, agreedAt: new Date().toISOString(), version: CONSENT_VERSION }]);
      return { ok: true };
    }
    if (!supabase || !user) return { ok: false, error: '백엔드가 설정되지 않았습니다.' };
    const { data, error } = await supabase.functions.invoke('record-consent', { body: { version: CONSENT_VERSION } });
    if (error) return { ok: false, error: '동의 기록 함수를 호출하지 못했습니다. (Edge Function 배포 확인)' };
    if (data && (data as any).ok === false) return { ok: false, error: (data as any).error || '동의 기록 실패' };
    const list = await api.fetchConsents().catch(() => consents);
    setConsents(list);
    await setItem(STORAGE_KEYS.CONSENTS, list);
    return { ok: true };
  };

  // 관리자가 앱을 열면 공휴일을 자동 동기화(하루 1회, 백그라운드). 버튼 없이 최신 유지.
  const autoSyncRef = useRef(false);
  useEffect(() => {
    if (!ready || !authed || !user?.isAdmin || autoSyncRef.current) return;
    autoSyncRef.current = true;
    (async () => {
      try {
        const last = (await getItem<number>(STORAGE_KEYS.HOLIDAYS_SYNCED)) || 0;
        const now = new Date().getTime();
        if (now - last < 24 * 60 * 60 * 1000) return; // 24시간 내 이미 동기화됨
        const year = new Date().getFullYear();
        const r = await adminSyncHolidays(year, year + 1);
        if (r.ok) await setItem(STORAGE_KEYS.HOLIDAYS_SYNCED, now);
      } catch {
        // 네트워크/미배포 등은 조용히 무시(수동 버튼으로 재시도 가능)
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, authed, user?.isAdmin]);

  // 미저장 근태 기록: 마운트 시 대기열 로드 → 로그인 후 즉시 1회 재전송, 남아있으면 20초마다 재시도.
  useEffect(() => {
    (async () => {
      const q = (await getItem<AttendanceRecord[]>(STORAGE_KEYS.UNSYNCED_RECORDS)) || [];
      if (q.length) setUnsynced(q);
    })();
  }, []);
  useEffect(() => {
    if (!ready || !authed || !user || !supabase) return;
    resyncRecords();
    if (unsynced.length === 0) return;
    const id = setInterval(() => resyncRecords(), 20000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, authed, user?.id, unsynced.length]);

  // 관리자: 출퇴근 보고는 바로 처리해야 하므로 1분마다 보고만 가볍게 다시 읽는다(새 보고가 오면 팝업이 뜨게).
  useEffect(() => {
    if (!ready || !authed || !authUser?.isAdmin || previewing || !supabase) return;
    const id = setInterval(async () => {
      const r = await liveApi.fetchReports().catch(() => null);
      if (r) setReports(r.map((x) => ({ ...x, userName: profilesById[x.userId]?.name })));
    }, 60000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, authed, authUser?.isAdmin, previewing, profilesById]);

  const updateWorkPolicy = async (patch: Partial<WorkPolicy>) => {
    const wpNext = { ...settings.workPolicy, ...patch };
    setSettings((prev) => ({ ...prev, workPolicy: wpNext }));
    if (supabase) await api.savePolicies({ workPolicy: wpNext }).catch((e) => console.warn('policy', e));
  };
  const updateLeavePolicy = async (patch: Partial<LeavePolicy>) => {
    const lpNext = { ...settings.leavePolicy, ...patch };
    setSettings((prev) => ({ ...prev, leavePolicy: lpNext }));
    if (supabase) await api.savePolicies({ leavePolicy: lpNext }).catch((e) => console.warn('policy', e));
  };

  const value = useMemo<StoreValue>(
    () => ({
      ready,
      needsConfig,
      authed,
      busy,
      user,
      previewAs: previewing ? previewAs : null,
      startPreview,
      stopPreview,
      settings,
      records,
      unsynced,
      resyncRecords,
      leaves,
      adjustments,
      confirmations,
      profilesById,
      holidays,
      holidaySet: new Set(holidays.map((h) => h.day)),
      meals,
      awayLogs,
      consents,
      adminUnlocked: !!user?.isAdmin,
      login,
      adminCreateEmployee,
      logout,
      changePassword,
      verifyPassword,
      passwordChanged,
      updateProfile,
      adminUpdateProfile,
      adminArchiveEmployee,
      adminDeleteEmployee,
      refresh,
      checkIn,
      checkOut,
      clearAllRecords,
      adminApproveAttendance,
      adminRejectAttendance,
      adminDecideTrip,
      adminSaveRecord,
      adminDeleteRecord,
      requestLeave,
      cancelLeave,
      decideLeave,
      adminAddLeave,
      adminDeleteLeave,
      adminApplyPeriod,
      adminClearPeriod,
      startOuting,
      endOuting,
      cancelOuting,
      addAdjustment,
      addConfirmation,
      removeConfirmation,
      addWorkplace,
      removeWorkplace,
      adminAddHoliday,
      adminRemoveHoliday,
      adminSyncHolidays,
      setMeal,
      removeMeal,
      adminAddAway,
      adminDeleteAway,
      anomalyReviews,
      anomalyReviewKeys: new Set(anomalyReviews.map((r) => `${r.userId}|${r.date}`)),
      adminReviewAnomaly,
      adminUnreviewAnomaly,
      recordConsent,
      updateWorkPolicy,
      updateLeavePolicy,
      switchToTrip,
      cancelTrip,
      attempts: deviceAttempts.filter((a) => a.userId === user?.id),
      logAttempt,
      reports,
      submitReport,
      cancelReport,
      adminDecideReport,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ready, needsConfig, authed, busy, user, authUser, previewAs, settings, records, unsynced, leaves, adjustments, confirmations, profilesById, holidays, meals, awayLogs, anomalyReviews, consents, passwordChanged, deviceAttempts, reports]
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
