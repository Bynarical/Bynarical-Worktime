// 출퇴근 시도 기록 · 실패 보고 — 표시 라벨과 '해결됐는지' 판정.
import { AttemptLog, AttemptResult, AttendanceRecord, AttendanceReport, GeoPoint, ReportReason, ReportStatus } from './types';
import { addDaysKey, ceilTimeToStep } from './time';

export const ATTEMPT_RESULT_LABELS: Record<AttemptResult, string> = {
  OK: '정상 기록',
  PENDING: '승인요청으로 기록',
  GPS_DENIED: '위치 권한 꺼짐',
  GPS_APPROX: '위치 정확도 부족',
  GPS_NONE: '위치를 못 가져옴',
  OUT_OF_RANGE: '근무지 반경 밖으로 측정',
  SERVER: '서버 저장 실패',
  ERROR: '앱 오류',
};
export const REPORT_REASON_LABELS: Record<ReportReason, string> = ATTEMPT_RESULT_LABELS;

export const REPORT_STATUS_LABELS: Record<ReportStatus, string> = {
  REQUESTED: '승인 대기',
  APPROVED: '승인',
  REJECTED: '반려',
  CANCELED: '취소',
};

export const ATTEMPT_KEEP_DAYS = 31; // 기기에 남기는 기간
export const ATTEMPT_KEEP_MAX = 300; // 기기 전체(모든 사용자) 최대 항목 수
export const REPORTABLE_DAYS = 14; // 이 기간 안의 실패만 보고 대상으로 띄운다

export function isFailedAttempt(a: Pick<AttemptLog, 'result'>): a is AttemptLog & { result: ReportReason } {
  return a.result !== 'OK' && a.result !== 'PENDING';
}

// 오래된 항목 정리(최신순 유지)
export function pruneAttempts(list: AttemptLog[], today: string): AttemptLog[] {
  const from = addDaysKey(today, -ATTEMPT_KEEP_DAYS);
  return list
    .filter((a) => a.date >= from)
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, ATTEMPT_KEEP_MAX);
}

// 실패한 시도가 이제는 해결됐는지 — 서버에 저장된 기록 기준(아직 서버로 못 간 기록은 해결로 보지 않는다).
//  출근: 그 시도 시각(+1초) 이전 출근이 기록돼 있으면 해결(나중에 다시 눌러 늦게 찍혔다면 미해결 → 보고 대상)
//  퇴근: 퇴근이 기록돼 있으면 해결
export function attemptResolved(a: AttemptLog, records: AttendanceRecord[], unsyncedIds: Set<string>): boolean {
  if (!isFailedAttempt(a)) return true;
  const rec = records.find((r) => r.userId === a.userId && r.date === a.date && !unsyncedIds.has(r.id));
  if (!rec) return false;
  if (a.kind === 'IN') return !!rec.checkIn && Date.parse(rec.checkIn) <= Date.parse(a.at) + 1000;
  return !!rec.checkOut;
}

// 같은 날·같은 종류(출근/퇴근)에 이미 진행 중이거나 승인된 보고
export function activeReportFor(
  reports: AttendanceReport[],
  userId: string,
  date: string,
  kind: AttemptLog['kind']
): AttendanceReport | undefined {
  return reports.find(
    (r) => r.userId === userId && r.date === date && r.kind === kind && (r.status === 'REQUESTED' || r.status === 'APPROVED')
  );
}

// 보고할 만한 실패 — 최근 REPORTABLE_DAYS일, 해결 안 됨, 같은 날·종류의 진행 중/승인 보고 없음.
// 날짜·종류마다 하나만: 출근은 가장 이른 시도(그때 출근하려 했음), 퇴근은 가장 늦은 시도.
export function reportableAttempts(
  attempts: AttemptLog[],
  records: AttendanceRecord[],
  unsyncedIds: Set<string>,
  reports: AttendanceReport[],
  today: string
): AttemptLog[] {
  const from = addDaysKey(today, -REPORTABLE_DAYS);
  const pick = new Map<string, AttemptLog>();
  for (const a of attempts) {
    if (a.date < from || !isFailedAttempt(a)) continue;
    if (attemptResolved(a, records, unsyncedIds)) continue;
    if (activeReportFor(reports, a.userId, a.date, a.kind)) continue;
    const key = `${a.date}|${a.kind}`;
    const prev = pick.get(key);
    if (!prev || (a.kind === 'IN' ? a.at < prev.at : a.at > prev.at)) pick.set(key, a);
  }
  return [...pick.values()].sort((a, b) => (a.at < b.at ? 1 : -1));
}

// "근무지까지 120m · 오차 ±35m" 같은 위치 설명
export function locationText(p: { point?: { lat: number; lng: number; accuracy?: number }; workplaceName?: string; distance?: number }): string {
  if (!p.point) return '위치 없음';
  const parts: string[] = [];
  if (p.distance != null && isFinite(p.distance)) parts.push(`${p.workplaceName ?? '근무지'}까지 ${Math.round(p.distance)}m`);
  if (p.point.accuracy != null) parts.push(`오차 ±${Math.round(p.point.accuracy)}m`);
  parts.push(`${p.point.lat.toFixed(5)}, ${p.point.lng.toFixed(5)}`);
  return parts.join(' · ');
}

// 관리자가 보고를 승인하면 기록이 어떻게 바뀌는지 — 팝업 미리보기와 실제 반영이 같은 계산을 쓴다.
export interface ReportPlan {
  error?: string; // 승인할 수 없는 이유
  changes: boolean; // 기록을 바꾸는지(false면 보고만 승인 처리)
  note?: string; // 바뀌지 않는 이유 등 안내
  fields: {
    checkIn?: string;
    plannedStart?: string;
    inLocation?: GeoPoint;
    inVerified?: boolean;
    checkOut?: string;
    outLocation?: GeoPoint;
    outVerified?: boolean;
  };
  before: { checkIn?: string; checkOut?: string; plannedStart?: string };
  after: { checkIn?: string; checkOut?: string; plannedStart?: string };
}

export function reportApprovalPlan(rep: AttendanceReport, rec: AttendanceRecord | undefined, stepMin: number): ReportPlan {
  const at = rep.attemptedAt;
  const atMs = Date.parse(at);
  const before = { checkIn: rec?.checkIn, checkOut: rec?.checkOut, plannedStart: rec?.plannedStart };
  const same = (extra: Partial<ReportPlan>): ReportPlan => ({ changes: false, fields: {}, before, after: before, ...extra });
  if (rep.kind === 'IN') {
    if (rec?.checkIn && Date.parse(rec.checkIn) <= atMs + 1000)
      return same({ note: '이미 그 시각 이전 출근이 기록돼 있어 기록은 바뀌지 않습니다.' });
    if (rec?.checkOut && Date.parse(rec.checkOut) <= atMs) return same({ error: '보고된 출근 시각이 기록된 퇴근보다 늦습니다.' });
    const plannedStart = ceilTimeToStep(atMs, stepMin || 30);
    return {
      changes: true,
      fields: { checkIn: at, plannedStart, inLocation: rep.point, inVerified: !!rep.within },
      before,
      after: { ...before, checkIn: at, plannedStart },
    };
  }
  if (rec?.checkOut && Math.abs(Date.parse(rec.checkOut) - atMs) < 1000) return same({ note: '이미 같은 시각 퇴근이 기록돼 있습니다.' });
  if (rec?.checkIn && atMs <= Date.parse(rec.checkIn)) return same({ error: '보고된 퇴근 시각이 기록된 출근보다 빠릅니다.' });
  return {
    changes: true,
    note: rec?.checkIn ? undefined : '출근 기록이 없습니다 — 출근 보고도 승인하거나 [근태 수정]에서 출근을 넣어주세요.',
    fields: { checkOut: at, outLocation: rep.point, outVerified: !!rep.within },
    before,
    after: { ...before, checkOut: at },
  };
}
