// 반려·불인정처럼 되돌리기 번거로운 관리자 결정 전에 한 번 더 묻는 확인 창(실수로 누르는 것 방지).
// 사용: const [askConfirm, confirmDialog] = useConfirm(); → 버튼에서 askConfirm({...}), 화면 안에 {confirmDialog}.
import React, { useRef, useState } from 'react';
import { Modal, View } from 'react-native';
import { Card, Button, Body, Muted, Divider, Row } from './ui';
import { useTheme } from '@/lib/theme';

export type ConfirmRequest = {
  title: string; // 예: '출장 불인정'
  target?: string; // 누구·언제·무엇 — 굵게 한 줄
  message: string; // 누르면 어떻게 되는지(-음체)
  confirmLabel: string; // 빨간 확정 버튼 글자
  onConfirm: () => unknown;
};

// 버튼을 두 번 빠르게 눌러 두 번째 탭이 확정 버튼에 떨어지는 경우를 막는 시간(ms)
const OPEN_GUARD_MS = 400;

function ConfirmDialog({ req, busy, onConfirm, onCancel }: { req: ConfirmRequest; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  const t = useTheme();
  const openedAt = useRef(Date.now());
  return (
    <Modal transparent animationType="fade" visible onRequestClose={onCancel}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: 16 }}>
        <View style={{ width: '100%', maxWidth: 400, alignSelf: 'center' }}>
          <Card style={{ borderColor: t.danger, borderWidth: 1.5 }}>
            <Body style={{ fontWeight: '800', fontSize: 17 }}>⚠️ {req.title}</Body>
            {req.target ? <Body style={{ fontWeight: '700' }}>{req.target}</Body> : null}
            <Divider />
            <Muted size={13} style={{ lineHeight: 20 }}>{req.message}</Muted>
            <Row>
              <Button label="취소" variant="neutral" style={{ flex: 1 }} disabled={busy} onPress={onCancel} />
              <Button
                label={req.confirmLabel}
                variant="danger"
                style={{ flex: 1 }}
                loading={busy}
                onPress={() => {
                  if (Date.now() - openedAt.current < OPEN_GUARD_MS) return;
                  onConfirm();
                }}
              />
            </Row>
          </Card>
        </View>
      </View>
    </Modal>
  );
}

export function useConfirm(): [(req: ConfirmRequest) => void, React.ReactNode] {
  const [req, setReq] = useState<ConfirmRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const cancel = () => {
    if (!busy) setReq(null);
  };
  const confirm = async () => {
    if (!req || busy) return;
    setBusy(true);
    try {
      await req.onConfirm();
    } finally {
      setBusy(false);
      setReq(null);
    }
  };
  const dialog = req ? <ConfirmDialog req={req} busy={busy} onConfirm={confirm} onCancel={cancel} /> : null;
  return [setReq, dialog];
}
