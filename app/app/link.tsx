import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { Linking, Platform, View } from 'react-native';
import { Body, Button, Caption, Card, ErrorNotice, Screen, Subtitle, Title } from '../src/components/ui';
import { IS_CLIENT_BUILD } from '../src/api/client';
import { desktopBridge } from '../src/lib/desktop';
import { notifySuccess } from '../src/lib/dialogs';
import { deviceAppLink, readDeviceLinkParams } from '../src/lib/pure/device-link';
import { useAuth } from '../src/state/auth';
import { describeUrl } from '../src/state/servers';
import { monoFont, spacing, useTheme } from '../src/theme';

/**
 * 기기 연결 — 다른 기기(PC)가 보여 준 QR 로 들어온다. `/link?code=…&alt=…`(서버가 준 웹)이나
 * `listup://link?server=…&code=…&alt=…`(설치한 앱). 로그인 전에도 열린다.
 *
 * 코드를 **저절로 쓰지 않는다** — 서버 주소를 보여 주고 한 번 누르게 한다. 저절로 쓰면 남이 보낸 링크 하나로
 * 그 사람의 계정에 들어가게 되고(내 파일이 남의 파일함으로 간다), 웹이 먼저 써 버리면 앱이 쓸 코드가 없다.
 */
export default function LinkScreen() {
  const { colors } = useTheme();
  const { loading, user, linkDevice } = useAuth();
  const raw = useLocalSearchParams<{ code?: string | string[]; server?: string | string[]; alt?: string | string[] }>();
  const params = useMemo(() => readDeviceLinkParams(raw), [raw]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 서버가 준 웹으로 열렸으면 주소에 서버가 없다 — 지금 보고 있는 곳이 서버다.
  const servedWeb = !IS_CLIENT_BUILD && Platform.OS === 'web';
  const shownServer = params.server ?? (servedWeb ? window.location.origin : null);
  // 브라우저로 열렸을 때만 「앱에서 열기」를 준다(PC 앱 창·설치한 앱 안에서는 뜻이 없다).
  const appLink =
    params.code && shownServer && Platform.OS === 'web' && !desktopBridge()
      ? deviceAppLink(shownServer, params.code, params.alts)
      : null;

  const connect = async () => {
    if (!params.code || busy) return;
    setBusy(true);
    setError(null);
    try {
      await linkDevice({ url: params.server, alts: params.alts, code: params.code });
      notifySuccess('기기를 연결했습니다.', '내 파일함을 엽니다.');
    } catch (err) {
      setError(err instanceof Error ? err.message : '기기를 연결하지 못했습니다.');
      setBusy(false);
    }
  };

  if (loading) return <Screen>{null}</Screen>;

  if (!params.code || !shownServer) {
    return (
      <Screen>
        <View style={{ gap: spacing.sm }}>
          <Title>기기 연결</Title>
        </View>
        <ErrorNotice message="연결 링크가 올바르지 않습니다. 연결할 기기에서 QR 을 새로 만들어 주세요." />
        <Button label="처음 화면으로" variant="secondary" onPress={() => router.replace('/')} full />
      </Screen>
    );
  }

  return (
    <Screen>
      <View style={{ gap: spacing.sm }}>
        <Title>기기 연결</Title>
        <Subtitle>QR 을 보여 준 기기와 같은 계정으로 이 기기를 연결합니다. 주소와 비밀번호를 넣지 않아도 됩니다.</Subtitle>
      </View>
      {error ? <ErrorNotice message={error} /> : null}
      <Card style={{ gap: spacing.md }}>
        <View style={{ gap: spacing.xs }}>
          <Caption>연결할 서버</Caption>
          <Body style={{ fontFamily: monoFont, color: colors.text }}>{describeUrl(shownServer)}</Body>
        </View>
        <Caption>
          내가 방금 만든 QR 이 맞을 때만 연결하세요. 다른 사람이 보낸 링크라면 그 사람의 계정으로 들어가게 됩니다.
        </Caption>
        {user ? (
          <Caption>
            이 기기는 지금 {user.displayName} 계정으로 들어와 있습니다. 연결하면 QR 을 만든 계정으로 바뀝니다.
          </Caption>
        ) : null}
        <Button label="이 기기 연결" icon="link-outline" onPress={() => void connect()} loading={busy} full />
        {appLink ? (
          <>
            <Button
              label="ListUp 앱에서 열기"
              icon="phone-portrait-outline"
              variant="secondary"
              onPress={() => void Linking.openURL(appLink)}
              disabled={busy}
              full
            />
            <Caption>앱을 깔았다면 앱에서 여세요. 코드는 한 번만 쓸 수 있어, 여기서 연결하면 앱에서는 다시 쓸 수 없습니다.</Caption>
          </>
        ) : null}
        <Button label="처음 화면으로" variant="ghost" onPress={() => router.replace('/')} disabled={busy} full />
      </Card>
    </Screen>
  );
}
