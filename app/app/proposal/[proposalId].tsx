import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { RefreshControl, View } from 'react-native';
import {
  CHANGE_OP_LABEL,
  MAX_DESCRIPTION_LENGTH,
  MAX_PROPOSAL_TITLE_LENGTH,
  baseName,
  formatBytes,
  formatRelativeTime,
  hasRole,
  type ProposalChange,
  type ProposalDetail,
  type ProposalStatus,
  type RepoSummary,
} from '@listup/shared';
import {
  Badge,
  Body,
  Button,
  Caption,
  Card,
  Divider,
  ErrorNotice,
  Field,
  Input,
  Loading,
  Row,
  Screen,
  Title,
} from '../../src/components/ui';
import { ProposalStatusBadge } from '../../src/components/ProposalStatusBadge';
import { ApiError, api } from '../../src/api/client';
import { confirmAction, notify, notifyError, notifySuccess } from '../../src/lib/dialogs';
import { downloadFile } from '../../src/lib/files';
import { listRepoFolder } from '../../src/lib/folder-compare';
import { countChanges } from '../../src/lib/pure/confirm-text';
import { previewKind } from '../../src/lib/pure/preview';
import { describeReproposal, planReproposal } from '../../src/lib/pure/repropose';
import { useAsync } from '../../src/lib/useAsync';
import { useAuth } from '../../src/state/auth';
import { fontSize, monoFont, radius, spacing, useTheme } from '../../src/theme';

/** 오류를 보일 자리 — 누른 버튼 가까이. */
type ErrorPlace = 'comment' | 'action' | 'repropose' | 'edit';

interface ProposalView {
  proposal: ProposalDetail;
  repo: RepoSummary;
}

export default function ProposalDetailScreen() {
  const { proposalId } = useLocalSearchParams<{ proposalId: string }>();
  const { colors } = useTheme();
  const { user } = useAuth();
  const [comment, setComment] = useState('');
  const [action, setAction] = useState<string | null>(null);
  // 오류는 누른 자리 가까이에 — 의견 등록 실패는 맨 아래 의견 칸에, 반영·닫기·다시 열기 실패는 그 버튼 줄 위에.
  // (한 곳에만 띄우면 긴 파일 목록 아래에서 의견을 쓰던 사람이 실패를 못 본다.)
  const [actionError, setActionError] = useState<{ where: ErrorPlace; message: string } | null>(null);
  // 닫기를 누르면 이유를 적는 칸을 연다(선택). 이유는 닫은 사람의 의견으로 남아 작성자가 "내 제안"에서 본다.
  const [closing, setClosing] = useState(false);
  const [closeReason, setCloseReason] = useState('');

  /** 제목·설명을 고치는 중이면 적고 있는 값(작성자, 열린 제안). */
  const [editing, setEditing] = useState<{ title: string; description: string } | null>(null);

  const state = useAsync<ProposalView>(async () => {
    const { proposal } = await api.getProposal(proposalId);
    const { repo } = await api.getRepo(proposal.repoId);
    return { proposal, repo };
  }, [proposalId]);

  const proposal = state.data?.proposal;
  const repo = state.data?.repo;
  const canMerge = hasRole(repo?.role, 'editor');
  // 닫기·다시 열기는 서버 규칙대로 작성자 본인 또는 editor 이상만.
  const canManage = canMerge || (!!proposal && !!user && user.id === proposal.author.id);

  /**
   * 성공했으면 true. done 은 성공했을 때 띄울 알림. 의견은 바로 위 목록에 생기고 칸이 비워지는 것이 표시라 따로 띄우지 않는다.
   *
   * 새 상세를 받을 때까지 action 을 풀지 않는다 — 먼저 풀면 옛 status 로 「저장소에 반영」·「다시 열기」가 잠깐
   * 되살아나, 느린 연결에서 한 번 더 눌러 "이미 처리된 제안" 오류를 보게 된다.
   * (새로 받기가 연결 문제로 실패하면 useAsync 가 옛 data 를 지키므로 그때는 옛 버튼이 다시 보인다 — 서버가 409 로 막는다.)
   */
  async function run(name: 'merge' | 'close' | 'reopen' | 'comment' | 'edit', fn: () => Promise<unknown>, done?: string): Promise<boolean> {
    const where = name === 'comment' || name === 'edit' ? name : 'action';
    setAction(name);
    setActionError(null);
    try {
      await fn();
      // 알림은 기다리기 전에 — 서버에서는 이미 끝난 일이다.
      if (done) notifySuccess(done);
      await state.refresh();
      return true;
    } catch (err) {
      if (err instanceof ApiError) {
        const conflicts = err.conflicts;
        // 오류 표시가 새로 받기보다 늦지 않게 먼저 적는다.
        setActionError({
          where,
          message:
            conflicts.length > 0
              ? `${err.message}\n충돌한 파일: ${conflicts.join(', ')}`
              : err.message,
        });
        // 충돌·이미 처리됨 같은 409 는 화면의 conflicts·mergeable·status 가 옛 값이라는 뜻 — 새로 받아야 같은 오류가 반복되지 않는다.
        if (err.status === 409) await state.refresh();
      } else {
        setActionError({ where, message: '요청을 처리하지 못했습니다.' });
      }
      return false;
    } finally {
      setAction(null);
    }
  }

  async function merge() {
    if (!proposal) return;
    const ok = await confirmAction({
      title: '이 제안을 반영할까요?',
      message: `${countChanges(proposal.changes)} — 저장소에 바로 적용됩니다. 변경 이력에 남으므로 이전 버전은 그대로 볼 수 있습니다.`,
      confirmLabel: '반영하기',
    });
    if (!ok) return;
    await run('merge', () => api.mergeProposal(proposal.id), '제안을 반영했습니다.');
  }

  async function close() {
    if (!proposal) return;
    const reason = closeReason.trim();
    // 알림에 닫는 이유는 넣지 않는다 — 이유는 의견으로 남아 화면에 보인다(같은 글이 두 번 뜨지 않게).
    await run(
      'close',
      async () => {
        await api.closeProposal(proposal.id, reason || undefined);
        setClosing(false);
        setCloseReason('');
      },
      '제안을 닫았습니다.',
    );
  }

  /**
   * 충돌한 제안을 지금 저장소 기준으로 다시 낸다 — 담긴 파일은 서버에 있어 다시 올리지 않는다. 새 제안부터 만들고 이것을
   * 닫는다: 거꾸로 하면 만들기가 막혔을 때 제안이 사라진 것처럼 보인다.
   */
  async function repropose() {
    if (!proposal || action !== null) return;
    setAction('repropose');
    setActionError(null);
    try {
      const head = await listRepoFolder(proposal.repoId, '');
      const plan = planReproposal(proposal.changes, new Map(head.map((file) => [file.path, file.blobHash])));
      if (plan.changes.length === 0) {
        notify('이미 저장소에 모두 반영되어 있습니다.', '바꿀 것이 남지 않아 새로 제안하지 않았습니다. 이 제안은 닫아도 됩니다.');
        return;
      }
      const ok = await confirmAction({
        title: '최신 상태로 다시 제안할까요?',
        message: describeReproposal(plan, proposal.number),
        confirmLabel: '다시 제안',
      });
      if (!ok) return;
      const { proposal: fresh } = await api.createProposal(proposal.repoId, {
        title: proposal.title,
        description: proposal.description || undefined,
        changes: plan.changes,
      });
      try {
        await api.closeProposal(proposal.id, `#${fresh.number} 로 다시 제안함`);
        notifySuccess(`#${fresh.number} 로 다시 제안했습니다.`);
      } catch {
        notifyError(`#${fresh.number} 로 다시 제안했지만 이전 제안을 닫지 못했습니다.`, `#${proposal.number} 을 열어 닫아 주세요.`);
      }
      router.replace(`/proposal/${fresh.id}`);
    } catch (err) {
      setActionError({ where: 'repropose', message: err instanceof ApiError ? err.message : '다시 제안하지 못했습니다.' });
    } finally {
      setAction(null);
    }
  }

  async function saveEdit() {
    if (!proposal || !editing || !editing.title.trim()) return;
    const title = editing.title.trim();
    const description = editing.description.trim();
    if (title === proposal.title && description === proposal.description) {
      setEditing(null);
      return;
    }
    const ok = await run('edit', () => api.updateProposal(proposal.id, { title, description }), '제안을 고쳤습니다.');
    // 새 상세가 온 뒤에 닫는다 — 먼저 닫으면 옛 제목이 잠깐 보인다.
    if (ok) setEditing(null);
  }

  async function submitComment() {
    if (!proposal || !comment.trim()) return;
    await run('comment', async () => {
      await api.commentOnProposal(proposal.id, comment.trim());
      setComment('');
    });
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
      <Stack.Screen options={{ title: proposal ? `제안 #${proposal.number}` : '변경 제안' }} />

      {state.loading && !proposal ? (
        <Loading />
      ) : state.error ? (
        <ErrorNotice message={state.error} onRetry={state.reload} />
      ) : proposal && repo ? (
        <>
          <View style={{ gap: spacing.sm }}>
            <Row gap={spacing.sm}>
              <ProposalStatusBadge status={proposal.status} />
              <Caption>#{proposal.number}</Caption>
            </Row>
            {editing ? null : <Title>{proposal.title}</Title>}
            <Caption>
              {proposal.author.displayName} · {formatRelativeTime(proposal.createdAt)} ·{' '}
              {repo.name}
            </Caption>
            {proposal.status !== 'open' && proposal.decidedBy && proposal.decidedAt ? (
              <Caption>
                {proposal.decidedBy.displayName} 님이 {proposal.status === 'merged' ? '반영' : '닫음'} ·{' '}
                {formatRelativeTime(proposal.decidedAt)}
              </Caption>
            ) : null}
          </View>

          {editing ? (
            <Card style={{ gap: spacing.md }}>
              <Field label="제목">
                <Input
                  value={editing.title}
                  onChangeText={(title) => setEditing({ ...editing, title })}
                  maxLength={MAX_PROPOSAL_TITLE_LENGTH}
                />
              </Field>
              <Field label="설명" hint="선택 사항 — 담긴 파일은 바꿀 수 없습니다. 파일을 바꾸려면 새로 제안하세요.">
                <Input
                  value={editing.description}
                  onChangeText={(description) => setEditing({ ...editing, description })}
                  maxLength={MAX_DESCRIPTION_LENGTH * 4}
                  multiline
                  style={{ minHeight: 88, textAlignVertical: 'top' }}
                />
              </Field>
              {actionError?.where === 'edit' ? <ErrorNotice message={actionError.message} /> : null}
              <Row gap={spacing.sm}>
                <Button
                  label="저장"
                  onPress={() => void saveEdit()}
                  loading={action === 'edit'}
                  disabled={!editing.title.trim() || action !== null}
                />
                <Button label="취소" variant="ghost" onPress={() => setEditing(null)} disabled={action !== null} />
              </Row>
            </Card>
          ) : (
            <>
              {proposal.description ? (
                <Card>
                  <Body>{proposal.description}</Body>
                </Card>
              ) : null}
              {/* 작성자만, 열려 있는 동안만 — 반영·닫힌 제안은 기록이라 서버도 막는다. */}
              {proposal.status === 'open' && user?.id === proposal.author.id ? (
                <Button
                  label="제목·설명 고치기"
                  icon="create-outline"
                  variant="ghost"
                  compact
                  onPress={() => {
                    setActionError(null);
                    setEditing({ title: proposal.title, description: proposal.description });
                  }}
                  disabled={action !== null}
                />
              ) : null}
            </>
          )}

          {proposal.status === 'open' && proposal.conflicts.length > 0 ? (
            <Card style={{ backgroundColor: colors.warningSoft, gap: spacing.sm }}>
              <Row gap={spacing.sm}>
                <Ionicons name="warning-outline" size={18} color={colors.warning} />
                <Body style={{ color: colors.warning, fontWeight: '600', flex: 1 }}>
                  지금은 반영할 수 없습니다
                </Body>
              </Row>
              <Caption style={{ color: colors.warning }}>
                {user?.id === proposal.author.id
                  ? '이 제안을 만든 뒤 아래 파일이 저장소에서 바뀌었거나, 이름이 겹치는 파일·폴더가 생겼습니다. 최신 상태로 다시 제안하면 담은 파일을 다시 올리지 않고 이어 갈 수 있습니다.'
                  : '이 제안을 만든 뒤 아래 파일이 저장소에서 바뀌었거나, 이름이 겹치는 파일·폴더가 생겼습니다. 작성자가 최신 내용으로 다시 제안해야 반영할 수 있습니다.'}
              </Caption>
              {proposal.conflicts.map((path) => (
                <Body key={path} style={{ fontFamily: monoFont, fontSize: fontSize.sm }}>
                  {path}
                </Body>
              ))}
              {actionError?.where === 'repropose' ? <ErrorNotice message={actionError.message} /> : null}
              {user?.id === proposal.author.id ? (
                <Button
                  label="최신 상태로 다시 제안"
                  icon="refresh-outline"
                  compact
                  onPress={() => void repropose()}
                  loading={action === 'repropose'}
                  disabled={action !== null}
                />
              ) : null}
            </Card>
          ) : null}

          <Card padded={false} style={{ paddingVertical: spacing.sm }}>
            <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.sm }}>
              <Body style={{ fontWeight: '600' }}>바뀌는 파일 ({proposal.changes.length})</Body>
            </View>
            {proposal.changes.map((change, index) => (
              <View key={change.path}>
                {index > 0 ? <Divider /> : null}
                <ChangeRow
                  change={change}
                  proposalId={proposal.id}
                  repoId={proposal.repoId}
                  status={proposal.status}
                  baseSnapshotId={proposal.baseSnapshotId}
                />
              </View>
            ))}
          </Card>

          {actionError?.where === 'action' ? <ErrorNotice message={actionError.message} /> : null}

          {proposal.status === 'open' ? (
            canManage ? (
              <Row gap={spacing.sm} wrap>
                {canMerge ? (
                  <Button
                    label="저장소에 반영"
                    icon="git-merge-outline"
                    onPress={merge}
                    loading={action === 'merge'}
                    disabled={!proposal.mergeable || action !== null}
                  />
                ) : null}
                <Button
                  label="제안 닫기"
                  variant="secondary"
                  onPress={() => setClosing((prev) => !prev)}
                  disabled={action !== null}
                />
              </Row>
            ) : null
          ) : proposal.status === 'closed' ? (
            canManage ? (
              <Button
                label="다시 열기"
                variant="secondary"
                onPress={() => void run('reopen', () => api.reopenProposal(proposal.id), '제안을 다시 열었습니다.')}
                loading={action === 'reopen'}
                disabled={action !== null}
              />
            ) : (
              <Caption>
                닫힌 제안입니다. 다시 열기는 작성자 본인이나 편집 권한이 있는 멤버만 할 수 있습니다.
              </Caption>
            )
          ) : (
            <Row gap={spacing.sm}>
              <Ionicons name="checkmark-circle" size={18} color={colors.success} />
              <Caption style={{ color: colors.success }}>
                저장소에 반영되었습니다. 파일 목록에서 확인할 수 있습니다.
              </Caption>
            </Row>
          )}

          {closing && canManage && proposal.status === 'open' ? (
            <Card style={{ gap: spacing.md }}>
              <Field label="닫는 이유" hint="선택 사항. 적으면 의견으로 남아 작성자가 봅니다. 닫아도 나중에 다시 열 수 있습니다.">
                <Input
                  value={closeReason}
                  onChangeText={setCloseReason}
                  placeholder="예: 다른 제안으로 이미 반영했습니다."
                  multiline
                  style={{ minHeight: 72, textAlignVertical: 'top' }}
                />
              </Field>
              <Row gap={spacing.sm}>
                <Button
                  label="닫기"
                  variant="danger"
                  onPress={close}
                  loading={action === 'close'}
                  disabled={action !== null}
                />
                <Button label="취소" variant="ghost" onPress={() => setClosing(false)} disabled={action !== null} />
              </Row>
            </Card>
          ) : null}

          {!canMerge && proposal.status === 'open' ? (
            <Caption>
              {canManage
                ? '반영은 편집 권한이 있는 멤버가 할 수 있습니다.'
                : '반영은 편집 권한이 있는 멤버가, 닫기는 작성자 본인이나 편집 권한이 있는 멤버만 할 수 있습니다.'}
            </Caption>
          ) : null}

          <Card style={{ gap: spacing.md }}>
            <Body style={{ fontWeight: '600' }}>의견 ({proposal.comments.length})</Body>

            {proposal.comments.length === 0 ? (
              <Caption>아직 의견이 없습니다.</Caption>
            ) : (
              <View style={{ gap: spacing.md }}>
                {proposal.comments.map((item) => (
                  <View
                    key={item.id}
                    style={{
                      backgroundColor: colors.surfaceAlt,
                      borderRadius: radius.md,
                      padding: spacing.md,
                      gap: spacing.xs,
                    }}
                  >
                    <Row gap={spacing.sm}>
                      <Body style={{ fontWeight: '600', fontSize: fontSize.sm }}>
                        {item.author.displayName}
                      </Body>
                      <Caption>{formatRelativeTime(item.createdAt)}</Caption>
                    </Row>
                    <Body>{item.body}</Body>
                  </View>
                ))}
              </View>
            )}

            <Field label="의견 남기기">
              <Input
                value={comment}
                onChangeText={setComment}
                placeholder="검토 의견을 적어 주세요."
                multiline
                style={{ minHeight: 72, textAlignVertical: 'top' }}
              />
            </Field>
            {actionError?.where === 'comment' ? <ErrorNotice message={actionError.message} /> : null}
            <Button
              label="의견 등록"
              onPress={submitComment}
              loading={action === 'comment'}
              disabled={!comment.trim() || action !== null}
            />
          </Card>

          <Button
            label="저장소로 돌아가기"
            variant="ghost"
            onPress={() => router.replace(`/repo/${proposal.repoId}`)}
          />
        </>
      ) : null}
    </Screen>
  );
}

function ChangeRow({
  change,
  proposalId,
  repoId,
  status,
  baseSnapshotId,
}: {
  change: ProposalChange;
  proposalId: string;
  repoId: string;
  status: ProposalStatus;
  baseSnapshotId: string | null;
}) {
  const { colors } = useTheme();
  const [busy, setBusy] = useState<'proposed' | 'base' | null>(null);

  const tone = change.op === 'add' ? 'success' : change.op === 'delete' ? 'danger' : 'accent';
  const name = baseName(change.path);
  const previewable =
    change.blobHash !== null && previewKind({ path: change.path, size: change.size, mimeType: change.mimeType ?? '' }) !== null;
  // 병합·닫힘 뒤에는 현재본이 이미 바뀌었을 수 있으므로 제안 당시 스냅샷의 원본을 내려준다.
  const baseIsCurrent = status === 'open';

  async function grab(kind: 'proposed' | 'base') {
    setBusy(kind);
    try {
      const url =
        kind === 'proposed'
          ? api.proposalFileUrl(proposalId, change.path)
          : api.fileUrl(repoId, change.path, {
              snapshotId: baseIsCurrent ? undefined : (baseSnapshotId ?? undefined),
            });
      const baseFileName = baseIsCurrent ? `현재-${name}` : `원본-${name}`;
      const result = await downloadFile(url, kind === 'base' ? baseFileName : `제안-${name}`);
      if (result.message) notify(result.message);
    } catch {
      notifyError('내려받지 못했습니다.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.sm }}>
      <Row gap={spacing.sm}>
        <Badge label={CHANGE_OP_LABEL[change.op]} tone={tone} />
        <Body numberOfLines={2} style={{ flex: 1, fontFamily: monoFont, fontSize: fontSize.sm }}>
          {change.path}
        </Body>
      </Row>

      <Row gap={spacing.md} wrap>
        {change.op === 'delete' ? (
          <Caption>현재 {formatBytes(change.baseSize ?? 0)} → 삭제</Caption>
        ) : change.op === 'update' ? (
          <Caption>
            {formatBytes(change.baseSize ?? 0)} → {formatBytes(change.size)}
          </Caption>
        ) : (
          <Caption>새 파일 {formatBytes(change.size)}</Caption>
        )}
      </Row>

      <Row gap={spacing.sm} wrap>
        {previewable ? (
          <Button
            label="미리 보기"
            accessibilityLabel={`미리 보기, ${change.path}`}
            icon="eye-outline"
            variant="secondary"
            compact
            onPress={() =>
              router.push(`/repo/${repoId}/preview?proposal=${proposalId}&path=${encodeURIComponent(change.path)}`)
            }
          />
        ) : null}
        {change.blobHash ? (
          <Button
            label="제안본 받기"
            accessibilityLabel={`제안본 받기, ${change.path}`}
            icon="download-outline"
            variant="secondary"
            compact
            loading={busy === 'proposed'}
            onPress={() => void grab('proposed')}
          />
        ) : null}
        {change.baseBlobHash ? (
          <Button
            label={baseIsCurrent ? '현재본 받기' : '제안 당시 원본 받기'}
            accessibilityLabel={`${baseIsCurrent ? '현재본 받기' : '제안 당시 원본 받기'}, ${change.path}`}
            icon="download-outline"
            variant="ghost"
            compact
            loading={busy === 'base'}
            onPress={() => void grab('base')}
          />
        ) : null}
      </Row>
    </View>
  );
}
