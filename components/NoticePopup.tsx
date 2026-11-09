import React, { useEffect, useState } from 'react';
import { Modal, View, Text } from 'react-native';
import { Card, Button, Body, Muted, Divider } from './ui';
import { useStore } from '@/lib/store';
import { useTheme } from '@/lib/theme';
import { getItem, setItem } from '@/lib/storage';
import { dateKey } from '@/lib/time';
import { STORAGE_KEYS, NOTICE_POPUP_ID, NOTICE_POPUP_UNTIL } from '@/lib/config';

// 직원 1회 팝업 공지 — 지금 공지: 실근로·근태 점수는 30분 단위 적용 출근이 아니라 실제 출근시각부터 센다.
// - 직원(비관리자)만, 온보딩(비번변경) 완료 후에만 노출 → 첫 로그인 모달과 겹치지 않음.
// - 기기별 1회(확인하면 공지 ID 저장), 종료일 이후엔 신규 노출 없음(일시적).
// - 다음 공지는 내용을 바꾸고 config의 NOTICE_POPUP_ID/UNTIL을 새로 정하면 된다.
export function NoticePopup() {
  const s = useStore();
  const t = useTheme();
  const [show, setShow] = useState(false);

  const eligible =
    s.authed && !s.user?.isAdmin && !s.previewAs && s.passwordChanged && dateKey() <= NOTICE_POPUP_UNTIL;

  useEffect(() => {
    let alive = true;
    if (!eligible) {
      setShow(false);
      return;
    }
    (async () => {
      const seen = await getItem<string>(STORAGE_KEYS.NOTICE_POPUP_SEEN);
      if (alive && seen !== NOTICE_POPUP_ID) setShow(true);
    })();
    return () => {
      alive = false;
    };
  }, [eligible]);

  if (!eligible || !show) return null;

  async function done() {
    await setItem(STORAGE_KEYS.NOTICE_POPUP_SEEN, NOTICE_POPUP_ID);
    setShow(false);
  }

  const bold = { fontWeight: '800' as const, color: t.text };

  return (
    <Modal transparent animationType="fade" visible onRequestClose={done}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: 16 }}>
        <View style={{ width: '100%', maxWidth: 440, alignSelf: 'center' }}>
          <Card style={{ borderColor: t.primary, borderWidth: 1 }}>
            <Body style={{ fontWeight: '800', fontSize: 17 }}>⏱️ 근태는 실제 근로시간으로 반영됩니다</Body>
            <Divider />
            <Muted size={13} style={{ lineHeight: 20 }}>
              출근 시각은 30분 단위로 적용되지만, 이것은 <Text style={bold}>퇴근 가능 시각</Text>을 정하는 기준일 뿐입니다.
            </Muted>
            <Muted size={13} style={{ lineHeight: 21 }}>
              • 근태 점수는 그동안에도 30분 단위가 아니라 <Text style={bold}>실제 출퇴근 시각(분 단위)</Text>으로 계산되어 왔습니다.
              {'\n'}• 이제 화면의 <Text style={bold}>실근로 시간도 실제 출근시각부터</Text> 표시합니다.
              (예: 8:45 출근 → 적용 9:00, 실근로는 8:45부터)
              {'\n'}• 일찍 와서 더 일한 시간은 <Text style={bold}>초과근무로 점수에 반영</Text>됩니다.
              {'\n'}• 퇴근 가능 시각은 지금과 같습니다(적용 출근 기준).
            </Muted>
            <Muted size={12}>자세한 규칙은 오늘 탭의 [📋 근태 안내]에서 언제든 다시 볼 수 있어요.</Muted>
            <Button label="확인했어요" variant="primary" onPress={done} />
          </Card>
        </View>
      </View>
    </Modal>
  );
}
