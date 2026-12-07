// 관리자: 근로자의 출퇴근 실패 보고 처리.
// 새 보고가 있으면 팝업이 뜨고, 기록 반영 내용(현재 → 승인 시)을 보고 승인·반려·나중에를 고른다.
// [나중에]로 넘긴 보고는 [승인·근태] 탭의 '출퇴근 보고'에서 언제든 처리할 수 있다.
import React, { useMemo, useState } from 'react';
import { Modal, View, Text, ScrollView, Pressable } from 'react-native';
import { Card, Button, Field, Row, Badge, Divider, Muted, Body } from './ui';
import { useStore } from '@/lib/store';
import { useTheme } from '@/lib/theme';
import { confirmationCovering } from '@/lib/confirmation';
import { ceilTimeToStep, dateKey, timeHMS, minutesToKor } from '@/lib/time';
import { REPORT_REASON_LABELS, locationText, reportApprovalPlan } from '@/lib/attemptLog';
import { AttendanceReport } from '@/lib/types';
import { dayLabel, KIND_LABEL } from './AttemptReports';
import { useConfirm } from './ConfirmDialog';

function hms(iso?: string) {
  return iso ? timeHMS(Date.parse(iso)) : '없음';
}

// 보고 한 건 — 내용, 기록이 어떻게 바뀌는지, 승인/반려
export function ReportDecision({ r, onDone, onLater }: { r: AttendanceReport; onDone?: () => void; onLater?: () => void }) {
  const s = useStore();
  const t = useTheme();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // 반려는 한 번 더 확인(실수로 누르는 것 방지) — 반려한 보고는 다시 승인할 수 없다.
  const [askConfirm, confirmDialog] = useConfirm();
  const step = s.settings.workPolicy.clockInStepMinutes || 30;
  const rec = s.records.find((x) => x.userId === r.userId && x.date === r.date);
  const plan = reportApprovalPlan(r, rec, step);
  const locked = !!confirmationCovering(s.confirmations, r.userId, r.date);
  const name = s.profilesById[r.userId]?.name || r.userName || '직원';
  const lagMin = r.createdAt ? Math.round((Date.parse(r.createdAt) - Date.parse(r.attemptedAt)) / 60000) : null;

  async function decide(approve: boolean) {
    setErr('');
    setBusy(true);
    const res = await s.adminDecideReport(r.id, approve, note);
    setBusy(false);
    if (!res.ok) return setErr(res.error || '처리하지 못했습니다.');
    onDone?.();
  }

  const before = r.kind === 'IN'
    ? `출근 ${hms(plan.before.checkIn)}${plan.before.checkIn ? ` (적용 ${plan.before.plannedStart ?? ceilTimeToStep(Date.parse(plan.before.checkIn), step)})` : ''}`
    : `퇴근 ${hms(plan.before.checkOut)}`;
  const after = r.kind === 'IN'
    ? `출근 ${hms(plan.after.checkIn)}${plan.after.plannedStart ? ` (적용 ${plan.after.plannedStart})` : ''}`
    : `퇴근 ${hms(plan.after.checkOut)}`;

  return (
    <View style={{ gap: 6 }}>
      <Row style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <Body style={{ fontWeight: '800' }}>{name} · {dayLabel(r.date)}</Body>
        <Badge text={`${KIND_LABEL[r.kind]} 보고`} color={r.kind === 'IN' ? t.primary : t.textDim} />
      </Row>
      <Body>
        누른 시각 <Text style={{ fontWeight: '800' }}>{hms(r.attemptedAt)}</Text>
        {r.kind === 'IN' ? <Text style={{ color: t.textDim }}> → 적용 {ceilTimeToStep(Date.parse(r.attemptedAt), step)}</Text> : null}
      </Body>
      <Muted size={12}>
        오류: <Text style={{ fontWeight: '700', color: t.danger }}>{REPORT_REASON_LABELS[r.reason]}</Text>
        {r.detail ? ` — ${r.detail}` : ''}
      </Muted>
      <Muted size={12}>
        위치: {locationText(r)}
        {r.within ? ' · 반경 안 확인됨' : ''}
      </Muted>
      {r.message ? <Muted size={12}>근로자 설명: “{r.message}”</Muted> : null}
      {r.createdAt ? (
        <Muted size={11}>
          보고 받은 시각 {dayLabel(dateKey(Date.parse(r.createdAt)))} {timeHMS(Date.parse(r.createdAt))}
          {lagMin != null && lagMin > 0 ? ` (시도 ${minutesToKor(lagMin)} 뒤)` : ''}
        </Muted>
      ) : null}

      <View style={{ backgroundColor: t.cardAlt, borderRadius: 12, padding: 10, gap: 3 }}>
        <Muted size={12}>지금 기록: {before}</Muted>
        {plan.changes ? (
          <Muted size={12} style={{ color: t.text }}>
            승인하면: <Text style={{ fontWeight: '800' }}>{after}</Text>
          </Muted>
        ) : null}
        {plan.note ? <Muted size={11}>{plan.note}</Muted> : null}
        {plan.error ? <Muted size={12} style={{ color: t.danger }}>{plan.error}</Muted> : null}
      </View>

      {locked ? (
        <Muted size={12} style={{ color: t.danger }}>
          🔒 확인·서명으로 잠긴 주간이라 승인(기록 반영)할 수 없습니다. 직원이 [이력]에서 서명을 해제해야 합니다.
        </Muted>
      ) : null}
      <Field value={note} onChangeText={setNote} placeholder="반려 사유·메모 (선택)" maxLength={200} />
      {err ? <Muted size={12} style={{ color: t.danger }}>{err}</Muted> : null}
      <Row>
        <Button
          label="승인"
          variant="success"
          small
          loading={busy}
          disabled={locked || !!plan.error}
          onPress={() => decide(true)}
          style={{ flex: 1 }}
        />
        <Button
          label="반려"
          variant="danger"
          small
          disabled={busy}
          onPress={() =>
            askConfirm({
              title: '출퇴근 보고 반려',
              target: `${name} · ${dayLabel(r.date)} · ${KIND_LABEL[r.kind]} ${hms(r.attemptedAt)}`,
              message: '반려하면 출퇴근 기록은 바뀌지 않고 보고는 반려로 닫힘. 반려한 보고는 다시 승인할 수 없음.',
              confirmLabel: '반려',
              onConfirm: () => decide(false),
            })
          }
          style={{ flex: 1 }}
        />
        {onLater ? <Button label="나중에" variant="neutral" small onPress={onLater} /> : null}
      </Row>
      {confirmDialog}
    </View>
  );
}

// 관리자 화면 어디서든 새 보고가 있으면 뜨는 팝업(한 건씩). 미리보기(직원 화면) 중에는 뜨지 않는다.
export function AdminReportPopup() {
  const s = useStore();
  const t = useTheme();
  const [later, setLater] = useState<Set<string>>(new Set());
  const eligible = s.authed && !!s.user?.isAdmin && !s.previewAs;
  const queue = useMemo(
    () =>
      s.reports
        .filter((r) => r.status === 'REQUESTED' && !later.has(r.id))
        .sort((a, b) => ((a.createdAt || '') < (b.createdAt || '') ? -1 : 1)),
    [s.reports, later]
  );
  if (!eligible || queue.length === 0) return null;
  const r = queue[0];
  const laterAll = () => setLater(new Set([...later, ...queue.map((x) => x.id)]));

  return (
    <Modal transparent animationType="fade" visible onRequestClose={laterAll}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: 16 }}>
        <View style={{ width: '100%', maxWidth: 460, alignSelf: 'center', maxHeight: '90%' }}>
          <Card style={{ borderColor: t.warning, borderWidth: 1.5 }}>
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <Body style={{ fontWeight: '800', fontSize: 16 }}>📮 출퇴근 보고{queue.length > 1 ? ` (1/${queue.length})` : ''}</Body>
                {queue.length > 1 ? (
                  <Pressable onPress={laterAll} hitSlop={8}>
                    <Text style={{ color: t.textDim, fontSize: 12, fontWeight: '700' }}>모두 나중에</Text>
                  </Pressable>
                ) : null}
              </Row>
              <Muted size={12}>
                출퇴근이 제대로 기록되지 않았다는 보고입니다. 승인하면 근로자가 누른 시각으로 기록이 반영되고, 반려하면 기록은 그대로입니다.
              </Muted>
              <Divider />
              <ReportDecision key={r.id} r={r} onLater={() => setLater(new Set([...later, r.id]))} />
            </ScrollView>
          </Card>
        </View>
      </View>
    </Modal>
  );
}
