// 근태 도메인 로직 — 코어타임 근무제(근로계약서 제4조) 반영.
import { AttendanceRecord, LeaveCategory, LeaveRequest, TripSegment, TripStatus, WorkPolicy } from './types';
import { LEAVE_CATEGORY_LABELS, leaveHoursText } from './leave';
import { ceilToStep, hmToMinutes, minutesOfDay, minutesToHM, weekday } from './time';

export interface Interval {
  s: number; // 분(자정 기준)
  e: number;
}

// 두 구간의 겹치는 분
export function overlap(a: Interval, b: Interval): number {
  return Math.max(0, Math.min(a.e, b.e) - Math.max(a.s, b.s));
}

// 구간 목록에서 base 구간을 빼고 남은 구간들
export function subtract(base: Interval, cuts: Interval[]): Interval[] {
  let segs: Interval[] = [{ ...base }];
  for (const cut of cuts) {
    const next: Interval[] = [];
    for (const seg of segs) {
      if (cut.e <= seg.s || cut.s >= seg.e) {
        next.push(seg); // 겹침 없음
      } else {
        if (cut.s > seg.s) next.push({ s: seg.s, e: cut.s });
        if (cut.e < seg.e) next.push({ s: cut.e, e: seg.e });
      }
    }
    segs = next;
  }
  return segs.filter((s) => s.e - s.s > 0.01);
}

export function intervalsLength(segs: Interval[]): number {
  return segs.reduce((sum, s) => sum + (s.e - s.s), 0);
}

// 근무 종료시각(분): 시작 + workMin + (구간 내 휴게). 휴게가 걸치면 뒤로 밀린다.
export function workEndMinutes(startMin: number, workMin: number, policy: WorkPolicy): number {
  const bS = hmToMinutes(policy.breakStart);
  const bE = hmToMinutes(policy.breakEnd);
  let end = startMin + workMin;
  for (let i = 0; i < 3; i++) {
    const ov = overlap({ s: startMin, e: end }, { s: bS, e: bE });
    const newEnd = startMin + workMin + ov;
    if (Math.abs(newEnd - end) < 0.01) break;
    end = newEnd;
  }
  return end;
}

// 계획 근무 종료(소정근로 기준)
export function plannedEndMinutes(startMin: number, policy: WorkPolicy): number {
  return workEndMinutes(startMin, policy.dailyWorkMinutes, policy);
}

// 승인 연차로 인한 코어타임 내 "부재(off)" 구간 (코어 창 기준)
export function coreOffIntervals(leaves: LeaveRequest[], policy: WorkPolicy): Interval[] {
  const coreS = hmToMinutes(policy.coreStart);
  const coreE = hmToMinutes(policy.coreEnd);
  const out: Interval[] = [];
  for (const lv of leaves) {
    if (lv.status !== 'APPROVED') continue;
    const h = Math.round(lv.hours * 60);
    if (lv.segment === 'FULL') out.push({ s: coreS, e: coreE });
    else if (lv.segment === 'AM') out.push({ s: coreS, e: coreS + h });
    else if (lv.segment === 'PM') out.push({ s: coreE - h, e: coreE });
    else if (lv.segment === 'CUSTOM' && lv.startTime && lv.endTime)
      out.push({ s: Math.max(coreS, hmToMinutes(lv.startTime)), e: Math.min(coreE, hmToMinutes(lv.endTime)) });
    else out.push({ s: coreS, e: coreS + h });
  }
  return out.filter((iv) => iv.e > iv.s);
}

// ---- 출장(외근) ----
// 출장은 위치 검증을 생략하는 근무 형태이고, 이동·현장 사정으로 소정근로를 다 못 채울 수 있다.
// 그래서 "관리자가 승인한 출장"에 한해 그 구간(종일 8h / 오전·오후 각 4h)만큼을
// 근로시간으로 인정해 부족분을 메운다. 인정은 소정근로를 넘지 않는다(초과근무로 부풀지 않게).
export const TRIP_SEGMENT_LABELS: Record<TripSegment, string> = { FULL: '종일', AM: '오전', PM: '오후' };
export const TRIP_STATUS_LABELS: Record<TripStatus, string> = { REQUESTED: '승인대기', APPROVED: '인정', REJECTED: '불인정' };

export function tripOf(record?: AttendanceRecord): { segment: TripSegment; status: TripStatus } | null {
  if (record?.type !== 'TRIP') return null;
  return { segment: record.tripSegment ?? 'FULL', status: record.tripStatus ?? 'REQUESTED' };
}

// 승인된 출장이 덮는 소정근로(분). 미승인·불인정은 0.
export function tripCoverMinutes(record: AttendanceRecord | undefined, policy: WorkPolicy, requiredMinutes: number): number {
  const trip = tripOf(record);
  if (!trip || trip.status !== 'APPROVED') return 0;
  const full = policy.dailyWorkMinutes;
  const cover = trip.segment === 'FULL' ? full : Math.round(full / 2);
  return Math.min(requiredMinutes, cover);
}

// 승인 출장으로 코어타임 판정에서 빼는 구간(코어 창 기준). 종일=코어 전체.
export function tripCoreOffIntervals(segment: TripSegment | null, coverMinutes: number, policy: WorkPolicy): Interval[] {
  if (!segment || coverMinutes <= 0) return [];
  const coreS = hmToMinutes(policy.coreStart);
  const coreE = hmToMinutes(policy.coreEnd);
  if (segment === 'FULL') return [{ s: coreS, e: coreE }];
  if (segment === 'AM') return [{ s: coreS, e: Math.min(coreE, coreS + coverMinutes) }];
  return [{ s: Math.max(coreS, coreE - coverMinutes), e: coreE }];
}

export interface DayComputation {
  date: string;
  hasCheckIn: boolean;
  hasCheckOut: boolean;
  checkInMin: number | null;
  checkOutMin: number | null;
  plannedStartMin: number;
  plannedEndMin: number;
  expectedInMin: number; // 연차 반영 기대 출근
  expectedOutMin: number; // 연차 반영 기대 퇴근
  // 실근로는 30분 단위 적용 출근이 아니라 실제 출근시각(분)부터 센다 — 근태 점수도 이 값으로 매긴다.
  // 8:45 출근과 8:57 출근은 같은 9:00 적용이어도 같은 시각에 퇴근하면 실근로가 12분 차이 난다.
  // 퇴근 가능 시각(expectedOutMin)만 적용 출근 기준이다.
  workedMinutes: number; // 실제 출근(최소 출근시각 이전은 제외) ~ 퇴근(퇴근 전이면 현재), 휴게·외출 제외
  breakDeducted: number;
  requiredMinutes: number; // 휴가 차감 후 소정근로
  tripSegment: TripSegment | null; // 출장 구간(출장이 아니면 null)
  tripStatus: TripStatus | null; // 출장 승인 상태
  tripCoverMinutes: number; // 승인 출장이 덮는 소정근로(분) — 인정 한도
  tripMinutes: number; // 그중 실제로 부족분을 메운 인정 근로(분)
  recognizedMinutes: number; // 실근로 + 출장 인정 = 소정 충족 판정·근태 점수 기준
  untilLeaveMinutes: number; // 퇴근 가능 시각까지 남은 근로(분) — 적용 출근 기준, 진행 중 화면의 남은 시간·진행률용
  actualLateMinutes: number; // 출근 허용시각을 실제로 넘긴 분(30분 올림 없음)
  leaveMinutes: number; // 그날 휴가 합계(연차+유급+무급)
  annualMinutes: number; // 연차
  paidMinutes: number; // 유급휴가
  unpaidMinutes: number; // 무급휴가
  diffMinutes: number; // recognized - required (음수=부족, 양수=초과)
  isWorkday: boolean;
  isFullLeave: boolean;
  leaveCategory: LeaveCategory | null; // 그날의 대표 휴가 종류(종일 휴가 우선 → 시간 많은 순). 휴가 없으면 null
  effectiveStartMin: number; // 적용 출근시각(반올림)
  lateMinutes: number; // 지각 시간(분) — 출근 허용시각(오전 연차·출장 반영) 기준
  coreEndMissed: boolean; // 코어 종료 전 퇴근(코어 끝쪽 미충족) — 지각과 별개 사건
  flags: {
    late: boolean; // 지각(적용 출근이 최대 출근시각 초과)
    coreViolation: boolean; // 코어타임 미충족
    earlyLeave: boolean; // 조기 퇴근
    insufficient: boolean; // 근로시간 부족
    overtime: boolean; // 초과 근무
    missingClockOut: boolean; // 퇴근 미기록
  };
  labels: string[]; // 표시용 한글 라벨
}

// 하루치 계산. nowMin: 오늘일 때 현재 분(진행중 근로 계산용), 아니면 undefined.
export function computeDay(
  record: AttendanceRecord | undefined,
  leaves: LeaveRequest[],
  policy: WorkPolicy,
  opts: { nowMin?: number; dateStr: string; todayStr?: string } = { dateStr: '' }
): DayComputation {
  const dateStr = opts.dateStr || record?.date || '';
  const dayMs = dateStr ? Date.parse(dateStr + 'T00:00:00Z') : 0;
  const wd = dateStr ? weekday(dayMs) : 1;
  const isWorkday = policy.workdays.includes(wd);

  const step = policy.clockInStepMinutes || 30;
  const latest = hmToMinutes(policy.latestClockIn);

  const checkInMin = record?.checkIn != null ? minutesOfDay(Date.parse(record.checkIn)) : null;
  const checkOutMin = record?.checkOut != null ? minutesOfDay(Date.parse(record.checkOut)) : null;
  const hasCheckIn = checkInMin != null;
  const hasCheckOut = checkOutMin != null;

  // 적용 출근시각: 기록값 우선 → 없으면 실제 출근을 step 단위 올림 → 그래도 없으면 최대 출근시각
  const plannedStartMin =
    record?.plannedStart != null
      ? hmToMinutes(record.plannedStart)
      : checkInMin != null
      ? ceilToStep(checkInMin, step)
      : latest;
  const effectiveStartMin = checkInMin != null ? Math.max(checkInMin, plannedStartMin) : plannedStartMin;

  // 휴가 집계 (연차/유급/무급) — 종류가 달라도 그날 소정근로는 똑같이 줄어든다.
  let leaveMinutes = 0;
  let amLeaveMin = 0;
  const byCategory: Record<LeaveCategory, number> = { ANNUAL: 0, PAID: 0, UNPAID: 0 };
  let fullLeaveCategory: LeaveCategory | null = null;
  for (const l of leaves) {
    if (l.status !== 'APPROVED') continue;
    const mins = Math.round(l.hours * 60); // 관리자 소수 시간(1/3h 등)도 분 단위로 딱 떨어지게
    const cat: LeaveCategory = l.category ?? 'ANNUAL';
    leaveMinutes += mins;
    byCategory[cat] += mins;
    if (l.segment === 'AM') amLeaveMin += mins;
    if (l.segment === 'FULL' && !fullLeaveCategory) fullLeaveCategory = cat;
  }
  const isFullLeave = fullLeaveCategory != null || leaveMinutes >= policy.dailyWorkMinutes;
  // 대표 휴가 종류: 종일 휴가가 있으면 그 종류, 없으면 시간이 가장 많은 종류
  const leaveCategory: LeaveCategory | null =
    fullLeaveCategory ??
    (leaveMinutes > 0
      ? (['ANNUAL', 'PAID', 'UNPAID'] as LeaveCategory[]).reduce((best, c) => (byCategory[c] > byCategory[best] ? c : best), 'ANNUAL')
      : null);
  const requiredMinutes = Math.max(0, policy.dailyWorkMinutes - leaveMinutes);

  // 출장 — 승인된 구간만큼 소정근로를 인정한다(관리자 승인 전에는 인정 0).
  const trip = tripOf(record);
  const tripSegment = trip?.segment ?? null;
  const tripStatus = trip?.status ?? null;
  const tripCover = tripCoverMinutes(record, policy, requiredMinutes);

  const plannedEndMin = plannedEndMinutes(plannedStartMin, policy);
  // 퇴근 가능 시각 = 적용 출근 + 소정근로(연차·승인 출장 차감) + 걸치는 휴게
  const expectedOutMin = workEndMinutes(effectiveStartMin, Math.max(0, requiredMinutes - tripCover), policy);
  const expectedInMin = plannedStartMin;

  // 진행중(퇴근 전)이면 현재 시각까지
  const effOutMin = checkOutMin != null ? checkOutMin : opts.nowMin != null ? opts.nowMin : null;
  const bS = hmToMinutes(policy.breakStart);
  const bE = hmToMinutes(policy.breakEnd);

  // 중간 외출(직접 지정 시간연차) 구간은 실근로에서 제외한다.
  const customLeaveIv = leaves
    .filter((l) => l.status === 'APPROVED' && l.segment === 'CUSTOM' && l.startTime && l.endTime)
    .map((l) => ({ s: hmToMinutes(l.startTime as string), e: hmToMinutes(l.endTime as string) }));
  const workedFrom = (startMin: number) =>
    effOutMin != null && effOutMin > startMin
      ? intervalsLength(subtract({ s: startMin, e: effOutMin }, [{ s: bS, e: bE }, ...customLeaveIv]))
      : 0;

  // 실근로는 실제 출근시각부터(최소 출근시각 이전은 제외).
  const workStartMin =
    checkInMin != null ? Math.max(checkInMin, policy.earliestClockIn ? hmToMinutes(policy.earliestClockIn) : 0) : null;
  let breakDeducted = 0;
  if (workStartMin != null && effOutMin != null && effOutMin > workStartMin) {
    breakDeducted = overlap({ s: workStartMin, e: effOutMin }, { s: bS, e: bE });
  }
  const workedMinutes = workStartMin != null ? workedFrom(workStartMin) : 0;

  // 승인 출장 인정분 — 부족한 만큼만 메운다(실근로와 합쳐 소정근로를 넘지 않음).
  const tripMinutes = Math.min(tripCover, Math.max(0, requiredMinutes - workedMinutes));
  const recognizedMinutes = workedMinutes + tripMinutes;
  // 퇴근 가능 시각까지 남은 근로 — 퇴근 가능 시각과 같은 적용 출근 기준으로 센다.
  const untilLeaveMinutes = Math.max(0, requiredMinutes - tripCover - (checkInMin != null ? workedFrom(effectiveStartMin) : 0));

  // 코어타임 유효 구간 = 코어창 - 연차 off - 승인 출장 구간
  const effectiveCore = subtract(
    { s: hmToMinutes(policy.coreStart), e: hmToMinutes(policy.coreEnd) },
    [...coreOffIntervals(leaves, policy), ...tripCoreOffIntervals(tripSegment, tripCover, policy)]
  );

  // AM 연차 + 오전(또는 종일) 승인 출장만큼 출근 허용시각을 뒤로 미룬다
  const tripLateAllowance = tripSegment === 'PM' ? 0 : tripCover;
  const allowedClockIn = latest + amLeaveMin + tripLateAllowance;

  const flags = {
    late: false,
    coreViolation: false,
    earlyLeave: false,
    insufficient: false,
    overtime: false,
    missingClockOut: false,
  };

  // 이상징후는 "종료된 날(과거일)"에만 판정한다. 진행 중인 당일은 아직 퇴근 전이라
  // 미퇴근/부족 등이 정상 상황이므로 플래그를 매기지 않는다(하루가 지난 뒤 표시).
  const isClosedDay = opts.todayStr ? dateStr < opts.todayStr : true;
  let coreEndMissed = false;
  let actualLateMinutes = 0;

  if (!isFullLeave && isWorkday && isClosedDay) {
    if (hasCheckIn && plannedStartMin > allowedClockIn + 0.01) flags.late = true;
    if (checkInMin != null) actualLateMinutes = Math.max(0, checkInMin - allowedClockIn);
    if (hasCheckIn && !hasCheckOut) flags.missingClockOut = true;

    if (hasCheckOut && checkOutMin != null) {
      if (checkOutMin < expectedOutMin - 0.01) flags.earlyLeave = true;
      const covered = effectiveCore.every(
        (c) => checkInMin != null && checkInMin <= c.s + 0.01 && checkOutMin >= c.e - 0.01
      );
      if (effectiveCore.length > 0 && !covered) flags.coreViolation = true;
      coreEndMissed = effectiveCore.some((c) => checkOutMin < c.e - 0.01);
      if (recognizedMinutes < requiredMinutes - 0.01) flags.insufficient = true;
      if (recognizedMinutes > requiredMinutes + 0.01) flags.overtime = true;
    }
  }

  // 퇴근 기록이 없어도 승인 출장이 덮은 날은 그만큼 인정된 것으로 본다(퇴근 미기록 라벨은 그대로).
  const diffMinutes = hasCheckOut || tripMinutes > 0 ? recognizedMinutes - requiredMinutes : 0;

  const labels: string[] = [];
  if (isFullLeave) {
    labels.push(`${LEAVE_CATEGORY_LABELS[leaveCategory ?? 'ANNUAL']}(종일)`);
  } else {
    // 부분 휴가는 종류별로 각각 표기(연차 2h + 무급휴가 4h 같은 조합도 그대로 보이게)
    (['ANNUAL', 'PAID', 'UNPAID'] as LeaveCategory[]).forEach((c) => {
      if (byCategory[c] > 0) labels.push(`${LEAVE_CATEGORY_LABELS[c]} ${leaveHoursText(byCategory[c] / 60)}`);
    });
  }
  if (flags.late) labels.push('지각');
  if (flags.coreViolation) labels.push('코어타임 미충족');
  if (flags.earlyLeave) labels.push('조기퇴근');
  if (flags.missingClockOut) labels.push('퇴근 미기록');
  if (flags.insufficient) labels.push('근로부족');
  // 소정근로 이상은 정상으로 간주 — '초과근무' 라벨은 표시하지 않음
  if (tripSegment) {
    labels.push(`출장(${TRIP_SEGMENT_LABELS[tripSegment]})`);
    if (tripStatus === 'REQUESTED') labels.push('출장 승인대기');
    else if (tripStatus === 'REJECTED') labels.push('출장 불인정');
    else if (tripMinutes > 0) labels.push(`출장 인정 ${Math.round((tripMinutes / 60) * 10) / 10}h`);
  }

  return {
    date: dateStr,
    hasCheckIn,
    hasCheckOut,
    checkInMin,
    checkOutMin,
    plannedStartMin,
    plannedEndMin,
    effectiveStartMin,
    lateMinutes: flags.late ? Math.max(0, effectiveStartMin - allowedClockIn) : 0,
    coreEndMissed,
    expectedInMin,
    expectedOutMin,
    workedMinutes,
    breakDeducted,
    requiredMinutes,
    tripSegment,
    tripStatus,
    tripCoverMinutes: tripCover,
    tripMinutes,
    recognizedMinutes,
    untilLeaveMinutes,
    actualLateMinutes,
    leaveMinutes,
    annualMinutes: byCategory.ANNUAL,
    paidMinutes: byCategory.PAID,
    unpaidMinutes: byCategory.UNPAID,
    diffMinutes,
    isWorkday,
    isFullLeave,
    leaveCategory,
    flags,
    labels,
  };
}

export interface PeriodSummary {
  days: number; // 근무(기록)일수
  normalDays: number; // 정상근무일 — 소정근무일에 정상 출퇴근하고 이상징후 없는 날
  scheduledDays: number; // 소정근무일 — 근무요일이면서 종일연차가 아닌 날(기록/연차 있는 날 기준)
  totalWorked: number; // 총 실근로(분)
  totalRecognized: number; // 총 인정근로(분) = 실근로 + 승인 출장 인정분
  totalRequired: number; // 총 소정근로(분)
  totalDiff: number; // 순증감(분): totalRecognized - totalRequired (참고용, 월 상계라 판정엔 쓰지 않음)
  // 근로시간은 하루 단위 판정 — 초과/부족을 상계하지 않고 날짜별로 따로 합산한다.
  // 부족/초과는 그날의 소정근로(연차 차감 후)를 기준으로 하므로, 연차 있는 날은 줄어든 소정만 채우면 정상.
  shortfallMinutes: number; // 소정 미달분 합계(양수), 부족한 날들만
  shortfallDays: number; // 소정 미달 일수
  overtimeMinutes: number; // 소정 초과분 합계(양수), 초과한 날들만
  overtimeDays: number; // 소정 초과 일수
  lateCount: number;
  coreViolationCount: number;
  earlyLeaveCount: number;
  missingCount: number;
  leaveMinutes: number; // 사용 휴가 합계(분)
  annualMinutes: number; // 그중 연차(분)
  paidMinutes: number; // 그중 유급휴가(분)
  unpaidMinutes: number; // 그중 무급휴가(분)
  unpaidFullDays: number; // 종일 무급휴가 일수
  tripCount: number; // 출장 일수(구간 무관)
  tripApprovedCount: number; // 그중 관리자 인정(승인)된 일수
  tripPendingCount: number; // 승인 대기 중인 출장 일수
  tripMinutes: number; // 승인 출장으로 인정된 근로(분)
}

// 승인 출장이 그날 소정근로를 통째로 덮는지 — 이때 '퇴근 가능 시각'은 의미가 없다(언제 퇴근해도 인정).
export function tripCoversWholeDay(c: DayComputation): boolean {
  return c.tripCoverMinutes > 0 && c.tripCoverMinutes >= c.requiredMinutes;
}

// 정상근무일: 소정근무일에 정상 출퇴근 완료 + 이상징후 없음(초과근무는 정상 포함).
export function isNormalWorkday(c: DayComputation): boolean {
  return (
    c.isWorkday &&
    !c.isFullLeave &&
    c.hasCheckIn &&
    c.hasCheckOut &&
    !c.flags.late &&
    !c.flags.coreViolation &&
    !c.flags.earlyLeave &&
    !c.flags.insufficient &&
    !c.flags.missingClockOut
  );
}

// 기간 집계
export function summarize(computations: DayComputation[], records: AttendanceRecord[]): PeriodSummary {
  const s: PeriodSummary = {
    days: 0,
    normalDays: 0,
    scheduledDays: 0,
    totalWorked: 0,
    totalRecognized: 0,
    totalRequired: 0,
    totalDiff: 0,
    shortfallMinutes: 0,
    shortfallDays: 0,
    overtimeMinutes: 0,
    overtimeDays: 0,
    lateCount: 0,
    coreViolationCount: 0,
    earlyLeaveCount: 0,
    missingCount: 0,
    leaveMinutes: 0,
    annualMinutes: 0,
    paidMinutes: 0,
    unpaidMinutes: 0,
    unpaidFullDays: 0,
    tripCount: 0,
    tripApprovedCount: 0,
    tripPendingCount: 0,
    tripMinutes: 0,
  };
  for (const c of computations) {
    if (c.hasCheckIn) s.days += 1;
    if (isNormalWorkday(c)) s.normalDays += 1;
    if (c.isWorkday && !c.isFullLeave) s.scheduledDays += 1;
    s.totalWorked += c.workedMinutes;
    s.totalRecognized += c.recognizedMinutes;
    s.tripMinutes += c.tripMinutes;
    s.totalRequired += c.requiredMinutes;
    s.leaveMinutes += c.leaveMinutes;
    s.annualMinutes += c.annualMinutes;
    s.paidMinutes += c.paidMinutes;
    s.unpaidMinutes += c.unpaidMinutes;
    if (c.isFullLeave && c.leaveCategory === 'UNPAID') s.unpaidFullDays += 1;
    // 날짜별 초과/부족을 상계 없이 합산 (그날의 소정 = 연차 차감 후 기준)
    if (c.flags.insufficient) {
      s.shortfallDays += 1;
      s.shortfallMinutes += c.requiredMinutes - c.recognizedMinutes;
    }
    if (c.flags.overtime) {
      s.overtimeDays += 1;
      s.overtimeMinutes += c.recognizedMinutes - c.requiredMinutes;
    }
    if (c.flags.late) s.lateCount += 1;
    if (c.flags.coreViolation) s.coreViolationCount += 1;
    if (c.flags.earlyLeave) s.earlyLeaveCount += 1;
    if (c.flags.missingClockOut) s.missingCount += 1;
  }
  for (const r of records) {
    const trip = tripOf(r);
    if (!trip) continue;
    s.tripCount += 1;
    if (trip.status === 'APPROVED') s.tripApprovedCount += 1;
    else if (trip.status === 'REQUESTED') s.tripPendingCount += 1;
  }
  s.totalDiff = s.totalRecognized - s.totalRequired;
  return s;
}

// 표시용: 기대 퇴근시각 문자열
export function expectedClockOutLabel(plannedStart: string, policy: WorkPolicy): string {
  return minutesToHM(plannedEndMinutes(hmToMinutes(plannedStart), policy));
}
