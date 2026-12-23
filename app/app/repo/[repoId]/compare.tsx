import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, Switch, Text, View } from 'react-native';
import { MAX_FILES_PER_REPO, MAX_PROPOSAL_CHANGES, formatBytes, hasRole, type RepoSummary } from '@listup/shared';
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
import { ApiError, api, getServerLimits, resolveApiUrl } from '../../../src/api/client';
import { askStaleUpload, confirmAction, notify, notifyError, notifySuccess } from '../../../src/lib/dialogs';
import { compareFolder, listRepoFolder, type RepoFile } from '../../../src/lib/folder-compare';
import { localFolderSupported, pickLocalFolder, type LocalEntry, type LocalFolder } from '../../../src/lib/local-folder';
import { LIST_PAGE } from '../../../src/lib/pure/list-window';
import { OFFLINE_HINT, describeCommitFailure } from '../../../src/lib/pure/transfer-report';
import { wantsExpect } from '../../../src/lib/pure/bulk-move';
import { createInParts, proposalPartCount, splitProposal } from '../../../src/lib/pure/proposal-parts';
import { checkUploadPlan, describeSkippedNames, describeUploadCheck, splitByName } from '../../../src/lib/pure/upload-check';
import { CommitFailed, committingProgress, isAbandoned, knownHashes, uploadAndCommit, uploadMany } from '../../../src/lib/transfer';
import { TransferBusy, runTransfer, useTransferBusy } from '../../../src/lib/transfer-store';
import { fontSize, monoFont, spacing, useTheme } from '../../../src/theme';

type Tab = 'repoOnly' | 'localOnly' | 'both';

/** 한 번에 그리는 최대 줄 수 — 수천 개를 한꺼번에 그리면 느리다. 고르기는 전체에 적용된다. */
const PAGE = LIST_PAGE;

/**
 * 내 폴더와 비교 — 저장소에서 보고 있던 폴더와 기기에서 고른 폴더를 파일 이름으로 견준다.
 * 폴더는 올 때마다 고르고 기억하지 않는다. 자동으로 다시 훑지 않는다.
 */
export default function CompareScreen() {
  const { repoId, path: rawPath } = useLocalSearchParams<{ repoId: string; path?: string }>();
  const basePath = rawPath ?? '';
  const { colors } = useTheme();

  const [repo, setRepo] = useState<RepoSummary | null>(null);
  const [repoFiles, setRepoFiles] = useState<RepoFile[] | null>(null);
  const [folder, setFolder] = useState<LocalFolder | null>(null);
  const [byName, setByName] = useState(false);
  const [tab, setTab] = useState<Tab>('repoOnly');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState(PAGE);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 받기·올리기는 전송 스토어가 맡고 진행 카드는 루트의 TransferHost 가 그린다. 이 저장소에 전송이 있으면 막는다.
  // 값 하나만 구독 — 진행률 이벤트마다 비교 화면이 다시 그려지지 않게.
  const transferBusy = useTransferBusy(repoId);
  const busy = scanning || transferBusy;
  // 전송은 이 화면이 사라져도 끝까지 간다. 끝난 뒤의 이동·다시 견주기(setState)는 화면이 남아 있을 때만 —
  // navigation.isFocused() 는 사라진 화면에서 믿을 수 없어 마운트 여부를 따로 적는다. 토스트는 늘 띄운다.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadRepo = useCallback(async () => {
    const [{ repo: summary }, files] = await Promise.all([api.getRepo(repoId), listRepoFolder(repoId, basePath)]);
    setRepo(summary);
    setRepoFiles(files);
  }, [repoId, basePath]);

  useEffect(() => {
    loadRepo().catch((err) => setError(err instanceof ApiError ? err.message : '저장소 목록을 불러오지 못했습니다.'));
  }, [loadRepo]);

  const comparison = useMemo(
    () => (repoFiles && folder ? compareFolder(repoFiles, folder.entries, byName) : null),
    [repoFiles, folder, byName],
  );

  // 목록이 바뀌면 고른 것과 펼친 수를 처음으로.
  useEffect(() => {
    setSelected(new Set());
    setShown(PAGE);
  }, [comparison, tab]);

  const isEditor = hasRole(repo?.role, 'editor');
  const where = basePath ? `/${basePath}` : '저장소 맨 위';

  async function choose() {
    setError(null);
    setScanning(true);
    try {
      const picked = await pickLocalFolder();
      if (picked) {
        setFolder(picked);
        await loadRepo();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '폴더를 읽지 못했습니다.');
    } finally {
      setScanning(false);
    }
  }

  /** 받기·올리기 뒤 — 다시 훑을 수 있으면(PC 앱·안드로이드) 폴더도, 저장소는 늘 다시. */
  async function refresh() {
    setScanning(true);
    try {
      if (folder?.rescan) setFolder(await folder.rescan());
      await loadRepo();
    } catch (err) {
      setError(err instanceof Error ? err.message : '다시 견주지 못했습니다.');
    } finally {
      setScanning(false);
    }
  }

  const keyOfRepo = (file: RepoFile) => `repo:${file.path}`;
  const keyOfLocal = (entry: LocalEntry) => `local:${entry.relativePath}`;

  async function download(files: RepoFile[]) {
    if (!folder) return;
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    const toFolder = folder.startSaving !== null;
    const ok = await confirmAction({
      title: `${files.length}개를 받을까요?`,
      message: toFolder
        ? `${formatBytes(totalBytes)} · '${folder.label}' 안에 저장소와 같은 폴더 구조로 넣습니다. 같은 이름이 이미 있으면 "이름 (1)" 로 둡니다.`
        : `${formatBytes(totalBytes)} · 브라우저는 고른 폴더에 쓸 수 없어 브라우저의 내려받기 폴더로 받습니다(폴더 구조 없이). 여러 파일을 받게 허용하라고 물을 수 있습니다. 폴더에 바로 넣으려면 PC 앱이나 안드로이드 앱을 쓰세요.`,
      confirmLabel: '받기',
    });
    if (!ok) return;

    const failures: string[] = [];
    let received = 0;
    const save = folder.startSaving?.() ?? null;
    const handle = runTransfer({
      kind: 'download',
      repoId,
      label: '받는 중',
      cancelMessage: '지금 받는 파일까지 받고 멈춥니다. 받은 파일은 그대로 둡니다.',
      totalFiles: files.length,
      task: async (onProgress, signal) => {
        let doneBytes = 0;
        for (const [index, file] of files.entries()) {
          if (signal.aborted) break;
          const report = (fraction: number) =>
            onProgress({
              sentBytes: doneBytes + file.size * fraction,
              totalBytes,
              doneFiles: index,
              totalFiles: files.length,
              current: file.name,
              phase: 'sending',
            });
          report(0);
          try {
            const link = await api.downloadLink(repoId, { path: file.path });
            const url = resolveApiUrl(link.url);
            if (save) {
              await save(file.relativePath, url, report);
            } else {
              const anchor = document.createElement('a');
              anchor.href = url;
              anchor.rel = 'noopener';
              document.body.appendChild(anchor);
              anchor.click();
              anchor.remove();
              // 브라우저가 연달아 누른 내려받기를 한데 묶어 막지 않게 조금씩 띄운다.
              await new Promise((resolve) => setTimeout(resolve, 400));
            }
            received += 1;
          } catch (err) {
            failures.push(`${file.relativePath}: ${err instanceof Error ? err.message : '받지 못했습니다'}`);
          }
          doneBytes += file.size;
        }
      },
    });
    await handle.promise;
    // 서버를 바꿨거나 로그아웃해 그만뒀다 — 스토어가 이미 알렸다.
    if (isAbandoned(handle.signal)) return;
    const details = failures.slice(0, 3).join('\n') || undefined;
    if (handle.signal.aborted) notify(`멈췄습니다 — ${received}/${files.length}개 받음`, details);
    else if (failures.length === 0) {
      // 웹의 폴더 없는 받기는 브라우저에 내려받기를 시작시킬 뿐이라 끝났는지는 알 수 없다.
      if (toFolder) notifySuccess(`${files.length}개를 받았습니다.`);
      else notifySuccess(`${files.length}개 받기를 시작했습니다.`, '브라우저의 내려받기 목록에서 확인하세요.');
    } else notifyError(`${received}개 받음, ${failures.length}개 실패`, details);
    if (toFolder && mountedRef.current) await refresh();
  }

  async function upload(entries: LocalEntry[]) {
    const { maxUploadBytes: maxBytes, maxRepoBytes, apiLevel } = await getServerLimits();
    const readable = entries.filter((entry) => !entry.unreadable);
    const fitting = readable.filter((entry) => entry.size <= maxBytes);
    const { usable: valid, ...skipped } = splitByName(
      fitting.map((entry) => ({ entry, path: basePath ? `${basePath}/${entry.relativePath}` : entry.relativePath })),
      apiLevel,
    );
    const tooLarge = readable.length - fitting.length;
    const skippedLines = [
      ...(tooLarge > 0 ? [`${tooLarge}개는 크기 한도(${formatBytes(maxBytes)})를 넘어 뺍니다.`] : []),
      ...describeSkippedNames({
        ...skipped,
        unreadable: entries.filter((entry) => entry.unreadable).map((entry) => entry.relativePath),
      }),
    ];
    if (valid.length === 0) {
      notifyError('올릴 수 있는 파일이 없습니다.', skippedLines.join('\n'));
      return;
    }
    // 올리기 전 검사(lib/pure/upload-check.ts) — 이름 겹침·파일 수·용량은 커밋·제안에서야 막혀 다 올린 바이트가
    // 헛것이 되므로 미리 본다. repoFiles 는 이 폴더 아래 전부(하위 폴더까지)이고, 올릴 경로도 모두 이 폴더 아래라
    // 겹침을 보기에 충분하다(이 폴더가 있으면 그 위 경로는 모두 폴더다). 파일 수·용량은 저장소 전체 기준이라 요약(repo)으로.
    if (repo && repoFiles) {
      const notice = describeUploadCheck(
        checkUploadPlan({
          items: valid.map((item) => ({ path: item.path, size: item.entry.size })),
          existing: new Map(repoFiles.map((file) => [file.path, file.size])),
          fileCount: repo.fileCount,
          totalSize: repo.totalSize,
          maxFiles: MAX_FILES_PER_REPO,
          maxRepoBytes,
        }),
      );
      if (notice) {
        notify(notice.title, notice.message, notice.tone);
        return;
      }
    }
    const totalBytes = valid.reduce((sum, item) => sum + item.entry.size, 0);
    const ok = await confirmAction({
      title: isEditor ? `${valid.length}개를 올릴까요?` : `${valid.length}개를 변경 제안으로 올릴까요?`,
      message:
        `${formatBytes(totalBytes)} · ${where} 아래에 내 폴더와 같은 폴더 구조로.` +
        skippedLines.map((line) => `\n${line}`).join('') +
        (isEditor ? '' : '\n열람 권한이라 저장소는 그대로이고, 편집자가 제안을 확인한 뒤 반영합니다.') +
        (!isEditor && valid.length > MAX_PROPOSAL_CHANGES
          ? `\n제안 하나에는 ${MAX_PROPOSAL_CHANGES}개까지라 제안 ${proposalPartCount(valid.length)}개로 나눕니다.`
          : ''),
      confirmLabel: '올리기',
    });
    if (!ok) return;

    const uploadItems = valid.map((item) => ({ source: item.entry.source, path: item.path }));
    const transfer = {
      kind: 'upload' as const,
      repoId,
      label: '올리는 중',
      cancelMessage: '올리던 파일은 끊고, 그때까지 다 올린 파일만 반영합니다.',
      totalFiles: uploadItems.length,
    };
    try {
      if (isEditor) {
        const handle = runTransfer({
          ...transfer,
          task: (report, signal) =>
            uploadAndCommit(repoId, uploadItems, report, signal, {
              // 견준 목록이 곧 사용자가 본 것이다 — 그 뒤 다른 사람이 같은 자리에 올린 파일을 말없이 덮지 않는다.
              known: repoFiles && wantsExpect(apiLevel) ? knownHashes(repoFiles) : null,
              askStale: askStaleUpload,
            }),
        });
        const { uploaded, failures, cancelled, offline, leftOut } = await handle.promise;
        // 서버를 바꿨거나 로그아웃해 그만뒀다 — 스토어가 이미 알렸다.
        if (isAbandoned(handle.signal)) return;
        const details = failures.slice(0, 3).map((f) => `${f.item.path}: ${f.message}`).join('\n') || undefined;
        if (offline) {
          notifyError(`연결이 끊겼습니다 — ${uploaded.length}/${uploadItems.length}개 올림`, OFFLINE_HINT);
        } else if (cancelled) {
          notify(
            `멈췄습니다 — ${uploaded.length}/${uploadItems.length}개 올림`,
            uploaded.length > 0 ? '다 올린 파일은 저장소에 반영했습니다.' : '저장소는 그대로입니다.',
          );
        } else if (failures.length === 0 && leftOut.length > 0) {
          notify(
            uploaded.length > 0 ? `${uploaded.length}개를 올렸습니다.` : '올리지 않았습니다.',
            `다른 사람이 바꾼 ${leftOut.length}개는 그대로 두었습니다: ${leftOut.slice(0, 3).join(', ')}${leftOut.length > 3 ? ` 외 ${leftOut.length - 3}개` : ''}`,
          );
        } else if (failures.length === 0) {
          notifySuccess(`${uploadItems.length}개를 올렸습니다.`);
        } else {
          notifyError(`${uploaded.length}개 올림, ${failures.length}개 실패`, details);
        }
      } else {
        // 제안 만들기까지 한 전송으로 — 그동안에도 진행 카드가 남는다.
        const folderLabel = folder?.label ?? '내 폴더';
        const handle = runTransfer({
          ...transfer,
          committingLabel: '제안 만드는 중',
          task: async (report, signal) => {
            const outcome = await uploadMany(repoId, uploadItems, report, signal);
            if (outcome.uploaded.length === 0 || isAbandoned(signal)) return { ...outcome, proposals: [], failure: null };
            report(committingProgress(uploadItems));
            try {
              const changes = outcome.uploaded.map(({ item, blob }) => ({ path: item.path, blobHash: blob.hash }));
              const { created, failure } = await createInParts(
                splitProposal(`내 폴더에서 ${changes.length}개 추가`, changes),
                async (part) =>
                  (
                    await api.createProposal(repoId, {
                      title: part.title,
                      description: `'${folderLabel}' 와 견줘 저장소에 없던 파일입니다.`,
                      changes: part.changes,
                    })
                  ).proposal,
              );
              return { ...outcome, proposals: created, failure };
            } catch (err) {
              throw new CommitFailed(err, outcome.uploaded.length);
            }
          },
        });
        const { uploaded, failures, cancelled, offline, proposals, failure } = await handle.promise;
        if (isAbandoned(handle.signal)) return;
        if (proposals.length > 0) {
          if (failure) {
            // 나눈 제안의 앞부분은 이미 만들어졌다 — 전부 실패한 것처럼 말하지 않는다.
            notifyError(
              `제안 ${proposals.length}개를 만들었지만 파일 ${failure.left}개는 담지 못했습니다.`,
              failure.error instanceof ApiError ? failure.error.message : undefined,
            );
          } else if (offline) {
            notifyError(`연결이 끊겼습니다 — 다 올린 ${uploaded.length}개로 제안을 만들었습니다.`, OFFLINE_HINT);
          } else if (failures.length > 0) {
            const why = failures.slice(0, 3).map((f) => `${f.item.path}: ${f.message}`).join('\n');
            notifyError(`${failures.length}개는 올리지 못했습니다.`, why);
          } else if (cancelled) notify(`멈췄습니다 — 다 올린 ${uploaded.length}개로 제안을 만들었습니다.`);
          // 그사이 다른 화면으로 갔으면 끌고 가지 않고 알리기만 한다.
          if (mountedRef.current) {
            router.push(proposals.length === 1 ? `/proposal/${proposals[0].id}` : `/repo/${repoId}/proposals`);
          } else if (proposals.length === 1) notifySuccess(`제안 #${proposals[0].number} 을 만들었습니다.`);
          else notifySuccess(`제안 ${proposals.length}개를 만들었습니다.`);
          return;
        }
        if (cancelled) notify('멈췄습니다.', '제안을 만들지 않았습니다.');
        else if (offline) notifyError('연결이 끊겼습니다 — 제안을 만들지 않았습니다.', OFFLINE_HINT);
        else notifyError('올리지 못했습니다.', failures.slice(0, 3).map((f) => `${f.item.path}: ${f.message}`).join('\n'));
      }
    } catch (err) {
      if (err instanceof TransferBusy) return;
      if (err instanceof CommitFailed) {
        // 다 올렸는데 커밋·제안이 막혔다 — 올린 파일이 저장소(제안)에 없다는 것을 분명히.
        const notice = describeCommitFailure(err.error, err.uploaded, isEditor ? 'commit' : 'proposal');
        notify(notice.title, notice.message, notice.tone);
      } else {
        notifyError(isEditor ? '반영하지 못했습니다.' : '제안을 만들지 못했습니다.', err instanceof ApiError ? err.message : undefined);
      }
    }
    if (mountedRef.current) await refresh();
  }

  if (!localFolderSupported) {
    return (
      <Screen>
        <Stack.Screen options={{ title: '내 폴더와 비교' }} />
        <EmptyState
          icon="folder-open-outline"
          title="이 기기에서는 폴더를 고를 수 없습니다"
          description="iOS 는 앱이 폴더를 통째로 고르지 못합니다. PC 앱이나 브라우저, 안드로이드에서 해 주세요."
        />
      </Screen>
    );
  }

  const counts = comparison
    ? {
        repoOnly: comparison.repoOnly.length,
        localOnly: comparison.localOnly.length,
        both: comparison.both.length,
      }
    : null;
  const sizeDiffers = comparison?.both.filter((match) => match.sizeDiffers).length ?? 0;

  const tabItems: { key: string; label: string; detail: string; size: number; sizeDiffers?: boolean }[] = !comparison
    ? []
    : tab === 'repoOnly'
      ? comparison.repoOnly.map((file) => ({ key: keyOfRepo(file), label: file.relativePath, detail: '', size: file.size }))
      : tab === 'localOnly'
        ? comparison.localOnly.map((entry) => ({ key: keyOfLocal(entry), label: entry.relativePath, detail: '', size: entry.size }))
        : comparison.both.map((match) => ({
            key: `both:${match.key}`,
            label: byName ? match.key : match.repo[0].relativePath,
            detail: describeMatch(match.repo, match.local, byName, match.sizeDiffers),
            size: match.repo[0].size,
            sizeDiffers: match.sizeDiffers,
          }));
  const selectable = tab !== 'both';
  const selectedCount = tabItems.filter((item) => selected.has(item.key)).length;

  const toggle = (key: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const allSelected = selectable && tabItems.length > 0 && selectedCount === tabItems.length;

  const act = () => {
    if (!comparison) return;
    if (tab === 'repoOnly') void download(comparison.repoOnly.filter((file) => selected.has(keyOfRepo(file))));
    if (tab === 'localOnly') void upload(comparison.localOnly.filter((entry) => selected.has(keyOfLocal(entry))));
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: '내 폴더와 비교' }} />
      <View style={{ gap: spacing.sm }}>
        <Title>내 폴더와 비교</Title>
        <Subtitle>
          기기에서 고른 폴더를 저장소 폴더와 파일 이름으로 견줍니다. 내용은 보지 않고, 크기가 다르면 표시합니다.
          폴더는 비교할 때마다 고릅니다.
        </Subtitle>
        <Caption style={{ fontFamily: monoFont }}>
          저장소: {repo ? `${repo.name} / ` : ''}
          {basePath || '(맨 위)'}
        </Caption>
      </View>

      {error ? (
        <ErrorNotice
          message={error}
          onRetry={
            repoFiles
              ? undefined
              : () => {
                  setError(null);
                  loadRepo().catch((err) => setError(err instanceof ApiError ? err.message : '저장소 목록을 불러오지 못했습니다.'));
                }
          }
        />
      ) : null}

      <Card style={{ gap: spacing.md }}>
        {folder ? (
          <View style={{ gap: 2 }}>
            <Caption>내 폴더</Caption>
            <Body numberOfLines={2} style={{ fontFamily: monoFont }}>
              {folder.label}
            </Body>
            <Caption>
              파일 {folder.entries.length}개{folder.truncated ? ' (너무 많아 일부만 훑었습니다 — 없다고 나온 것 중 실제로 있는 것이 섞일 수 있습니다)' : ''}
            </Caption>
          </View>
        ) : (
          <Caption>견줄 폴더를 골라 주세요.</Caption>
        )}
        <Row gap={spacing.sm} wrap>
          <Button
            label={folder ? '다른 폴더 고르기' : '폴더 고르기'}
            icon="folder-open-outline"
            variant={folder ? 'secondary' : 'primary'}
            loading={scanning && !folder}
            disabled={busy}
            onPress={() => void choose()}
          />
          {folder?.rescan ? (
            <Button label="다시 훑기" icon="refresh" variant="secondary" loading={scanning} disabled={busy} onPress={() => void refresh()} />
          ) : null}
        </Row>
        <Pressable
          onPress={() => setByName(!byName)}
          accessibilityRole="switch"
          aria-checked={byName}
          accessibilityLabel="폴더 구조 무시하고 이름만 비교"
          style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Body>폴더 구조 무시하고 이름만 비교</Body>
            <Caption>
              {byName
                ? '어느 하위 폴더에 있든 이름이 같으면 같은 파일로 봅니다.'
                : '하위 폴더 경로까지 같아야 같은 파일로 봅니다 (앨범/노래.mp3 ↔ 앨범/노래.mp3).'}
            </Caption>
          </View>
          <Switch value={byName} onValueChange={setByName} trackColor={{ true: colors.accent, false: colors.inputBorder }} aria-hidden />
        </Pressable>
      </Card>

      {!repoFiles && !error ? <Loading label="저장소 목록 불러오는 중…" /> : null}

      {comparison && counts ? (
        <>
          <ChipGroup role="tablist" accessibilityLabel="비교 결과">
            <Chip role="tab" label={`저장소에만 ${counts.repoOnly}`} active={tab === 'repoOnly'} onPress={() => setTab('repoOnly')} />
            <Chip role="tab" label={`내 폴더에만 ${counts.localOnly}`} active={tab === 'localOnly'} onPress={() => setTab('localOnly')} />
            <Chip
              role="tab"
              label={`둘 다 ${counts.both}${sizeDiffers ? ` (크기 다름 ${sizeDiffers})` : ''}`}
              active={tab === 'both'}
              onPress={() => setTab('both')}
            />
          </ChipGroup>
          {byName && comparison.groupedNames > 0 ? (
            <Caption>같은 이름이 여러 곳에 있는 {comparison.groupedNames}개는 "둘 다"에 한데 묶었습니다.</Caption>
          ) : null}

          <Card padded={false}>
            {tabItems.length === 0 ? (
              <EmptyState
                icon="checkmark-done-outline"
                title={tab === 'repoOnly' ? '저장소에만 있는 파일이 없습니다' : tab === 'localOnly' ? '내 폴더에만 있는 파일이 없습니다' : '겹치는 파일이 없습니다'}
              />
            ) : (
              <>
                {selectable ? (
                  <>
                    <Pressable
                      onPress={() => setSelected(allSelected ? new Set() : new Set(tabItems.map((item) => item.key)))}
                      accessibilityRole="checkbox"
                      aria-checked={allSelected}
                      accessibilityLabel="모두 고르기"
                      style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.lg }}
                    >
                      <Ionicons name={allSelected ? 'checkbox' : 'square-outline'} size={20} color={allSelected ? colors.accent : colors.textMuted} />
                      <Body style={{ flex: 1 }}>모두 고르기</Body>
                      <Caption>{selectedCount}개 고름</Caption>
                    </Pressable>
                    <Divider />
                  </>
                ) : null}
                {tabItems.slice(0, shown).map((item, index) => {
                  const checked = selected.has(item.key);
                  return (
                    <View key={item.key}>
                      {index > 0 ? <Divider /> : null}
                      <Pressable
                        onPress={selectable ? () => toggle(item.key) : undefined}
                        disabled={!selectable}
                        accessibilityRole={selectable ? 'checkbox' : undefined}
                        aria-checked={selectable ? checked : undefined}
                        accessibilityLabel={item.label}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: spacing.md,
                          paddingVertical: spacing.md,
                          paddingHorizontal: spacing.lg,
                        }}
                      >
                        {selectable ? (
                          <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={20} color={checked ? colors.accent : colors.textMuted} />
                        ) : null}
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text numberOfLines={1} ellipsizeMode="middle" style={{ color: colors.text, fontSize: fontSize.sm }}>
                            {item.label}
                          </Text>
                          {item.detail ? <Caption numberOfLines={2}>{item.detail}</Caption> : null}
                        </View>
                        {item.sizeDiffers ? <Badge label="크기 다름" tone="warning" /> : null}
                        <Caption>{formatBytes(item.size)}</Caption>
                      </Pressable>
                    </View>
                  );
                })}
                {tabItems.length > shown ? (
                  <>
                    <Divider />
                    <View style={{ padding: spacing.md }}>
                      <Button label={`${tabItems.length - shown}개 더 보기`} variant="ghost" compact onPress={() => setShown(shown + PAGE)} />
                    </View>
                  </>
                ) : null}
              </>
            )}
          </Card>

          {tab === 'repoOnly' ? (
            <Button
              label={selectedCount > 0 ? `고른 ${selectedCount}개 ${folder?.startSaving ? '내 폴더로 받기' : '받기'}` : '받을 파일을 고르세요'}
              icon="download-outline"
              full
              disabled={selectedCount === 0 || busy}
              onPress={act}
            />
          ) : null}
          {tab === 'localOnly' ? (
            <Button
              label={
                selectedCount > 0
                  ? `고른 ${selectedCount}개 ${isEditor ? '저장소에 올리기' : '변경 제안으로 올리기'}`
                  : '올릴 파일을 고르세요'
              }
              icon="cloud-upload-outline"
              full
              disabled={selectedCount === 0 || busy}
              onPress={act}
            />
          ) : null}
          {tab === 'repoOnly' && folder && !folder.startSaving ? (
            <Caption>
              브라우저는 고른 폴더에 쓸 수 없어 브라우저의 내려받기 폴더로 받습니다. 폴더에 바로 넣으려면 PC 앱이나
              안드로이드 앱을 쓰세요.
            </Caption>
          ) : null}
          {Platform.OS === 'web' && folder && !folder.rescan ? (
            <Caption>받거나 올린 뒤 결과를 다시 보려면 폴더를 다시 고르세요.</Caption>
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}

function describeMatch(repo: RepoFile[], local: LocalEntry[], byName: boolean, sizeDiffers: boolean): string {
  const parts: string[] = [];
  if (byName) {
    parts.push(`저장소: ${repo.map((file) => file.relativePath).join(', ')}`);
    parts.push(`내 폴더: ${local.map((entry) => entry.relativePath).join(', ')}`);
  }
  if (sizeDiffers) {
    parts.push(`크기 다름 — 저장소 ${repo.map((file) => formatBytes(file.size)).join(', ')} · 내 폴더 ${local.map((entry) => formatBytes(entry.size)).join(', ')}`);
  }
  return parts.join('\n');
}
