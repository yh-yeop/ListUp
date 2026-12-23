import * as Clipboard from 'expo-clipboard';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform, RefreshControl, Share, View } from 'react-native';
import {
  ROLE_DESCRIPTION,
  ROLE_LABEL,
  formatInviteCode,
  formatDateTime,
  formatRelativeTime,
  hasRole,
  type Invite,
  type RepoSummary,
} from '@listup/shared';
import {
  Badge,
  Body,
  Button,
  Caption,
  Card,
  Chip,
  ChipGroup,
  Divider,
  EmptyState,
  ErrorNotice,
  Loading,
  Row,
  Screen,
  Subtitle,
  Title,
} from '../../../src/components/ui';
import { QrCode } from '../../../src/components/QrCode';
import { RepoNav } from '../../../src/components/RepoNav';
import { ApiError, api } from '../../../src/api/client';
import { confirmAction, notifyError, notifySuccess } from '../../../src/lib/dialogs';
import { isOwnHostUrl, shareableHostUrl, useHostStatus } from '../../../src/lib/desktop';
import { inviteLinkFor, isLocalNetworkAddress } from '../../../src/lib/invite-link';
import { EXPIRY_OPTIONS, INVITE_ROLES, USE_OPTIONS, useInvitePrefs } from '../../../src/lib/invite-prefs';
import { showToast } from '../../../src/lib/toast';
import { useAsync } from '../../../src/lib/useAsync';
import { useAuth } from '../../../src/state/auth';
import { serverUrl } from '../../../src/state/servers';
import { fontSize, monoFont, spacing, useTheme } from '../../../src/theme';

/** 방금 만든 초대 줄을 강조해 두는 시간 — 목록에 그 줄이 보인 뒤부터 센다. */
const FRESH_MS = 8000;

export default function InvitesScreen() {
  const { repoId } = useLocalSearchParams<{ repoId: string }>();
  const { colors } = useTheme();
  const { user, activeServer } = useAuth();
  // 권한 · 기간 · 횟수는 마지막으로 만든 초대의 것을 기기에 기억해 두고 거기서 시작한다(lib/invite-prefs.ts).
  const invitePrefs = useInvitePrefs();
  const { role, expiryDays, maxUses } = invitePrefs.prefs;
  const [creating, setCreating] = useState(false);
  /** 방금 만든 초대 — 여러 개 사이에서 어느 줄이 새것인지 잠깐 강조한다. */
  const [fresh, setFresh] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  /** QR 을 펼친 초대. PC 화면에 띄워 두면 받는 사람이 폰 카메라로 찍어 바로 연다. */
  const [qrFor, setQrFor] = useState<string | null>(null);
  /** 더 쓸 수 없는 초대를 펼쳤는지. */
  const [pastOpen, setPastOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const state = useAsync<{ repo: RepoSummary; invites: Invite[] }>(async () => {
    const { repo } = await api.getRepo(repoId);
    if (!hasRole(repo.role, 'editor')) return { repo, invites: [] };
    const { invites } = await api.listInvites(repoId);
    return { repo, invites };
  }, [repoId]);

  const repo = state.data?.repo;
  const canInvite = hasRole(repo?.role, 'editor');
  // 회수는 서버 규칙대로 발급자 본인 또는 소유자만.
  const canRevoke = (invite: Invite) => invite.createdBy === user?.id || repo?.role === 'owner';

  // 강조는 새 줄이 목록에 보인 뒤부터 센다 — 느린 연결에서 목록이 오기 전에 꺼지지 않게(파일 화면의 찾은 줄 강조와 같다).
  const freshListed = fresh !== null && !!state.data?.invites.some((invite) => invite.id === fresh);
  useEffect(() => {
    if (!freshListed) return;
    const timer = setTimeout(() => setFresh(null), FRESH_MS);
    return () => clearTimeout(timer);
  }, [fresh, freshListed]);

  async function create() {
    // 기억한 설정을 읽기 전에 만들면 화면에 보이는 것과 다른(기본값) 초대가 나간다.
    if (creating || !invitePrefs.loaded) return;
    setCreating(true);
    setError(null);
    try {
      const { invite } = await api.createInvite(repoId, { role, expiresInDays: expiryDays, maxUses });
      // 실제로 만든 설정만 기억한다 — 칩을 눌러 보기만 한 것은 다음 기본값이 되지 않는다.
      invitePrefs.remember({ role, expiryDays, maxUses });
      setFresh(invite.id);
      // 폼이 길어 폰에서는 새 초대가 화면 아래 목록에 생긴 것이 안 보인다 — 만들었다고 알리고, 다음에 할 일(링크 복사)을
      // 바로 누르게 한다. 자동 복사가 아닌 것은 네트워크 응답 뒤라 브라우저가 사용자 동작으로 쳐 주지 않을 수 있어서다.
      // notifyWithAction 은 info 색 고정이라 해낸 일 색(success)으로 직접 띄운다.
      // 버튼 이름은 목록의 「링크 복사」를 품지 않게 짓는다 — 이름으로 찾는 e2e 가 둘에 걸리지 않게.
      showToast({
        title: '초대 코드를 만들었습니다.',
        message: `${ROLE_LABEL[invite.role]} 권한 · ${formatInviteCode(invite.code)}`,
        tone: 'success',
        action: { label: '링크 바로 복사', onPress: () => void copyLink(invite) },
      });
      // 새 목록이 올 때까지 버튼을 잠가 둔다 — 그 사이 다시 누르면 코드가 하나 더 생긴다.
      await state.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '초대 코드를 만들지 못했습니다.');
    } finally {
      setCreating(false);
    }
  }

  // 초대 링크는 지금 이 서버에 들어온 주소로 만든다. PC 앱에서 자기 PC 서버(localhost)에 들어와 있으면
  // 받는 사람에게는 localhost 가 그 사람 기기라, 공개 주소(없으면 공유기 안 주소)로 만든다.
  const hostStatus = useHostStatus();
  const activeUrl = activeServer ? serverUrl(activeServer) : '';
  const linkBase =
    hostStatus && activeUrl && isOwnHostUrl(activeUrl, hostStatus)
      ? (shareableHostUrl(hostStatus) ?? activeUrl)
      : activeUrl;
  const linkFor = (invite: Invite) => inviteLinkFor(linkBase, invite.code);
  const localOnly = isLocalNetworkAddress(inviteLinkFor(linkBase, 'code'));
  const LOCAL_WARNING =
    '이 링크의 주소는 같은 공유기(네트워크) 안에서만 열립니다. 밖에 있는 사람에게는 서버를 터널 주소나 고정 주소로 연 뒤 그 주소로 들어와 링크를 만드세요.';

  async function copy(invite: Invite) {
    await Clipboard.setStringAsync(formatInviteCode(invite.code));
    notifySuccess('초대 코드를 복사했습니다.', '받는 분에게 코드와 서버 주소를 함께 전달해 주세요.');
  }

  /** 링크 하나에 서버 주소와 코드가 함께 — 받는 사람은 누르기만 하면 된다. */
  async function copyLink(invite: Invite) {
    const link = linkFor(invite);
    await Clipboard.setStringAsync(link);
    notifySuccess('초대 링크를 복사했습니다.', localOnly ? LOCAL_WARNING : '받는 분이 링크를 누르면 가입·로그인 뒤 바로 참여합니다.');
  }

  async function shareLink(invite: Invite) {
    const link = linkFor(invite);
    if (localOnly) {
      const ok = await confirmAction({ title: '같은 네트워크에서만 열리는 링크입니다', message: LOCAL_WARNING, confirmLabel: '그래도 공유' });
      if (!ok) return;
    }
    await Share.share({ message: inviteMessage(invite, link) });
  }

  /** 공유할 때 붙이는 문구 — 어떤 저장소에 어떤 권한으로, 언제까지, 앱 없이 여는 법까지. */
  function inviteMessage(invite: Invite, link: string): string {
    const until = invite.expiresAt === null ? '' : ` (${formatDateTime(invite.expiresAt)}까지)`;
    return [
      `ListUp 저장소 '${repo?.name ?? ''}' 에 ${ROLE_LABEL[invite.role]} 권한으로 초대합니다${until}.`,
      link,
      '링크를 열면 어떤 저장소인지 먼저 보이고, 가입하거나 로그인하면 바로 참여합니다. 앱이 없어도 브라우저에서 그대로 쓸 수 있습니다.',
    ].join('\n');
  }

  async function revoke(invite: Invite) {
    const ok = await confirmAction({
      title: '이 초대 코드를 회수할까요?',
      message: '이미 참여한 사람은 그대로 남고, 앞으로 이 코드로는 들어올 수 없습니다.',
      confirmLabel: '회수',
      destructive: true,
    });
    if (!ok) return;
    setRevoking(invite.id);
    try {
      await api.revokeInvite(invite.id);
      notifySuccess('초대 코드를 회수했습니다.');
      // 새 목록이 올 때까지 로딩을 풀지 않는다 — 풀면 이미 회수한 옛 줄의 「회수」가 잠깐 되살아난다.
      await state.refresh();
    } catch (err) {
      notifyError(err instanceof ApiError ? err.message : '회수하지 못했습니다.');
    } finally {
      setRevoking(null);
    }
  }

  const invites = state.data?.invites ?? [];
  const active = invites.filter((invite) => invite.active);
  const past = invites.filter((invite) => !invite.active);

  function renderInvite(invite: Invite, index: number) {
    const code = formatInviteCode(invite.code);
    /** 초대마다 같은 버튼이 되풀이된다 — 듣는 사람도 어느 코드의 것인지 알게. */
    const named = (label: string) => ({ label, accessibilityLabel: `${label}, ${code}` });
    return (
      <View key={invite.id}>
        {index > 0 ? <Divider /> : null}
        <View
          style={{
            padding: spacing.lg,
            gap: spacing.sm,
            backgroundColor: invite.id === fresh ? colors.accentSoft : undefined,
          }}
        >
          <Row style={{ justifyContent: 'space-between' }}>
            <Body
              style={{
                fontFamily: monoFont,
                fontSize: fontSize.lg,
                letterSpacing: 1,
              }}
            >
              {code}
            </Body>
            <Row gap={spacing.sm}>
              {invite.id === fresh ? <Badge label="방금 만듦" tone="accent" /> : null}
              <Badge
                label={invite.active ? '사용 가능' : '사용 불가'}
                tone={invite.active ? 'success' : 'neutral'}
              />
            </Row>
          </Row>

          <Row gap={spacing.md} wrap>
            <Caption>{ROLE_LABEL[invite.role]} 권한</Caption>
            <Caption>
              {invite.maxUses === null
                ? `${invite.useCount}명 참여`
                : `${invite.useCount}/${invite.maxUses}명 참여`}
            </Caption>
            <Caption>
              {invite.revokedAt !== null
                ? '회수됨'
                : invite.maxUses !== null && invite.useCount >= invite.maxUses
                  ? '횟수 모두 사용'
                  : !invite.active && (invite.expiresAt === null || invite.expiresAt > Date.now())
                    ? '발급자 권한 없음'
                    : invite.expiresAt === null
                      ? '기한 없음'
                      : invite.expiresAt <= Date.now()
                        ? '만료됨'
                        : `${formatDateTime(invite.expiresAt)}까지`}
            </Caption>
            <Caption>{formatRelativeTime(invite.createdAt)} 생성</Caption>
          </Row>

          {invite.active ? (
            <Caption numberOfLines={1} style={{ fontFamily: monoFont }}>
              {linkFor(invite)}
            </Caption>
          ) : null}

          <Row gap={spacing.sm} wrap>
            {invite.active ? (
              <Button
                {...named('링크 복사')}
                icon="link-outline"
                compact
                onPress={() => void copyLink(invite)}
              />
            ) : null}
            {invite.active && Platform.OS !== 'web' ? (
              <Button
                {...named('공유')}
                icon="share-social-outline"
                variant="secondary"
                compact
                onPress={() => void shareLink(invite)}
              />
            ) : null}
            {invite.active ? (
              <Button
                {...named(qrFor === invite.id ? 'QR 닫기' : 'QR 코드')}
                expanded={qrFor === invite.id}
                icon="qr-code-outline"
                variant="secondary"
                compact
                onPress={() => setQrFor((prev) => (prev === invite.id ? null : invite.id))}
              />
            ) : null}
            {invite.active ? (
              <Button
                {...named('코드 복사')}
                icon="copy-outline"
                variant="secondary"
                compact
                onPress={() => void copy(invite)}
              />
            ) : null}
            {invite.revokedAt === null && canRevoke(invite) ? (
              <Button
                {...named('회수')}
                variant="ghost"
                compact
                loading={revoking === invite.id}
                onPress={() => void revoke(invite)}
              />
            ) : null}
          </Row>

          {invite.active && qrFor === invite.id ? (
            <View style={{ alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm }}>
              <QrCode value={linkFor(invite)} label={`${code} 초대 링크 QR 코드`} />
              <Caption style={{ textAlign: 'center' }}>
                {localOnly
                  ? '같은 공유기에 연결된 폰의 카메라로 찍으면 참여 링크가 열립니다.'
                  : '폰 카메라로 찍으면 참여 링크가 열립니다.'}
              </Caption>
            </View>
          ) : null}
        </View>
      </View>
    );
  }

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={state.refreshing}
          onRefresh={state.refresh}
          tintColor={colors.textMuted}
        />
      }
    >
      <Stack.Screen options={{ title: repo?.name ?? '초대' }} />
      <Title>초대</Title>
      <RepoNav repoId={repoId} openProposals={repo?.openProposalCount} />

      {state.loading && !state.data ? (
        <Loading />
      ) : state.error ? (
        <ErrorNotice message={state.error} onRetry={state.reload} />
      ) : !canInvite ? (
        <Card>
          <EmptyState
            icon="lock-closed-outline"
            title="초대는 편집 권한부터"
            description="초대 코드는 편집 권한이 있는 멤버만 만들 수 있습니다."
          />
        </Card>
      ) : (
        <>
          <Card style={{ gap: spacing.lg }}>
            <View style={{ gap: spacing.xs }}>
              <Body style={{ fontWeight: '600' }}>새 초대 코드 만들기</Body>
              <Subtitle style={{ fontSize: fontSize.sm }}>
                링크를 받은 사람은 누르기만 하면 가입·로그인 뒤 저장소에 참여합니다. 코드만 전할 때는 서버
                주소도 함께 알려 주세요.
              </Subtitle>
            </View>

            {/* 칩의 누르는 칸(TOUCH_MIN)이 보이는 알약보다 위아래로 커서, 제목과의 간격은 그 여백이 대신한다. */}
            <View>
              <Caption>참여 권한</Caption>
              <ChipGroup accessibilityLabel="참여 권한">
                {INVITE_ROLES.map((value) => (
                  <Chip
                    key={value}
                    label={ROLE_LABEL[value]}
                    active={role === value}
                    onPress={() => invitePrefs.change({ role: value })}
                  />
                ))}
              </ChipGroup>
              <Caption>{ROLE_DESCRIPTION[role]}</Caption>
            </View>

            <View>
              <Caption>유효 기간</Caption>
              <ChipGroup accessibilityLabel="유효 기간">
                {EXPIRY_OPTIONS.map((option) => (
                  <Chip
                    key={option.label}
                    label={option.label}
                    active={expiryDays === option.days}
                    onPress={() => invitePrefs.change({ expiryDays: option.days })}
                  />
                ))}
              </ChipGroup>
            </View>

            <View>
              <Caption>사용 가능 횟수</Caption>
              <ChipGroup accessibilityLabel="사용 가능 횟수">
                {USE_OPTIONS.map((option) => (
                  <Chip
                    key={option.label}
                    label={option.label}
                    active={maxUses === option.uses}
                    onPress={() => invitePrefs.change({ maxUses: option.uses })}
                  />
                ))}
              </ChipGroup>
            </View>

            {error ? <ErrorNotice message={error} /> : null}

            {/* 기억해 둔 설정이 기본값보다 넓을 수 있다(편집 · 기한 없음) — 모르고 그대로 만들지 않게 한 줄로 알린다. */}
            {invitePrefs.restored ? (
              <Caption>
                지난번에 만든 설정으로 시작합니다 — {ROLE_LABEL[role]} 권한 · 기간{' '}
                {EXPIRY_OPTIONS.find((option) => option.days === expiryDays)?.label} · 횟수{' '}
                {USE_OPTIONS.find((option) => option.uses === maxUses)?.label}
              </Caption>
            ) : null}

            <Button
              label="초대 코드 만들기"
              icon="key-outline"
              onPress={create}
              loading={creating}
              disabled={!invitePrefs.loaded}
              full
            />
          </Card>

          {active.length > 0 ? (
            <Card padded={false} style={{ paddingVertical: spacing.sm }}>{active.map(renderInvite)}</Card>
          ) : (
            <Card>
              <EmptyState
                icon="key-outline"
                title={past.length > 0 ? '지금 쓸 수 있는 초대가 없습니다' : '아직 만든 초대가 없습니다'}
                description="초대 코드를 만들어 전달하면, 받은 사람이 코드를 입력해 이 저장소에 참여할 수 있습니다."
              />
            </Card>
          )}

          {/* 더 쓸 수 없는 초대는 쌓이기만 한다 — 쓸 수 있는 것을 가리지 않게 접어 두고, 언제 왜 끝났는지는 펼쳐서 본다. */}
          {past.length > 0 ? (
            <View style={{ gap: spacing.sm }}>
              <Button
                label={`지난 초대 ${past.length}개`}
                accessibilityLabel={`지난 초대 ${past.length}개 ${pastOpen ? '접기' : '펼치기'}`}
                icon={pastOpen ? 'chevron-up' : 'chevron-down'}
                variant="ghost"
                compact
                expanded={pastOpen}
                onPress={() => setPastOpen((prev) => !prev)}
              />
              {pastOpen ? (
                <Card padded={false} style={{ paddingVertical: spacing.sm }}>{past.map(renderInvite)}</Card>
              ) : null}
            </View>
          ) : null}
        </>
      )}
    </Screen>
  );
}
