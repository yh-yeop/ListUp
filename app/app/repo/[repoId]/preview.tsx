import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import { baseName, formatBytes, formatRelativeTime, type FileEntry, type ProposalDetail } from '@listup/shared';
import {
  Button,
  Caption,
  Card,
  EmptyState,
  ErrorNotice,
  Loading,
  Row,
  Screen,
  Title,
} from '../../../src/components/ui';
import { PreviewBody } from '../../../src/components/PreviewBody';
import { ApiError, api } from '../../../src/api/client';
import { notify, notifyError } from '../../../src/lib/dialogs';
import { sortFiles, useFileSort } from '../../../src/lib/file-sort';
import { downloadFile, downloadFromRepo } from '../../../src/lib/files';
import { previewKind, previewNeighbors } from '../../../src/lib/pure/preview';
import { parentPath, useKeyboardShortcuts } from '../../../src/lib/shortcuts';
import { useAsync } from '../../../src/lib/useAsync';
import { fontSize, spacing } from '../../../src/theme';

/** 제안에 담긴 파일(삭제는 내용이 없다)을 목록의 파일 모양으로. */
function filesOfProposal(proposal: ProposalDetail): FileEntry[] {
  return proposal.changes.flatMap((change) =>
    change.blobHash === null
      ? []
      : [
          {
            path: change.path,
            name: baseName(change.path),
            blobHash: change.blobHash,
            size: change.size,
            mimeType: change.mimeType ?? '',
            updatedAt: proposal.createdAt,
          },
        ],
  );
}

/**
 * 파일 미리 보기 — 받지 않고 그림·글을 본다. 앞뒤로 넘기는 순서는 파일 목록에서 보던 정렬 그대로다.
 * `snapshot` 이 있으면 그 시점의 파일을, `proposal` 이 있으면 그 제안에 담긴 파일을 본다(앞뒤도 제안 안에서). 볼 수 없는 형식의 파일은 목록이 여기로 보내지 않지만, 주소로 직접 오면 받기만 권한다.
 */
export default function PreviewScreen() {
  const { repoId, path = '', snapshot, proposal: proposalId } = useLocalSearchParams<{
    repoId: string;
    path?: string;
    snapshot?: string;
    proposal?: string;
  }>();
  const [order] = useFileSort();
  const [busy, setBusy] = useState(false);

  const folder = parentPath(path) ?? '';
  const state = useAsync(
    async () =>
      proposalId
        ? filesOfProposal((await api.getProposal(proposalId)).proposal)
        : (await api.listFiles(repoId, folder, snapshot)).tree.files,
    // 제안은 파일을 넘겨도 다시 받을 것이 없다.
    [repoId, proposalId, proposalId ? null : folder, snapshot],
  );
  // 제안은 상세 화면에 적힌 순서 그대로.
  const files = useMemo(() => (proposalId ? state.data ?? [] : sortFiles(state.data ?? [], order)), [state.data, order, proposalId]);
  const file = files.find((item) => item.path === path) ?? null;
  const { prev, next, index, total } = previewNeighbors(files, path);
  const name = path.slice(path.lastIndexOf('/') + 1);

  // 넘긴 파일이 기록에 쌓이지 않게 — 뒤로 가면 늘 목록이다.
  const show = (target: FileEntry | null) => {
    if (target) router.setParams({ path: target.path });
  };
  useKeyboardShortcuts((action) => {
    if (action === 'escape' && router.canGoBack()) {
      router.back();
      return true;
    }
    return false;
  });
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === 'ArrowLeft') show(prev);
      else if (event.key === 'ArrowRight') show(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  async function download() {
    setBusy(true);
    try {
      const result = proposalId
        ? await downloadFile(api.proposalFileUrl(proposalId, path), `제안-${name}`)
        : await downloadFromRepo(repoId, { path, snapshotId: snapshot, archive: false, fileName: name });
      if (result.message) notify(result.message);
    } catch (err) {
      notifyError('내려받지 못했습니다.', err instanceof ApiError ? err.message : undefined);
    } finally {
      setBusy(false);
    }
  }

  const kind = file ? previewKind(file) : null;
  return (
    <Screen>
      <Stack.Screen options={{ title: '미리 보기' }} />
      <View style={{ gap: spacing.xs }}>
        <Title style={{ fontSize: fontSize.lg }}>{name}</Title>
        {file ? (
          <Caption>
            {formatBytes(file.size)} · {proposalId ? '제안에 담긴 내용' : formatRelativeTime(file.updatedAt)}
            {total > 1 && index >= 0 ? ` · ${index + 1} / ${total}` : ''}
          </Caption>
        ) : null}
      </View>

      {state.loading ? (
        <Loading />
      ) : state.error ? (
        <ErrorNotice message={state.error} onRetry={state.reload} />
      ) : !file ? (
        <Card>
          <EmptyState icon="document-outline" title="파일이 없습니다" description="그 사이 옮겨졌거나 지워졌을 수 있습니다." />
        </Card>
      ) : kind ? (
        // 내용이 바뀌면(다른 파일·새 버전) 처음부터 다시 읽는다.
        <PreviewBody
          key={`${file.path} ${file.blobHash}`}
          url={
            proposalId
              ? api.proposalFileUrl(proposalId, file.path, true)
              : api.fileUrl(repoId, file.path, { snapshotId: snapshot, inline: true })
          }
          name={file.name}
          kind={kind}
        />
      ) : (
        <Card>
          <EmptyState icon="document-outline" title="미리 볼 수 없는 파일입니다" description="내려받으면 이 기기의 앱으로 열 수 있습니다." />
        </Card>
      )}

      {file ? (
        <Row gap={spacing.sm} wrap>
          <Button label="내려받기" icon="download-outline" onPress={() => void download()} loading={busy} />
          {total > 1 ? (
            <>
              <Button label="이전" accessibilityLabel="이전 파일" icon="chevron-back" variant="secondary" onPress={() => show(prev)} disabled={!prev} />
              <Button label="다음" accessibilityLabel="다음 파일" icon="chevron-forward" variant="secondary" onPress={() => show(next)} disabled={!next} />
            </>
          ) : null}
        </Row>
      ) : null}
    </Screen>
  );
}
