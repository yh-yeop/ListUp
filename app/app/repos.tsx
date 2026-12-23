import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack, router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, RefreshControl, View } from 'react-native';
import {
  INBOX_REPO_NAME,
  ROLE_LABEL,
  formatRelativeTime,
  type MyProposal,
  type RepoSummary,
} from '@listup/shared';
import {
  Badge,
  Body,
  Button,
  Caption,
  Card,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Loading,
  Row,
  Screen,
  Title,
} from '../src/components/ui';
import { ApiError, api, getServerLimits } from '../src/api/client';
import { inboxHasNew, inboxSeenKeyFor, readInboxSeen, type InboxSeen } from '../src/lib/inbox-seen';
import { REPO_SEARCH_MIN, searchRepos } from '../src/lib/search';
import { useAsync } from '../src/lib/useAsync';
import { useResumeRefresh } from '../src/lib/useResumeRefresh';
import { useAuth } from '../src/state/auth';
import { AccountNoticeCard } from '../src/components/AccountNoticeCard';
import { StorageUse } from '../src/components/StorageUse';
import { useKeyboardShortcuts } from '../src/lib/shortcuts';
import { TOUCH_MIN, fontSize, spacing, useTheme } from '../src/theme';

export default function ReposScreen() {
  const { colors } = useTheme();
  const { user, activeServer } = useAuth();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');

  const state = useAsync(async () => (await api.listRepos()).repos, []);
  // 내 제안은 곁들이는 안내라, 못 받으면(옛 서버의 404 포함) 조용히 숨긴다. 받은 적이 있으면 보던 것을 그대로 둔다 —
  // 다시 앞으로 왔을 때 연결이 잠깐 늦다고 줄이 사라지지 않게.
  const lastMine = useRef<MyProposal[] | null>(null);
  const mine = useAsync(async () => {
    try {
      lastMine.current = (await api.myProposals()).proposals;
    } catch {
      // 위 설명대로.
    }
    return lastMine.current;
  }, []);
  // 내 파일함(개인 저장소)은 맨 위 카드로 따로 보이고 아래 목록에서는 뺀다 — 찾기 · 빈 목록 안내도 나머지만 센다.
  const inbox = (state.data ?? []).find((repo) => repo.personal) ?? null;
  const repos = (state.data ?? []).filter((repo) => !repo.personal);
  const searchable = repos.length >= REPO_SEARCH_MIN;
  const shown = searchable ? searchRepos(repos, query) : repos;

  // 아직 만들지 않았어도 내 파일함이 있는 서버(API_LEVEL 8)면 카드를 보인다 — 누르면 /inbox 가 만든다.
  // 수준을 모르면(옛 서버 · 닿지 못함) 숨긴다.
  const limits = useAsync(getServerLimits, []);
  const inboxAvailable = inbox !== null || (limits.data?.apiLevel ?? 0) >= 8;

  // 이 기기가 내 파일함을 마지막으로 본 시각(lib/inbox-seen.ts) — 그 뒤에 바뀌었으면 카드에 「새로 옴」.
  // 목록을 새로 받을 때마다(내 파일함에 다녀온 뒤 포함) 다시 읽는다.
  const seenKey = inboxSeenKeyFor(activeServer?.id, user?.id, inbox?.id);
  const [inboxSeen, setInboxSeen] = useState<InboxSeen | null>(null);
  useEffect(() => {
    if (!seenKey) {
      setInboxSeen(null);
      return;
    }
    let cancelled = false;
    void readInboxSeen(seenKey).then((seen) => {
      if (!cancelled) setInboxSeen(seen);
    });
    return () => {
      cancelled = true;
    };
  }, [seenKey, state.data]);

  // 다른 화면에서 저장소를 만들거나 나간 뒤 돌아오면 목록을 갱신한다.
  // 처음 포커스는 useAsync 의 첫 요청과 겹치므로 건너뛴다.
  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      state.refresh();
      mine.refresh();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  useResumeRefresh(() => {
    void state.refreshQuietly();
    void mine.refreshQuietly();
  });

  // 웹·PC 앱 단축키 — 이 화면에서는 새로고침·사용법만.
  useKeyboardShortcuts((action) => {
    if (action === 'refresh') {
      state.refresh();
      mine.refresh();
      return true;
    }
    if (action === 'help') {
      router.push('/help');
      return true;
    }
    return false;
  });

  const submit = async () => {
    if (busy) return;
    setFormError(null);
    if (!name.trim()) {
      setFormError('저장소 이름을 입력해 주세요.');
      return;
    }
    setBusy(true);
    try {
      const { repo } = await api.createRepo({
        name: name.trim(),
        description: description.trim() || undefined,
      });
      setName('');
      setDescription('');
      setCreating(false);
      router.push(`/repo/${repo.id}`);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : '저장소를 만들지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={state.refreshing}
          onRefresh={() => {
            state.refresh();
            mine.refresh();
          }}
          tintColor={colors.textMuted}
        />
      }
    >
      <Stack.Screen
        options={{
          headerRight: () => (
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Pressable
                onPress={() => router.push('/help')}
                accessibilityRole="button"
                accessibilityLabel="사용법 열기"
                style={{ minWidth: TOUCH_MIN, minHeight: TOUCH_MIN, alignItems: 'center', justifyContent: 'center' }}
              >
                <Ionicons name="help-circle-outline" size={24} color={colors.textMuted} />
              </Pressable>
              <Pressable
                onPress={() => router.push('/settings')}
                accessibilityRole="button"
                accessibilityLabel="내 정보"
                style={{ minWidth: TOUCH_MIN, minHeight: TOUCH_MIN, alignItems: 'center', justifyContent: 'center' }}
              >
                <Ionicons name="person-circle-outline" size={24} color={colors.textMuted} />
              </Pressable>
            </View>
          ),
        }}
      />

      <AccountNoticeCard />

      <View style={{ gap: spacing.xs }}>
        <Title>내 저장소</Title>
        <Caption>{user ? `${user.displayName} 님으로 로그인됨` : ''}</Caption>
      </View>

      <Row gap={spacing.sm} wrap>
        <Button
          label="새 저장소"
          icon="add"
          onPress={() => setCreating((prev) => !prev)}
          variant={creating ? 'secondary' : 'primary'}
        />
        <Button
          label="초대 코드로 참여"
          icon="key-outline"
          variant="secondary"
          onPress={() => router.push('/join')}
        />
      </Row>

      {!state.loading && !state.error && inboxAvailable ? (
        <InboxCard inbox={inbox} maxRepoBytes={limits.data?.maxRepoBytes} hasNew={inbox !== null && inboxHasNew(inbox.updatedAt, inboxSeen)} />
      ) : null}

      {mine.data && mine.data.length > 0 ? <MyProposalsLink proposals={mine.data} /> : null}

      {creating ? (
        <Card style={{ gap: spacing.lg }}>
          <Field label="저장소 이름">
            <Input value={name} onChangeText={setName} placeholder="예: 동아리 사진첩" />
          </Field>
          <Field label="설명" hint="선택 사항">
            <Input
              value={description}
              onChangeText={setDescription}
              placeholder="어떤 파일을 모으는 곳인가요?"
              multiline
              style={{ minHeight: 72, textAlignVertical: 'top' }}
            />
          </Field>
          {formError ? <ErrorNotice message={formError} /> : null}
          <Row gap={spacing.sm}>
            <Button label="만들기" onPress={submit} loading={busy} />
            <Button label="취소" variant="ghost" onPress={() => setCreating(false)} />
          </Row>
        </Card>
      ) : null}

      {state.loading ? (
        <Loading />
      ) : state.error ? (
        <ErrorNotice message={state.error} onRetry={state.reload} />
      ) : repos.length > 0 ? (
        <View style={{ gap: spacing.md }}>
          {searchable ? (
            <Input
              value={query}
              onChangeText={setQuery}
              placeholder="저장소 이름이나 설명으로 찾기"
              accessibilityLabel="저장소 찾기"
              autoCorrect={false}
              autoCapitalize="none"
              clearButtonMode="while-editing"
            />
          ) : null}
          {shown.map((repo) => (
            <RepoCard key={repo.id} repo={repo} maxRepoBytes={limits.data?.maxRepoBytes} />
          ))}
          {shown.length === 0 ? (
            <Card>
              <EmptyState
                icon="search-outline"
                title="찾는 저장소가 없습니다"
                description="저장소 이름이나 설명에 들어간 낱말로 찾아 보세요. 띄어 쓴 낱말은 모두 들어 있어야 합니다."
              />
            </Card>
          ) : null}
        </View>
      ) : (
        <Card>
          <EmptyState
            icon="folder-outline"
            title="아직 저장소가 없습니다"
            description="받은 초대 코드가 있으면 넣어서 다른 사람의 저장소에 참여하고, 없으면 내 저장소를 시작해 다른 사람을 초대하세요."
            action={
              // 위 버튼(「새 저장소」·「초대 코드로 참여」)과 이름이 겹치지 않게 — 화면 읽기·e2e 가 이름으로 찾는다.
              <Row gap={spacing.sm} wrap style={{ justifyContent: 'center' }}>
                <Button label="초대 코드 넣기" icon="key-outline" onPress={() => router.push('/join')} />
                <Button
                  label="내 저장소 시작하기"
                  icon="add"
                  variant="secondary"
                  onPress={() => setCreating(true)}
                />
                <Button label="사용법" icon="help-circle-outline" variant="ghost" onPress={() => router.push('/help')} />
              </Row>
            }
          />
        </Card>
      )}
    </Screen>
  );
}

/** 내 제안으로 가는 줄. 새 소식(반영·닫힘·남의 의견)이 있으면 그 수를 함께 보인다. */
function MyProposalsLink({ proposals }: { proposals: MyProposal[] }) {
  const { colors } = useTheme();
  const unseen = proposals.filter((p) => p.unseen).length;
  const open = proposals.filter((p) => p.status === 'open').length;

  return (
    <Pressable
      onPress={() => router.push('/my-proposals')}
      accessibilityRole="button"
      accessibilityLabel={unseen > 0 ? `내 제안, 새 소식 ${unseen}건` : '내 제안'}
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      <Card style={{ paddingVertical: spacing.md }}>
        <Row style={{ justifyContent: 'space-between' }}>
          <Row gap={spacing.sm} style={{ flex: 1 }}>
            <Ionicons name="git-pull-request-outline" size={18} color={colors.accent} />
            <Body style={{ fontWeight: '600' }}>내 제안</Body>
            <Caption>{open > 0 ? `검토 중 ${open}건` : `${proposals.length}건`}</Caption>
          </Row>
          <Row gap={spacing.xs}>
            {unseen > 0 ? <Badge label={`새 소식 ${unseen}`} tone="accent" /> : null}
            <Ionicons name="chevron-forward" size={16} color={colors.textFaint} />
          </Row>
        </Row>
      </Card>
    </Pressable>
  );
}

/**
 * 맨 위에 늘 붙어 있는 내 파일함 — PC 와 폰 사이에 파일을 주고받는 나만의 자리. 아직 없으면(`inbox` 가 null)
 * /inbox 가 만들어서 연다. 「내 기기 연결」은 카드를 여는 버튼 밖에 둔다(버튼 안의 버튼은 웹에서 누를 수 없다).
 */
function InboxCard({
  inbox,
  hasNew,
  maxRepoBytes,
}: {
  inbox: RepoSummary | null;
  hasNew: boolean;
  maxRepoBytes: number | null | undefined;
}) {
  const { colors } = useTheme();

  return (
    <Card style={{ gap: spacing.md, borderColor: colors.accent }}>
      <Pressable
        onPress={() => router.push(inbox ? `/repo/${inbox.id}` : '/inbox')}
        accessibilityRole="button"
        accessibilityLabel={hasNew ? '내 파일함 열기, 새로 옴' : '내 파일함 열기'}
        style={({ pressed }) => ({ gap: spacing.sm, opacity: pressed ? 0.85 : 1 })}
      >
        <Row style={{ justifyContent: 'space-between' }}>
          <Row gap={spacing.sm} style={{ flex: 1 }}>
            <Ionicons name="file-tray-full" size={20} color={colors.accent} />
            <Body numberOfLines={1} style={{ fontWeight: '600', flex: 1, fontSize: fontSize.lg }}>
              {INBOX_REPO_NAME}
            </Body>
          </Row>
          <Row gap={spacing.xs}>
            {hasNew ? <Badge label="새로 옴" tone="accent" /> : null}
            <Ionicons name="chevron-forward" size={16} color={colors.textFaint} />
          </Row>
        </Row>
        {inbox ? (
          <Row gap={spacing.md} wrap>
            <Caption>파일 {inbox.fileCount}개</Caption>
            <StorageUse repo={inbox} maxRepoBytes={maxRepoBytes} />
            <Caption>{formatRelativeTime(inbox.updatedAt)} 업데이트</Caption>
          </Row>
        ) : (
          <Caption>내 PC 와 폰 사이에 파일 · 글을 바로 주고받는 나만의 자리입니다. 나만 봅니다.</Caption>
        )}
      </Pressable>
      <Button
        label="내 기기 연결"
        icon="qr-code-outline"
        variant="secondary"
        compact
        onPress={() => router.push('/link-device')}
      />
    </Card>
  );
}

function RepoCard({ repo, maxRepoBytes }: { repo: RepoSummary; maxRepoBytes: number | null | undefined }) {
  const { colors } = useTheme();

  return (
    <Card padded={false}>
      <Pressable
        onPress={() => router.push(`/repo/${repo.id}`)}
        accessibilityRole="button"
        style={({ pressed }) => ({ gap: spacing.sm, padding: spacing.lg, opacity: pressed ? 0.85 : 1 })}
      >
        <Row style={{ justifyContent: 'space-between' }}>
          <Row gap={spacing.sm} style={{ flex: 1 }}>
            <Ionicons name="folder" size={20} color={colors.accent} />
            <Body numberOfLines={1} style={{ fontWeight: '600', flex: 1, fontSize: fontSize.lg }}>
              {repo.name}
            </Body>
          </Row>
          <Badge
            label={ROLE_LABEL[repo.role]}
            tone={repo.role === 'owner' ? 'accent' : 'neutral'}
          />
        </Row>

        {repo.description ? (
          <Body muted numberOfLines={2}>
            {repo.description}
          </Body>
        ) : null}

        <Row gap={spacing.md} wrap>
          <Caption>파일 {repo.fileCount}개</Caption>
          <StorageUse repo={repo} maxRepoBytes={maxRepoBytes} />
          <Caption>멤버 {repo.memberCount}명</Caption>
          <Caption>{formatRelativeTime(repo.updatedAt)} 업데이트</Caption>
        </Row>
      </Pressable>

      {/* 검토할 제안으로 바로 — 카드를 여는 버튼 밖에 둔다(버튼 안의 버튼은 누를 수 없다). */}
      {repo.openProposalCount > 0 ? (
        <Pressable
          onPress={() => router.push(`/repo/${repo.id}/proposals`)}
          accessibilityRole="button"
          accessibilityLabel={`검토 대기 중인 제안 ${repo.openProposalCount}건 보기, ${repo.name}`}
          style={({ pressed }) => ({
            minHeight: TOUCH_MIN,
            flexDirection: 'row',
            alignItems: 'center',
            alignSelf: 'flex-start',
            gap: spacing.xs,
            paddingHorizontal: spacing.lg,
            // 카드 아래 여백과 누르는 칸이 겹치게 — 배지만 있던 때와 카드 높이가 거의 같다.
            marginTop: -spacing.lg,
            marginBottom: spacing.xs,
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Badge
            label={`검토 대기 중인 제안 ${repo.openProposalCount}건`}
            tone="warning"
            icon="git-pull-request-outline"
          />
          <Ionicons name="chevron-forward" size={14} color={colors.warning} />
        </Pressable>
      ) : null}
    </Card>
  );
}
