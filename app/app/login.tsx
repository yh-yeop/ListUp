import { Ionicons } from '@expo/vector-icons';
import { Link, router } from 'expo-router';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, View } from 'react-native';
import {
  Body,
  Button,
  Caption,
  Card,
  ErrorNotice,
  Field,
  Input,
  Notice,
  PasswordInput,
  Screen,
  Subtitle,
  Title,
} from '../src/components/ui';
import { RememberLogin } from '../src/components/RememberLogin';
import { clearAccountNotice, useAccountNotice } from '../src/lib/account-notice';
import { credentialsSupported, loadLogin } from '../src/lib/credentials';
import { PendingInviteNote } from '../src/components/InviteSummary';
import { useAuth } from '../src/state/auth';
import { ApiError, IS_CLIENT_BUILD } from '../src/api/client';
import { takeSignupRequest } from '../src/components/HostCard';
import { openServerList } from '../src/lib/server-list';
import { serverTitle } from '../src/state/servers';
import { fontSize, radius, spacing, useTheme } from '../src/theme';

export default function LoginScreen() {
  const { login, activeServer, servers } = useAuth();
  const { colors } = useTheme();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [remember, setRemember] = useState(credentialsSupported);
  /** 아이디·비밀번호가 틀렸다(401) — 오류 아래에 되찾는 길을 바로 보인다. */
  const [wrongCredentials, setWrongCredentials] = useState(false);
  /** 너무 많이 틀려 서버가 막았다(429) — 풀릴 때까지 남은 초를 세고 그동안 버튼을 막는다. */
  const [lockedFor, setLockedFor] = useState(0);
  useEffect(() => {
    if (lockedFor <= 0) return;
    const timer = setTimeout(() => setLockedFor((left) => Math.max(0, left - 1)), 1000);
    return () => clearTimeout(timer);
  }, [lockedFor]);
  // 401 로 로그인이 끊겨 여기로 왔으면 이유를 알린다. 화면을 떠나면 끝낸다(다른 서버의 로그인 화면에 남지 않게).
  const sessionEnded = useAccountNotice('session-ended');
  useEffect(() => () => clearAccountNotice('session-ended'), []);

  // 이 서버에 저장된 계정이 있으면 채워 둔다. 직접 로그아웃했거나 비밀번호가 바뀌어 자동 로그인이
  // 안 된 경우, 여기서 한 번 누르면 된다. 비밀번호가 지워진 경우(바뀌었음)는 이메일만 채운다.
  // PC 앱 "들어가서 내 계정 만들기"로 왔으면 가입 화면을 이어서 연다(로그인 화면은 그 밑에 남는다).
  useEffect(() => {
    if (takeSignupRequest()) router.push('/signup');
  }, []);

  const activeId = activeServer?.id;
  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    void loadLogin(activeId).then((saved) => {
      if (cancelled || !saved) return;
      setEmail(saved.email);
      setPassword(saved.password ?? '');
      setRemember(true);
    });
    return () => {
      cancelled = true;
    };
  }, [activeId]);

  const submit = async () => {
    if (busy || lockedFor > 0) return;
    setError(null);
    setWrongCredentials(false);
    setBusy(true);
    try {
      await login(email.trim(), password, { remember });
      // index 가 로그인 여부를 보고 저장소 목록으로 보낸다. 로그인 화면은 스택에 남지 않는다.
      router.replace('/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '로그인에 실패했습니다.');
      setWrongCredentials(err instanceof ApiError && err.status === 401);
      if (err instanceof ApiError && err.status === 429) {
        const seconds = (err.details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
        setLockedFor(typeof seconds === 'number' && seconds > 0 ? Math.ceil(seconds) : 60);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Screen>
        <View style={{ flex: 1, justifyContent: 'center', gap: spacing.xl, paddingTop: spacing.xxl }}>
          <View style={{ gap: spacing.sm, alignItems: 'center' }}>
            <View
              style={{
                width: 60,
                height: 60,
                borderRadius: radius.lg,
                backgroundColor: colors.accent,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Ionicons name="folder-open" size={30} color={colors.accentText} />
            </View>
            <Title>ListUp</Title>
            <Subtitle style={{ textAlign: 'center' }}>
              초대 코드로 참여하는 파일 공유 협업 공간
            </Subtitle>
          </View>

          {sessionEnded ? (
            <Notice tone="warning" icon="log-out-outline" title="로그인이 끊겼습니다">
              비밀번호가 바뀌었거나, 다른 기기에서 「다른 기기 모두 로그아웃」을 눌렀거나, 로그인한 지 오래돼 만료됐을 수
              있습니다. 다시 로그인해 주세요.
            </Notice>
          ) : null}

          <PendingInviteNote action="로그인" />
          <Card style={{ gap: spacing.lg }}>
            <Field label="아이디" hint="예전에 이메일로 가입했다면 그 이메일을 넣으세요.">
              <Input
                value={email}
                onChangeText={setEmail}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="username"
                placeholder="아이디"
                onSubmitEditing={submit}
              />
            </Field>
            <Field label="비밀번호">
              <PasswordInput
                value={password}
                onChangeText={setPassword}
                autoComplete="current-password"
                placeholder="8자 이상"
                onSubmitEditing={submit}
              />
            </Field>

            <RememberLogin value={remember} onChange={setRemember} />

            {error ? <ErrorNotice message={error} /> : null}
            {wrongCredentials ? (
              <Caption>
                아이디는 대소문자를 가리지 않습니다. 예전에 이메일로 가입했다면 그 이메일이 아이디입니다. 기억나지 않으면
                아래에서 찾을 수 있습니다.
              </Caption>
            ) : null}

            {lockedFor > 0 ? (
              <Caption>
                {lockedFor}초 뒤에 다시 시도할 수 있습니다. 같은 곳에서 여러 번 틀리면 계정을 지키려고 잠시 막습니다(재설정 코드
                입력도 같이 막힙니다).
              </Caption>
            ) : null}
            <Button label="로그인" onPress={submit} loading={busy} disabled={lockedFor > 0} full />

            <View style={{ flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap', gap: spacing.lg }}>
              <Pressable
                onPress={() =>
                  router.push({ pathname: '/reset-password', params: email.trim() ? { email: email.trim() } : {} })
                }
                accessibilityRole="link"
                hitSlop={12}
              >
                <Body muted style={{ fontSize: fontSize.sm }}>
                  비밀번호를 잊었나요?
                </Body>
              </Pressable>
              <Pressable onPress={() => router.push('/forgot-id')} accessibilityRole="link" hitSlop={12}>
                <Body muted style={{ fontSize: fontSize.sm }}>
                  아이디를 잊었나요?
                </Body>
              </Pressable>
            </View>

            <View style={{ flexDirection: 'row', justifyContent: 'center', gap: spacing.xs }}>
              <Body muted>계정이 없으신가요?</Body>
              <Link href="/signup" style={{ color: colors.accent, fontWeight: '600' }}>
                회원가입
              </Link>
            </View>
          </Card>

          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              justifyContent: 'center',
              gap: spacing.xs,
            }}
          >
            <Body muted style={{ fontSize: fontSize.xs }}>
              서버: {activeServer ? serverTitle(activeServer) : '고르지 않음'}
            </Body>
            <Pressable onPress={openServerList} accessibilityRole="link" hitSlop={12}>
              <Body style={{ color: colors.accent, fontSize: fontSize.xs, fontWeight: '600' }}>
                {IS_CLIENT_BUILD || servers.length > 1 ? '다른 서버' : '바꾸기'}
              </Body>
            </Pressable>
          </View>

          <Pressable onPress={() => router.push('/help')} accessibilityRole="link" hitSlop={12} style={{ alignSelf: 'center' }}>
            <Body style={{ color: colors.accent, fontSize: fontSize.sm, fontWeight: '600' }}>처음이세요? ListUp 사용법</Body>
          </Pressable>
        </View>
      </Screen>
    </KeyboardAvoidingView>
  );
}
