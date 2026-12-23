import * as Clipboard from 'expo-clipboard';
import { useEffect, useState } from 'react';
import { Image, Platform, View, useWindowDimensions } from 'react-native';
import { authHeaders } from '../api/client';
import { notifyError, notifySuccess } from '../lib/dialogs';
import { decodeText, type PreviewKind } from '../lib/pure/preview';
import { fontSize, monoFont, radius, spacing, useTheme } from '../theme';
import { Body, Button, Caption, Card, ErrorNotice, Loading } from './ui';

/** 그림 칸의 높이 — 창에서 머리글과 아래 버튼이 함께 보일 만큼 뺀다. */
const IMAGE_CHROME = 300;
const IMAGE_MIN_HEIGHT = 240;

type Loaded = { uri: string } | { text: string };

/**
 * 미리 보기의 내용 — 주소에서 받아 그림이나 글로 그린다. 저장소의 파일이든 제안에 담긴 파일이든 같다(부르는 쪽이 주소를 준다).
 * 다른 파일 · 새 버전으로 바뀌면 부르는 쪽이 key 를 바꿔 처음부터 다시 읽게 한다.
 */
export function PreviewBody({ url, name, kind }: { url: string; name: string; kind: PreviewKind }) {
  const { colors } = useTheme();
  const { height } = useWindowDimensions();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // 폰의 그림은 <Image> 가 로그인 헤더와 함께 직접 받는다. 웹의 <img> 는 헤더를 못 실어 받아서 blob 주소로 준다.
    if (kind === 'image' && Platform.OS !== 'web') {
      setLoaded({ uri: url });
      return;
    }
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setLoaded(null);
    void (async () => {
      try {
        const response = await fetch(url, { headers: authHeaders(), signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        if (kind === 'image') {
          const blob = await response.blob();
          if (controller.signal.aborted) return;
          objectUrl = URL.createObjectURL(blob);
          setLoaded({ uri: objectUrl });
          return;
        }
        const text = decodeText(new Uint8Array(await response.arrayBuffer()));
        if (controller.signal.aborted) return;
        if (text === null) setError('글자를 읽을 수 없는 파일입니다. 내려받아 열어 보세요.');
        else setLoaded({ text });
      } catch {
        if (!controller.signal.aborted) setError('파일을 불러오지 못했습니다.');
      }
    })();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, kind, attempt]);

  const retry = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };
  if (error) return <ErrorNotice message={error} onRetry={retry} />;
  if (!loaded) return <Loading label="미리 보기 불러오는 중…" />;

  if ('uri' in loaded) {
    return (
      <View style={{ backgroundColor: colors.surfaceAlt, borderRadius: radius.lg, overflow: 'hidden' }}>
        <Image
          key={attempt}
          source={Platform.OS === 'web' ? { uri: loaded.uri } : { uri: loaded.uri, headers: authHeaders() }}
          accessibilityLabel={`${name} 그림`}
          resizeMode="contain"
          onError={() => setError('그림을 보여 주지 못했습니다. 내려받아 열어 보세요.')}
          style={{ width: '100%', height: Math.max(IMAGE_MIN_HEIGHT, height - IMAGE_CHROME) }}
        />
      </View>
    );
  }

  const copy = async () => {
    try {
      await Clipboard.setStringAsync(loaded.text);
      notifySuccess('글 전체를 복사했습니다.');
    } catch {
      notifyError('복사하지 못했습니다.');
    }
  };
  if (loaded.text === '') return <Card><Caption>빈 파일입니다.</Caption></Card>;
  return (
    <Card style={{ gap: spacing.md }}>
      <Body selectable style={{ fontFamily: monoFont, fontSize: fontSize.sm, lineHeight: 20 }}>
        {loaded.text}
      </Body>
      <Button label="글 전체 복사" icon="copy-outline" variant="secondary" compact onPress={() => void copy()} />
    </Card>
  );
}
