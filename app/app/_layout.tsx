import { Stack, router, usePathname, type Href } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef } from 'react';
import { Platform, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { CrashScreen } from '../src/components/CrashScreen';
import { HeaderHome } from '../src/components/HeaderHome';
import { TelemetryConsent } from '../src/components/TelemetryConsent';
import { ToastHost } from '../src/components/Toast';
import { TransferHost } from '../src/components/TransferHost';
import { Loading } from '../src/components/ui';
import { useDesktopLinks } from '../src/lib/desktop';
import { clearPendingLink, setPendingLink } from '../src/lib/pure/pending-link';
import { initTelemetry } from '../src/lib/telemetry';
import { suggestUpdateOnce } from '../src/lib/updates';
import { AuthProvider, useAuth } from '../src/state/auth';
import { serverUrl } from '../src/state/servers';
import { useTheme } from '../src/theme';

/** 화면을 그리다 난 오류 — expo-router 가 흰 화면 대신 이것을 그린다. */
export { CrashScreen as ErrorBoundary };

/** 이 창을 연 주소(웹·PC 앱). 보호 라우트가 첫 화면으로 돌려보내면 주소창에서 사라지므로 먼저 적어 둔다. */
const openedAt = Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.pathname + window.location.search : null;

const openRoute = (route: string) => router.push(route as Href);

/**
 * 저장된 토큰을 확인하는 동안에는 Stack 을 아직 그리지 않는다 — 화면이 먼저 뜨면
 * 토큰 복원 전에 요청이 나가 401 을 받는다. 확인이 끝나면 로그인 여부에 따라
 * 보호 라우트가 들어갈 수 있는 화면을 정한다. 로그아웃 상태에서 보호 화면 주소로
 * 들어오거나 세션이 끊기면 index 로 돌아가고, index 가 로그인 화면으로 보낸다.
 *
 * 서버에 새로 들어가면(serverGeneration) 스택을 비우고 index 로 보낸다. 서버 목록은 늘 스택
 * 맨 아래에서 열리므로(lib/server-list.ts) 비우면 목록만 남고, 보호 라우트와 엇갈리지 않는다.
 * 이동을 화면이 아니라 여기서 하는 이유는, 전환하는 동안 로딩 화면을 보이느라 Stack 이
 * 내려가 화면의 상태가 사라지기 때문이다.
 */
function RootNavigator() {
  const { user, loading, entering, serverGeneration, activeServer } = useAuth();
  const { colors } = useTheme();
  const pathname = usePathname();

  // 로그인하지 않은 채 저장소·제안 주소로 들어왔으면 들고 있다가 로그인한 뒤 연다(app/index.tsx). 여는 때 한 번만 본다 —
  // 쓰다가 로그아웃한 것은 돌아갈 뜻이 아니다.
  const openedChecked = useRef(false);
  useEffect(() => {
    if (loading || openedChecked.current) return;
    openedChecked.current = true;
    if (!user) setPendingLink(openedAt, activeServer ? serverUrl(activeServer) : null);
  }, [loading, user, activeServer]);

  // 로그인해서 어딘가에 도착했으면 끝난 일이다 — 남겨 두면 다음 로그인 때 엉뚱하게 그리로 간다. 첫 화면은 한 번 더
  // 그려질 수 있어 거기서 지우지 않는다.
  useEffect(() => {
    if (user && /^\/(repos|repo|proposal)(\/|$)/.test(pathname)) clearPendingLink();
  }, [user, pathname]);

  // 설치형 클라이언트는 앱을 열 때 새 버전이 있는지 보고, 있으면 한 번 제안한다.
  useEffect(() => {
    if (!loading) void suggestUpdateOnce();
  }, [loading]);

  useEffect(() => {
    if (serverGeneration === 0) return;
    if (router.canDismiss()) router.dismissAll();
    router.replace('/');
  }, [serverGeneration]);

  // 서버 전환이 스택을 비운 뒤에 열리게 위의 효과보다 뒤에 둔다.
  useDesktopLinks(!loading, openRoute);

  if (loading) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', backgroundColor: colors.bg }}>
        <Loading label={entering ? '서버에 들어가는 중…' : 'ListUp 시작하는 중…'} />
      </View>
    );
  }

  return (
    <Stack
      screenOptions={({ navigation, route }) => ({
        headerStyle: { backgroundColor: colors.surface },
        headerTintColor: colors.text,
        headerTitleStyle: { fontWeight: '600' },
        headerShadowVisible: false,
        contentStyle: { backgroundColor: colors.bg },
        // 새로고침·북마크·링크로 바로 들어오면 돌아갈 화면이 없어 뒤로 버튼도 없다 — 그때만 위 화면으로 가는 버튼을 둔다.
        headerLeft: navigation.canGoBack()
          ? undefined
          : () => <HeaderHome routeName={route.name} repoId={(route.params as { repoId?: string } | undefined)?.repoId} />,
      })}
    >
      {/* 로그인 전후 모두 접근하는 화면 */}
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="servers" options={{ title: '서버', headerLeft: undefined }} />
      <Stack.Screen name="server" options={{ title: '서버 추가' }} />
      {/* PC 앱 — 이 PC 에서 연 서버 */}
      <Stack.Screen name="host" options={{ title: '이 PC 서버' }} />
      {/* 초대 링크는 로그인 전에도 연다 — 코드를 들고 로그인·가입으로 보낸다. */}
      <Stack.Screen name="join" options={{ title: '초대 코드로 참여' }} />
      {/* 기기 연결 링크(QR)도 로그인 전에 연다 — 이 화면이 로그인을 대신한다. */}
      <Stack.Screen name="link" options={{ title: '기기 연결' }} />
      {/* 안드로이드 「공유」로 들어오는 화면 — 로그인 전이면 먼저 들어오라고 안내한다. */}
      <Stack.Screen name="share" options={{ title: '내 파일함으로 보내기' }} />
      {/* 도움말·연결 문제 해결 — 막혔을 때 들어오는 곳이라 로그인과 무관하게 연다. */}
      <Stack.Screen name="help" options={{ title: '사용법' }} />
      <Stack.Screen name="troubleshoot" options={{ title: '연결 문제 해결' }} />
      {/* 실행 기록(내부 분석용, 사용자가 동의했을 때만) 설정 — 첫 화면인 서버 목록에서도 연다. */}
      <Stack.Screen name="telemetry" options={{ title: '실행 기록' }} />

      {/* 로그인 전에만 */}
      <Stack.Protected guard={!user}>
        <Stack.Screen name="login" options={{ headerShown: false }} />
        <Stack.Screen name="signup" options={{ title: '회원가입' }} />
        <Stack.Screen name="reset-password" options={{ title: '비밀번호 재설정' }} />
        <Stack.Screen name="forgot-id" options={{ title: '아이디 찾기' }} />
      </Stack.Protected>

      {/* 로그인 후에만 */}
      <Stack.Protected guard={!!user}>
        <Stack.Screen name="repos" options={{ title: 'ListUp', headerLeft: undefined }} />
        <Stack.Screen name="settings" options={{ title: '내 정보' }} />
        <Stack.Screen name="my-proposals" options={{ title: '내 제안' }} />
        <Stack.Screen name="link-device" options={{ title: '내 기기 연결' }} />
        <Stack.Screen name="inbox" options={{ title: '내 파일함' }} />
        <Stack.Screen name="repo/[repoId]/index" />
        <Stack.Screen name="repo/[repoId]/proposals" />
        <Stack.Screen name="repo/[repoId]/members" />
        <Stack.Screen name="repo/[repoId]/invites" />
        <Stack.Screen name="repo/[repoId]/history" />
        <Stack.Screen name="repo/[repoId]/new-proposal" />
        <Stack.Screen name="repo/[repoId]/compare" />
        <Stack.Screen name="repo/[repoId]/versions" />
        <Stack.Screen name="repo/[repoId]/preview" />
        <Stack.Screen name="repo/[repoId]/trash" />
        <Stack.Screen name="repo/[repoId]/activity" />
        <Stack.Screen name="proposal/[proposalId]" />
      </Stack.Protected>
    </Stack>
  );
}

/** 실행 기록 동의 — 처음 실행할 때 한 번 묻는다. 시작 화면(토큰 확인) 위에는 띄우지 않는다. */
function TelemetryConsentAfterLoading() {
  const { loading } = useAuth();
  return loading ? null : <TelemetryConsent />;
}

export default function RootLayout() {
  const { dark } = useTheme();

  // 실행 기록 — 동의한 기기에서만 수집을 시작한다(동의 전에는 아무것도 기록하지 않는다). lib/telemetry.ts
  useEffect(() => initTelemetry(), []);

  return (
    <SafeAreaProvider>
      <AuthProvider>
        <StatusBar style={dark ? 'light' : 'dark'} />
        <View style={{ flex: 1 }}>
          <RootNavigator />
          {/* 진행 중인 전송 카드와 안내 토스트 — 스택 위에 떠서 화면을 옮겨도 남는다. 토스트는 카드 위로 쌓인다. */}
          <TransferHost>
            <ToastHost />
          </TransferHost>
          <TelemetryConsentAfterLoading />
        </View>
      </AuthProvider>
    </SafeAreaProvider>
  );
}
