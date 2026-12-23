import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { MAX_NOTE_LENGTH } from '@listup/shared';
import { Button, Caption, ErrorNotice, Loading, Screen, Subtitle, Title } from '../src/components/ui';
import { ApiError, api } from '../src/api/client';
import { notify, notifyError, notifySuccess } from '../src/lib/dialogs';
import { readSharedParams } from '../src/lib/pure/share-intent';
import { addPendingShare, copySharedFiles } from '../src/lib/share-inbox';
import { useAuth } from '../src/state/auth';
import { spacing } from '../src/theme';

/**
 * 안드로이드 「공유」로 들어오는 화면(`listup://share?items=…|text=…`, app/plugins/with-share-target.js).
 * 파일은 내 파일함으로 올리고(올리기는 내 파일함 화면이 한다 — lib/share-inbox.ts), 글·링크는 메모로 남긴다.
 * 로그인돼 있지 않으면 먼저 들어오게 안내한다 — 공유한 것은 들고 있지 않는다(로그인하는 사이 권한이 사라진다).
 */
export default function ShareScreen() {
  const { user, loading } = useAuth();
  const raw = useLocalSearchParams<{ items?: string | string[]; text?: string | string[]; at?: string }>();
  const payload = useMemo(() => readSharedParams(raw), [raw]);
  const [error, setError] = useState<string | null>(null);
  const handled = useRef<string | null>(null);

  const empty = payload.files.length === 0 && !payload.text;

  useEffect(() => {
    if (loading || !user || empty) return;
    // 같은 공유를 두 번 처리하지 않는다(화면이 다시 그려져도). 새 공유는 `at` 이 달라 다시 처리한다.
    const key = `${raw.at ?? ''}:${payload.files.length}:${payload.text ?? ''}`;
    if (handled.current === key) return;
    handled.current = key;
    let cancelled = false;

    (async () => {
      try {
        if (payload.text) {
          const body = payload.text.slice(0, MAX_NOTE_LENGTH);
          await api.addNote(body);
          if (cancelled) return;
          notifySuccess('내 파일함에 메모로 보냈습니다.');
          if (payload.text.length > MAX_NOTE_LENGTH) notify('글이 길어 앞부분만 보냈습니다.');
        } else {
          const { sources, failed } = await copySharedFiles(payload.files);
          // 복사하는 사이 또 공유하면 이 효과는 끝난 것으로 치지만, 앞의 파일도 올려야 한다 — 먼저 맡긴다.
          if (sources.length > 0) addPendingShare(sources);
          if (cancelled) return;
          if (failed.length > 0) notifyError(`${failed.length}개는 읽지 못했습니다.`, failed.join(', '));
          if (sources.length === 0) {
            setError('공유한 파일을 읽지 못했습니다. 보낸 앱에서 다시 공유해 주세요.');
            return;
          }
        }
        router.replace('/inbox');
      } catch (err) {
        if (cancelled) return;
        setError(
          err instanceof ApiError && err.status === 404
            ? '이 서버에는 내 파일함이 없습니다. 서버를 업데이트하면 쓸 수 있습니다.'
            : err instanceof Error
              ? err.message
              : '공유한 것을 보내지 못했습니다.',
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loading, user, empty, payload, raw.at]);

  if (loading) return <Loading label="ListUp 시작하는 중…" />;

  if (empty) {
    return (
      <Screen>
        <Title>내 파일함으로 보내기</Title>
        <ErrorNotice message="공유한 것을 읽지 못했습니다. 보낸 앱에서 다시 공유해 주세요." />
        <Button label="처음 화면으로" variant="secondary" onPress={() => router.replace('/')} full />
      </Screen>
    );
  }

  if (!user) {
    return (
      <Screen>
        <View style={{ gap: spacing.sm }}>
          <Title>내 파일함으로 보내기</Title>
          <Subtitle>먼저 서버에 들어가야 보낼 수 있습니다. 들어간 뒤 보낸 앱에서 다시 공유해 주세요.</Subtitle>
        </View>
        <Caption>PC 화면의 「내 기기 연결」 QR 을 폰 카메라로 찍으면 주소와 비밀번호 없이 들어옵니다.</Caption>
        <Button label="처음 화면으로" onPress={() => router.replace('/')} full />
      </Screen>
    );
  }

  if (error) {
    return (
      <Screen>
        <Title>내 파일함으로 보내기</Title>
        <ErrorNotice message={error} />
        <Button label="저장소 목록으로" variant="secondary" onPress={() => router.replace('/repos')} full />
      </Screen>
    );
  }

  return (
    <View style={{ flex: 1, justifyContent: 'center' }}>
      <Loading label={payload.text ? '메모 보내는 중…' : '내 파일함으로 보내는 중…'} />
    </View>
  );
}
