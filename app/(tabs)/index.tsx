import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable } from 'react-native';
import { useRouter } from 'expo-router';
import {
  Screen,
  Hero,
  Card,
  Muted,
  Body,
  Button,
  Badge,
  Row,
  Divider,
  KV,
  StatTile,
  ProgressBar,
  ProgressRing,
  Switch,
  Chip,
  Field,
  useTheme,
} from '@/components/ui';
import { useStore } from '@/lib/store';
import { HelpManual } from '@/components/HelpManual';
import { SignReminderPopup } from '@/components/SignReminderPopup';
import { getPreciseFix, nearestWorkplace, PreciseFix } from '@/lib/geo';
import { computeDay, workEndMinutes, tripCoversWholeDay, TRIP_SEGMENT_LABELS, TRIP_STATUS_LABELS } from '@/lib/attendance';
import { LEAVE_CATEGORY_ICONS, leaveCategoryLabel, leaveHoursText } from '@/lib/leave';
import { labelColor, leaveStyle } from '@/lib/palette';
import { ceilToStep, dateKey, minutesOfDay, minutesToHM, minutesToKor, timeHM, hmToMinutes } from '@/lib/time';
import { GeoPoint, TripSegment, Workplace } from '@/lib/types';
import { MEAL_DAILY_LIMIT, CONSENT_TEXT } from '@/lib/config';

function useNow(intervalMs = 15000) {
  const [now, setNow] = useState(() => new Date().getTime());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date().getTime()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

const WD = ['일', '월', '화', '수', '목', '금', '토'];

// 위치 오차 표시 — ", 오차 ±12m"
function accLabel(p?: GeoPoint): string {
  return p?.accuracy != null ? `, 오차 ±${Math.round(p.accuracy)}m` : '';
}

// 반경 판정에 쓸 수 없는 위치일 때 안내. 정확한 위치면 null.
function fixProblem(fix: PreciseFix): string | null {
  if (fix.ok) return null;
  if (fix.reason === 'denied') return '위치 권한이 꺼져 있습니다. 위치 권한을 허용하거나 출장 모드를 사용하세요.';
  if (fix.reason === 'approximate')
    return `정확한 위치가 아닙니다${fix.point?.accuracy != null ? ` (오차 ±${Math.round(fix.point.accuracy)}m)` : ''}. 휴대폰 설정에서 이 앱(또는 브라우저)의 '정확한 위치'를 켜고 다시 시도하세요. 이미 켜져 있다면 창가 등 신호가 잘 잡히는 곳에서 다시 시도하세요.`;
  return '위치를 가져오지 못했습니다. 위치 서비스를 켜거나 출장 모드를 사용하세요.';
}

export default function Today() {
  const s = useStore();
  const t = useTheme();
  const router = useRouter();
  const now = useNow();
  const policy = s.settings.workPolicy;

  const [busy, setBusy] = useState(false);
  const [trip, setTrip] = useState(false);
  const [tripSeg, setTripSeg] = useState<TripSegment>('FULL'); // 출장 구간: 종일 / 오전만 / 오후만
  const [geoMsg, setGeoMsg] = useState('');
  const [confirmOutOfRange, setConfirmOutOfRange] = useState(false);
  const [checkoutNotice, setCheckoutNotice] = useState(false); // 출근 직후 "퇴근 체크 잊지 마세요" 안내
  const [showHelp, setShowHelp] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [consentMsg, setConsentMsg] = useState('');

  const consented = s.consents.some((c) => c.userId === s.user?.id);

  async function agreeConsent() {
    setConsentMsg('');
    setConsentBusy(true);
    const r = await s.recordConsent();
    setConsentBusy(false);
    if (!r.ok) setConsentMsg(r.error || '동의 기록에 실패했습니다.');
  }

  const today = dateKey(now);
  const rec = s.records.find((r) => r.userId === s.user?.id && r.date === today);
  const todayMeal = s.meals.find((m) => m.userId === s.user?.id && m.date === today);
  const todaysLeaves = s.leaves.filter(
    (l) => l.userId === s.user?.id && l.date === today && (l.status === 'APPROVED' || l.status === 'REQUESTED')
  );
  const comp = useMemo(
    () => computeDay(rec, todaysLeaves.filter((l) => l.status === 'APPROVED'), policy, { nowMin: minutesOfDay(now), dateStr: today, todayStr: today }),
    [rec, todaysLeaves, policy, now, today]
  );
  // 오늘의 휴가 카드 표시용 — 대기중(미승인) 휴가도 종류·시간을 제대로 보여준다(comp는 승인분만 반영).
  const todayLeaveCategory = comp.leaveCategory ?? todaysLeaves[0]?.category ?? 'ANNUAL';
  const todayApprovedLeaveHours = todaysLeaves.filter((l) => l.status === 'APPROVED').reduce((a, l) => a + l.hours, 0);

  const previewStartMin = ceilToStep(minutesOfDay(now), policy.clockInStepMinutes || 30);
  const previewOutMin = workEndMinutes(previewStartMin, comp.requiredMinutes, policy);
  const state: 'before' | 'working' | 'done' = !rec?.checkIn ? 'before' : !rec?.checkOut ? 'working' : 'done';
  const workedNow = comp.workedMinutes;

  // 외출(중간 연차)
  const todayOutings = todaysLeaves.filter((l) => l.segment === 'CUSTOM');
  const openOuting = todayOutings.find((l) => !l.endTime && l.status === 'REQUESTED');

  // 경고 배너: ① 서버 미저장 기록 ② 퇴근 체크 리마인더(근무 중 + 예상 퇴근 지남)
  const unsyncedMine = s.unsynced.some((r) => r.userId === s.user?.id);
  const shouldRemindCheckout = state === 'working' && comp.expectedOutMin > 0 && minutesOfDay(now) >= comp.expectedOutMin;

  // ③ 지난날 퇴근 누락(출근했는데 퇴근 안 누른 지난 날). 최근 14일만 확인.
  const missedCheckouts = useMemo(() => {
    const from = dateKey(now - 14 * 86400000);
    return s.records
      .filter((r) => r.userId === s.user?.id && r.date < today && r.date >= from && r.checkIn && !r.checkOut)
      .map((r) => r.date)
      .sort()
      .reverse();
  }, [s.records, s.user?.id, today, now]);
  // 남은 시간·진행률은 '퇴근 가능 시각'까지(적용 출근 기준, 승인 출장 인정분 반영).
  // 화면의 실근로(workedNow)는 실제 출근시각부터 세므로 일찍 온 만큼 더 크게 보인다.
  const remaining = comp.untilLeaveMinutes;
  const progress = comp.requiredMinutes > 0 ? (comp.requiredMinutes - remaining) / comp.requiredMinutes : 0;

  // 직전 측정 결과 — [승인요청 출근]·[출장으로 기록]을 누를 때 몇 초씩 다시 기다리지 않게 1분간 재사용
  const lastFix = useRef<{ at: number; fix: PreciseFix } | null>(null);
  async function measure(reuse: boolean): Promise<PreciseFix> {
    const prev = lastFix.current;
    if (reuse && prev && new Date().getTime() - prev.at < 60000) return prev.fix;
    setGeoMsg('정확한 위치 확인 중... (몇 초 걸릴 수 있어요)');
    const fix = await getPreciseFix();
    lastFix.current = { at: new Date().getTime(), fix };
    return fix;
  }

  async function doCheckIn(kind: 'WORK' | 'TRIP', override = false) {
    if (busy) return;
    setBusy(true);
    const fix = await measure(override);
    const point = fix.point;
    const n = point ? nearestWorkplace(point, s.settings.workplaces) : null;
    const workplace: Workplace | null = n?.workplace ?? null;
    const dist = n?.distance ?? Infinity;
    const within = fix.ok && !!n?.within; // 정확한 위치일 때만 반경 내로 인정
    if (kind === 'WORK' && !within && !override) {
      setGeoMsg(
        fixProblem(fix) ??
          `근무지 반경 밖입니다 (${workplace?.name ?? '가장 가까운 근무지'}까지 ${Math.round(dist)}m${accLabel(point)}). 출장이 아니라면 위치를 확인하세요.`
      );
      setConfirmOutOfRange(true);
      setBusy(false);
      return;
    }
    // 근무지 밖 일반 출근(출장 아님)은 관리자 승인 대기로 기록
    const pendingApproval = kind === 'WORK' && !within;
    const ok = await s.checkIn({
      type: kind,
      tripSegment: kind === 'TRIP' ? tripSeg : undefined,
      point: point ?? undefined,
      workplace,
      within,
      pending: pendingApproval,
    });
    setGeoMsg(
      !ok
        ? '⚠️ 서버 저장 실패 — 인터넷 연결을 확인해 주세요. 기록은 임시 저장했고, 연결되면 자동으로 전송합니다.'
        : pendingApproval
        ? fix.ok
          ? `기록됨 — 근무지 반경 밖이라 관리자 승인 후 출근 처리됩니다. (${Math.round(dist)}m)`
          : '기록됨 — 정확한 위치를 확인하지 못해 관리자 승인 후 출근 처리됩니다.'
        : kind === 'TRIP'
        ? `✈️ 출장(${TRIP_SEGMENT_LABELS[tripSeg]}) 기록됨 — 관리자 승인 후 그 구간이 근로시간으로 인정됩니다.`
        : point
        ? within
          ? `✓ ${workplace?.name} 반경 내 확인 (${Math.round(dist)}m${accLabel(point)})`
          : `기록됨 (반경 밖 ${Math.round(dist)}m)`
        : '기록됨 (위치 없음)'
    );
    // 출근 직후 퇴근 체크를 각인시키는 리마인드(알림 대신 화면 안내). 저장 성공 시에만.
    if (ok) setCheckoutNotice(true);
    setConfirmOutOfRange(false);
    setBusy(false);
  }

  async function doCheckOut() {
    if (busy) return;
    setBusy(true);
    const fix = await measure(false);
    const point = fix.point;
    const n = point ? nearestWorkplace(point, s.settings.workplaces) : null;
    const dist = n?.distance ?? Infinity;
    const within = fix.ok && !!n?.within;
    const ok = await s.checkOut({ point, within });
    setGeoMsg(
      !ok
        ? '⚠️ 서버 저장 실패 — 인터넷 연결을 확인해 주세요. 퇴근 기록은 임시 저장했고, 연결되면 자동으로 전송합니다.'
        : !point
        ? '퇴근 기록됨 (위치 없음)'
        : fix.ok
        ? `퇴근 기록됨 (${Math.round(dist)}m${accLabel(point)})`
        : `퇴근 기록됨 — 정확한 위치가 아니라 근무지 확인은 안 됐습니다 (${Math.round(dist)}m${accLabel(point)}).`
    );
    setBusy(false);
  }

  // 최초 출퇴근 전 위치정보 수집·이용 동의 필수
  if (s.user && !consented) {
    return (
      <Screen>
        <Hero style={{ paddingVertical: 22 }}>
          <Text style={{ color: t.onHeroDim, fontSize: 13, fontWeight: '600' }}>위치정보 수집·이용 동의</Text>
          <Text style={{ color: '#fff', fontSize: 22, fontWeight: '800', letterSpacing: -0.4 }}>{s.user?.name}님, 시작 전 확인해주세요</Text>
        </Hero>
        <Card>
          <Text style={{ fontWeight: '700', color: t.text }}>동의서</Text>
          <Body style={{ lineHeight: 22 }}>{CONSENT_TEXT}</Body>
          <Muted size={12}>동의하지 않으면 출퇴근 기록을 사용할 수 없습니다. 동의 시각·IP·기기 정보가 회사(관리자)에게 기록·전송됩니다.</Muted>
          {consentMsg ? <Muted size={13} style={{ color: t.danger }}>{consentMsg}</Muted> : null}
          <Button label="위 내용에 동의합니다" variant="primary" loading={consentBusy} onPress={agreeConsent} />
        </Card>
      </Screen>
    );
  }

  return (
    <Screen>
      {/* 히어로 */}
      <Hero>
        <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <View style={{ gap: 2 }}>
            <Text style={{ color: t.onHeroDim, fontSize: 13, fontWeight: '600' }}>{today} · {WD[new Date(now).getDay()]}요일</Text>
            <Text style={{ color: '#fff', fontSize: 22, fontWeight: '800', letterSpacing: -0.4 }}>{s.user?.name}님</Text>
          </View>
          <Row style={{ gap: 8, alignItems: 'center' }}>
            <Pressable
              onPress={() => setShowHelp(true)}
              style={{ backgroundColor: 'rgba(255,255,255,0.18)', borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6 }}
            >
              <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>📋 근태 안내</Text>
            </Pressable>
            <Badge
              text={state === 'working' ? '근무 중' : state === 'done' ? '근무 완료' : comp.isFullLeave ? '연차' : '출근 전'}
              color="#fff"
              soft="rgba(255,255,255,0.2)"
            />
          </Row>
        </Row>

        {state === 'working' ? (
          <View style={{ alignItems: 'center', paddingVertical: 6 }}>
            <ProgressRing
              size={168}
              stroke={14}
              progress={progress}
              color="#fff"
              center={
                <View style={{ alignItems: 'center' }}>
                  <Text style={{ color: t.onHeroDim, fontSize: 12, fontWeight: '600' }}>실근로</Text>
                  <Text style={{ color: '#fff', fontSize: 30, fontWeight: '800', letterSpacing: -1 }}>{minutesToKor(workedNow)}</Text>
                  <Text style={{ color: t.onHeroDim, fontSize: 12 }}>퇴근가능 {minutesToHM(comp.expectedOutMin)}</Text>
                </View>
              }
            />
          </View>
        ) : (
          <Text style={{ color: '#fff', fontSize: 52, fontWeight: '800', letterSpacing: -2, textAlign: 'center', paddingVertical: 8 }}>
            {timeHM(now)}
          </Text>
        )}

        <Row style={{ gap: 10 }}>
          <Text style={{ color: t.onHeroDim, fontSize: 12.5, flex: 1 }}>
            코어타임 {policy.coreStart}–{policy.coreEnd} · 휴게 {policy.breakStart}–{policy.breakEnd} · 소정 {policy.dailyWorkMinutes / 60}시간
          </Text>
        </Row>
      </Hero>

      {/* 승인 대기(근무지 밖 출근) */}
      {rec?.pending && (
        <Card style={{ borderColor: t.warning, borderWidth: 1.5 }}>
          <Row style={{ gap: 8, alignItems: 'center' }}>
            <Badge text="승인 대기" color={t.warning} />
            <Body style={{ fontWeight: '700' }}>근무지 밖 출근</Body>
          </Row>
          <Muted size={12}>관리자가 확인·승인해야 출근으로 최종 처리됩니다.</Muted>
        </Card>
      )}

      {/* ✈️ 오늘 출장 — 구간 + 관리자 인정(승인) 상태 */}
      {comp.tripSegment && (
        <Card style={{ borderColor: comp.tripStatus === 'APPROVED' ? t.trip : t.warning, borderWidth: 1.5 }}>
          <Row style={{ gap: 8, alignItems: 'center' }}>
            <Badge text={`✈️ 출장 ${TRIP_SEGMENT_LABELS[comp.tripSegment]}`} color={t.trip} soft={t.tripSoft} />
            <Badge
              text={TRIP_STATUS_LABELS[comp.tripStatus ?? 'REQUESTED']}
              color={comp.tripStatus === 'APPROVED' ? t.success : comp.tripStatus === 'REJECTED' ? t.danger : t.warning}
            />
          </Row>
          <Muted size={12}>
            {comp.tripStatus === 'APPROVED'
              ? `관리자가 인정한 출장입니다. 부족한 근로시간을 최대 ${minutesToKor(comp.tripCoverMinutes)}까지 인정합니다${comp.tripMinutes > 0 ? ` (현재 ${minutesToKor(comp.tripMinutes)} 인정)` : ''}.`
              : comp.tripStatus === 'REJECTED'
              ? '관리자가 출장 인정을 하지 않았습니다. 실제 출퇴근 기록만 근로시간으로 계산됩니다.'
              : '관리자 승인을 기다리는 중입니다. 승인되면 출장 구간만큼 근로시간으로 인정됩니다.'}
          </Muted>
        </Card>
      )}

      {/* ⚠️ 서버 미저장 경고 — 저장 실패로 재전송 대기 중 */}
      {unsyncedMine && (
        <Card style={{ borderColor: t.danger, borderWidth: 1.5 }}>
          <Row style={{ gap: 8, alignItems: 'center' }}>
            <Badge text="미저장" color={t.danger} />
            <Body style={{ fontWeight: '700' }}>서버에 저장되지 않은 기록이 있어요</Body>
          </Row>
          <Muted size={12}>인터넷 연결이 불안정해 출퇴근 기록이 서버로 전송되지 않았습니다. 연결되면 자동으로 다시 보냅니다. 계속 이 표시가 남아 있으면 연결을 확인해 주세요.</Muted>
          <Button label="지금 다시 전송" variant="outline" small icon="🔄" onPress={() => s.resyncRecords()} />
        </Card>
      )}

      {/* 🔔 출근 직후 리마인드 — 퇴근 가능 시각 각인 + 퇴근 체크 당부 */}
      {checkoutNotice && state === 'working' && (
        <Card style={{ borderColor: t.primary, borderWidth: 1.5 }}>
          <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <Row style={{ gap: 8, alignItems: 'center' }}>
              <Text style={{ fontSize: 16 }}>🔔</Text>
              <Body style={{ fontWeight: '700' }}>퇴근할 때 [퇴근하기] 버튼 꼭 눌러주세요</Body>
            </Row>
            <Pressable onPress={() => setCheckoutNotice(false)} hitSlop={10}>
              <Text style={{ color: t.textDim, fontSize: 18 }}>✕</Text>
            </Pressable>
          </Row>
          <Muted size={12}>누르지 않으면 '퇴근 미기록'으로 남아 근로시간이 인정되지 않습니다.</Muted>
        </Card>
      )}

      {/* 🔔 퇴근 체크 리마인더 — 근무 중 + 예상 퇴근 시각 지남 */}
      {shouldRemindCheckout && (
        <Card style={{ borderColor: t.warning, borderWidth: 1.5 }}>
          <Row style={{ gap: 8, alignItems: 'center' }}>
            <Text style={{ fontSize: 16 }}>🔔</Text>
            <Body style={{ fontWeight: '700' }}>퇴근 체크 잊지 마세요</Body>
          </Row>
          <Muted size={12}>퇴근할 때 아래 [퇴근하기] 버튼 꼭 눌러주세요. 누르지 않으면 '퇴근 미기록'으로 남습니다.</Muted>
        </Card>
      )}

      {/* ⚠️ 지난날 퇴근 누락 — 출근 화면에서 상기 */}
      {missedCheckouts.length > 0 && (
        <Card style={{ borderColor: t.danger, borderWidth: 1.5 }}>
          <Row style={{ gap: 8, alignItems: 'center' }}>
            <Badge text="퇴근 미기록" color={t.danger} />
            <Body style={{ fontWeight: '700' }}>퇴근을 누르지 않은 날이 있습니다</Body>
          </Row>
          <Muted size={12}>
            {missedCheckouts.slice(0, 5).join(', ')}
            {missedCheckouts.length > 5 ? ` 외 ${missedCheckouts.length - 5}일` : ''} — 출근 기록만 있고 퇴근이 없습니다.
            해당 날짜의 근로시간이 인정되지 않으니 관리자에게 알려 정정해 주세요. 퇴근할 때 [퇴근하기] 버튼 꼭 눌러주세요.
          </Muted>
        </Card>
      )}

      {/* 오늘의 휴가 표시 (연차 / 유급휴가 / 무급휴가) */}
      {todaysLeaves.length > 0 && (
        <Card>
          <Row style={{ justifyContent: 'space-between' }}>
            <Text style={{ fontWeight: '700', color: t.text }}>
              오늘의 휴가 {LEAVE_CATEGORY_ICONS[todayLeaveCategory]}
            </Text>
            <Badge
              text={comp.isFullLeave ? '종일' : todayApprovedLeaveHours > 0 ? `${todayApprovedLeaveHours}시간` : '승인 대기'}
              color={leaveStyle(t, todayLeaveCategory).color}
              soft={leaveStyle(t, todayLeaveCategory).soft}
            />
          </Row>
          {todaysLeaves.map((l) => (
            <KV
              key={l.id}
              k={`${leaveCategoryLabel(l.category)} · ${leaveHoursText(l.hours, '시간')} · ${l.segment === 'FULL' ? '종일' : l.segment === 'AM' ? '오전' : l.segment === 'PM' ? '오후' : '지정'}`}
              v={l.status === 'APPROVED' ? '승인' : '대기'}
              vColor={l.status === 'APPROVED' ? t.success : t.warning}
            />
          ))}
        </Card>
      )}

      {/* 상태 상세 */}
      {state === 'before' && !comp.isFullLeave && (
        <Card>
          <Text style={{ fontWeight: '700', color: t.text }}>지금 출근하면</Text>
          <Row style={{ gap: 10 }}>
            <StatTile label="적용 출근" value={minutesToHM(previewStartMin)} color={t.primary} />
            <StatTile label="퇴근 가능" value={minutesToHM(previewOutMin)} color={t.success} />
            <StatTile label="소정근로" value={minutesToKor(comp.requiredMinutes)} />
          </Row>
          <Muted size={12}>
            출근 시각은 {policy.clockInStepMinutes}분 단위로 자동 적용되어 퇴근 가능 시각을 정합니다 (예: 8:20 → 8:30).
            실근로 시간과 근태 점수는 30분 단위가 아니라 실제 출근시각부터 분 단위로 계산됩니다.
          </Muted>
          <Muted size={12} style={{ color: t.primary }}>🔔 퇴근할 때 [퇴근하기] 버튼 꼭 눌러주세요.</Muted>
          {previewStartMin > hmToMinutes(policy.latestClockIn) + 0.01 && (
            <Muted size={12} style={{ color: t.danger }}>⚠️ 코어타임 시작({policy.latestClockIn}) 이후 출근은 지각으로 기록됩니다.</Muted>
          )}
        </Card>
      )}

      {state === 'before' && comp.isFullLeave && (
        <Card><Body>오늘은 종일 연차입니다. 출근 기록이 필요하지 않습니다. 🌴</Body></Card>
      )}

      {state === 'working' && (
        <Card>
          <Row style={{ gap: 10 }}>
            <StatTile label="출근" value={rec?.checkIn ? timeHM(Date.parse(rec.checkIn)) : '-'} sub={`적용 ${minutesToHM(comp.effectiveStartMin)}`} />
            <StatTile
              label="퇴근 가능"
              value={tripCoversWholeDay(comp) ? '출장 인정' : minutesToHM(comp.expectedOutMin)}
              color={t.success}
              sub={remaining > 0 ? `${minutesToKor(remaining)} 남음` : '충족 ✓'}
            />
            <StatTile
              label="위치"
              value={comp.tripSegment ? `출장 ${TRIP_SEGMENT_LABELS[comp.tripSegment]}` : rec?.inVerified ? '확인' : '미확인'}
              color={comp.tripSegment ? t.trip : rec?.inVerified ? t.success : t.warning}
              sub={comp.tripSegment ? TRIP_STATUS_LABELS[comp.tripStatus ?? 'REQUESTED'] : undefined}
            />
          </Row>
          <ProgressBar value={comp.recognizedMinutes} max={comp.requiredMinutes} color={remaining > 0 ? undefined : [t.success, t.success]} />
          <Muted size={12}>
            소정근로 {minutesToKor(comp.requiredMinutes)} · 휴게 {policy.breakStart}–{policy.breakEnd}는 근로시간에서 제외
            {comp.tripMinutes > 0 ? ` · 출장 인정 ${minutesToKor(comp.tripMinutes)} 포함` : ''}
            {remaining <= 0 ? ' · 지금 퇴근 가능 ✓' : ''}
          </Muted>
          <Muted size={12}>
            ⏱️ 실근로 {minutesToKor(comp.workedMinutes)} — 실제 출근({rec?.checkIn ? timeHM(Date.parse(rec.checkIn)) : '-'})부터 분 단위로 계산되어
            근태 점수에 그대로 반영됩니다. 퇴근 가능 시각은 적용 출근({minutesToHM(comp.effectiveStartMin)}) 기준입니다.
          </Muted>
          {minutesOfDay(now) >= hmToMinutes(policy.breakStart) && minutesOfDay(now) < hmToMinutes(policy.breakEnd) && (
            <Muted size={12}>🍽️ 현재 휴게시간입니다.</Muted>
          )}

          {/* 외출(중간 연차) — 근무 중에만 */}
          <Divider />
          {openOuting ? (
            <>
              <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <Body style={{ fontWeight: '700', color: t.leaveAnnual }}>🚶 외출 중 · {openOuting.startTime}부터</Body>
                <Badge text="복귀 전" color={t.leaveAnnual} />
              </Row>
              <Row>
                <View style={{ flex: 1 }}>
                  <Button label="복귀" variant="success" small icon="↩️" onPress={() => s.endOuting()} />
                </View>
                <Button label="외출 취소" variant="neutral" small onPress={() => s.cancelOuting()} />
              </Row>
            </>
          ) : (
            <>
              <Button label="외출 (중간 연차)" variant="outline" small icon="🚶" onPress={() => s.startOuting()} />
              <Muted size={11}>외출 시 눌러 기록하고 복귀 시 다시 눌러 종료합니다. 외출 시간은 2시간 단위로 올림하여 연차 차감(관리자 승인 후 반영).</Muted>
            </>
          )}
          {todayOutings.filter((l) => l.endTime).length > 0 && (
            <View style={{ gap: 3 }}>
              {todayOutings
                .filter((l) => l.endTime)
                .map((l) => (
                  <Muted key={l.id} size={11}>
                    · 외출 {l.startTime}~{l.endTime} · {leaveHoursText(l.hours)} {l.status === 'APPROVED' ? '(승인)' : l.status === 'REJECTED' ? '(반려)' : '(승인대기)'}
                  </Muted>
                ))}
            </View>
          )}
        </Card>
      )}

      {state === 'done' && (
        <Card>
          <Text style={{ fontWeight: '700', color: t.text }}>오늘 근무 완료 🎉</Text>
          <Row style={{ gap: 10 }}>
            <StatTile label="출근" value={rec?.checkIn ? timeHM(Date.parse(rec.checkIn)) : '-'} sub={`적용 ${minutesToHM(comp.effectiveStartMin)}`} />
            <StatTile label="퇴근" value={rec?.checkOut ? timeHM(Date.parse(rec.checkOut)) : '-'} />
            <StatTile
              label={comp.tripMinutes > 0 ? '인정근로' : '실근로'}
              value={minutesToKor(comp.recognizedMinutes)}
              color={comp.diffMinutes >= 0 ? t.success : t.danger}
              sub={`${comp.diffMinutes >= 0 ? '초과 +' : '부족 '}${minutesToKor(comp.diffMinutes)}`}
            />
          </Row>
          {comp.tripMinutes > 0 && (
            <Muted size={12} style={{ color: t.trip }}>
              ✈️ 실근로 {minutesToKor(comp.workedMinutes)} + 출장 인정 {minutesToKor(comp.tripMinutes)}
            </Muted>
          )}
          {comp.labels.length > 0 && (
            <Row style={{ flexWrap: 'wrap' }}>
              {comp.labels.map((l) => (
                <Badge key={l} text={l} color={labelColor(t, l)} />
              ))}
            </Row>
          )}
        </Card>
      )}

      {/* 위치 메시지 */}
      {geoMsg ? (
        <Card style={{ borderColor: confirmOutOfRange ? t.warning : geoMsg.startsWith('⚠️') ? t.danger : t.border }}>
          <Muted size={13}>{geoMsg}</Muted>
          {confirmOutOfRange && (
            <Row>
              <Button label="승인요청 출근" variant="warning" small onPress={() => doCheckIn('WORK', true)} style={{ flex: 1 }} />
              <Button
                label={`출장(${TRIP_SEGMENT_LABELS[tripSeg]})으로 기록`}
                variant="trip"
                small
                onPress={() => doCheckIn('TRIP', true)}
                style={{ flex: 1 }}
              />
            </Row>
          )}
          {confirmOutOfRange && (
            <Muted size={11}>출장 구간(종일·오전·오후)은 아래 [출장 모드]에서 바꿀 수 있습니다.</Muted>
          )}
        </Card>
      ) : null}

      {/* 저녁식대 (야근) — 먹었는지 토글 */}
      {state !== 'before' && !comp.isFullLeave && (
        <Card>
          <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontWeight: '700', color: t.text }}>저녁식대 <Text style={{ color: t.textFaint, fontWeight: '400', fontSize: 13 }}>(야근)</Text></Text>
              <Muted size={12}>야근하며 저녁을 드셨으면 체크해주세요.</Muted>
            </View>
            <Row style={{ gap: 8, alignItems: 'center' }}>
              <Text style={{ fontSize: 13, fontWeight: '700', color: todayMeal ? t.success : t.textFaint }}>{todayMeal ? '먹음' : '안 먹음'}</Text>
              <Switch
                value={!!todayMeal}
                color={t.success}
                onValueChange={(v) => {
                  if (v) s.setMeal(today, MEAL_DAILY_LIMIT);
                  else if (todayMeal) s.removeMeal(todayMeal.id);
                }}
              />
            </Row>
          </Row>
        </Card>
      )}

      {/* 액션 */}
      {state === 'before' && !comp.isFullLeave && (
        <>
          <Button
            label={trip ? `출장 출근 (${TRIP_SEGMENT_LABELS[tripSeg]})` : '출근하기'}
            icon={trip ? '✈️' : '🟢'}
            variant={trip ? 'trip' : 'success'}
            loading={busy}
            onPress={() => doCheckIn(trip ? 'TRIP' : 'WORK')}
          />
          <Card>
            <Row style={{ justifyContent: 'space-between' }}>
              <View style={{ flex: 1 }}>
                <Body style={{ fontWeight: '600' }}>출장 모드</Body>
                <Muted size={12}>근무지 반경 검증을 생략합니다</Muted>
              </View>
              <Switch value={trip} onValueChange={setTrip} color={t.trip} />
            </Row>
            {trip && (
              <>
                <Divider />
                <Muted size={12}>출장 구간을 선택하세요. 오전·오후만 출장이면 나머지 반나절은 평소처럼 근무합니다.</Muted>
                <Row style={{ flexWrap: 'wrap' }}>
                  {(['FULL', 'AM', 'PM'] as TripSegment[]).map((seg) => (
                    <Chip
                      key={seg}
                      label={`${TRIP_SEGMENT_LABELS[seg]}${seg === 'FULL' ? '' : ` ${policy.dailyWorkMinutes / 120}h`}`}
                      active={tripSeg === seg}
                      color={t.trip}
                      onPress={() => setTripSeg(seg)}
                      small
                    />
                  ))}
                </Row>
                <Muted size={11} style={{ color: t.trip }}>
                  ✈️ 출장은 이동·현장 사정으로 소정근로를 다 못 채울 수 있습니다. 관리자가 승인하면 그 구간
                  ({tripSeg === 'FULL' ? `${policy.dailyWorkMinutes / 60}시간` : `${policy.dailyWorkMinutes / 120}시간`})만큼
                  근로시간으로 인정되어 근로부족·조기퇴근으로 잡히지 않습니다. 승인 전에는 실제 기록만 반영됩니다.
                </Muted>
              </>
            )}
          </Card>
        </>
      )}

      {state === 'working' && <Button label="퇴근하기" icon="🔴" variant="danger" loading={busy} onPress={doCheckOut} />}

      {state === 'done' && <Button label="이력 보기" variant="outline" onPress={() => router.push('/(tabs)/history')} />}
      <Divider />

      {showHelp && <HelpManual onClose={() => setShowHelp(false)} />}
      {/* 주 1회(월요일부터) 지난 출근부 서명 리마인드 — 안내 모달과 겹치지 않게 자체 판단 */}
      {!showHelp && <SignReminderPopup />}
    </Screen>
  );
}
