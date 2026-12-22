import * as Clipboard from 'expo-clipboard';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Image, Platform, View, useWindowDimensions } from 'react-native';
import { formatBytes, formatRelativeTime, type FileEntry } from '@listup/shared';
import {
  Body,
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
import { ApiError, api, authHeaders } from '../../../src/api/client';
import { notify, notifyError, notifySuccess } from '../../../src/lib/dialogs';
import { sortFiles, useFileSort } from '../../../src/lib/file-sort';
import { downloadFromRepo } from '../../../src/lib/files';
import { decodeText, previewKind, previewNeighbors } from '../../../src/lib/pure/preview';
import { parentPath, useKeyboardShortcuts } from '../../../src/lib/shortcuts';
import { useAsync } from '../../../src/lib/useAsync';
import { fontSize, monoFont, radius, spacing, useTheme } from '../../../src/theme';

/** 그림 칸의 높이 — 창에서 머리글과 아래 버튼이 함께 보일 만큼 뺀다. */
const IMAGE_CHROME = 300;
const IMAGE_MIN_HEIGHT = 240;

/**
 * 파일 미리 보기 — 받지 않고 그림·글을 본다. 앞뒤로 넘기는 순서는 파일 목록에서 보던 정렬 그대로다.
 * `snapshot` 이 있으면 그 시점의 파일을 본다. 볼 수 없는 형식의 파일은 목록이 여기로 보내지 않지만, 주소로 직접 오면 받기만 권한다.
 */
export default function PreviewScreen() {
  const { repoId, path = '', snapshot } = useLocalSearchParams<{ repoId: string; path?: string; snapshot?: string }>();
  const [order] = useFileSort();
  const [busy, setBusy] = useState(false);

  const folder = parentPath(path) ?? '';
  const state = useAsync(() => api.listFiles(repoId, folder, snapshot), [repoId, folder, snapshot]);
  const files = useMemo(() => (state.data ? sortFiles(state.data.tree.files, order) : []), [state.data, order]);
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
      const result = await downloadFromRepo(repoId, { path, snapshotId: snapshot, archive: false, fileName: name });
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
            {formatBytes(file.size)} · {formatRelativeTime(file.updatedAt)}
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
        <PreviewBody key={`${file.path} ${file.blobHash}`} repoId={repoId} file={file} snapshot={snapshot} kind={kind} />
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

type Loaded = { uri: string } | { text: string };

function PreviewBody({ repoId, file, snapshot, kind }: { repoId: string; file: FileEntry; snapshot?: string; kind: 'image' | 'text' }) {
  const { colors } = useTheme();
  const { height } = useWindowDimensions();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const url = api.fileUrl(repoId, file.path, { snapshotId: snapshot, inline: true });

  useEffect(() => {
    // 폰의 그림은 <Image> 가 로그인 헤더와 함께 직접 받는다. 웹의 <img> 는 헤더를 못 실어 받아서 blob 주소로 준다.
    if (kind === 'image' && Platform.OS !== 'web') {
      setLoaded({ uri: url });
      return;
    }
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setLoaded(null);
    void (async () => {
      try {
        const response = await fetch(url, { headers: authHeaders(), signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        if (kind === 'image') {
          const blob = await response.blob();
          if (controller.signal.aborted) return;
          objectUrl = URL.createObjectURL(blob);
          setLoaded({ uri: objectUrl });
          return;
        }
        const text = decodeText(new Uint8Array(await response.arrayBuffer()));
        if (controller.signal.aborted) return;
        if (text === null) setError('글자를 읽을 수 없는 파일입니다. 내려받아 열어 보세요.');
        else setLoaded({ text });
      } catch {
        if (!controller.signal.aborted) setError('파일을 불러오지 못했습니다.');
      }
    })();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, kind, attempt]);

  const retry = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };
  if (error) return <ErrorNotice message={error} onRetry={retry} />;
  if (!loaded) return <Loading label="미리 보기 불러오는 중…" />;

  if ('uri' in loaded) {
    return (
      <View style={{ backgroundColor: colors.surfaceAlt, borderRadius: radius.lg, overflow: 'hidden' }}>
        <Image
          key={attempt}
          source={Platform.OS === 'web' ? { uri: loaded.uri } : { uri: loaded.uri, headers: authHeaders() }}
          accessibilityLabel={`${file.name} 그림`}
          resizeMode="contain"
          onError={() => setError('그림을 보여 주지 못했습니다. 내려받아 열어 보세요.')}
          style={{ width: '100%', height: Math.max(IMAGE_MIN_HEIGHT, height - IMAGE_CHROME) }}
        />
      </View>
    );
  }

  const copy = async () => {
    try {
      await Clipboard.setStringAsync(loaded.text);
      notifySuccess('글 전체를 복사했습니다.');
    } catch {
      notifyError('복사하지 못했습니다.');
    }
  };
  if (loaded.text === '') return <Card><Caption>빈 파일입니다.</Caption></Card>;
  return (
    <Card style={{ gap: spacing.md }}>
      <Body selectable style={{ fontFamily: monoFont, fontSize: fontSize.sm, lineHeight: 20 }}>
        {loaded.text}
      </Body>
      <Button label="글 전체 복사" icon="copy-outline" variant="secondary" compact onPress={() => void copy()} />
    </Card>
  );
}
