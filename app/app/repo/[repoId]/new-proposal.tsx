import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack, router, useLocalSearchParams, useNavigation } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { formatBytes, normalizePath, type FileEntry, type TreeListing } from '@listup/shared';
import {
  Badge,
  Body,
  Button,
  Caption,
  Card,
  Divider,
  ErrorNotice,
  Field,
  IconButton,
  Input,
  Loading,
  Row,
  Screen,
  Subtitle,
  Title,
} from '../../../src/components/ui';
import { ApiError, api, getMaxUploadBytes, getServerLimits } from '../../../src/api/client';
import { confirmAction, notify, notifyError } from '../../../src/lib/dialogs';
import { pickFiles } from '../../../src/lib/files';
import { LIST_PAGE, windowRows } from '../../../src/lib/pure/list-window';
import { describeTooManyChanges } from '../../../src/lib/pure/proposal-parts';
import { duplicateKeys, isPathStaged, mergeStaged, stagedPathSet, type StagedChange } from '../../../src/lib/pure/staged-changes';
import { OFFLINE_HINT } from '../../../src/lib/pure/transfer-report';
import { canonicalPath, describeSkippedNames, usablePath } from '../../../src/lib/pure/upload-check';
import { isAbandoned, uploadMany } from '../../../src/lib/transfer';
import { TransferBusy, runTransfer, useTransferRunning, type TransferHandle } from '../../../src/lib/transfer-store';
import { useAsync } from '../../../src/lib/useAsync';
import { fontSize, monoFont, spacing, useTheme } from '../../../src/theme';

export default function NewProposalScreen() {
  const { repoId, path: initialPath } = useLocalSearchParams<{ repoId: string; path?: string }>();
  const { colors } = useTheme();
  const navigation = useNavigation();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [staged, setStaged] = useState<StagedChange[]>([]);
  // 올리기를 기다린 뒤(addFiles)에는 클로저의 staged 가 옛 값이라, 무엇이 바뀌었는지 알릴 때 지금 값을 본다.
  const stagedRef = useRef(staged);
  stagedRef.current = staged;
  // 담는 중인 파일은 전송 스토어가 올리고 진행 카드는 루트의 TransferHost 가 그린다. 이 화면이 시작한 것만 본다.
  const [jobId, setJobId] = useState<number | null>(null);
  // 진행률이 아니라 "아직 담는 중인가" 하나만 지켜본다 — useTransfers 는 진행 이벤트마다 화면 전체를 다시 그렸다.
  const uploading = useTransferRunning(jobId);
  const jobRef = useRef<TransferHandle<unknown> | null>(null);
  // 담는 동안 화면을 버리면(뒤로 → 버리기) 응답 뒤의 setState·토스트를 하지 않는다.
  const mountedRef = useRef(true);
  // 선택기가 돌아온 뒤 한도를 확인하고 올리기 시작하기 전까지 다시 눌리지 않게 한다.
  const [preparing, setPreparing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // 오류는 누른 자리 가까이에 — 담기 실패는 「파일 담기」 카드에, 올리기 실패는 「제안 올리기」 바로 위에. 맨 위 한 곳에만
  // 띄우면 아래에서 버튼을 누른 사람에게는 아무 일도 일어나지 않은 것으로 보인다.
  const [addError, setAddError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [browsePath, setBrowsePath] = useState(initialPath ?? '');
  // 같은 파일을 두 번 담아도 key 가 겹치지 않도록 화면 안에서만 쓰는 일련번호.
  const keySeq = useRef(0);
  // 제출 성공 뒤 router.replace 는 '작성 중 나가기' 경고를 띄우지 않도록 표시한다.
  const submittedRef = useRef(false);
  // 제출 응답을 기다리는 동안 뒤로 가서 화면을 버리면, 응답 뒤 router.replace 가 그때 보던 다른 화면을 바꿔 버린다.
  const submittingRef = useRef(false);

  // 화면이 사라지면 담던 파일을 확인 없이 멈춘다(owner 'screen') — beforeRemove 가 이미 「버릴까요?」를 물었다.
  // 담은 blob 은 제안에 들어가지 않으면 서버 GC 가 치운다.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      jobRef.current?.abort();
    };
  }, []);

  // 삭제 제안을 고르기 위해 현재 저장소 내용을 보여준다.
  const treeState = useAsync<TreeListing>(
    async () => (await api.listFiles(repoId, browsePath)).tree,
    [repoId, browsePath],
  );

  // 파일이 많은 폴더는 나눠 그린다. 폴더를 옮기면 처음부터.
  const [shownRows, setShownRows] = useState(LIST_PAGE);
  useEffect(() => setShownRows(LIST_PAGE), [browsePath]);
  const visible = useMemo(
    () => windowRows(treeState.data?.dirs ?? [], treeState.data?.files ?? [], shownRows),
    [treeState.data, shownRows],
  );
  const stagedPaths = useMemo(() => stagedPathSet(staged), [staged]);

  // 작성 중인 내용이 있으면 뒤로 가기 전에 한 번 확인한다.
  // 첫 파일을 담는 중에도 (아직 staged 가 비어 있어도) 나가면 그 작업이 버려지므로 확인한다.
  const hasDraft =
    staged.length > 0 || title.trim() !== '' || description.trim() !== '' || uploading || preparing;
  useEffect(() => {
    if (!hasDraft) return;
    return navigation.addListener('beforeRemove', (event) => {
      if (submittedRef.current) return;
      event.preventDefault();
      // 제출 중에는 대화상자 없이 막는다 — 응답이 오면 제안 상세로 넘어간다.
      if (submittingRef.current) return;
      void confirmAction({
        title: '작성 중인 제안을 버릴까요?',
        message: '담은 파일과 입력한 제목·설명이 사라집니다.',
        confirmLabel: '버리기',
        destructive: true,
      }).then((ok) => {
        if (ok) navigation.dispatch(event.data.action);
      });
    });
  }, [navigation, hasDraft]);

  async function addFiles() {
    if (uploading || preparing) return;
    let sources;
    try {
      const picked = await pickFiles(true);
      sources = picked.sources;
      if (picked.unreadable.length > 0) {
        notifyError(describeSkippedNames({ invalid: [], duplicates: [], unreadable: picked.unreadable }).join('\n'));
      }
    } catch {
      notifyError('파일을 선택하지 못했습니다.');
      return;
    }
    if (sources.length === 0) return;
    setPreparing(true);
    try {
      setAddError(null);
      // 새로 담는 파일은 지금 탐색 중인 폴더에 넣는다.
      const targetFolder = browsePath;
      // 한도는 서버 설정을 따르므로 서버에 물어본 값으로 거른다.
      const maxBytes = await getMaxUploadBytes();
      const tooLarge = sources.filter((source) => source.size > maxBytes).map((source) => source.name);
      const accepted = sources.filter((source) => source.size <= maxBytes);
      const added: StagedChange[] = [];
      // 서버가 쓰는 모양으로. 쓸 수 없는 이름은 그대로 담아 경로 칸에서 고치게 한다(제출 때 막는다).
      const items = accepted.map((source) => ({
        source,
        path: canonicalPath(targetFolder ? `${targetFolder}/${source.name}` : source.name),
      }));
      // 제안 하나에 담을 수 있는 수를 넘으면 보내기 전에 막는다 — 다 올린 뒤 제출에서야 막히지 않게.
      const already = new Set(stagedRef.current.map((change) => canonicalPath(change.path)));
      const fresh = new Set(items.map((item) => item.path).filter((path) => !already.has(path)));
      const tooMany = describeTooManyChanges(stagedRef.current.length + fresh.size);
      if (tooMany) {
        setAddError(tooMany);
        return;
      }
      if (accepted.length > 0) {
        // 제안용 blob 은 미리 나눠 올려 둔다. 저장소 내용은 아직 그대로다.
        let handle;
        try {
          handle = runTransfer({
            kind: 'upload',
            repoId,
            label: '담는 중',
            cancelMessage: '담던 파일은 끊습니다. 그때까지 다 담은 파일은 제안에 남습니다.',
            owner: 'screen',
            totalFiles: accepted.length,
            task: (report, signal) => uploadMany(repoId, items, report, signal),
          });
        } catch (err) {
          if (err instanceof TransferBusy) return;
          throw err;
        }
        jobRef.current = handle;
        setJobId(handle.id);
        const { uploaded, failures, cancelled, offline } = await handle.promise;
        // 화면을 버려 멈췄거나, 서버를 바꿔 그만뒀다 — 담을 곳이 없다.
        if (!mountedRef.current || isAbandoned(handle.signal)) return;
        if (cancelled) notify(`멈췄습니다 — ${uploaded.length}/${accepted.length}개 담음`);
        if (offline) notifyError(`연결이 끊겼습니다 — ${uploaded.length}/${accepted.length}개 담음`, OFFLINE_HINT);
        for (const { item, blob } of uploaded) {
          keySeq.current += 1;
          added.push({
            key: `upload:${keySeq.current}`,
            path: item.path,
            blobHash: blob.hash,
            size: blob.size,
            originalName: item.source.name,
          });
        }
        if (failures.length === 1) {
          setAddError(`${failures[0].item.source.name}: ${failures[0].message}`);
        } else if (failures.length > 1) {
          // 여러 개가 실패하면 처음 하나만 보여 주지 않고 개수와 앞쪽 이름·이유를 함께 알린다.
          const shown = failures.slice(0, 3).map((f) => `${f.item.source.name}: ${f.message}`);
          const rest = failures.length - shown.length;
          setAddError(`${failures.length}개를 담지 못했습니다 — ${shown.join(', ')}${rest > 0 ? ` 외 ${rest}개` : ''}`);
        }
      }
      // 이미 담은 경로를 다시 담으면(고친 파일을 다시 고른 것) 묻지 않고 새 파일로 바꾸고 알린다 — 예전에는
      // 두 줄이 되어 제출 때에야 막혔다. 올린 것만 바꾼다(실패·멈춘 파일의 옛 줄은 그대로 남는다).
      if (added.length > 0) {
        const { replacedPaths } = mergeStaged(stagedRef.current, added);
        setStaged((prev) => mergeStaged(prev, added).staged);
        if (replacedPaths.length > 0) {
          const shown = replacedPaths.slice(0, 3).join(', ');
          const rest = replacedPaths.length - Math.min(replacedPaths.length, 3);
          notify(
            `이미 담은 ${replacedPaths.length}개는 새 파일로 바꿨습니다`,
            `${shown}${rest > 0 ? ` 외 ${rest}개` : ''}`,
          );
        }
      }
      if (tooLarge.length > 0) {
        notifyError(
          '너무 큰 파일은 건너뛰었습니다.',
          `파일 하나는 ${formatBytes(maxBytes)}까지 담을 수 있습니다: ${tooLarge.join(', ')}`,
        );
      }
    } finally {
      if (mountedRef.current) setPreparing(false);
    }
  }

  // 줄(memo)에 넘기는 함수라 바뀌지 않게 — setStaged 만 써서 이번 렌더의 값이 필요 없다.
  const stageDeletionOf = useCallback((filePath: string) => {
    setStaged((prev) => {
      // 경로 칸에 `a//b.txt` 처럼 적어 둔 줄도 같은 파일이다 — 정규화해서 견준다.
      if (isPathStaged(prev, filePath)) return prev;
      return [
        ...prev,
        {
          key: `delete:${filePath}`,
          path: filePath,
          blobHash: null,
          size: 0,
          originalName: filePath,
        },
      ];
    });
  }, []);

  function updatePath(key: string, nextPath: string) {
    setStaged((prev) =>
      prev.map((change) => (change.key === key ? { ...change, path: nextPath } : change)),
    );
  }

  function removeStaged(key: string) {
    setStaged((prev) => prev.filter((change) => change.key !== key));
  }

  async function submit() {
    setSubmitError(null);
    if (!title.trim()) {
      setSubmitError('제안 제목을 입력해 주세요.');
      return;
    }
    if (staged.length === 0) {
      setSubmitError('바꿀 파일을 하나 이상 담아 주세요.');
      return;
    }
    const tooMany = describeTooManyChanges(staged.length);
    if (tooMany) {
      setSubmitError(tooMany);
      return;
    }

    const seen = new Set<string>();
    for (const change of staged) {
      const normalized = normalizePath(change.path);
      if (!normalized) {
        setSubmitError(`경로가 올바르지 않습니다: ${change.path || '(빈 값)'}`);
        return;
      }
      if (seen.has(normalized)) {
        setSubmitError(`같은 경로가 두 번 들어 있습니다: ${normalized}`);
        return;
      }
      seen.add(normalized);
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      // 옛 서버가 받지 않는 이름이면 어느 줄인지 알린다 — 서버의 400 은 경로를 말해 주지 않는다.
      const { apiLevel } = await getServerLimits();
      const refused = staged.find((change) => usablePath(change.path, apiLevel) === null);
      if (refused) {
        setSubmitError(`이 서버는 이어 붙인 이모지가 든 이름을 받지 않습니다. 경로를 고쳐 주세요: ${refused.path}`);
        return;
      }
      const { proposal } = await api.createProposal(repoId, {
        title: title.trim(),
        description: description.trim() || undefined,
        changes: staged.map((change) => ({
          path: normalizePath(change.path)!,
          blobHash: change.blobHash,
        })),
      });
      submittedRef.current = true;
      router.replace(`/proposal/${proposal.id}`);
    } catch (err) {
      setSubmitError(err instanceof ApiError ? err.message : '제안을 만들지 못했습니다.');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  // 경로 칸을 고쳐 다른 줄과 같아진 줄 — 그 줄에 바로 표시하고 제출을 미리 막는다(서버도 400 으로 거절한다).
  const duplicated = duplicateKeys(staged);

  // 제출 버튼이 흐린 이유 — 제목 칸은 화면 맨 위라 버튼만 봐서는 알 수 없다.
  const submitBlocker = !title.trim()
    ? '제목을 입력하면 올릴 수 있습니다.'
    : staged.length === 0
      ? '파일을 담거나 지울 파일을 골라야 올릴 수 있습니다.'
      : uploading || preparing
        ? '파일을 담는 중입니다. 끝나면 올릴 수 있습니다.'
        : duplicated.size > 0
          ? '경로가 같은 줄이 있습니다. 경로를 고치거나 하나를 빼면 올릴 수 있습니다.'
          : null;

  return (
    <Screen>
      <Stack.Screen options={{ title: '변경 제안 만들기' }} />

      <View style={{ gap: spacing.sm }}>
        <Title>변경 제안 만들기</Title>
        <Subtitle>
          담은 내용은 바로 반영되지 않습니다. 편집 권한이 있는 멤버가 확인한 뒤 저장소에 반영합니다.
        </Subtitle>
      </View>

      <Card style={{ gap: spacing.lg }}>
        <Field label="제목">
          <Input
            value={title}
            onChangeText={setTitle}
            placeholder="예: 3월 회의록 오타 수정"
            maxLength={120}
          />
        </Field>
        <Field label="설명" hint="선택 사항 — 무엇을 왜 바꿨는지 적어 두면 검토가 빨라집니다.">
          <Input
            value={description}
            onChangeText={setDescription}
            placeholder="바꾼 이유를 적어 주세요."
            multiline
            style={{ minHeight: 88, textAlignVertical: 'top' }}
          />
        </Field>
      </Card>

      <Card style={{ gap: spacing.md }}>
        <Row style={{ justifyContent: 'space-between' }}>
          <Body style={{ fontWeight: '600' }}>담은 변경 ({staged.length})</Body>
          <Button
            label="파일 담기"
            icon="add"
            compact
            onPress={addFiles}
            loading={uploading || preparing}
          />
        </Row>
        <Caption>
          현재 폴더: {browsePath === '' ? '최상위 폴더' : browsePath} — 새로 담는 파일은 이
          폴더에 저장됩니다. 아래 목록에서 다른 폴더를 열면 바뀝니다.
        </Caption>

        {addError ? <ErrorNotice message={addError} /> : null}

        {staged.length === 0 ? (
          <Caption>
            올릴 파일을 담거나, 아래 목록에서 지우고 싶은 파일을 선택하세요. 같은 경로에 기존 파일이
            있으면 수정으로, 없으면 추가로 처리됩니다.
          </Caption>
        ) : (
          <View style={{ gap: spacing.md }}>
            {staged.map((change) => (
              <View key={change.key} style={{ gap: spacing.xs }}>
                <Row style={{ justifyContent: 'space-between' }}>
                  <Row gap={spacing.sm} style={{ flex: 1 }}>
                    <Badge
                      label={change.blobHash === null ? '삭제' : '올림'}
                      tone={change.blobHash === null ? 'danger' : 'accent'}
                    />
                    <Caption numberOfLines={1} style={{ flex: 1 }}>
                      {change.originalName}
                      {change.blobHash !== null ? ` · ${formatBytes(change.size)}` : ''}
                    </Caption>
                  </Row>
                  <IconButton
                    icon="close"
                    label={`이 변경 빼기, ${change.path || change.originalName}`}
                    onPress={() => removeStaged(change.key)}
                  />
                </Row>
                {change.blobHash === null ? (
                  <Body style={{ fontFamily: monoFont, fontSize: fontSize.sm }}>{change.path}</Body>
                ) : (
                  <Input
                    value={change.path}
                    onChangeText={(value) => updatePath(change.key, value)}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="저장할 경로 (예: 문서/회의록.md)"
                    style={{ fontFamily: monoFont, fontSize: fontSize.sm }}
                  />
                )}
                {duplicated.has(change.key) ? (
                  <Caption style={{ color: colors.danger }}>다른 줄과 경로가 같습니다 — 경로를 고치거나 하나를 빼 주세요.</Caption>
                ) : null}
              </View>
            ))}
          </View>
        )}
      </Card>

      {/* 저장소 파일 목록은 길 수 있다 — 그 아래에 두면 버튼도, 왜 못 올리는지도 화면 밖이다. */}
      <View style={{ gap: spacing.sm }}>
        {submitError ? <ErrorNotice message={submitError} /> : null}
        {submitBlocker ? <Caption>{submitBlocker}</Caption> : null}
        <Button
          label={`제안 올리기 (${staged.length}개 변경)`}
          onPress={submit}
          loading={submitting}
          disabled={staged.length === 0 || !title.trim() || uploading || preparing || duplicated.size > 0}
          full
        />
      </View>

      <Card padded={false} style={{ paddingVertical: spacing.md }}>
        <View style={{ paddingHorizontal: spacing.lg, gap: spacing.xs, marginBottom: spacing.sm }}>
          <Body style={{ fontWeight: '600' }}>저장소에 있는 파일</Body>
          <Caption>
            {browsePath === '' ? '최상위 폴더' : browsePath} — 지우고 싶은 파일을 눌러 담을 수
            있습니다.
          </Caption>
        </View>

        {browsePath !== '' ? (
          <Pressable
            onPress={() => setBrowsePath(browsePath.split('/').slice(0, -1).join('/'))}
            accessibilityRole="button"
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.md,
              paddingHorizontal: spacing.lg,
              paddingVertical: spacing.md,
            }}
          >
            <Ionicons name="arrow-up" size={18} color={colors.textMuted} />
            <Caption>상위 폴더로</Caption>
          </Pressable>
        ) : null}

        {treeState.loading ? (
          <Loading label="목록 불러오는 중…" />
        ) : treeState.error ? (
          <View style={{ paddingHorizontal: spacing.lg }}>
            <ErrorNotice message={treeState.error} onRetry={treeState.reload} />
          </View>
        ) : treeState.data ? (
          <>
            {visible.dirs.map((dir) => (
              <Pressable
                key={dir.path}
                onPress={() => setBrowsePath(dir.path)}
                accessibilityRole="button"
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: spacing.md,
                  paddingHorizontal: spacing.lg,
                  paddingVertical: spacing.md,
                  backgroundColor: pressed ? colors.surfaceAlt : 'transparent',
                })}
              >
                <Ionicons name="folder" size={18} color={colors.accent} />
                <Body style={{ flex: 1 }} numberOfLines={1}>
                  {dir.name}
                </Body>
                <Ionicons name="chevron-forward" size={16} color={colors.textFaint} />
              </Pressable>
            ))}

            {visible.files.map((file) => (
              <DeletableRow
                key={file.path}
                file={file}
                staged={stagedPaths.has(normalizePath(file.path) ?? file.path)}
                onPress={stageDeletionOf}
              />
            ))}

            {visible.rest > 0 ? (
              <>
                <Divider />
                <View style={{ padding: spacing.md, alignItems: 'center' }}>
                  <Button
                    label={`${visible.rest}개 더 보기`}
                    icon="chevron-down"
                    variant="ghost"
                    compact
                    onPress={() => setShownRows((prev) => prev + LIST_PAGE)}
                  />
                </View>
              </>
            ) : null}

            {treeState.data.dirs.length === 0 && treeState.data.files.length === 0 ? (
              <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.md }}>
                <Caption>이 폴더에는 파일이 없습니다.</Caption>
              </View>
            ) : null}
          </>
        ) : null}
      </Card>
    </Screen>
  );
}

/** 저장소에 있는 파일 한 줄 — 누르면 지우는 변경으로 담는다. 제목을 한 글자 칠 때마다 수백 줄을 다시 그리지 않게 memo. */
const DeletableRow = memo(function DeletableRow({
  file,
  staged,
  onPress,
}: {
  file: FileEntry;
  staged: boolean;
  onPress: (path: string) => void;
}) {
  const { colors } = useTheme();
  return (
    <View>
      <Divider />
      <Pressable
        onPress={() => onPress(file.path)}
        accessibilityRole="button"
        disabled={staged}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.md,
          opacity: staged ? 0.5 : 1,
          backgroundColor: pressed ? colors.surfaceAlt : 'transparent',
        })}
      >
        <Ionicons name="document-outline" size={18} color={colors.textMuted} />
        <View style={{ flex: 1 }}>
          <Body numberOfLines={1}>{file.name}</Body>
          <Caption>{formatBytes(file.size)}</Caption>
        </View>
        {staged ? <Caption>담김</Caption> : <Caption style={{ color: colors.danger }}>삭제 담기</Caption>}
      </Pressable>
    </View>
  );
});
