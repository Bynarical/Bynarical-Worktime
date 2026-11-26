// 상수 / 기본값 (기존 앱 저장키·색상 호환 유지)
import { WorkPolicy, LeavePolicy, Workplace, Settings } from './types';

// 기존 백엔드(Google Apps Script) URL — 설정에서 새 URL로 교체 가능
export const APPS_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycbx3zDx-9BqJy3XAk6dOJMDx0eIcRusewJQrgRa5i6Gee3LNaSDlgNrxTO1yZvYqPNmn/exec';

// AsyncStorage/localStorage 키 — 기존 데이터 호환을 위해 att_* 접두사 유지 + 신규 키 추가
export const STORAGE_KEYS = {
  USER: 'att_user',
  SETTINGS: 'att_settings',
  RECORDS: 'att_records',
  TRIP_MODE: 'att_trip_mode',
  SHEETS_URL: 'att_sheets_url',
  ADMIN_PASSWORD: 'att_admin_pw',
  CONFIRMATIONS: 'att_confirmations',
  // 신규
  LEAVES: 'att_leaves',
  LEAVE_ADJUSTMENTS: 'att_leave_adjustments',
  SYNC_QUEUE: 'att_sync_queue',
  PLANNED_START: 'att_planned_start',
  SESSION: 'att_session',
  HOLIDAYS: 'att_holidays',
  HOLIDAYS_SYNCED: 'att_holidays_synced_at',
  MEALS: 'att_meals',
  CONSENTS: 'att_consents',
  AWAY: 'att_away',
  ANOMALY_REVIEWS: 'att_anomaly_reviews', // 이상징후 관리자 확인 기록(관리자 화면 경고 가라앉히기)
  // 지하철 통근(개인·로컬 저장)
  HOME: 'att_home', // 집(출발지) 좌표 GeoPoint
  SUBWAY_IDS: 'att_subway_ids', // 역명→TAGO 역ID 캐시 { [normName]: {id,route}[] }
  // 시간표 캐시 접두사: `${SUBWAY_SCHED}_${stationId}_${daily}`
  // v2 = 2026-08-28. 예전 캐시는 TAGO 200행 제한으로 저녁·막차가 잘려 있어서(첫차 "0" 쓰레기행 포함)
  //      키를 바꿔 통째로 무시한다. 안 그러면 캐시 만료(30일)까지 잘린 시간표가 계속 보인다.
  SUBWAY_SCHED: 'att_subway_sched_v2',
  SUBWAY_FAV: 'att_subway_fav', // 자주 타는 역 즐겨찾기 (SubwayStation[])
  BUS_STOPS: 'att_bus_stops', // 좌표별 근처 정류소 캐시 접두사: `${BUS_STOPS}_${lat3}_${lng3}`
  BUS_FAV: 'att_bus_fav', // 자주 타는 버스 정류소 즐겨찾기 (BusStop[])
  NOTICE_POPUP_SEEN: 'att_assurance_seen', // 직원 1회 팝업 공지 확인 여부(공지 id 저장, 기기별 1회). 키 값은 첫 공지(안심) 때 그대로
  ATTEMPT_LOG: 'att_attempt_log', // 출퇴근 시도 기록(기기에만, 사용자별 항목) — 실패 보고의 근거
  REPORTS: 'att_reports', // 출퇴근 실패 보고(서버) 캐시
  UNSYNCED_RECORDS: 'att_unsynced_records', // 서버 저장 실패한 근태 기록(오프라인/네트워크 오류) 재전송 대기열
  SIGN_REMIND_SEEN: 'att_sign_remind_seen', // 주간 서명 리마인드 팝업을 띄운 주(월요일 키) — 주 1회만 노출
} as const;

// 지하철 시간표 자동 갱신 주기(ms). 캐시가 이보다 오래되면 새로 받아온다.
// 시간표는 개편 때만 바뀌므로 주 1회면 충분하고, 서버(TAGO/Edge Function)가 죽어도
// 저장된 시간표로 계속 볼 수 있게 캐시 자체는 만료시키지 않는다(아래 KEEP 상수).
export const SUBWAY_CACHE_TTL = 7 * 24 * 60 * 60 * 1000; // 7일 = 자동 갱신 주기
// 즐겨찾기 역 시간표 자동 갱신 주기(통근 탭 진입 시 백그라운드 갱신) — 위와 동일하게 1주일.
export const SUBWAY_AUTO_REFRESH_MS = SUBWAY_CACHE_TTL;
// 캐시 보관 기간: 사실상 무기한. 오래됐어도 지우지 않고, 갱신에 실패하면 그대로 보여준다.
// (서버 장애·오프라인·TAGO 데이터 누락 시 "시간표가 아예 안 뜨는" 상황을 막기 위함)
export const SUBWAY_CACHE_KEEP_FOREVER = true;

// 저녁식대 1일 한도(원)
export const MEAL_DAILY_LIMIT = 20000;

// 근태 안내사항 배너 노출 종료일(YYYY-MM-DD). 이 날짜까지 모든 사용자에게 안내 배너 표시.
export const NOTICE_UNTIL = '2026-07-24';

// 직원 1회 팝업 공지(components/NoticePopup) — 지금: 실근로·근태 점수는 실제 출근시각부터 센다는 안내.
// (이전 공지 'signlock-2026-08' = 주간 서명 시 기록 잠김 안내, 2026-08-31 종료)
// 직원(비관리자)에게 기기별 1회 노출하고, 아래 종료일까지만 신규 노출한다.
// 새 공지를 다시 띄우려면 ID를 바꾸면 된다(과거 확인 여부와 무관하게 재노출).
export const NOTICE_POPUP_ID = 'actual-worktime-2026-11';
export const NOTICE_POPUP_UNTIL = '2026-12-31';

// 위치정보 수집·이용 동의
export const CONSENT_VERSION = 'v1';
export const CONSENT_TEXT =
  '본 앱은 출퇴근 확인을 위해 출근·퇴근 시점의 위치(좌표)를 수집·기록합니다. ' +
  '수집한 위치정보는 근태 관리 목적으로만 이용되며, 회사(관리자)에게 제공·보관됩니다. ' +
  '동의 시각·IP·기기 정보가 함께 기록됩니다. 위 내용에 동의합니다.';

// 색상 팔레트 (기존 앱과 동일 + 다크 대응 확장)
export const COLORS = {
  primary: '#2563eb',
  primaryDark: '#1d4ed8',
  success: '#16a34a',
  successLight: '#22c55e',
  danger: '#dc2626',
  dangerLight: '#ef4444',
  warning: '#f59e0b',
  gray50: '#f9fafb',
  gray100: '#f3f4f6',
  gray200: '#e5e7eb',
  gray300: '#d1d5db',
  gray400: '#9ca3af',
  gray500: '#6b7280',
  gray600: '#4b5563',
  gray700: '#374151',
  gray800: '#1f2937',
  gray900: '#111827',
  white: '#ffffff',
  tripMode: '#7c3aed',
} as const;

// 근무지 인정 반경 기본값(m). 정확한 위치만 쓰므로 좁게 — 실내 위치 오차(보통 10~65m)를 감안한 값.
export const DEFAULT_RADIUS_M = 70;

// 기본 근무지. 좌표는 실제 출근 기록이 모이는 지점(2026-10 기준 중앙값) — supabase/workplace_pin_70m.sql과 같은 값
export const DEFAULT_WORKPLACES: Workplace[] = [
  {
    id: 'wp_default',
    name: '서울창업허브 엠플러스',
    lat: 37.5616433,
    lng: 126.8288792,
    radius: DEFAULT_RADIUS_M,
  },
];

// 근로계약서 제4조 반영 기본 근무 정책
export const DEFAULT_WORK_POLICY: WorkPolicy = {
  coreStart: '10:00',
  coreEnd: '16:00',
  latestClockIn: '10:00',
  earliestClockIn: '07:00',
  clockInStepMinutes: 30,
  dailyWorkMinutes: 480, // 8시간
  breakStart: '12:00',
  breakEnd: '13:00',
  breakMinutes: 60,
  workdays: [1, 2, 3, 4, 5], // 월~금
  timezoneOffsetMinutes: 540, // KST
};

// 근로계약서 제6조 반영 기본 연차 정책 (근로기준법 표준값)
export const DEFAULT_LEAVE_POLICY: LeavePolicy = {
  fullDayHours: 8,
  minUnitHours: 2,
  firstYearMonthlyGrantDays: 1, // 1개월 개근 시 1일
  firstYearMaxDays: 11,
  baseAnnualDays: 15,
  extraStartYear: 3,
  extraEveryYears: 2,
  maxAnnualDays: 25,
  carryoverEnabled: true,
};

export const DEFAULT_SETTINGS: Settings = {
  workplaces: DEFAULT_WORKPLACES,
  workPolicy: DEFAULT_WORK_POLICY,
  leavePolicy: DEFAULT_LEAVE_POLICY,
};

// 연차 사용 가능 단위(시간)
export const LEAVE_UNITS = [2, 4, 6, 8] as const;
