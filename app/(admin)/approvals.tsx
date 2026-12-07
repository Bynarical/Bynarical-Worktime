import React, { useMemo, useState } from 'react';
import { View, Text, Pressable } from 'react-native';
import {
  Screen,
  Hero,
  Card,
  Muted,
  Body,
  Button,
  Badge,
  Chip,
  Row,
  Divider,
  StatTile,
} from '@/components/ui';
import { useStore, isActiveEmployee } from '@/lib/store';
import { useTheme } from '@/lib/theme';
import { computeDay, summarize, DayComputation, tripOf, tripCoversWholeDay, TRIP_SEGMENT_LABELS, TRIP_STATUS_LABELS } from '@/lib/attendance';
import { SEGMENT_LABELS, LEAVE_CATEGORY_ICONS, leaveCategoryLabel, leaveHoursText } from '@/lib/leave';
import { labelColor, leaveStyle } from '@/lib/palette';
import { dateKey, minutesToKor, minutesToHM, timeHMS } from '@/lib/time';
import { shortHash } from '@/lib/hash';
import { confirmationCovering, verifyConfirmation } from '@/lib/confirmation';
import { toCsv, exportCsv } from '@/lib/csv';
import { AttendanceRecord, GeoPoint, MealAllowance, Workplace } from '@/lib/types';
import { nearestWorkplace, PRECISE_MAX_ACCURACY_M } from '@/lib/geo';
import { AttendanceCalendar } from '@/components/AttendanceCalendar';
import { MealLine } from '@/components/MealLine';
import { AdminDayEditor } from '@/components/AdminDayEditor';
import { AdminPeriodEditor } from '@/components/AdminPeriodEditor';
import { computeAttendanceScore } from '@/lib/attendanceScore';
import { AttendanceScoreCard } from '@/components/AttendanceScoreCard';
import { ReportDecision } from '@/components/AdminReports';
import { useConfirm } from '@/components/ConfirmDialog';

// 승인 판단용 출근 위치 — 근무지까지 거리와 위치 오차(오차가 크면 정말 밖이었는지 알 수 없음)
function inLocationLine(p: GeoPoint, workplaces: Workplace[]): string {
  const n = nearestWorkplace(p, workplaces);
  const where = n.workplace ? ` · ${n.workplace.name}까지 ${Math.round(n.distance)}m` : '';
  const acc =
    p.accuracy != null
      ? ` · 오차 ±${Math.round(p.accuracy)}m${p.accuracy > PRECISE_MAX_ACCURACY_M ? ' (정확한 위치 아님)' : ''}`
      : '';
  return `출근 위치 ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}${where}${acc}`;
}

export default function Approvals() {
  const s = useStore();
  const t = useTheme();
  // 반려·불인정은 한 번 더 확인(실수로 누르는 것 방지)
  const [askConfirm, confirmDialog] = useConfirm();

  // 승인 대기 — 복귀 전(종료 미정) 외출은 아직 확정 전이라 목록에서 제외
  const pending = useMemo(
    () => s.leaves.filter((l) => l.status === 'REQUESTED' && !(l.segment === 'CUSTOM' && !l.endTime)),
    [s.leaves]
  );
  const pendingReports = useMemo(
    () => s.reports.filter((r) => r.status === 'REQUESTED').sort((a, b) => ((a.createdAt || '') < (b.createdAt || '') ? -1 : 1)),
    [s.reports]
  );
  const pendingRecs = useMemo(
    () => s.records.filter((r) => r.pending).sort((a, b) => (a.date < b.date ? 1 : -1)),
    [s.records]
  );
  // 출장 인정 대기 — 승인해야 출장 구간이 근로시간으로 인정된다.
  const pendingTrips = useMemo(
    () => s.records.filter((r) => tripOf(r)?.status === 'REQUESTED').sort((a, b) => (a.date < b.date ? 1 : -1)),
    [s.records]
  );
  const employees = useMemo(
    () => Object.entries(s.profilesById).map(([id, p]) => ({ id, ...p })).filter((e) => e.id !== s.user?.id && isActiveEmployee(e)),
    [s.profilesById, s.user]
  );

  // 직원 근태 조회
  const [viewId, setViewId] = useState<string | null>(null);
  const [monthOffset, setMonthOffset] = useState(0);
  const [dayView, setDayView] = useState<'calendar' | 'list'>('calendar');
  const [editDate, setEditDate] = useState<string | null>(null);
  const viewName = viewId ? s.profilesById[viewId]?.name || '' : '';

  const base = new Date();
  base.setMonth(base.getMonth() + monthOffset);
  const y = base.getFullYear();
  const m = base.getMonth();
  const monthLabel = `${y}년 ${m + 1}월`;
  const monthPrefix = `${y}-${String(m + 1).padStart(2, '0')}`;
  const policy = s.settings.workPolicy;

  const dayRows = useMemo(() => {
    if (!viewId) return [] as { date: string; rec?: AttendanceRecord; comp: DayComputation; meal?: MealAllowance; counted: boolean }[];
    const recs = s.records.filter((r) => r.userId === viewId && r.date.startsWith(monthPrefix));
    const lvs = s.leaves.filter((l) => l.userId === viewId && l.status === 'APPROVED' && l.date.startsWith(monthPrefix));
    const mls = s.meals.filter((m) => m.userId === viewId && m.date.startsWith(monthPrefix));
    // 근태(기록·휴가)가 있는 날 = 집계 대상. 식대만 있는 날도 목록에는 띄우되 집계에선 뺀다
    // — 안 그러면 식대 하나 때문에 그날이 소정근무일로 잡혀 월 집계가 틀어진다.
    const attendanceDates = new Set<string>();
    recs.forEach((r) => attendanceDates.add(r.date));
    lvs.forEach((l) => attendanceDates.add(l.date));
    const dates = new Set(attendanceDates);
    mls.forEach((m) => dates.add(m.date));
    return [...dates].sort().reverse().map((d) => {
      const rec = recs.find((r) => r.date === d);
      const leaves = lvs.filter((l) => l.date === d);
      return {
        date: d,
        rec,
        comp: computeDay(rec, leaves, policy, { dateStr: d, todayStr: dateKey() }),
        meal: mls.find((m) => m.date === d),
        counted: attendanceDates.has(d),
      };
    });
  }, [s.records, s.leaves, s.meals, viewId, monthPrefix, policy]);

  const summary = useMemo(() => {
    const counted = dayRows.filter((r) => r.counted);
    return summarize(counted.map((r) => r.comp), counted.map((r) => r.rec).filter(Boolean) as AttendanceRecord[]);
  }, [dayRows]);

  // 이 직원의 '이상징후 확인 완료' 날짜들 — 확인한 날은 경고 표시를 가라앉힌다(집계·점수는 그대로).
  const reviewedDates = useMemo(
    () => new Set(s.anomalyReviews.filter((r) => r.userId === viewId).map((r) => r.date)),
    [s.anomalyReviews, viewId]
  );
  function toggleReview(date: string, reviewed: boolean) {
    if (!viewId) return;
    if (reviewed) s.adminReviewAnomaly(viewId, date);
    else s.adminUnreviewAnomaly(viewId, date);
  }

  // 선택 직원 연간 근태 점수(올해)
  const curYear = parseInt(dateKey().slice(0, 4), 10);
  const yearScore = useMemo(
    () =>
      viewId
        ? computeAttendanceScore(viewId, curYear, s.records, s.leaves, policy, s.holidaySet, dateKey(), s.profilesById[viewId]?.hireDate, s.awayLogs, s.profilesById[viewId]?.resignDate)
        : null,
    [viewId, curYear, s.records, s.leaves, policy, s.holidaySet, s.profilesById, s.awayLogs]
  );

  function onExport() {
    const headers = ['날짜', '유형', '출장구간', '출장인정', '출장인정(분)', '계획출근', '출근', '퇴근', '실근로(분)', '인정근로(분)', '소정(분)', '연차(분)', '유급휴가(분)', '무급휴가(분)', '초과/부족(분)', '야근식대', '상태', '해시'];
    const rows = dayRows.map((r) => [
      r.date,
      r.comp.tripSegment ? '출장' : '근무',
      r.comp.tripSegment ? TRIP_SEGMENT_LABELS[r.comp.tripSegment] : '',
      r.comp.tripStatus ? TRIP_STATUS_LABELS[r.comp.tripStatus] : '',
      Math.round(r.comp.tripMinutes),
      r.rec?.plannedStart || '',
      r.rec?.checkIn ? timeHMS(Date.parse(r.rec.checkIn)) : '',
      r.rec?.checkOut ? timeHMS(Date.parse(r.rec.checkOut)) : '',
      Math.round(r.comp.workedMinutes),
      Math.round(r.comp.recognizedMinutes),
      Math.round(r.comp.requiredMinutes),
      Math.round(r.comp.annualMinutes),
      Math.round(r.comp.paidMinutes),
      Math.round(r.comp.unpaidMinutes),
      Math.round(r.comp.diffMinutes),
      r.meal ? '사용' : '',
      r.comp.labels.join(' '),
      shortHash(r.rec?.hash),
    ]);
    exportCsv(`worktime_${monthPrefix}_${viewName || ''}.csv`, toCsv(headers, rows));
  }

  return (
    <Screen>
      <Hero style={{ paddingVertical: 22 }}>
        <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <View style={{ gap: 3 }}>
            <Text style={{ color: t.onHeroDim, fontSize: 13, fontWeight: '600' }}>휴가 승인 · 근태 조회</Text>
            <Text style={{ color: '#fff', fontSize: 24, fontWeight: '800', letterSpacing: -0.5 }}>승인 대기 {pending.length}건</Text>
          </View>
          <Badge text="✅ 승인" color="#fff" soft="rgba(255,255,255,0.2)" />
        </Row>
      </Hero>

      {/* 📮 출퇴근 보고 — GPS·서버 오류 등으로 출퇴근이 안 찍혔다는 근로자 보고(팝업에서 [나중에] 한 것 포함) */}
      {pendingReports.length > 0 && (
        <>
          <Text style={{ fontWeight: '700', color: t.textDim }}>📮 출퇴근 보고 ({pendingReports.length})</Text>
          {pendingReports.map((r) => (
            <Card key={r.id} style={{ borderColor: t.warning, borderWidth: 1.5 }}>
              <ReportDecision r={r} />
            </Card>
          ))}
          <Divider />
        </>
      )}

      {/* 근무지 밖 출근 승인 대기 */}
      {pendingRecs.length > 0 && (
        <>
          <Text style={{ fontWeight: '700', color: t.textDim }}>근무지 밖 출근 승인 ({pendingRecs.length})</Text>
          {pendingRecs.map((r) => (
            <Card key={r.id} style={{ borderColor: t.warning, borderWidth: 1.5 }}>
              <Row style={{ justifyContent: 'space-between' }}>
                <Row style={{ gap: 6 }}>
                  <Body style={{ fontWeight: '700' }}>{s.profilesById[r.userId]?.name || r.userName} · {r.date}</Body>
                  <Badge text="근무지 밖" color={t.warning} />
                </Row>
                <Muted size={12}>{r.checkIn ? timeHMS(Date.parse(r.checkIn)) : '--:--'}{r.checkOut ? ` → ${timeHMS(Date.parse(r.checkOut))}` : ''}</Muted>
              </Row>
              <Muted size={11}>{r.inLocation ? inLocationLine(r.inLocation, s.settings.workplaces) : '출근 위치 없음'}</Muted>
              <Row>
                <Button label="출근 인정" variant="success" small style={{ flex: 1 }} onPress={() => s.adminApproveAttendance(r.id)} />
                <Button
                  label="반려(삭제)"
                  variant="danger"
                  small
                  style={{ flex: 1 }}
                  onPress={() =>
                    askConfirm({
                      title: '근무지 밖 출근 반려',
                      target: `${s.profilesById[r.userId]?.name || r.userName} · ${r.date} · 출근 ${r.checkIn ? timeHMS(Date.parse(r.checkIn)) : '--:--'}`,
                      message: '반려하면 이 날 출근 기록이 삭제됨. 삭제한 기록은 복구되지 않음(필요하면 [근태 수정]에서 새로 입력해야 함).',
                      confirmLabel: '반려(삭제)',
                      onConfirm: () => s.adminRejectAttendance(r.id),
                    })
                  }
                />
              </Row>
            </Card>
          ))}
          <Divider />
        </>
      )}

      {/* 출장 인정(승인) 대기 */}
      {pendingTrips.length > 0 && (
        <>
          <Text style={{ fontWeight: '700', color: t.textDim }}>✈️ 출장 인정 대기 ({pendingTrips.length})</Text>
          <Muted size={12}>
            출장은 이동·현장 사정으로 소정근로를 다 못 채울 수 있습니다. 인정하면 구간만큼(종일 {policy.dailyWorkMinutes / 60}시간 ·
            오전/오후 {policy.dailyWorkMinutes / 120}시간) 근로시간으로 인정되어 근로부족·조기퇴근으로 잡히지 않습니다.
          </Muted>
          {pendingTrips.map((r) => {
            const seg = r.tripSegment ?? 'FULL';
            const lockedWeek = !!confirmationCovering(s.confirmations, r.userId, r.date);
            const comp = computeDay(
              r,
              s.leaves.filter((l) => l.userId === r.userId && l.date === r.date && l.status === 'APPROVED'),
              policy,
              { dateStr: r.date, todayStr: dateKey() }
            );
            return (
              <Card key={r.id} style={{ borderColor: t.trip, borderWidth: 1.5 }}>
                <Row style={{ justifyContent: 'space-between' }}>
                  <Row style={{ gap: 6 }}>
                    <Body style={{ fontWeight: '700' }}>{s.profilesById[r.userId]?.name || r.userName} · {r.date}</Body>
                    <Badge text={`✈️ ${TRIP_SEGMENT_LABELS[seg]}`} color={t.trip} soft={t.tripSoft} />
                  </Row>
                  <Muted size={12}>
                    {r.checkIn ? timeHMS(Date.parse(r.checkIn)) : '--:--'}
                    {r.checkOut ? ` → ${timeHMS(Date.parse(r.checkOut))}` : ' → --:--'}
                  </Muted>
                </Row>
                <Muted size={12}>
                  실근로 {minutesToKor(comp.workedMinutes)} / 소정 {minutesToKor(comp.requiredMinutes)}
                  {comp.requiredMinutes - comp.workedMinutes > 0 ? ` · 부족 ${minutesToKor(comp.requiredMinutes - comp.workedMinutes)}` : ' · 부족 없음'}
                </Muted>
                {r.tripNote ? <Muted size={11}>사유 · {r.tripNote}</Muted> : null}
                {lockedWeek ? (
                  <Muted size={12} style={{ color: t.danger }}>
                    🔒 확인·서명으로 잠긴 주간이라 인정 처리를 할 수 없습니다. 직원이 [이력]에서 서명을 해제해야 합니다.
                  </Muted>
                ) : (
                  <Row>
                    <Button label="출장 인정" variant="success" small style={{ flex: 1 }} onPress={() => s.adminDecideTrip(r.id, true)} />
                    <Button
                      label="불인정"
                      variant="danger"
                      small
                      style={{ flex: 1 }}
                      onPress={() =>
                        askConfirm({
                          title: '출장 불인정',
                          target: `${s.profilesById[r.userId]?.name || r.userName} · ${r.date} · 출장(${TRIP_SEGMENT_LABELS[seg]})`,
                          message:
                            '불인정하면 출장 구간이 근로시간으로 인정되지 않음. 모자란 시간은 근로부족·조기퇴근으로 잡힘. 나중에 [근태 수정]에서 다시 바꿀 수 있음.',
                          confirmLabel: '불인정',
                          onConfirm: () => s.adminDecideTrip(r.id, false),
                        })
                      }
                    />
                  </Row>
                )}
              </Card>
            );
          })}
          <Divider />
        </>
      )}

      {/* 승인 대기 */}
      <Text style={{ fontWeight: '700', color: t.textDim }}>휴가 승인 대기 ({pending.length})</Text>
      {pending.length === 0 && <Card><Muted>대기 중인 신청이 없습니다</Muted></Card>}
      {pending.map((l) => (
        <Card key={l.id}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Row style={{ gap: 6 }}>
              <Body style={{ fontWeight: '700' }}>{l.userName} · {l.date}</Body>
              <Badge
                text={`${LEAVE_CATEGORY_ICONS[l.category ?? 'ANNUAL']} ${leaveCategoryLabel(l.category)}`}
                color={leaveStyle(t, l.category).color}
                soft={leaveStyle(t, l.category).soft}
              />
            </Row>
            <Badge text={leaveHoursText(l.hours)} color={leaveStyle(t, l.category).color} />
          </Row>
          <Muted size={12}>{SEGMENT_LABELS[l.segment]}{l.segment === 'CUSTOM' && l.startTime ? ` ${l.startTime}~${l.endTime || ''}` : ''}{l.reason ? ` · ${l.reason}` : ''}</Muted>
          {l.category === 'UNPAID' ? (
            <Muted size={11} style={{ color: t.leaveUnpaid }}>무급휴가 — 연차 잔여 차감 없음 / 이 시간만큼 급여 미지급. 급여 계산에 반영하세요.</Muted>
          ) : null}
          <Row>
            <Button label="승인" variant="success" small style={{ flex: 1 }} onPress={() => s.decideLeave(l.id, true)} />
            <Button
              label="반려"
              variant="danger"
              small
              style={{ flex: 1 }}
              onPress={() =>
                askConfirm({
                  title: '휴가 반려',
                  target: `${l.userName} · ${l.date} · ${leaveCategoryLabel(l.category)} ${leaveHoursText(l.hours)}`,
                  message: '반려하면 그날은 휴가 없이 근무일로 계산됨. 되돌리려면 휴가를 새로 신청·등록해야 함.',
                  confirmLabel: '반려',
                  onConfirm: () => s.decideLeave(l.id, false),
                })
              }
            />
          </Row>
        </Card>
      ))}

      <Divider />

      {/* 직원 근태 조회 */}
      <Card>
        <Row style={{ justifyContent: 'space-between' }}>
          <Text style={{ fontWeight: '700', color: t.text }}>직원 근태 조회</Text>
          {viewId && <Badge text={viewName} color={t.primary} />}
        </Row>
        <Row style={{ flexWrap: 'wrap' }}>
          {employees.length === 0 && <Muted size={12}>직원이 없습니다</Muted>}
          {employees.map((e) => (
            <Chip key={e.id} label={`${e.name}${e.empNo ? ` (${e.empNo})` : ''}`} active={viewId === e.id} onPress={() => { setViewId(e.id); setMonthOffset(0); }} small />
          ))}
        </Row>
        {viewId ? (
          <Button label={`👀 ${viewName}님 화면으로 보기 (저장 안 됨)`} variant="outline" small onPress={() => s.startPreview(viewId)} />
        ) : null}
      </Card>

      {viewId && (
        <>
          <Hero>
            <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <Pressable onPress={() => setMonthOffset((v) => v - 1)} hitSlop={12}>
                <Text style={{ color: '#fff', fontSize: 22, fontWeight: '700' }}>‹</Text>
              </Pressable>
              <View style={{ alignItems: 'center' }}>
                <Text style={{ color: t.onHeroDim, fontSize: 12, fontWeight: '600' }}>{viewName} · 월 근무 요약</Text>
                <Text style={{ color: '#fff', fontSize: 20, fontWeight: '800', letterSpacing: -0.3 }}>{monthLabel}</Text>
              </View>
              <Pressable onPress={() => monthOffset < 0 && setMonthOffset((v) => v + 1)} hitSlop={12}>
                <Text style={{ color: monthOffset >= 0 ? 'rgba(255,255,255,0.3)' : '#fff', fontSize: 22, fontWeight: '700' }}>›</Text>
              </Pressable>
            </Row>
            <Row style={{ gap: 8 }}>
              <StatTile onHero label="근무일" value={`${summary.days}일`} />
              <StatTile onHero label="정상근무" value={`${summary.normalDays}일`} />
              <StatTile
                onHero
                label="근로부족"
                value={summary.shortfallDays > 0 ? `${summary.shortfallDays}일` : '없음'}
                sub={summary.shortfallDays > 0 ? `-${minutesToKor(summary.shortfallMinutes)}` : '정상'}
              />
            </Row>
            <Row style={{ gap: 8 }}>
              <StatTile
                onHero
                label="연차"
                value={`${summary.annualMinutes / 60}h`}
                sub={
                  [summary.paidMinutes > 0 ? `유급 ${summary.paidMinutes / 60}h` : '', summary.unpaidMinutes > 0 ? `무급 ${summary.unpaidMinutes / 60}h` : '']
                    .filter(Boolean)
                    .join(' · ') || undefined
                }
              />
              <StatTile onHero label="지각" value={`${summary.lateCount}회`} />
              <StatTile onHero label="코어위반" value={`${summary.coreViolationCount}회`} />
            </Row>
            {summary.tripCount > 0 && (
              <Row style={{ gap: 8 }}>
                <StatTile
                  onHero
                  label="출장"
                  value={`${summary.tripCount}일`}
                  sub={`인정 ${summary.tripApprovedCount}일${summary.tripPendingCount > 0 ? ` · 대기 ${summary.tripPendingCount}일` : ''}`}
                />
                <StatTile onHero label="출장 인정근로" value={minutesToKor(summary.tripMinutes)} />
              </Row>
            )}
            <Pressable
              onPress={onExport}
              style={{ backgroundColor: 'rgba(255,255,255,0.16)', borderRadius: 12, paddingVertical: 11, alignItems: 'center' }}
            >
              <Text style={{ color: '#fff', fontWeight: '700', fontSize: 14 }}>⬇ CSV 내보내기</Text>
            </Pressable>
          </Hero>

          {yearScore && <AttendanceScoreCard name={viewName} score={yearScore} />}

          <AdminPeriodEditor key={viewId} userId={viewId} userName={viewName} />

          <Row style={{ justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
            <Text style={{ fontWeight: '700', color: t.text }}>일별 기록</Text>
            <Row style={{ gap: 6 }}>
              <Chip label="달력" active={dayView === 'calendar'} onPress={() => setDayView('calendar')} small />
              <Chip label="목록" active={dayView === 'list'} onPress={() => setDayView('list')} small />
            </Row>
          </Row>

          {dayView === 'calendar' ? (
            <AttendanceCalendar
              userId={viewId}
              records={s.records}
              leaves={s.leaves}
              policy={policy}
              holidays={s.holidays}
              meals={s.meals}
              onEditDay={setEditDate}
              reviewedDates={reviewedDates}
              onToggleReview={toggleReview}
            />
          ) : (
            <>
              {dayRows.length === 0 && <Card><Muted>이 달의 기록이 없습니다</Muted></Card>}
              {dayRows.map((r) => {
                const cf = confirmationCovering(s.confirmations, viewId, r.date);
                const tampered = !!cf && verifyConfirmation(cf, s.records, s.leaves) === 'tampered';
                return (
                  <DayCard
                    key={r.date}
                    date={r.date}
                    rec={r.rec}
                    comp={r.comp}
                    meal={r.meal}
                    locked={!!cf}
                    tampered={tampered}
                    reviewed={reviewedDates.has(r.date)}
                    onToggleReview={toggleReview}
                    onEdit={() => setEditDate(r.date)}
                  />
                );
              })}
            </>
          )}
        </>
      )}

      {editDate && viewId ? (
        <AdminDayEditor userId={viewId} userName={viewName} date={editDate} onClose={() => setEditDate(null)} />
      ) : null}
      {confirmDialog}
    </Screen>
  );
}

function DayCard({
  date,
  rec,
  comp,
  meal,
  locked,
  tampered,
  reviewed,
  onToggleReview,
  onEdit,
}: {
  date: string;
  rec?: AttendanceRecord;
  comp: DayComputation;
  meal?: MealAllowance;
  locked?: boolean;
  tampered?: boolean;
  reviewed?: boolean;
  onToggleReview?: (date: string, reviewed: boolean) => void;
  onEdit?: () => void;
}) {
  const t = useTheme();
  const wd = ['일', '월', '화', '수', '목', '금', '토'][new Date(date + 'T00:00:00Z').getUTCDay()];
  const hasAnomaly = comp.flags.late || comp.flags.coreViolation || comp.flags.insufficient || comp.flags.missingClockOut;
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between' }}>
        <Row style={{ gap: 6, alignItems: 'center' }}>
          <Body style={{ fontWeight: '700' }}>{date} ({wd})</Body>
          {tampered ? <Badge text="⚠ 서명 후 변경됨" color={t.danger} soft={t.dangerSoft} /> : locked ? <Badge text="🔒 확정" color={t.textDim} /> : null}
          {reviewed ? <Badge text="✔ 확인함" color={t.textFaint} /> : null}
        </Row>
        {comp.isFullLeave ? (
          <Badge
            text={`종일 ${leaveCategoryLabel(comp.leaveCategory ?? undefined)}`}
            color={leaveStyle(t, comp.leaveCategory).color}
            soft={leaveStyle(t, comp.leaveCategory).soft}
          />
        ) : (
          <Muted>{rec?.checkIn ? timeHMS(Date.parse(rec.checkIn)) : '--:--'} → {rec?.checkOut ? timeHMS(Date.parse(rec.checkOut)) : '--:--'}</Muted>
        )}
      </Row>
      {!comp.isFullLeave && (
        <Row style={{ gap: 8, flexWrap: 'wrap' }}>
          <KVInline k="실근로" v={minutesToKor(comp.workedMinutes)} />
          {comp.tripMinutes > 0 ? <KVInline k="출장인정" v={minutesToKor(comp.tripMinutes)} color={t.trip} /> : null}
          <KVInline k="소정" v={minutesToKor(comp.requiredMinutes)} />
          <KVInline k="차이" v={`${comp.diffMinutes >= 0 ? '+' : ''}${minutesToKor(comp.diffMinutes)}`} color={comp.diffMinutes >= 0 ? t.success : t.danger} />
          {comp.expectedOutMin ? <KVInline k="퇴근가능" v={tripCoversWholeDay(comp) ? "출장 인정" : minutesToHM(comp.expectedOutMin)} /> : null}
        </Row>
      )}
      {comp.labels.length > 0 && (
        <Row style={{ flexWrap: 'wrap' }}>
          {comp.labels.map((l) => (
            <Badge key={l} text={l} color={reviewed ? t.textFaint : labelColor(t, l)} />
          ))}
        </Row>
      )}
      {meal ? <MealLine meal={meal} comp={comp} /> : null}
      {rec?.hash ? <Muted size={11}>해시 {shortHash(rec.hash)}</Muted> : null}
      {onToggleReview && hasAnomaly ? (
        <Button
          label={reviewed ? '확인 해제' : '✔ 이상징후 확인'}
          variant={reviewed ? 'neutral' : 'outline'}
          small
          onPress={() => onToggleReview(date, !reviewed)}
        />
      ) : null}
      {onEdit ? <Button label={locked ? '🔒 열람' : '✏️ 근태 수정'} variant="outline" small onPress={onEdit} /> : null}
    </Card>
  );
}

function KVInline({ k, v, color }: { k: string; v: string; color?: string }) {
  const t = useTheme();
  return (
    <View style={{ backgroundColor: t.cardAlt, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4 }}>
      <Text style={{ fontSize: 11, color: t.textDim }}>{k}</Text>
      <Text style={{ fontSize: 13, fontWeight: '700', color: color || t.text }}>{v}</Text>
    </View>
  );
}
