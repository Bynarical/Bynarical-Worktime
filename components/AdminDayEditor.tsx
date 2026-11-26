import React, { useState } from 'react';
import { Modal, View, Text, ScrollView, Pressable } from 'react-native';
import { Card, Button, Field, Chip, Row, Badge, Divider, Muted, Body } from './ui';
import { useStore } from '@/lib/store';
import { useTheme } from '@/lib/theme';
import { confirmationCovering } from '@/lib/confirmation';
import { computeDay, TRIP_SEGMENT_LABELS, TRIP_STATUS_LABELS } from '@/lib/attendance';
import { dateKey, timeHMS, hmToMinutes, minutesToHM, ceilToStep } from '@/lib/time';
import { LEAVE_CATEGORY_ICONS, LEAVE_CATEGORY_NOTES, leaveCategoryLabel, leaveHoursText } from '@/lib/leave';
import { leaveStyle } from '@/lib/palette';
import { AttendanceType, LeaveCategory, LeaveSegment, TripSegment, TripStatus } from '@/lib/types';

// 'HH:MM' 또는 'HH:MM:SS' → 자정 기준 분(초는 소수). 형식 오류면 null.
// 출퇴근 시각은 초까지 다룬다 — 30분 단위 적용이 00초/01초로 갈리기 때문(09:00:00 → 09:00, 09:00:01 → 09:30).
function parseHMS(v: string): number | null {
  const m = v.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const hh = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  const ss = m[3] ? parseInt(m[3], 10) : 0;
  if (hh > 23 || mm > 59 || ss > 59) return null;
  return hh * 60 + mm + ss / 60;
}

// 'HH:MM[:SS]' → 해당 날짜(KST)의 ISO 문자열. 빈값=null(지움), 형식오류=undefined.
function hmToIso(date: string, hm: string): string | null | undefined {
  if (!hm.trim()) return null;
  const min = parseHMS(hm);
  if (min == null) return undefined;
  const sec = Math.round(min * 60);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return new Date(`${date}T${p2(Math.floor(sec / 3600))}:${p2(Math.floor(sec / 60) % 60)}:${p2(sec % 60)}+09:00`).toISOString();
}

// 'HH:MM' → 자정 기준 분. 형식 오류면 null.
function parseHM(hm: string): number | null {
  const m = hm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hh = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  if (hh > 23 || mm > 59) return null;
  return hh * 60 + mm;
}

// 관리자 자유 휴가 시간 → 분. "1.5" "1.5h" "1:30" "1시간30분" "40분". 형식 오류면 null.
function parseDuration(v: string): number | null {
  const s = v.trim().replace(/\s+/g, '');
  let m = s.match(/^(\d+):(\d{1,2})$/) || s.match(/^(\d+)시간(\d+)분$/);
  if (m) return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  m = s.match(/^(\d+)분$/);
  if (m) return parseInt(m[1], 10);
  m = s.match(/^(\d+(?:\.\d+)?)(?:h|시간)?$/);
  if (m) return Math.round(parseFloat(m[1]) * 60);
  return null;
}

const SEG_LABEL: Record<string, string> = { FULL: '종일', AM: '오전', PM: '오후', CUSTOM: '지정' };

export function AdminDayEditor({
  userId,
  userName,
  date,
  onClose,
}: {
  userId: string;
  userName: string;
  date: string;
  onClose: () => void;
}) {
  const s = useStore();
  const t = useTheme();
  const policy = s.settings.workPolicy;
  const step = policy.clockInStepMinutes || 30;

  const rec = s.records.find((r) => r.userId === userId && r.date === date);
  const dayLeaves = s.leaves.filter((l) => l.userId === userId && l.date === date && l.status === 'APPROVED');
  const dayAways = s.awayLogs.filter((a) => a.userId === userId && a.date === date);

  // 직원이 확인·서명한 주간이면 근무기록·연차는 잠금(관리자도 수정 불가). DB 트리거로도 강제됨.
  const lockConf = confirmationCovering(s.confirmations, userId, date);
  const locked = !!lockConf;
  const reviewed = s.anomalyReviews.find((r) => r.userId === userId && r.date === date);

  // 처음 채운 값(초까지). 손대지 않은 칸은 저장할 때 원래 기록을 그대로 둔다(초·밀리초·적용 출근 보존).
  const initCin = rec?.checkIn ? timeHMS(Date.parse(rec.checkIn)) : '';
  const initCout = rec?.checkOut ? timeHMS(Date.parse(rec.checkOut)) : '';
  const [cin, setCin] = useState(initCin);
  const [cout, setCout] = useState(initCout);
  const [type, setType] = useState<AttendanceType>(rec?.type ?? 'WORK');
  // 출장: 구간(종일/오전/오후) + 인정 여부(승인대기/인정/불인정) + 사유
  const [tripSeg, setTripSeg] = useState<TripSegment>(rec?.tripSegment ?? 'FULL');
  const [tripStatus, setTripStatus] = useState<TripStatus>(rec?.tripStatus ?? 'REQUESTED');
  const [tripNote, setTripNote] = useState(rec?.tripNote ?? '');
  const [aStart, setAStart] = useState('');
  const [aEnd, setAEnd] = useState('');
  // 관리자가 대신 등록할 휴가 종류(연차/유급/무급)
  const [leaveCat, setLeaveCat] = useState<LeaveCategory>('ANNUAL');
  const [leaveReason, setLeaveReason] = useState('');
  // 관리자 직접 입력 휴가 — 길이(늦게 출근/일찍 퇴근) 또는 중간 시간대
  const [freeLen, setFreeLen] = useState('');
  const [freeStart, setFreeStart] = useState('');
  const [freeEnd, setFreeEnd] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  async function save() {
    setMsg('');
    const cinSame = !!rec?.checkIn && cin.trim() === initCin;
    const coutSame = !!rec?.checkOut && cout.trim() === initCout;
    const inIso = cinSame ? rec?.checkIn : hmToIso(date, cin);
    const outIso = coutSame ? rec?.checkOut : hmToIso(date, cout);
    if (inIso === undefined || outIso === undefined) {
      setMsg('시각 형식은 HH:MM 또는 HH:MM:SS 입니다 (예: 09:00 · 09:00:01).');
      return;
    }
    if (inIso && outIso && Date.parse(outIso) <= Date.parse(inIso)) {
      setMsg('퇴근이 출근보다 빠릅니다.');
      return;
    }
    setBusy(true);
    // 적용 출근 = 출근을 step 단위로 올림(초 포함). 출근 칸을 그대로 두면 기존 적용 출근을 유지한다.
    const cinMin = parseHMS(cin);
    const plannedStart =
      cinSame && rec?.plannedStart ? rec.plannedStart : cinMin != null ? minutesToHM(ceilToStep(cinMin, step)) : undefined;
    await s.adminSaveRecord(userId, date, {
      checkIn: inIso,
      checkOut: outIso,
      plannedStart,
      type,
      tripSegment: type === 'TRIP' ? tripSeg : undefined,
      tripStatus: type === 'TRIP' ? tripStatus : undefined,
      tripNote: type === 'TRIP' ? tripNote.trim() || undefined : undefined,
    });
    setBusy(false);
    setMsg(
      type === 'TRIP'
        ? `✓ 출장(${TRIP_SEGMENT_LABELS[tripSeg]}) · ${TRIP_STATUS_LABELS[tripStatus]}(으)로 저장되었습니다.`
        : '✓ 저장되었습니다.'
    );
  }

  async function del() {
    if (!rec) return;
    setBusy(true);
    await s.adminDeleteRecord(rec.id);
    setBusy(false);
    onClose();
  }

  async function addLeave(segment: LeaveSegment, hours: number, range?: { startTime: string; endTime: string }) {
    setBusy(true);
    await s.adminAddLeave(userId, { date, segment, hours, category: leaveCat, reason: leaveReason.trim() || undefined, ...range });
    setBusy(false);
    setLeaveReason('');
    setMsg(`✓ ${leaveCategoryLabel(leaveCat)} ${leaveHoursText(hours, '시간')}이 등록되었습니다.`);
  }

  // 관리자는 시간 단위 제한 없이 준다 — 오전(늦게 출근)·오후(일찍 퇴근)로 원하는 만큼.
  async function addFreeLength(segment: 'AM' | 'PM') {
    setMsg('');
    const min = parseDuration(freeLen);
    if (min == null || min <= 0) return setMsg('휴가 시간을 입력하세요 (예: 1.5 · 1:30 · 40분).');
    if (min > policy.dailyWorkMinutes)
      return setMsg(`하루 소정근로(${policy.dailyWorkMinutes / 60}시간)보다 길 수 없습니다. 하루 전체면 '종일'을 누르세요.`);
    await addLeave(segment, min / 60);
    setFreeLen('');
  }

  // 중간 시간대(외출형) — 그 사이 자리를 비워도 정상. 점심시간이 걸치면 그만큼은 휴가 시간에서 뺀다.
  async function addFreeRange() {
    setMsg('');
    const sMin = parseHM(freeStart);
    const eMin = parseHM(freeEnd);
    if (sMin == null || eMin == null) return setMsg('시간대는 HH:MM 입니다 (예: 14:00 ~ 15:30).');
    if (eMin <= sMin) return setMsg('종료가 시작보다 늦어야 합니다.');
    const lunch = Math.max(0, Math.min(eMin, hmToMinutes(policy.breakEnd)) - Math.max(sMin, hmToMinutes(policy.breakStart)));
    const min = eMin - sMin - lunch;
    if (min <= 0) return setMsg('점심시간만 걸친 시간대입니다.');
    await addLeave('CUSTOM', min / 60, { startTime: minutesToHM(sMin), endTime: minutesToHM(eMin) });
    setFreeStart('');
    setFreeEnd('');
  }

  async function delLeave(id: string) {
    setBusy(true);
    await s.adminDeleteLeave(id);
    setBusy(false);
  }

  async function addAway() {
    setMsg('');
    const sMin = parseHM(aStart);
    const eMin = parseHM(aEnd);
    if (sMin == null || eMin == null) {
      setMsg('무단이탈 시각 형식은 HH:MM 입니다.');
      return;
    }
    const minutes = eMin - sMin;
    if (minutes <= 0) {
      setMsg('무단이탈 종료가 시작보다 늦어야 합니다.');
      return;
    }
    setBusy(true);
    await s.adminAddAway(userId, { date, startTime: aStart.trim(), endTime: aEnd.trim(), minutes });
    setBusy(false);
    setAStart('');
    setAEnd('');
    setMsg('✓ 무단이탈이 기록되었습니다.');
  }
  async function delAway(id: string) {
    setBusy(true);
    await s.adminDeleteAway(id);
    setBusy(false);
  }

  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <Pressable
        onPress={onClose}
        style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 16 }}
      >
        <Pressable onPress={() => {}} style={{ width: '100%', maxWidth: 460, alignSelf: 'center', maxHeight: '88%' }}>
          <Card>
            <ScrollView showsVerticalScrollIndicator={false}>
              <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <Body style={{ fontWeight: '800' }}>{date} · {userName}</Body>
                <Pressable onPress={onClose} hitSlop={10}>
                  <Text style={{ fontSize: 20, color: t.textDim }}>✕</Text>
                </Pressable>
              </Row>
              <Muted size={12}>관리자가 직원 대신 근태를 수정/추가합니다. 시각은 24시간 HH:MM 또는 HH:MM:SS(초 생략 시 00초).</Muted>

              {locked ? (
                <View style={{ backgroundColor: t.dangerSoft, borderRadius: 10, padding: 10, marginTop: 8, gap: 2 }}>
                  <Text style={{ color: t.danger, fontWeight: '700', fontSize: 13 }}>🔒 확인·서명으로 잠긴 주간</Text>
                  <Muted size={12}>
                    {lockConf!.weekStart} ~ {lockConf!.weekEnd} 주는 {userName}님이 직접 확인·서명하여
                    근무기록·연차를 수정할 수 없습니다. 수정이 필요하면 해당 직원이 [이력]에서 '서명 해제'를 해야 합니다.
                  </Muted>
                </View>
              ) : null}

              <Divider />
              <Text style={{ fontWeight: '700', color: t.text }}>근무기록</Text>
              <Row>
                <Chip label="근무" active={type === 'WORK'} onPress={() => setType('WORK')} small />
                <Chip label="✈️ 출장" active={type === 'TRIP'} color={t.trip} onPress={() => setType('TRIP')} small />
              </Row>

              {type === 'TRIP' && (
                <View style={{ gap: 8, backgroundColor: t.tripSoft, borderRadius: 10, padding: 10 }}>
                  <Text style={{ fontWeight: '700', color: t.trip, fontSize: 13 }}>출장 구간</Text>
                  <Row style={{ flexWrap: 'wrap' }}>
                    {(['FULL', 'AM', 'PM'] as TripSegment[]).map((seg) => (
                      <Chip
                        key={seg}
                        label={`${TRIP_SEGMENT_LABELS[seg]}${seg === 'FULL' ? ` ${policy.dailyWorkMinutes / 60}h` : ` ${policy.dailyWorkMinutes / 120}h`}`}
                        active={tripSeg === seg}
                        color={t.trip}
                        onPress={() => setTripSeg(seg)}
                        small
                      />
                    ))}
                  </Row>
                  <Text style={{ fontWeight: '700', color: t.trip, fontSize: 13 }}>인정 여부</Text>
                  <Row style={{ flexWrap: 'wrap' }}>
                    {(['REQUESTED', 'APPROVED', 'REJECTED'] as TripStatus[]).map((st) => (
                      <Chip
                        key={st}
                        label={st === 'APPROVED' ? '✅ 인정(승인)' : st === 'REJECTED' ? '⛔ 불인정' : '⏳ 승인대기'}
                        active={tripStatus === st}
                        color={st === 'APPROVED' ? t.success : st === 'REJECTED' ? t.danger : t.warning}
                        onPress={() => setTripStatus(st)}
                        small
                      />
                    ))}
                  </Row>
                  <Field label="출장지 · 사유 (선택)" value={tripNote} onChangeText={setTripNote} placeholder="예: 고객사 현장점검" />
                  <Muted size={11}>
                    인정(승인)하면 이 날 부족한 근로시간을 출장 구간만큼
                    (종일 {policy.dailyWorkMinutes / 60}시간 · 오전/오후 {policy.dailyWorkMinutes / 120}시간) 인정해
                    근로부족·조기퇴근·코어타임 미충족으로 잡지 않습니다. 인정은 소정근로를 넘지 않습니다.
                  </Muted>
                  {rec?.tripDecidedBy ? (
                    <Muted size={11}>
                      최근 결정: {rec.tripDecidedBy}
                      {rec.tripDecidedAt ? ` · ${rec.tripDecidedAt.slice(0, 10)}` : ''}
                    </Muted>
                  ) : null}
                </View>
              )}
              <Row>
                <View style={{ flex: 1 }}>
                  <Field label="출근 (HH:MM:SS)" value={cin} onChangeText={setCin} placeholder="09:00:00" autoCapitalize="none" keyboardType="numbers-and-punctuation" />
                </View>
                <View style={{ flex: 1 }}>
                  <Field label="퇴근 (HH:MM:SS)" value={cout} onChangeText={setCout} placeholder="18:00:00" autoCapitalize="none" keyboardType="numbers-and-punctuation" />
                </View>
              </Row>
              <Muted size={11}>시각을 비워두면 해당 값을 지웁니다.</Muted>
              {msg ? (
                <Muted size={12} style={{ color: msg.startsWith('✓') ? t.success : t.danger }}>{msg}</Muted>
              ) : null}
              {locked ? (
                <Muted size={12} style={{ color: t.danger }}>🔒 잠긴 주간이라 근무기록을 저장·삭제할 수 없습니다.</Muted>
              ) : (
                <Row>
                  <View style={{ flex: 1 }}>
                    <Button label={rec ? '기록 저장' : '기록 추가'} variant="primary" small loading={busy} onPress={save} />
                  </View>
                  {rec ? <Button label="기록 삭제" variant="danger" small onPress={del} /> : null}
                </Row>
              )}

              <Divider />
              <Text style={{ fontWeight: '700', color: t.text }}>휴가 <Text style={{ color: t.textFaint, fontWeight: '400', fontSize: 13 }}>(연차 · 유급 · 무급)</Text></Text>
              {dayLeaves.length === 0 ? (
                <Muted size={12}>이 날 등록된 휴가가 없습니다.</Muted>
              ) : (
                dayLeaves.map((l) => (
                  <Row key={l.id} style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                    <Badge
                      text={`${LEAVE_CATEGORY_ICONS[l.category ?? 'ANNUAL']} ${leaveCategoryLabel(l.category)} · ${SEG_LABEL[l.segment] || l.segment} ${leaveHoursText(l.hours)}${l.segment === 'CUSTOM' && l.startTime && l.endTime ? ` (${l.startTime}~${l.endTime})` : ''}`}
                      color={leaveStyle(t, l.category).color}
                      soft={leaveStyle(t, l.category).soft}
                    />
                    {locked ? null : <Button label="취소" variant="neutral" small onPress={() => delLeave(l.id)} />}
                  </Row>
                ))
              )}
              {locked ? (
                <Muted size={12} style={{ color: t.danger }}>🔒 잠긴 주간이라 휴가를 추가·취소할 수 없습니다.</Muted>
              ) : (
                <>
                  <Muted size={11}>휴가 종류 선택 후 아래 버튼을 누르면 즉시 승인 등록됩니다.</Muted>
                  <Row style={{ flexWrap: 'wrap' }}>
                    {(['ANNUAL', 'PAID', 'UNPAID'] as LeaveCategory[]).map((c) => (
                      <Chip
                        key={c}
                        label={`${LEAVE_CATEGORY_ICONS[c]} ${leaveCategoryLabel(c)}`}
                        active={leaveCat === c}
                        color={leaveStyle(t, c).color}
                        onPress={() => setLeaveCat(c)}
                        small
                      />
                    ))}
                  </Row>
                  <Muted size={11} style={{ color: leaveStyle(t, leaveCat).color }}>{LEAVE_CATEGORY_NOTES[leaveCat]}</Muted>
                  <Field
                    label="사유 (선택)"
                    value={leaveReason}
                    onChangeText={setLeaveReason}
                    placeholder={leaveCat === 'ANNUAL' ? '예: 본인 요청' : leaveCat === 'PAID' ? '예: 전날 야근 보상 · 예비군' : '예: 개인사정'}
                  />
                  <Row style={{ flexWrap: 'wrap' }}>
                    {([
                      ['종일 8h', 'FULL', 8],
                      ['오전 4h', 'AM', 4],
                      ['오후 4h', 'PM', 4],
                      ['오전 2h', 'AM', 2],
                      ['오후 2h', 'PM', 2],
                    ] as [string, LeaveSegment, number][]).map(([label, seg, h]) => (
                      <Chip key={label} label={label} color={leaveStyle(t, leaveCat).color} onPress={() => addLeave(seg, h)} small />
                    ))}
                  </Row>
                  <Text style={{ fontWeight: '700', color: t.textDim, fontSize: 12.5, marginTop: 4 }}>
                    직접 입력 <Text style={{ fontWeight: '400', color: t.textFaint }}>(시간 제한 없음)</Text>
                  </Text>
                  <Field
                    label="휴가 시간 (예: 1.5 · 1:30 · 40분)"
                    value={freeLen}
                    onChangeText={setFreeLen}
                    placeholder="1.5"
                    autoCapitalize="none"
                    keyboardType="numbers-and-punctuation"
                  />
                  <Row>
                    <View style={{ flex: 1 }}>
                      <Button label="늦게 출근 (오전)" variant="neutral" small loading={busy} onPress={() => addFreeLength('AM')} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Button label="일찍 퇴근 (오후)" variant="neutral" small loading={busy} onPress={() => addFreeLength('PM')} />
                    </View>
                  </Row>
                  <Row style={{ alignItems: 'flex-end' }}>
                    <View style={{ flex: 1 }}>
                      <Field label="중간 시작" value={freeStart} onChangeText={setFreeStart} placeholder="14:00" autoCapitalize="none" keyboardType="numbers-and-punctuation" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Field label="중간 종료" value={freeEnd} onChangeText={setFreeEnd} placeholder="15:30" autoCapitalize="none" keyboardType="numbers-and-punctuation" />
                    </View>
                    <Button label="그 시간대" variant="neutral" small loading={busy} onPress={addFreeRange} />
                  </Row>
                  <Muted size={11}>
                    늦게 출근 = 출근 허용 시각이 그만큼 늦춰짐 · 일찍 퇴근 = 그만큼 일찍 나가도 정상 · 시간대 = 그 사이 자리를 비워도 정상(점심시간은 빼고 계산).
                    전날 야근 보상 같은 특별휴가는 '유급휴가'로 주면 연차가 차감되지 않습니다.
                  </Muted>
                </>
              )}

              <Divider />
              {(() => {
                // 이상징후 확인 — 관리자가 확인한 날은 대시보드·목록에서 경고가 가라앉는다.
                // (근태점수 감점과 월 집계 숫자는 사실대로 그대로 유지)
                const comp = computeDay(rec, dayLeaves, policy, { dateStr: date, todayStr: dateKey() });
                const anomalies = comp.labels.filter((l) => /부족|미충족|지각|미기록/.test(l));
                if (anomalies.length === 0) return null;
                return (
                  <>
                    <Text style={{ fontWeight: '700', color: t.text }}>
                      이상징후 <Text style={{ color: t.textFaint, fontWeight: '400', fontSize: 13 }}>(확인하면 경고 표시만 가라앉음)</Text>
                    </Text>
                    <Row style={{ flexWrap: 'wrap' }}>
                      {anomalies.map((l) => (
                        <Badge key={l} text={l} color={reviewed ? t.textFaint : t.danger} />
                      ))}
                    </Row>
                    {reviewed ? (
                      <>
                        <Muted size={12} style={{ color: t.textDim }}>
                          ✔ {reviewed.reviewedBy || '관리자'} 확인 완료
                          {reviewed.reviewedAt ? ` · ${reviewed.reviewedAt.slice(0, 10)}` : ''}
                        </Muted>
                        <Button label="확인 해제" variant="neutral" small onPress={() => s.adminUnreviewAnomaly(userId, date)} />
                      </>
                    ) : (
                      <>
                        <Muted size={11}>
                          사유를 확인했거나 조치를 마친 건이면 확인 처리하세요. 근태점수·집계 숫자는 그대로 유지되고, 관리자 화면의 경고 표시만 조용해집니다.
                        </Muted>
                        <Button label="✔ 이상징후 확인" variant="outline" small onPress={() => s.adminReviewAnomaly(userId, date)} />
                      </>
                    )}
                  </>
                );
              })()}

              <Divider />
              <Text style={{ fontWeight: '700', color: t.text }}>무단이탈 <Text style={{ color: t.textFaint, fontWeight: '400', fontSize: 13 }}>(점수 감점)</Text></Text>
              {dayAways.length === 0 ? (
                <Muted size={12}>기록된 무단이탈이 없습니다.</Muted>
              ) : (
                dayAways.map((a) => (
                  <Row key={a.id} style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                    <Badge text={`${a.startTime && a.endTime ? `${a.startTime}~${a.endTime} · ` : ''}${a.minutes}분`} color={t.danger} />
                    <Button label="삭제" variant="neutral" small onPress={() => delAway(a.id)} />
                  </Row>
                ))
              )}
              <Muted size={11}>20분 이상 무통보 임의 이석 시 시간대를 입력하세요(HH:MM). 점수에서 감점되며, 잦을수록 가중됩니다. (근로자 화면에는 표시되지 않음)</Muted>
              <Row style={{ alignItems: 'flex-end' }}>
                <View style={{ flex: 1 }}>
                  <Field label="시작" value={aStart} onChangeText={setAStart} placeholder="14:00" autoCapitalize="none" keyboardType="numbers-and-punctuation" />
                </View>
                <View style={{ flex: 1 }}>
                  <Field label="종료" value={aEnd} onChangeText={setAEnd} placeholder="14:40" autoCapitalize="none" keyboardType="numbers-and-punctuation" />
                </View>
                <Button label="추가" variant="danger" small onPress={addAway} />
              </Row>

              <Divider />
              <Button label="닫기" variant="neutral" small onPress={onClose} />
            </ScrollView>
          </Card>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
