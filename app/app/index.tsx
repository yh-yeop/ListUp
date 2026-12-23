import { Redirect, type Href } from 'expo-router';
import { View } from 'react-native';
import { Loading } from '../src/components/ui';
import { peekPendingInvite } from '../src/lib/invite-link';
import { peekLanding } from '../src/lib/landing';
import { peekPendingLink } from '../src/lib/pure/pending-link';
import { useAuth } from '../src/state/auth';
import { serverUrl } from '../src/state/servers';
import { useTheme } from '../src/theme';

/**
 * 저장된 토큰을 확인한 뒤 저장소 목록이나 로그인 화면으로 보낸다.
 * 앱을 열었을 때 어느 서버에도 로그인돼 있지 않고 서버가 여럿이면, 어느 서버로 들어갈지부터
 * 고르게 한다. 서버를 고른 뒤나 한 서버에서 로그아웃한 뒤에는 그 서버의 로그인 화면으로 간다.
 */
export default function Index() {
  const { user, loading, startAtServerList, activeServer } = useAuth();
  const { colors } = useTheme();

  if (loading) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', backgroundColor: colors.bg }}>
        <Loading label="ListUp 시작하는 중…" />
      </View>
    );
  }

  if (user) {
    // 초대 링크로 들어와 로그인·가입했다면 참여 화면으로 돌아간다(그 초대를 낸 서버에 들어왔을 때만).
    const pending = peekPendingInvite(activeServer ? serverUrl(activeServer) : null);
    if (pending) return <Redirect href={`/join?code=${encodeURIComponent(pending)}`} />;
    // 기기 연결·공유로 들어왔으면 내 파일함부터 연다(lib/landing.ts). 그 화면이 표시를 지운다.
    if (peekLanding() === 'inbox') return <Redirect href="/inbox" />;
    // 로그인 전에 저장소·제안 주소로 들어왔으면 그리로. 도착하면 _layout 이 지운다(한 번만).
    const link = peekPendingLink(activeServer ? serverUrl(activeServer) : null);
    if (link) return <Redirect href={link as Href} />;
    return <Redirect href="/repos" />;
  }
  return <Redirect href={startAtServerList ? '/servers' : '/login'} />;
}
