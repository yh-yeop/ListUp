import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, View } from 'react-native';
import {
  formatRelativeTime,
  type Proposal,
  type RepoSummary,
} from '@listup/shared';
import {
  Body,
  Button,
  Caption,
  Card,
  Chip,
  ChipGroup,
  EmptyState,
  ErrorNotice,
  Loading,
  Row,
  Screen,
  Title,
} from '../../../src/components/ui';
import { ProposalStatusBadge } from '../../../src/components/ProposalStatusBadge';
import { RepoNav } from '../../../src/components/RepoNav';
import { api } from '../../../src/api/client';
import { useAsync } from '../../../src/lib/useAsync';
import { useMorePages, type Page } from '../../../src/lib/useMorePages';
import { useResumeRefresh } from '../../../src/lib/useResumeRefresh';
import { spacing, useTheme } from '../../../src/theme';

type Filter = 'open' | 'all';
type Cursor = { before: number };

export default function ProposalsScreen() {
  const { repoId } = useLocalSearchParams<{ repoId: string }>();
  const { colors } = useTheme();
  const [filter, setFilter] = useState<Filter>('open');

  const status = filter === 'open' ? 'open' : undefined;
  const state = useAsync<{ repo: RepoSummary; page: Page<Proposal, Cursor> }>(async () => {
    const [{ repo }, { proposals, next }] = await Promise.all([
      api.getRepo(repoId),
      api.listProposals(repoId, status),
    ]);
    return { repo, page: { items: proposals, next } };
  }, [repoId, filter]);
  const pages = useMorePages(state.data?.page, async (cursor: Cursor) => {
    const { proposals, next } = await api.listProposals(repoId, status, cursor);
    return { items: proposals, next };
  }, { idOf: (proposal) => proposal.id, key: `${repoId}:${filter}`, live: true });

  useFocusEffect(
    useCallback(() => {
      state.refresh();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [repoId, filter]),
  );

  // 검토할 제안이 새로 왔는지 — 켜 둔 채 다른 일을 하다 돌아왔을 때도.
  useResumeRefresh(() => void state.refreshQuietly());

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
      <Stack.Screen options={{ title: state.data?.repo.name ?? '변경 제안' }} />

      <Title>변경 제안</Title>
      <RepoNav repoId={repoId} openProposals={state.data?.repo.openProposalCount} />

      <Row style={{ justifyContent: 'space-between' }} wrap>
        <ChipGroup accessibilityLabel="제안 필터">
          {(['open', 'all'] as Filter[]).map((value) => (
            <Chip
              key={value}
              label={value === 'open' ? '검토 중' : '전체'}
              active={filter === value}
              onPress={() => setFilter(value)}
            />
          ))}
        </ChipGroup>
        {/* 목록이 비었으면 빈 화면의 버튼 하나로 충분하다. */}
        {pages.items.length > 0 || state.error ? (
          <Button
            label="변경 제안 만들기"
            icon="add"
            compact
            onPress={() => router.push(`/repo/${repoId}/new-proposal`)}
          />
        ) : null}
      </Row>

      {state.loading ? (
        <Loading />
      ) : state.error ? (
        <ErrorNotice message={state.error} onRetry={state.reload} />
      ) : pages.items.length > 0 ? (
        <View style={{ gap: spacing.md }}>
          {pages.items.map((proposal) => (
            <ProposalCard key={proposal.id} proposal={proposal} />
          ))}
          {pages.next ? (
            <Button
              label="더 보기"
              icon="chevron-down"
              variant="secondary"
              compact
              full
              onPress={pages.loadMore}
              loading={pages.loadingMore}
              disabled={state.refreshing}
            />
          ) : null}
        </View>
      ) : (
        <Card>
          <EmptyState
            icon="git-pull-request-outline"
            title={filter === 'open' ? '검토 중인 제안이 없습니다' : '아직 제안이 없습니다'}
            description="파일을 바꾸고 싶지만 직접 반영하기 어렵다면, 변경 제안을 올려 편집자의 검토를 받을 수 있습니다."
            action={
              <Button
                label="변경 제안 만들기"
                icon="add"
                onPress={() => router.push(`/repo/${repoId}/new-proposal`)}
              />
            }
          />
        </Card>
      )}
    </Screen>
  );
}

function ProposalCard({ proposal }: { proposal: Proposal }) {
  const { colors } = useTheme();

  return (
    <Pressable
      onPress={() => router.push(`/proposal/${proposal.id}`)}
      accessibilityRole="button"
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      <Card style={{ gap: spacing.sm }}>
        <Row style={{ justifyContent: 'space-between' }}>
          <Row gap={spacing.sm} style={{ flex: 1 }}>
            <Caption style={{ fontWeight: '700' }}>#{proposal.number}</Caption>
            <Body numberOfLines={2} style={{ fontWeight: '600', flex: 1 }}>
              {proposal.title}
            </Body>
          </Row>
          <ProposalStatusBadge status={proposal.status} />
        </Row>

        <Row gap={spacing.md} wrap>
          <Caption>{proposal.author.displayName}</Caption>
          <Caption>{formatRelativeTime(proposal.createdAt)}</Caption>
          <Row gap={spacing.xs}>
            <Ionicons name="document-outline" size={12} color={colors.textFaint} />
            <Caption>{proposal.changeCount}개 파일</Caption>
          </Row>
          {proposal.commentCount > 0 ? (
            <Row gap={spacing.xs}>
              <Ionicons name="chatbubble-outline" size={12} color={colors.textFaint} />
              <Caption>{proposal.commentCount}</Caption>
            </Row>
          ) : null}
        </Row>
      </Card>
    </Pressable>
  );
}
