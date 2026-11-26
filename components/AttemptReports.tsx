// 근로자: 출퇴근 시도 기록(기기) · 실패 보고.
// GPS 오류·반경 밖 판정·서버 저장 실패·앱 오류로 출퇴근이 제대로 안 찍힌 시도를 보여주고,
// 그 기록(누른 시각·위치·오류)을 근거로 관리자에게 보고한다. 관리자가 승인하면 그 시각으로 기록된다.
import React, { useMemo, useState } from 'react';
import { Modal, View, Text, ScrollView, Pressable } from 'react-native';
import { Card, Button, Field, Row, Badge, Divider, Muted, Body } from './ui';
import { useStore } from '@/lib/store';
import { useTheme } from '@/lib/theme';
import { addDaysKey, ceilTimeToStep, dateKeyToMs, dateKey, timeHMS, weekday } from '@/lib/time';
import {
  ATTEMPT_RESULT_LABELS,
  REPORT_STATUS_LABELS,
  REPORTABLE_DAYS,
  activeReportFor,
  attemptResolved,
  isFailedAttempt,
  locationText,
  reportableAttempts,
} from '@/lib/attemptLog';
import { AttemptLog, AttendanceReport } from '@/lib/types';

const WD = ['일', '월', '화', '수', '목', '금', '토'];
export function dayLabel(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return `${m}/${d}(${WD[weekday(dateKeyToMs(date))]})`;
}
export const KIND_LABEL = { IN: '출근', OUT: '퇴근' } as const;

function useReportData() {
  const s = useStore();
  const today = dateKey();
  const unsyncedIds = useMemo(() => new Set(s.unsynced.map((r) => r.id)), [s.unsynced]);
  const myReports = useMemo(() => s.reports.filter((r) => r.userId === s.user?.id), [s.reports, s.user?.id]);
  const reportable = useMemo(
    () => reportableAttempts(s.attempts, s.records, unsyncedIds, myReports, today),
    [s.attempts, s.records, unsyncedIds, myReports, today]
  );
  return { s, today, unsyncedIds, myReports, reportable };
}

// 홈 화면 카드 — 보고할 실패가 있거나 최근 보고가 있을 때만 보인다.
export function AttemptReportCard({ onOpen }: { onOpen: (focusAttemptId?: string) => void }) {
  const t = useTheme();
  const { s, today, myReports, reportable } = useReportData();
  const from = addDaysKey(today, -7);
  // 최근 보고: 대기 중이거나, 결정된 지 3일이 안 된 것
  const recent = myReports.filter(
    (r) =>
      r.date >= from &&
      (r.status === 'REQUESTED' || ((r.status === 'APPROVED' || r.status === 'REJECTED') && (r.decidedAt || '') >= addDaysKey(today, -3)))
  );
  if (reportable.length === 0 && recent.length === 0) return null;
  const step = s.settings.workPolicy.clockInStepMinutes || 30;

  return (
    <Card style={{ borderColor: reportable.length ? t.danger : t.border, borderWidth: reportable.length ? 1.5 : 1 }}>
      {reportable.length > 0 && (
        <>
          <Row style={{ gap: 8, alignItems: 'center' }}>
            <Badge text="기록 안 됨" color={t.danger} />
            <Body style={{ fontWeight: '700', flexShrink: 1 }}>출퇴근이 제대로 기록되지 않은 시도가 있어요</Body>
          </Row>
          {reportable.map((a) => (
            <Row key={a.id} style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <View style={{ flex: 1, gap: 1 }}>
                <Body style={{ fontWeight: '700' }}>
                  {dayLabel(a.date)} {KIND_LABEL[a.kind]} {timeHMS(Date.parse(a.at))}
                  {a.kind === 'IN' ? <Text style={{ color: t.textFaint, fontWeight: '400', fontSize: 12 }}> (적용 {ceilTimeToStep(Date.parse(a.at), step)})</Text> : null}
                </Body>
                <Muted size={12}>{ATTEMPT_RESULT_LABELS[a.result]}{a.detail ? ` — ${a.detail}` : ''}</Muted>
              </View>
              <Button label="관리자에게 보고" small variant="danger" onPress={() => onOpen(a.id)} />
            </Row>
          ))}
          <Muted size={11}>
            누른 시각·위치·오류가 이 기기에 기록되어 있습니다. 보고하면 관리자가 확인 후 그 시각으로 출퇴근을 인정할 수 있습니다.
          </Muted>
        </>
      )}
      {reportable.length > 0 && recent.length > 0 && <Divider />}
      {recent.map((r) => (
        <ReportStatusRow key={r.id} r={r} />
      ))}
      <Pressable onPress={() => onOpen()} hitSlop={6}>
        <Text style={{ color: t.primary, fontSize: 12.5, fontWeight: '700' }}>📜 출퇴근 시도 기록 전체 보기</Text>
      </Pressable>
    </Card>
  );
}

function ReportStatusRow({ r }: { r: AttendanceReport }) {
  const t = useTheme();
  const s = useStore();
  const color = r.status === 'APPROVED' ? t.success : r.status === 'REJECTED' ? t.danger : r.status === 'CANCELED' ? t.textFaint : t.warning;
  return (
    <View style={{ gap: 2 }}>
      <Row style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Body style={{ flex: 1 }}>
          📮 {dayLabel(r.date)} {KIND_LABEL[r.kind]} {timeHMS(Date.parse(r.attemptedAt))} 보고
        </Body>
        <Badge text={REPORT_STATUS_LABELS[r.status]} color={color} />
      </Row>
      {r.status === 'APPROVED' && <Muted size={12}>관리자가 승인해 그 시각으로 기록되었습니다{r.decidedBy ? ` (${r.decidedBy})` : ''}.</Muted>}
      {r.status === 'REJECTED' && <Muted size={12} style={{ color: t.danger }}>반려되었습니다{r.decisionNote ? ` — ${r.decisionNote}` : ''}.</Muted>}
      {r.status === 'REQUESTED' && (
        <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <Muted size={12}>관리자 확인을 기다리는 중입니다.</Muted>
          <Pressable onPress={() => s.cancelReport(r.id)} hitSlop={8}>
            <Text style={{ color: t.textDim, fontSize: 12, fontWeight: '700' }}>보고 취소</Text>
          </Pressable>
        </Row>
      )}
    </View>
  );
}

// 출퇴근 시도 기록 전체 + 보고 작성. focusAttemptId가 있으면 그 시도의 보고 작성 화면으로 바로 연다.
export function AttemptLogModal({ focusAttemptId, onClose }: { focusAttemptId?: string; onClose: () => void }) {
  const t = useTheme();
  const { s, today, unsyncedIds, myReports } = useReportData();
  const [reporting, setReporting] = useState<string | undefined>(focusAttemptId);
  const from = addDaysKey(today, -REPORTABLE_DAYS);
  const list = s.attempts.filter((a) => a.date >= from);
  const target = reporting ? s.attempts.find((a) => a.id === reporting) : undefined;

  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <Pressable onPress={onClose} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 16 }}>
        <Pressable onPress={() => {}} style={{ width: '100%', maxWidth: 460, alignSelf: 'center', maxHeight: '88%' }}>
          <Card>
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
              <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <Body style={{ fontWeight: '800' }}>{target ? '관리자에게 보고' : '📜 출퇴근 시도 기록'}</Body>
                <Pressable onPress={onClose} hitSlop={10}>
                  <Text style={{ fontSize: 20, color: t.textDim }}>✕</Text>
                </Pressable>
              </Row>
              {target ? (
                <ReportForm a={target} onBack={() => (focusAttemptId ? onClose() : setReporting(undefined))} onSent={onClose} />
              ) : (
                <>
                  <Muted size={12}>
                    최근 {REPORTABLE_DAYS}일 동안 이 기기에서 출근·퇴근 버튼을 누른 기록입니다(누른 시각 기준). 제대로 기록되지 않은
                    시도는 관리자에게 보고할 수 있습니다.
                  </Muted>
                  {list.length === 0 && <Muted>기록이 없습니다.</Muted>}
                  {list.map((a) => {
                    const failed = isFailedAttempt(a);
                    const resolved = attemptResolved(a, s.records, unsyncedIds);
                    const active = activeReportFor(myReports, a.userId, a.date, a.kind);
                    const color = !failed ? (a.result === 'OK' ? t.success : t.warning) : resolved ? t.textFaint : t.danger;
                    return (
                      <View key={a.id} style={{ gap: 3, paddingVertical: 6, borderTopWidth: 1, borderTopColor: t.border }}>
                        <Row style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <Body style={{ fontWeight: '700', flex: 1 }}>
                            {dayLabel(a.date)} {a.trip ? '출장 ' : ''}{KIND_LABEL[a.kind]} {timeHMS(Date.parse(a.at))}
                          </Body>
                          <Badge text={ATTEMPT_RESULT_LABELS[a.result]} color={color} />
                        </Row>
                        {a.detail ? <Muted size={12}>{a.detail}</Muted> : null}
                        <Muted size={11}>{locationText(a)}</Muted>
                        {failed && resolved && <Muted size={11}>→ 이후 정상 기록되어 보고할 필요 없음</Muted>}
                        {failed && !resolved && active && (
                          <Muted size={11} style={{ color: t.warning }}>→ 보고함 · {REPORT_STATUS_LABELS[active.status]}</Muted>
                        )}
                        {failed && !resolved && !active && (
                          <Button label="이 기록으로 관리자에게 보고" small variant="outline" onPress={() => setReporting(a.id)} />
                        )}
                      </View>
                    );
                  })}
                </>
              )}
            </ScrollView>
          </Card>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function ReportForm({ a, onBack, onSent }: { a: AttemptLog; onBack: () => void; onSent: () => void }) {
  const t = useTheme();
  const s = useStore();
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const step = s.settings.workPolicy.clockInStepMinutes || 30;

  async function send() {
    setErr('');
    setBusy(true);
    const r = await s.submitReport(a.id, msg);
    setBusy(false);
    if (r.ok) onSent();
    else setErr(r.error || '보고를 보내지 못했습니다.');
  }

  return (
    <View style={{ gap: 10 }}>
      <View style={{ backgroundColor: t.cardAlt, borderRadius: 12, padding: 12, gap: 4 }}>
        <Body style={{ fontWeight: '800' }}>
          {dayLabel(a.date)} {KIND_LABEL[a.kind]} 시도 {timeHMS(Date.parse(a.at))}
        </Body>
        {a.kind === 'IN' && <Muted size={12}>승인되면 이 시각으로 출근이 기록됩니다 (적용 출근 {ceilTimeToStep(Date.parse(a.at), step)}).</Muted>}
        {a.kind === 'OUT' && <Muted size={12}>승인되면 이 시각으로 퇴근이 기록됩니다.</Muted>}
        <Muted size={12}>
          오류: {ATTEMPT_RESULT_LABELS[a.result]}
          {a.detail ? ` — ${a.detail}` : ''}
        </Muted>
        <Muted size={11}>위치: {locationText(a)}</Muted>
      </View>
      <Field
        label="상황 설명 (선택)"
        value={msg}
        onChangeText={setMsg}
        placeholder="예: 사무실 안에서 눌렀는데 위치가 안 잡혔어요"
        multiline
        maxLength={300}
      />
      {err ? <Muted size={12} style={{ color: t.danger }}>{err}</Muted> : null}
      <Row>
        <Button label="보고하기" variant="primary" loading={busy} onPress={send} style={{ flex: 1 }} />
        <Button label="뒤로" variant="neutral" onPress={onBack} />
      </Row>
    </View>
  );
}
