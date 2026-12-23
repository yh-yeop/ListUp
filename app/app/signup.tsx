import { router } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, View } from 'react-native';
import { Button, Card, ErrorNotice, Field, Input, PasswordInput, Screen, Subtitle, Title } from '../src/components/ui';
import { ApiError, api, getServerLimits } from '../src/api/client';
import { RememberLogin } from '../src/components/RememberLogin';
import { credentialsSupported } from '../src/lib/credentials';
import { PendingInviteNote } from '../src/components/InviteSummary';
import { clearPendingInvite, isUnusableInviteStatus, markPendingInviteSeen, peekPendingInvite, setPendingInvite } from '../src/lib/invite-link';
import { asksForInvite, inviteCodeFrom } from '../src/lib/pure/invite-input';
import { useAsync } from '../src/lib/useAsync';
import { INVITE_CODE_LENGTH, LOGIN_ID_RULE, MAX_LOGIN_ID_LENGTH } from '@listup/shared';
import { useAuth } from '../src/state/auth';
import { serverUrl } from '../src/state/servers';
import { spacing } from '../src/theme';

export default function SignupScreen() {
  const { signup, activeServer } = useAuth();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [remember, setRemember] = useState(credentialsSupported);

  const server = activeServer ? serverUrl(activeServer) : null;
  /** 초대 링크로 들어와 들고 있는 코드. 여기서 적은 코드는 보내는 동안만 드므로 처음 값으로 가른다. */
  const [pending, setPending] = useState(() => peekPendingInvite(server));
  const limits = useAsync(getServerLimits, []);
  const [refused, setRefused] = useState(false);
  const [invite, setInvite] = useState('');
  const [inviteError, setInviteError] = useState<string | null>(null);
  const asksInvite = asksForInvite({ policy: limits.data?.signup ?? null, pending, refused });

  /** 초대를 받는 서버에 보낼 코드를 정한다. 쓸 수 없는 코드면 그 칸에 이유를 보이고 false. */
  async function prepareInvite(): Promise<boolean> {
    // 비워 두는 것은 막지 않는다 — 아직 계정이 없는 서버의 첫 가입은 초대 없이 받는다. 아니면 서버가 알려 준다.
    if (!pending && (!asksInvite || invite.trim() === '')) return true;
    if (pending && limits.data?.signup !== 'invite') return true;
    const code = pending ?? inviteCodeFrom(invite);
    if (!code) {
      setInviteError(`초대 코드는 ${INVITE_CODE_LENGTH}자입니다. 받은 코드나 링크를 그대로 붙여넣어 주세요.`);
      return false;
    }
    try {
      // 가입의 오류는 아이디 때문인지 초대 때문인지 가르기 어렵다 — 초대부터 확인해 그 칸에 바로 알린다.
      await api.previewInvite(code);
    } catch (err) {
      if (err instanceof ApiError && isUnusableInviteStatus(err.status)) {
        setInviteError(err.message);
        // 들고 온 초대가 그 사이 못 쓰게 됐다 — 새로 받은 것을 넣을 칸을 연다.
        if (pending) {
          clearPendingInvite();
          setPending(null);
        }
        return false;
      }
      // 연결·잠시 막힘 따위는 가입 요청이 같은 이유로 알려 준다.
    }
    // 가입 뒤 첫 화면이 이 코드로 참여를 이어 간다(api.signup 도 여기서 꺼내 보낸다). 가입하면서 이미 참여했으니
    // 다시 묻지 않고 바로 그 저장소를 연다.
    if (!pending) {
      setPendingInvite(code, server);
      markPendingInviteSeen(code);
    }
    return true;
  }

  const submit = async () => {
    if (busy) return;
    setError(null);
    setInviteError(null);

    if (password.length < 8) {
      setError('비밀번호는 8자 이상이어야 합니다.');
      return;
    }

    setBusy(true);
    try {
      if (!(await prepareInvite())) return;
      await signup(email.trim(), password, displayName.trim(), { remember });
      // index 가 저장소 목록으로 보낸다. 로그인·가입 화면은 스택에 남지 않는다.
      router.replace('/');
    } catch (err) {
      // 여기서 적은 코드는 도로 내려놓는다 — 고쳐 적을 수 있게.
      if (!pending) clearPendingInvite();
      if (err instanceof ApiError && err.status === 403) {
        // 초대가 있어야 하는 서버인데 없이 보냈다 — 칸을 열고(health 를 못 받았을 수 있다) 거기에 이유를.
        setRefused(true);
        setInviteError(err.message);
      } else setError(err instanceof ApiError ? err.message : '회원가입에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Screen>
        <View style={{ gap: spacing.sm }}>
          <Title>회원가입</Title>
          <Subtitle>만든 계정으로 모바일과 PC 어디서든 같은 저장소를 볼 수 있습니다.</Subtitle>
        </View>

        {pending ? <PendingInviteNote action="가입" /> : null}
        <Card style={{ gap: spacing.lg }}>
          <Field label="이름" hint="다른 참여자에게 보이는 이름입니다.">
            <Input
              value={displayName}
              onChangeText={setDisplayName}
              placeholder="홍길동"
              autoComplete="name"
            />
          </Field>
          <Field label="아이디" hint={`로그인할 때 씁니다. ${LOGIN_ID_RULE}. 이 서버에서만 쓰는 아이디입니다.`}>
            <Input
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="username"
              placeholder="예: hong"
              maxLength={MAX_LOGIN_ID_LENGTH}
            />
          </Field>
          <Field label="비밀번호" hint="8자 이상">
            <PasswordInput
              value={password}
              onChangeText={setPassword}
              autoComplete="new-password"
              onSubmitEditing={submit}
            />
          </Field>

          {asksInvite ? (
            <View style={{ gap: spacing.sm }}>
              <Field
                label="초대 코드 또는 링크"
                hint="초대받은 사람만 가입할 수 있는 서버입니다. 이 서버의 첫 계정을 만드는 중이면 비워 두세요."
              >
                <Input
                  value={invite}
                  onChangeText={(value) => {
                    setInvite(value);
                    setInviteError(null);
                  }}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="예: ABCDE-12345"
                  onSubmitEditing={submit}
                />
              </Field>
              {inviteError ? <ErrorNotice message={inviteError} /> : null}
            </View>
          ) : null}

          <RememberLogin value={remember} onChange={setRemember} />

          {error ? <ErrorNotice message={error} /> : null}

          <Button label="가입하고 시작하기" onPress={submit} loading={busy} full />
        </Card>
      </Screen>
    </KeyboardAvoidingView>
  );
}
