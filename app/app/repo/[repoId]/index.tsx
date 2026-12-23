import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Platform, Pressable, RefreshControl, Text, View, type TextInput } from 'react-native';
import {
  MAX_FILES_PER_REPO,
  ROLE_LABEL,
  formatBytes,
  formatRelativeTime,
  hasRole,
  normalizePath,
  type FileEntry,
  type RepoSummary,
  type TreeListing,
} from '@listup/shared';
import {
  Badge,
  Body,
  Button,
  Caption,
  Card,
  Divider,
  EmptyState,
  ErrorNotice,
  IconButton,
  Input,
  Loading,
  Row,
  Screen,
  Title,
} from '../../../src/components/ui';
import { InboxNotes } from '../../../src/components/InboxNotes';
import { Breadcrumb, RepoNav } from '../../../src/components/RepoNav';
import { SearchResults } from '../../../src/components/SearchResults';
import { ApiError, api, getServerLimits, type UploadSource } from '../../../src/api/client';
import { askStaleUpload, confirmAction, notify, notifyError, notifySuccess, notifyWithAction } from '../../../src/lib/dialogs';
import { hasPendingShare, takePendingShare } from '../../../src/lib/share-inbox';
import { describeDeleteFolder } from '../../../src/lib/pure/confirm-text';
import { previewKind } from '../../../src/lib/pure/preview';
import { parentPath, shortcutHints, useKeyboardShortcuts } from '../../../src/lib/shortcuts';
import { nextSortOrder, sortDirs, sortFiles, useFileSort, type SortKey, type SortOrder } from '../../../src/lib/file-sort';
import { useFileDrop, type DropPlan, type DroppedItem, type FileDropVia } from '../../../src/lib/file-drop';
import { downloadFromRepo, pauseBetweenDownloads, pickFiles, pickFolder, startSaveJob, type PickedFiles, type PickedFolder } from '../../../src/lib/files';
import { listRepoFolder } from '../../../src/lib/folder-compare';
import {
  folderHasNew,
  inboxSeenKeyFor,
  markInboxSeen,
  markOwnUploads,
  newFilesOf,
  readInboxSeen,
  type InboxSeen,
} from '../../../src/lib/inbox-seen';
import { advanceSeen, recordOwnUploads } from '../../../src/lib/pure/inbox-seen';
import { localFolderSupported } from '../../../src/lib/local-folder';
import { runDownloads, summarizeDownloads } from '../../../src/lib/pure/download-report';
import { MAX_FAILURES_SHOWN, describeCommitFailure, describeUploadOutcome } from '../../../src/lib/pure/transfer-report';
import {
  canUndoByCommit,
  describeStale,
  invertChanges,
  planBulkMove,
  wantsExpect,
  type ExpectedChange,
} from '../../../src/lib/pure/bulk-move';
import {
  TRUNCATED_NOTE,
  checkUploadPlan,
  describeSkippedNames,
  describeUploadCheck,
  splitByName,
} from '../../../src/lib/pure/upload-check';
import {
  CommitFailed,
  SAME_SIZE_HINT,
  isAbandoned,
  knownHashes,
  overwritesOf,
  remoteFilesOf,
  splitUnchanged,
  uploadAndCommit,
  type RemoteFiles,
  type UploadItem,
} from '../../../src/lib/transfer';
import { TransferBusy, runTransfer, useFinishedSeq, useUploadActive } from '../../../src/lib/transfer-store';
import { useAsync } from '../../../src/lib/useAsync';
import { useAuth } from '../../../src/state/auth';
import { fontSize, monoFont, radius, spacing, useTheme } from '../../../src/theme';

/** 웹에서 칠한 줄을 화면 가운데로 — 긴 폴더에서 찾은 파일이 아래에 묻히지 않게. 앱은 그대로 둔다. */
/** 되돌리기 버튼을 줄 수 없을 때의 안내. */
const TRASH_HINT = '변경 이력 → 휴지통에서 되돌릴 수 있습니다.';

function scrollIntoViewOnWeb(node: unknown) {
  if (Platform.OS !== 'web' || !node) return;
  (node as { scrollIntoView?: (options: object) => void }).scrollIntoView?.({ block: 'center' });
}

interface RepoView {
  repo: RepoSummary;
  tree: TreeListing;
}

/** 인라인으로 이름을 바꾸는 중인 항목. 한 번에 하나만 편집한다. */
interface Editing {
  path: string;
  isFolder: boolean;
  value: string;
}

/** 폴더 올리기는 웹(폴더 선택)과 안드로이드(시스템 폴더 선택기)에서만 된다. */
const CAN_PICK_FOLDER = Platform.OS === 'web' || Platform.OS === 'android';

export default function RepoFilesScreen() {
  const {
    repoId,
    snapshot,
    message: snapshotMessage,
    at: snapshotAt,
    path: initialPath,
  } = useLocalSearchParams<{ repoId: string; snapshot?: string; message?: string; at?: string; path?: string }>();
  const { colors } = useTheme();
  const { user, activeServer } = useAuth();
  // 보고 있는 폴더는 주소의 ?path= 에도 남긴다 — 새로고침·북마크·주소 공유로 같은 폴더가 열린다.
  // 주소에서 읽는 것은 처음 한 번뿐이고, 그 뒤로는 이 상태가 기준이다(openFolder 가 주소를 따라 고친다).
  const [path, setPath] = useState(() => (typeof initialPath === 'string' ? (normalizePath(initialPath) ?? '') : ''));
  const [sort, setSort] = useFileSort();
  // 올리기는 화면 밖(전송 스토어)에서 이어진다 — 다른 탭에 다녀와도 이 저장소에 올리는 중이면 버튼을 막는다.
  // 값 하나씩만 구독한다 — 스토어 전체(useTransfers)를 구독하면 진행률 이벤트마다 이 화면이 통째로 다시 그려진다.
  const uploading = useUploadActive(repoId);
  const finishedSeq = useFinishedSeq(repoId);
  // 선택기가 돌아온 뒤 올리기 시작까지(크기 검사·목록 대조·확인) 다시 누르지 못하게 한다.
  const [preparing, setPreparing] = useState(false);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [renaming, setRenaming] = useState(false);
  /** ⋯ 로 펼친 행의 경로 — 그 행 아래에 버전·이름 변경·삭제를 글자 버튼으로 보인다. 한 번에 하나만. */
  const [menuPath, setMenuPath] = useState<string | null>(null);
  /** 저장소 전체 파일 이름 검색어. 있으면 폴더 목록 대신 검색 결과를 보인다. */
  const [query, setQuery] = useState('');
  const searchRef = useRef<TextInput>(null);
  /** 여러 개 고르기 — 지금 폴더의 파일을 골라 한꺼번에 받거나 지운다(폴더는 고르지 않는다). */
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  /** 고른 파일을 옮길 폴더 경로를 적는 중이면 그 값. 아니면 null. */
  const [moveTarget, setMoveTarget] = useState<string | null>(null);
  /** 찾기 결과에서 폴더를 열었을 때 그 파일 — 폴더 안 여러 줄 중 어느 것인지 잠시 칠해 보인다. */
  const [highlight, setHighlight] = useState<string | null>(null);

  // 변경 이력에서 넘어온 과거 시점. 있으면 그 시점의 목록을 읽기 전용으로 보여준다.
  // 폴더 이동은 path 상태만 바꾸므로 snapshot 파라미터는 그대로 유지된다.
  const snapshotId = snapshot || undefined;

  const state = useAsync<RepoView>(async () => {
    const [{ repo }, { tree }] = await Promise.all([
      api.getRepo(repoId),
      api.listFiles(repoId, path, snapshotId),
    ]);
    return { repo, tree };
  }, [repoId, path, snapshotId]);

  // 다른 화면에 다녀오면 목록을 갱신한다. 처음 포커스는 useAsync 의 첫 요청과 겹치므로
  // 건너뛰고, 폴더 이동은 useAsync 의 deps 가 처리하므로 여기서 다시 부르지 않는다.
  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      state.refresh();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  // 이 저장소의 올리기가 끝나면(화면을 떠났다 돌아온 뒤에 끝나도) 목록을 다시 읽는다. 첫 렌더는 건너뛴다.
  const seenFinished = useRef(finishedSeq);
  useEffect(() => {
    if (seenFinished.current === finishedSeq) return;
    seenFinished.current = finishedSeq;
    state.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finishedSeq]);

  const repo = state.data?.repo;
  const tree = state.data?.tree;
  // 정렬은 목록 · 기준이 바뀔 때만 — 메뉴 펼치기 · 고르기 · 이름 입력처럼 다른 상태가 바뀌는 렌더마다 다시 하지 않는다.
  const dirs = useMemo(() => (tree ? sortDirs(tree.dirs, sort) : []), [tree, sort]);
  const files = useMemo(() => (tree ? sortFiles(tree.files, sort) : []), [tree, sort]);
  // 폴더를 옮긴 직후에는 새 목록이 올 때까지 이전 폴더의 tree 가 남는다. 그 기준으로
  // 덮어쓰기 확인·「이미 올라가 있음」 판정을 하면 틀리므로 목록이 최신일 때만 올린다.
  const treeFresh = !state.loading && tree?.path === path;
  // 찾은 파일 줄 강조는 그 폴더 목록이 보인 뒤부터 4초 — 느린 연결에서 목록이 오기 전에 꺼지지 않게.
  useEffect(() => {
    if (!highlight || !treeFresh) return;
    const timer = setTimeout(() => setHighlight(null), 4000);
    return () => clearTimeout(timer);
  }, [highlight, treeFresh]);
  const isEditor = hasRole(repo?.role, 'editor');
  // 과거 시점에서는 편집 권한이 있어도 바꿀 수 없다.
  const canEdit = isEditor && !snapshotId;

  // ── 내 파일함: 새로 온 것 ─────────────────────────────────
  // 혼자 쓰는 개인 저장소(repo.personal)에서만 — 이 기기가 마지막으로 본 뒤 다른 기기가 넣은 파일 · 메모를 표시한다
  // (lib/pure/inbox-seen.ts). 보통 저장소에서는 seenKey 가 null 이라 아래가 모두 아무 일도 하지 않는다.
  const personal = repo?.personal === true;
  const seenKey = personal ? inboxSeenKeyFor(activeServer?.id, user?.id, repoId) : null;
  /** 이번 방문의 기준 — 화면에 들어올 때 읽은 값. 머무는 동안에는 「새로 온 것 받기」와 내 올리기만 이것을 바꾼다. */
  const [seen, setSeen] = useState<InboxSeen | null>(null);
  /** 화면에서 본 것 가운데 가장 새 시각(서버 시계) — 본 시각을 올릴 때 함께 넘긴다. */
  const newestSeen = useRef(0);
  const noteNewest = useCallback((at: number) => {
    newestSeen.current = Math.max(newestSeen.current, at);
  }, []);
  /**
   * 목록을 마지막으로 받은 때(이 기기 시계). 본 시각은 떠나는 순간이 아니라 여기까지만 올린다 — 화면을 켜 둔 채
   * 새로 고치지 않은 사이에 다른 기기가 넣은 것은 아직 본 적이 없다.
   */
  const loadedAt = useRef(0);
  useEffect(() => {
    if (state.data) loadedAt.current = Date.now();
  }, [state.data]);
  /** 내 파일함 전체 파일 — 하위 폴더에 온 것까지 세고 한 번에 받으려고. 못 받으면 null(보고 있는 폴더만 센다). */
  const [inboxFiles, setInboxFiles] = useState<FileEntry[] | null>(null);
  const headId = repo?.headSnapshotId;
  useEffect(() => {
    if (!personal || snapshotId) {
      setInboxFiles(null);
      return;
    }
    let cancelled = false;
    void listWholeRepo().then((whole) => {
      if (!cancelled) setInboxFiles(whole);
    });
    return () => {
      cancelled = true;
    };
    // 파일이 바뀌면 head 가 바뀐다 — 그때만 다시 받는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [personal, snapshotId, repoId, headId]);

  // 들어올 때 본 시각을 읽어 이번 방문의 기준으로 삼고, 떠날 때(다른 화면으로 · 뒤로) 마지막으로 받은 목록까지 본 것으로 올린다.
  useFocusEffect(
    useCallback(() => {
      if (!seenKey) return;
      let cancelled = false;
      void readInboxSeen(seenKey).then(async (stored) => {
        // 처음 보는 기기 — 지금부터 센다(쌓여 있던 것 전부를 새것으로 보지 않는다).
        const base = stored ?? (await markInboxSeen(seenKey, 0, Date.now()));
        if (!cancelled) setSeen(base);
      });
      return () => {
        cancelled = true;
        if (loadedAt.current > 0) void markInboxSeen(seenKey, newestSeen.current, loadedAt.current);
      };
    }, [seenKey]),
  );

  const newFiles = useMemo(
    () => (personal && !snapshotId && tree ? newFilesOf(inboxFiles ?? tree.files, seen) : []),
    [personal, snapshotId, inboxFiles, tree, seen],
  );
  const newPaths = useMemo(() => new Set(newFiles.map((file) => file.path)), [newFiles]);

  // 안드로이드 「공유」로 받은 파일(app/share.tsx 가 들고 온 것)을 내 파일함이 열리면 올린다 — 고른 파일과 같은
  // 검사·확인을 거친다. 목록을 받은 뒤에(이미 올라간 파일을 건너뛰려면 목록이 있어야 한다), 한 번만 꺼낸다.
  useEffect(() => {
    if (!personal || !canEdit || !tree || uploading || preparing || !hasPendingShare()) return;
    void startFileUpload(takePendingShare());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [personal, canEdit, tree, uploading, preparing]);
  useEffect(() => {
    for (const file of inboxFiles ?? tree?.files ?? []) noteNewest(file.updatedAt);
    if (repo) noteNewest(repo.updatedAt);
  }, [inboxFiles, tree, repo, noteNewest]);

  function openFolder(nextPath: string) {
    setHighlight(null);
    setEditing(null);
    setMenuPath(null);
    setSelected(new Set());
    setPath(nextPath);
    router.setParams({ path: nextPath || undefined });
  }

  // 웹·PC 앱 단축키(lib/pure/shortcuts.ts). 처리하지 않은 키는 false — 브라우저 기본 동작에 맡긴다.
  useKeyboardShortcuts((action) => {
    switch (action) {
      case 'focus-search':
        searchRef.current?.focus();
        return true;
      case 'folder-up': {
        const parent = query.trim() ? null : parentPath(path);
        if (parent === null) return false;
        openFolder(parent);
        return true;
      }
      case 'escape':
        if (editing) setEditing(null);
        else if (moveTarget !== null) setMoveTarget(null);
        else if (selecting) stopSelecting();
        else if (menuPath) setMenuPath(null);
        else if (query) {
          setQuery('');
          // 칸을 비운 뒤 다음 단축키(? 등)가 칸에 글자로 들어가지 않게 포커스를 놓는다.
          searchRef.current?.blur();
        } else return false;
        return true;
      case 'refresh':
        state.refresh();
        return true;
      case 'help':
        router.push('/help');
        return true;
    }
  });

  function stopSelecting() {
    setSelecting(false);
    setSelected(new Set());
    setMoveTarget(null);
  }

  function toggleSelected(filePath: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      return next;
    });
  }

  /** 고른 파일 — 목록이 바뀌어 사라진 것은 빼고, 화면 순서대로. */
  const chosen = useMemo(() => files.filter((file) => selected.has(file.path)), [files, selected]);

  /**
   * 파일 여럿을 차례로 받는다 — 「고른 파일 받기」와 내 파일함의 「새로 온 것 받기」가 같이 쓴다(lib/pure/download-report.ts).
   * 정말 다 받았으면(웹은 모두 시작시켰으면) true. 하나라도 못 받았거나 저장을 그만뒀으면 false.
   */
  async function downloadFiles(list: FileEntry[]): Promise<boolean> {
    if (bulkBusy || list.length === 0) return false;
    setBulkBusy(true);
    const job = startSaveJob();
    try {
      const tally = await runDownloads(
        list,
        (file) =>
          downloadFromRepo(repoId, { path: file.path, snapshotId, archive: false, fileName: file.name }, undefined, job),
        pauseBetweenDownloads,
        (err) => (err instanceof ApiError ? err.message : undefined),
      );
      const { notice, complete } = summarizeDownloads(tally, Platform.OS === 'web');
      if (notice.tone === 'error') notifyError(notice.title, notice.message);
      else notify(notice.title, notice.message, notice.tone);
      return complete;
    } finally {
      setBulkBusy(false);
    }
  }

  async function downloadSelected() {
    await downloadFiles(chosen);
  }

  /** 새로 온 파일을 한 번에 받고, 다 받았으면 본 것으로 친다 — 표시가 사라진다. 못 받은 것이 있으면 표시를 남긴다. */
  async function receiveNew() {
    if (!seenKey || newFiles.length === 0) return;
    if (!(await downloadFiles(newFiles))) return;
    setSeen((prev) => advanceSeen(prev, loadedAt.current, newestSeen.current));
    void markInboxSeen(seenKey, newestSeen.current, loadedAt.current);
  }

  /** 고른 파일을 커밋 하나로 지운다 — 변경 이력에 한 번으로 남고, 휴지통에서 되돌릴 수 있다. */
  async function deleteSelected() {
    if (bulkBusy || chosen.length === 0) return;
    const names = chosen.slice(0, MAX_FAILURES_SHOWN).map((file) => file.name).join(', ');
    const more = chosen.length > MAX_FAILURES_SHOWN ? ` 외 ${chosen.length - MAX_FAILURES_SHOWN}개` : '';
    const ok = await confirmAction({
      title: `고른 파일 ${chosen.length}개를 지울까요?`,
      message: `${names}${more} — 휴지통(변경 이력)에서 되돌릴 수 있습니다.`,
      confirmLabel: '삭제',
      destructive: true,
    });
    if (!ok) return;
    setBulkBusy(true);
    try {
      // 목록에서 본 내용 그대로일 때만 — 그 사이 다른 사람이 올린 새 버전을 모르고 지우지 않게(서버가 409).
      const changes = chosen.map((file) => ({ path: file.path, blobHash: null, expect: file.blobHash }));
      const message = `파일 ${chosen.length}개 삭제`;
      await api.commitFiles(repoId, changes, message);
      void offerUndo(`${chosen.length}개를 지웠습니다.`, changes, message);
      stopSelecting();
      state.refresh();
    } catch (err) {
      notifyError(err instanceof ApiError ? err.message : '지우지 못했습니다.', err instanceof ApiError ? describeStale(err.details) : undefined);
      // 그 사이 다른 사람이 바꿨다(409) — 지금 목록을 보여 줘야 다시 고를 수 있다.
      if (err instanceof ApiError && err.status === 409) state.refresh();
    } finally {
      setBulkBusy(false);
    }
  }

  /**
   * 고른 파일을 한 폴더로 — 커밋 하나에 "새 경로 = 같은 내용 + 옛 경로 삭제" 를 담는다(lib/pure/bulk-move.ts). 커밋은 있는
   * 파일을 조용히 덮어쓰므로 옮길 폴더의 이름을 먼저 보고, 겹치면 아무것도 옮기지 않는다.
   */
  async function moveSelected() {
    if (bulkBusy || moveTarget === null || chosen.length === 0) return;
    const dest = moveTarget.trim() === '' ? '' : normalizePath(moveTarget);
    if (dest === null) {
      notifyError('폴더 경로가 올바르지 않습니다.', '빈 이름이나 . / .. 은 쓸 수 없습니다.');
      return;
    }
    setBulkBusy(true);
    try {
      let taken: string[] = [];
      try {
        const { tree: there } = await api.listFiles(repoId, dest);
        taken = [...there.dirs.map((dir) => dir.name), ...there.files.map((file) => file.name)];
      } catch (err) {
        // 아직 없는 폴더면 새로 생긴다.
        if (!(err instanceof ApiError && err.status === 404)) throw err;
      }
      const plan = planBulkMove(chosen, dest, taken);
      if (plan.clashes.length > 0) {
        notifyError(
          `${dest || '맨 위'} 에 같은 이름이 있어 옮기지 않았습니다.`,
          `${plan.clashes.slice(0, MAX_FAILURES_SHOWN).join(', ')}${plan.clashes.length > MAX_FAILURES_SHOWN ? ` 외 ${plan.clashes.length - MAX_FAILURES_SHOWN}개` : ''}`,
        );
        return;
      }
      if (plan.changes.length === 0) {
        notify('이미 그 폴더에 있습니다.');
        return;
      }
      const moved = plan.changes.length / 2;
      const message = `파일 ${moved}개를 ${dest || '맨 위'}(으)로 옮김`;
      await api.commitFiles(repoId, plan.changes, message);
      void offerUndo(`${moved}개를 ${dest || '맨 위'}(으)로 옮겼습니다.`, plan.changes, message);
      stopSelecting();
      state.refresh();
    } catch (err) {
      notifyError(err instanceof ApiError ? err.message : '옮기지 못했습니다.', err instanceof ApiError ? describeStale(err.details) : undefined);
      // 그 사이 다른 사람이 바꿨다(409) — 지금 목록을 보여 줘야 다시 고를 수 있다.
      if (err instanceof ApiError && err.status === 409) state.refresh();
    } finally {
      setBulkBusy(false);
    }
  }

  /**
   * 방금 한 지우기·옮기기를 토스트의 「되돌리기」로 무른다 — 같은 내용으로 맞바꾼 커밋 하나(lib/pure/bulk-move.ts
   * invertChanges). 그 사이 누가 또 바꿨으면 서버가 409 로 거절하므로 남의 새 버전을 덮지 않는다.
   */
  async function offerUndo(title: string, changes: ExpectedChange[], message: string) {
    // expect 를 무시하는 옛 서버에서는 되돌리기가 그 사이 바뀐 파일을 덮을 수 있어 버튼 없이 휴지통만 알린다.
    if (!canUndoByCommit((await getServerLimits()).apiLevel)) {
      notify(title, TRASH_HINT);
      return;
    }
    offerUndoWith(title, '실수였다면 바로 되돌릴 수 있습니다. 나중에는 변경 이력 → 휴지통에서.', async () => {
      await api.commitFiles(repoId, invertChanges(changes), `되돌리기: ${message}`);
    });
  }

  /** 「되돌리기」 버튼이 달린 안내 — 누르면 `undo` 를 하고 결과를 알린 뒤 목록을 다시 읽는다. */
  function offerUndoWith(title: string, message: string, undo: () => Promise<void>) {
    // 토스트가 닫히기 전에 두 번 눌러도 한 번만 — 두 번째는 409("그 사이 바뀐 파일")나 404 로 헷갈리게 알렸다.
    let used = false;
    notifyWithAction(title, message, {
      label: '되돌리기',
      onPress: () => {
        if (used) return;
        used = true;
        void (async () => {
          try {
            await undo();
            notifySuccess('되돌렸습니다.');
          } catch (err) {
            if (err instanceof ApiError && err.status === 409) {
              const stale = describeStale(err.details);
              notifyError(
                '그 사이 바뀐 파일이 있어 되돌리지 않았습니다.',
                `${stale ? `${stale} — ` : ''}변경 이력 → 휴지통에서 하나씩 되돌릴 수 있습니다.`,
              );
            } else {
              notifyError('되돌리지 못했습니다.', err instanceof ApiError ? err.message : undefined);
            }
          } finally {
            state.refresh();
          }
        })();
      },
    });
  }

  /** 경로를 클립보드로 — 채팅으로 "이 파일" 을 가리킬 때. */
  async function copyPath(targetPath: string) {
    await Clipboard.setStringAsync(targetPath);
    notifySuccess('경로를 복사했습니다.', targetPath);
  }

  function toggleMenu(targetPath: string) {
    setMenuPath((prev) => (prev === targetPath ? null : targetPath));
  }

  /** 펼친 메뉴의 동작 — 메뉴를 닫고 실행한다. */
  function fromMenu(action: () => void) {
    return () => {
      setMenuPath(null);
      action();
    };
  }

  /** 줄을 누르면 — 볼 수 있는 파일(그림·글)은 미리 보기로, 아니면 바로 받는다. */
  function openFile(file: Pick<FileEntry, 'path' | 'name' | 'size' | 'mimeType'>) {
    if (previewKind(file) === null) {
      void download(file.path, file.name);
      return;
    }
    const params = new URLSearchParams({ path: file.path });
    if (snapshotId) params.set('snapshot', snapshotId);
    router.push(`/repo/${repoId}/preview?${params.toString()}`);
  }

  function openVersions(filePath: string) {
    router.push(`/repo/${repoId}/versions?path=${encodeURIComponent(filePath)}`);
  }

  /** snapshot 파라미터를 지워 현재 시점으로 돌아간다. 보고 있던 폴더는 유지된다. */
  function backToPresent() {
    router.setParams({ snapshot: undefined, message: undefined, at: undefined });
  }

  /** 서버가 거부할 크기는 올리지 않고 바로 안내한다. 한도는 서버 설정을 따른다(getServerLimits). */
  function withinLimit(sources: UploadSource[], maxBytes: number): UploadSource[] {
    const tooLarge = sources.filter((source) => source.size > maxBytes);
    if (tooLarge.length > 0) {
      const names = tooLarge.slice(0, MAX_FAILURES_SHOWN).map((source) => source.name).join(', ');
      const more = tooLarge.length > MAX_FAILURES_SHOWN ? ` 외 ${tooLarge.length - MAX_FAILURES_SHOWN}개` : '';
      notifyError(`${names}${more} 은(는) ${formatBytes(maxBytes)} 를 넘어 올릴 수 없습니다.`);
    }
    return sources.filter((source) => source.size <= maxBytes);
  }

  /** 저장소 전체 파일(하위 폴더까지). 전체 목록을 주지 않는 옛 서버(1.2 까지)거나 받지 못하면 null. */
  async function listWholeRepo(): Promise<FileEntry[] | null> {
    try {
      const { tree: whole } = await api.listFiles(repoId, '', undefined, { recursive: true });
      return whole.recursive ? whole.files : null;
    } catch {
      return null;
    }
  }

  /**
   * 올리기 전 검사(lib/pure/upload-check.ts) — 파일·폴더 이름 겹침, 저장소 파일 수·용량 한도는 커밋에서야 막혀
   * 다 올린 바이트가 헛것이 되므로 미리 본다. 걸리면 알리고 false(아무것도 올리지 않는다).
   * 전체 목록이 없으면 겹침만, 서버가 용량 한도를 알려 주지 않으면 용량만 건너뛴다. 최종 판정은 서버가 한다.
   */
  function passesUploadCheck(items: UploadItem[], whole: FileEntry[] | null, maxRepoBytes: number | null): boolean {
    const check = checkUploadPlan({
      items: items.map((item) => ({ path: item.path, size: item.source.size })),
      existing: whole ? new Map(whole.map((file) => [file.path, file.size])) : null,
      // 전체 목록이 있으면 그것이 지금 저장소 그대로이고, 없으면 화면이 가진 저장소 요약으로.
      fileCount: whole ? whole.length : (repo?.fileCount ?? 0),
      totalSize: whole ? whole.reduce((sum, file) => sum + file.size, 0) : (repo?.totalSize ?? 0),
      maxFiles: MAX_FILES_PER_REPO,
      maxRepoBytes,
    });
    const notice = describeUploadCheck(check);
    if (!notice) return true;
    notify(notice.title, notice.message, notice.tone);
    return false;
  }

  /**
   * 조각으로 나눠 올리고 커밋 하나로 반영한 뒤, 결과를 알려 준다. 올리기는 전송 스토어가 맡아 이 화면을
   * 떠나도 이어지므로, 끝난 뒤에는 토스트만 띄운다(목록은 finishedSeq 로 다시 읽는다). 시작은 동기로 일어나
   * 부른 쪽이 기다리지 않아도 바로 버튼이 막힌다. known 은 올리기로 할 때 본 저장소의 내용(경로 → 해시) — 올리는 사이
   * 다른 사람이 바꾼 파일을 말없이 덮지 않는다.
   */
  async function runUpload(items: UploadItem[], known: ReadonlyMap<string, string> | null) {
    try {
      const handle = runTransfer({
        kind: 'upload',
        repoId,
        label: '올리는 중',
        cancelMessage: '올리던 파일은 끊고, 그때까지 다 올린 파일만 저장소에 반영합니다.',
        totalFiles: items.length,
        task: (report, signal) => uploadAndCommit(repoId, items, report, signal, { known, askStale: askStaleUpload }),
      });
      const result = await handle.promise;
      // 서버를 바꿨거나 로그아웃해 그만뒀다 — 스토어가 이미 알렸다.
      if (isAbandoned(handle.signal)) return;
      // 내 파일함: 이 기기가 올린 것은 「새로 옴」이 아니다. 화면을 떠난 뒤에 끝나도 적어 둔다(저장소 목록의 표시가 본다).
      if (seenKey && result.commit && result.uploaded.length > 0) {
        const mine = result.uploaded.map(({ item, blob }) => ({
          // 서버가 정리해 둔 경로(NFC · 공백 정리)와 같은 모양으로 — 목록의 경로와 견준다.
          path: normalizePath(item.path) ?? item.path,
          blobHash: blob.hash,
        }));
        // 목록이 다시 그려지기 전에 화면의 기준부터 고친다 — 내 파일에 표시가 잠깐 붙었다 사라지지 않게.
        setSeen((prev) => (prev ? recordOwnUploads(prev, mine, Date.now()) : prev));
        void markOwnUploads(seenKey, mine);
      }
      const notice = describeUploadOutcome({
        total: items.length,
        uploaded: result.uploaded.length,
        failures: result.failures.map((f) => ({ name: f.item.source.name, message: f.message })),
        cancelled: result.cancelled,
        offline: result.offline,
        commit: result.commit,
        leftOut: result.leftOut,
      });
      if (notice) notify(notice.title, notice.message, notice.tone);
    } catch (err) {
      if (err instanceof TransferBusy) return;
      if (err instanceof CommitFailed) {
        // 다 올렸는데 커밋이 막혔다(이름 겹침·한도 따위) — 올린 파일이 저장소에 없다는 것을 분명히.
        const notice = describeCommitFailure(err.error, err.uploaded);
        notify(notice.title, notice.message, notice.tone);
      } else notifyError('반영하지 못했습니다.', err instanceof ApiError ? err.message : undefined);
    }
  }

  async function upload() {
    if (uploading || preparing || !treeFresh) return;
    let picked: PickedFiles;
    try {
      picked = await pickFiles(true);
    } catch {
      notifyError('파일을 선택하지 못했습니다.');
      return;
    }
    await startFileUpload(picked.sources, picked.unreadable);
  }

  /** 고르거나 놓은 낱개 파일을 지금 폴더에 — 「파일 올리기」와 끌어다 놓기 · 붙여넣기가 같이 쓴다. always 는 「그래도 올리기」. */
  async function startFileUpload(sources: UploadSource[], unreadable: string[] = [], always = false) {
    if (unreadable.length > 0) notifyError(describeSkippedNames({ invalid: [], duplicates: [], unreadable }).join('\n'));
    if (sources.length === 0) return;
    setPreparing(true);
    try {
      const [limits, whole] = await Promise.all([getServerLimits(), listWholeRepo()]);
      const accepted = withinLimit(sources, limits.maxUploadBytes);
      if (accepted.length === 0) return;

      // 서버가 받지 않는 이름·겹친 이름은 하나만 섞여도 커밋 전체가 막힌다 — 그것만 빼고 나머지는 올린다.
      const { usable, ...skipped } = splitByName(
        accepted.map((source) => ({ source, path: path ? `${path}/${source.name}` : source.name })),
        limits.apiLevel,
      );
      const skippedLines = describeSkippedNames(skipped);
      if (skippedLines.length > 0) notifyError('이름 때문에 올리지 않는 파일이 있습니다.', skippedLines.join('\n'));
      if (usable.length === 0) return;

      // 이미 올라가 있는 그대로인 파일은 건너뛴다.
      // 화면의 목록은 연 때의 것이다 — 그 뒤 다른 사람이 올린 파일을 묻지 않고 덮거나 「이미 올라가 있음」으로 건너뛰지 않게
      // 방금 받은 목록으로 본다. 못 받았으면 화면의 것으로.
      const listed = whole ?? tree?.files ?? [];
      const known = knownHashes(listed);
      const { changed, unchanged } = splitUnchanged(usable, remoteFilesOf(listed), { always });
      if (changed.length === 0) {
        notifyWithAction('모두 이미 올라가 있습니다.', SAME_SIZE_HINT, {
          label: '그래도 올리기',
          onPress: () => void startFileUpload(sources, [], true),
        });
        return;
      }
      if (!passesUploadCheck(changed, whole, limits.maxRepoBytes)) return;

      // 현재 폴더에 같은 이름이 있으면 올리기 전에 한 번에 묻는다. 취소하면 아무것도 올리지 않는다.
      const overwrites = overwritesOf(changed, known);
      if (overwrites.length > 0) {
        const ok = await confirmAction({
          title: '같은 이름의 파일이 있습니다. 덮어쓸까요?',
          message: `${overwrites.map((item) => item.source.name).join(', ')}\n\n이전 버전은 변경 이력에 남아 언제든 다시 볼 수 있습니다.`,
          confirmLabel: '덮어쓰기',
        });
        if (!ok) return;
      }

      if (unchanged.length > 0) notify(`${unchanged.length}개는 이미 올라가 있어 건너뜁니다.`);
      void runUpload(changed, wantsExpect(limits.apiLevel) ? known : null);
    } finally {
      setPreparing(false);
    }
  }

  /** 폴더를 통째로 — 폴더 구조 그대로 지금 폴더 아래에 올리고 커밋 하나로 반영한다. */
  async function uploadFolder() {
    if (uploading || preparing) return;
    let picked: PickedFolder;
    try {
      picked = await pickFolder();
    } catch {
      notifyError('폴더를 선택하지 못했습니다.');
      return;
    }
    await startFolderUpload(picked);
  }

  /** 고르거나 놓은 폴더 하나를 구조 그대로 지금 폴더 아래에 — 「폴더 올리기」와 끌어다 놓기가 같이 쓴다. */
  async function startFolderUpload(picked: PickedFolder, always = false) {
    const { sources, truncated, unreadable } = picked;
    if (sources.length === 0) {
      if (unreadable?.length) {
        notifyError('올릴 수 있는 파일이 없습니다.', describeSkippedNames({ invalid: [], duplicates: [], unreadable }).join('\n'));
      }
      return;
    }
    setPreparing(true);
    try {
      const [limits, whole] = await Promise.all([getServerLimits(), listWholeRepo()]);
      const accepted = withinLimit(sources, limits.maxUploadBytes);
      if (accepted.length === 0) return;

      const folderName = (accepted[0].relativePath ?? accepted[0].name).split('/')[0];
      const { usable: items, ...skipped } = splitByName(
        accepted.map((source) => {
          const inner = source.relativePath ?? source.name;
          return { source, path: path ? `${path}/${inner}` : inner };
        }),
        limits.apiLevel,
      );
      const skippedLines = describeSkippedNames({ ...skipped, unreadable });
      if (items.length === 0) {
        notifyError('올릴 수 있는 파일이 없습니다.', skippedLines.join('\n'));
        return;
      }
      // 멈췄다가 같은 폴더를 다시 올리면, 이미 올라간 그대로인 파일은 다시 보내지 않는다.
      // 전체 목록을 받았으면 그것으로(경로가 저장소 전체 기준이라 그대로 견준다), 아니면 그 폴더만 따로 훑는다.
      let remote: RemoteFiles = new Map();
      let known: Map<string, string> | null = null;
      try {
        const listed = whole ?? (await listRepoFolder(repoId, path ? `${path}/${folderName}` : folderName));
        remote = remoteFilesOf(listed);
        known = knownHashes(listed);
      } catch {
        // 못 받으면 전부 올린다 — 서버가 내용이 같은 파일은 반영하지 않는다.
      }
      const { changed, unchanged } = splitUnchanged(items, remote, { always });
      if (changed.length === 0) {
        notifyWithAction(
          `'${folderName}' 은(는) 모두 이미 올라가 있습니다.`,
          [`파일 ${unchanged.length}개가 저장소에 그대로 있습니다. ${SAME_SIZE_HINT}`, ...skippedLines].join('\n'),
          { label: '그래도 올리기', onPress: () => void startFolderUpload(picked, true) },
        );
        return;
      }
      if (!passesUploadCheck(changed, whole, limits.maxRepoBytes)) return;

      const totalBytes = changed.reduce((sum, item) => sum + item.source.size, 0);
      const ok = await confirmAction({
        title: `'${folderName}' 폴더를 올릴까요?`,
        message:
          `파일 ${changed.length}개 · ${formatBytes(totalBytes)}\n` +
          (truncated ? `${TRUNCATED_NOTE}\n` : '') +
          (unchanged.length > 0 ? `이미 올라가 있는 ${unchanged.length}개는 건너뜁니다.\n` : '') +
          skippedLines.map((line) => `${line}\n`).join('') +
          `${path ? `'${path}' 아래에` : '저장소 맨 위에'} 폴더 구조 그대로 올립니다. 같은 경로의 파일은 새 내용으로 바뀌고, 이전 버전은 변경 이력에 남습니다.`,
        confirmLabel: '올리기',
      });
      if (!ok) return;
      void runUpload(changed, wantsExpect(limits.apiLevel) ? known : null);
    } finally {
      setPreparing(false);
    }
  }

  /**
   * 창에 놓거나 붙여넣은 파일(lib/file-drop.ts) — 버튼으로 고른 것과 **같은 함수**로 넘긴다(검사 · 덮어쓰기 확인 · 한도 ·
   * 이어 올리기가 그대로). 처리기는 파일을 다 모은 뒤 불리므로 여기의 path · tree 는 그때 보고 있는 폴더다.
   */
  function onFilesDropped(plan: DropPlan<DroppedItem>, via: FileDropVia) {
    // 모으는 사이 올리기가 시작됐거나 권한이 바뀌었을 수 있다.
    if (!canDrop) {
      onDropRefused();
      return;
    }
    switch (plan.kind) {
      case 'empty':
        // 붙여넣기에 파일이 없던 것은 조용히 — 끌어다 놓은 빈 폴더만 알린다.
        if (via === 'drop') notify(plan.folderName ? `'${plan.folderName}' 폴더에 올릴 파일이 없습니다.` : '올릴 파일이 없습니다.');
        return;
      case 'mixed':
        notifyError('폴더는 한 번에 하나만 놓을 수 있습니다.', '폴더 하나만 놓거나, 파일만 골라 놓으세요.');
        return;
      case 'files':
        // 「파일 올리기」와 같은 조건 — 폴더를 막 옮겨 목록이 아직 이전 폴더 것이면 덮어쓰기 판정이 틀린다.
        if (!treeFresh) {
          notify('목록을 불러오는 중입니다.', '잠시 뒤 다시 놓아 주세요.');
          return;
        }
        if (via === 'paste') {
          // 붙여넣기는 무심코 누르기 쉽고(Ctrl+V) 무엇이 클립보드에 있는지 보이지 않는다 — 여럿이 보는 저장소에
          // 올리기 전에 이름을 보여 주고 한 번 묻는다. 끌어다 놓기는 파일을 보고 한 동작이라 묻지 않는다.
          const names = plan.items.map((item) => item.path);
          void confirmAction({
            title: names.length === 1 ? `'${names[0]}' 을(를) 올릴까요?` : `붙여넣은 파일 ${names.length}개를 올릴까요?`,
            message: names.length === 1 ? undefined : names.slice(0, 5).join(', ') + (names.length > 5 ? ' …' : ''),
            confirmLabel: '올리기',
          }).then((ok) => {
            if (ok) void startFileUpload(plan.items.map((item) => item.source));
          });
          return;
        }
        void startFileUpload(plan.items.map((item) => item.source));
        return;
      case 'folder':
        void startFolderUpload({ sources: plan.items.map((item) => item.source), truncated: plan.truncated });
        return;
    }
  }

  /** 지금은 받을 수 없는데 놓았다 — 왜인지 알린다(말없이 무시하면 고장으로 보인다). */
  function onDropRefused() {
    if (!repo) return;
    if (snapshotId) notify('과거 시점에서는 올릴 수 없습니다.', '「현재로 돌아가기」를 누른 뒤 놓아 주세요.');
    else if (!isEditor) notify('열람 권한이라 직접 올릴 수 없습니다.', '「변경 제안 만들기」로 보내면 편집자가 검토 후 반영합니다.');
    else notify('올리는 중입니다.', '끝난 뒤 다시 놓아 주세요.');
  }

  // 올리는 중 · 준비 중(검사 · 확인)에는 받지 않는다 — 버튼이 막히는 것과 같은 조건.
  const canDrop = canEdit && !uploading && !preparing;
  const { dragging } = useFileDrop({
    accept: canDrop,
    onDrop: onFilesDropped,
    onRefused: onDropRefused,
    onError: () => notifyError('놓은 파일을 읽지 못했습니다.'),
  });

  /** 파일 하나, 또는 폴더를 zip 으로 받는다. */
  async function download(targetPath: string, fileName: string, archive = false) {
    // 받는 중에 다른 행(검색 결과 포함)을 또 누르면 같은 캐시 파일을 덮어쓰거나 선택기가 두 번 뜬다.
    if (busyPath !== null) return;
    setBusyPath(targetPath);
    try {
      const result = await downloadFromRepo(repoId, { path: targetPath, snapshotId, archive, fileName });
      if (result.message) notify(result.message);
    } catch (err) {
      notifyError('내려받지 못했습니다.', err instanceof ApiError ? err.message : undefined);
    } finally {
      setBusyPath(null);
    }
  }

  async function remove(targetPath: string, isFolder: boolean) {
    const ok = await confirmAction({
      title: isFolder ? '이 폴더를 지울까요?' : '이 파일을 지울까요?',
      message: isFolder
        ? describeDeleteFolder(targetPath, dirs.find((dir) => dir.path === targetPath)?.fileCount ?? null)
        : `${targetPath} 이(가) 목록에서 사라집니다. 휴지통(변경 이력)에서 되돌릴 수 있습니다.`,
      confirmLabel: '삭제',
      destructive: true,
    });
    if (!ok) return;

    // 파일이면 지운 내용을 알고 있어 바로 되돌릴 수 있다.
    const file = isFolder ? undefined : files.find((entry) => entry.path === targetPath);
    setBusyPath(targetPath);
    try {
      if (isFolder) {
        // 폴더는 안의 파일을 먼저 읽어 그 내용대로만 지운다(expect) — 되돌리기를 줄 수 있고, 목록을 읽은 뒤 누가 새 버전을
        // 올린 파일은 모르고 지우지 않는다(409). 그 사이 새로 생긴 파일은 남는다(본 적 없는 것은 지우지 않음).
        const inside = await listRepoFolder(repoId, targetPath);
        const changes = inside.map((entry) => ({ path: entry.path, blobHash: null, expect: entry.blobHash }));
        const message = `삭제: ${targetPath}/ (${changes.length}개)`;
        if (await deleteByCommit(targetPath, changes, message)) {
          void offerUndo(`폴더를 지웠습니다 (파일 ${changes.length}개).`, changes, message);
        } else notify('지웠습니다.', TRASH_HINT);
      } else if (file) {
        // 파일 하나도 목록에서 본 내용일 때만 지운다 — DELETE 로 지우면 그 사이 올라온 새 버전을 지우고, 「되돌리기」는 목록의
        // 옛 내용을 되살려 새 버전이 머리에서 사라졌다(2026-11-21 검토).
        const changes = [{ path: file.path, blobHash: null, expect: file.blobHash }];
        const message = `삭제: ${file.path}`;
        if (await deleteByCommit(targetPath, changes, message)) void offerUndo('지웠습니다.', changes, message);
        else notify('지웠습니다.', TRASH_HINT);
      } else {
        await api.deletePath(repoId, targetPath);
        notify('지웠습니다.', TRASH_HINT);
      }
      state.refresh();
    } catch (err) {
      notifyError(err instanceof ApiError ? err.message : '삭제하지 못했습니다.', err instanceof ApiError ? describeStale(err.details) : undefined);
      if (err instanceof ApiError && err.status === 409) state.refresh();
    } finally {
      setBusyPath(null);
    }
  }

  /**
   * 읽어 둔 내용대로만 지우는 커밋(expect) — 그래야 「되돌리기」를 줄 수 있다. 커밋이 413 이면(저장소가 이미 용량 한도를 넘어
   * 지우기만 하는 커밋도 막힘, 또는 옛 서버가 JSON 본문 1MB 를 넘는 큰 폴더를 못 받음) 예전처럼 DELETE 로 지운다 — 지우기는
   * 용량을 줄이는 길이라 막히면 안 된다. 커밋으로 지웠으면 true(되돌리기 가능), DELETE 로 지웠으면 false.
   */
  async function deleteByCommit(targetPath: string, changes: ExpectedChange[], message: string): Promise<boolean> {
    if (changes.length > 0) {
      try {
        await api.commitFiles(repoId, changes, message);
        return true;
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 413)) throw err;
      }
    }
    await api.deletePath(repoId, targetPath);
    return false;
  }

  function startRename(targetPath: string, isFolder: boolean) {
    setEditing({ path: targetPath, isFolder, value: targetPath });
  }

  async function confirmRename() {
    if (!editing || renaming) return;
    const to = normalizePath(editing.value);
    if (!to) {
      notifyError('경로가 올바르지 않습니다.', '빈 이름이나 . / .. 은 쓸 수 없습니다.');
      return;
    }
    if (to === editing.path) {
      setEditing(null);
      return;
    }
    setRenaming(true);
    const from = editing.path;
    try {
      await api.movePath(repoId, from, to);
      setEditing(null);
      // 다른 폴더로 옮기면 목록에서 말없이 사라졌다 — 어디로 갔는지 알리고 바로 무를 길을 준다.
      const sameFolder = parentPath(from) === parentPath(to);
      offerUndoWith(sameFolder ? '이름을 바꿨습니다.' : '옮겼습니다.', `${from} → ${to}`, async () => {
        await api.movePath(repoId, to, from);
      });
      state.refresh();
    } catch (err) {
      notifyError(err instanceof ApiError ? err.message : '이름을 바꾸지 못했습니다.');
    } finally {
      setRenaming(false);
    }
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
      <Stack.Screen options={{ title: repo?.name ?? '저장소' }} />
      {dragging ? <DropHint target={path} /> : null}

      {state.loading && !repo ? (
        <Loading />
      ) : state.error ? (
        <ErrorNotice message={state.error} onRetry={state.reload} />
      ) : repo && tree ? (
        <>
          <View style={{ gap: spacing.sm }}>
            <Row style={{ justifyContent: 'space-between' }}>
              <Title style={{ flex: 1 }}>{repo.name}</Title>
              {/* 내 파일함은 늘 나 혼자라 권한이 뜻이 없다. */}
              {personal ? null : (
                <Badge label={ROLE_LABEL[repo.role]} tone={repo.role === 'owner' ? 'accent' : 'neutral'} />
              )}
            </Row>
            {repo.description ? <Body muted>{repo.description}</Body> : null}
            <Row gap={spacing.md} wrap>
              {/* 개수·용량은 현재(head) 값이라 과거 시점 보기에서는 틀리므로 숨긴다. */}
              {snapshotId ? null : <Caption>파일 {repo.fileCount}개</Caption>}
              {snapshotId ? null : <Caption>{formatBytes(repo.totalSize)}</Caption>}
              {/* 내 파일함은 늘 혼자다. */}
              {personal ? <Caption>나만 봅니다</Caption> : <Caption>멤버 {repo.memberCount}명</Caption>}
            </Row>
          </View>

          <RepoNav repoId={repoId} openProposals={repo.openProposalCount} personal={personal} />

          {personal && !snapshotId && path === '' && !query.trim() ? (
            <InboxNotes seen={seen} reloadKey={state.data} onNewest={noteNewest} />
          ) : null}

          {newFiles.length > 0 ? (
            <View
              style={{
                backgroundColor: colors.accentSoft,
                borderRadius: radius.md,
                padding: spacing.md,
                gap: spacing.sm,
              }}
            >
              <Body style={{ fontWeight: '600', color: colors.accent }}>
                다른 기기에서 온 파일 {newFiles.length}개
              </Body>
              <Button
                label={`새로 온 것 받기 (${newFiles.length})`}
                icon="download-outline"
                compact
                onPress={() => void receiveNew()}
                disabled={bulkBusy}
                loading={bulkBusy}
              />
            </View>
          ) : null}

          {snapshotId ? (
            <View
              style={{
                backgroundColor: colors.warningSoft,
                borderRadius: radius.md,
                padding: spacing.md,
                gap: spacing.md,
              }}
            >
              <Row gap={spacing.sm} style={{ alignItems: 'flex-start' }}>
                <Ionicons
                  name="time-outline"
                  size={18}
                  color={colors.warning}
                  style={{ marginTop: 1 }}
                />
                <View style={{ flex: 1, gap: 2 }}>
                  <Body style={{ fontWeight: '600', color: colors.warning }}>과거 시점 보기</Body>
                  <Caption>{describeSnapshot(snapshotId, snapshotMessage, snapshotAt)}</Caption>
                  <Caption>이 시점의 파일은 내려받기만 할 수 있습니다.</Caption>
                </View>
              </Row>
              <Button
                label="현재로 돌아가기"
                icon="arrow-undo-outline"
                variant="secondary"
                compact
                onPress={backToPresent}
              />
            </View>
          ) : (
            <Row gap={spacing.sm} wrap>
              {canEdit ? (
                <Button
                  label="파일 올리기"
                  icon="cloud-upload-outline"
                  onPress={upload}
                  loading={uploading}
                  disabled={preparing || !treeFresh}
                />
              ) : null}
              {canEdit && CAN_PICK_FOLDER ? (
                <Button
                  label="폴더 올리기"
                  icon="folder-open-outline"
                  variant="secondary"
                  onPress={uploadFolder}
                  disabled={uploading || preparing}
                />
              ) : null}
              {/* 내 파일함은 혼자 쓰고 바로 올린다 — 검토받을 사람이 없다. */}
              {personal ? null : (
                <Button
                  label="변경 제안 만들기"
                  icon="git-pull-request-outline"
                  variant={canEdit ? 'secondary' : 'primary'}
                  onPress={() =>
                    router.push(`/repo/${repoId}/new-proposal?path=${encodeURIComponent(path)}`)
                  }
                />
              )}
              {localFolderSupported ? (
                <Button
                  label="내 폴더와 비교"
                  icon="git-compare-outline"
                  variant="secondary"
                  onPress={() => router.push(`/repo/${repoId}/compare?path=${encodeURIComponent(path)}`)}
                  disabled={uploading || preparing}
                />
              ) : null}
            </Row>
          )}

          {!isEditor && !snapshotId ? (
            <Caption>
              열람 권한이라 파일을 직접 바꿀 수는 없지만, 변경 제안을 올리면 편집자가 검토 후
              반영합니다.
            </Caption>
          ) : null}

          <Input
            value={query}
            onChangeText={setQuery}
            placeholder={shortcutHints ? '저장소 전체에서 파일 찾기 ( / )' : '저장소 전체에서 파일 찾기'}
            accessibilityLabel="파일 찾기"
            ref={searchRef}
            autoCapitalize="none"
            autoCorrect={false}
            clearButtonMode="while-editing"
            inputMode="search"
          />

          {query.trim() ? (
            <SearchResults
              repoId={repoId}
              query={query}
              snapshotId={snapshotId}
              headId={repo.headSnapshotId}
              busyPath={busyPath}
              onDownload={(filePath, name) => void download(filePath, name)}
              onOpenFile={openFile}
              onOpenFolder={(folder, filePath) => {
                setQuery('');
                openFolder(folder);
                setHighlight(filePath);
              }}
              onVersions={snapshotId ? undefined : openVersions}
            />
          ) : (
            <>
              <Breadcrumb path={path} onNavigate={openFolder} />
              {!state.loading && tree.dirs.length + tree.files.length > 1 ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
                  <SortBar order={sort} onChange={setSort} />
                  {tree.files.length > 1 && !selecting ? (
                    <Button
                      label="여러 개 고르기"
                      icon="checkbox-outline"
                      variant="ghost"
                      compact
                      onPress={() => {
                        setMenuPath(null);
                        setEditing(null);
                        setSelecting(true);
                      }}
                    />
                  ) : null}
                </View>
              ) : null}
              {selecting && !state.loading ? (
                <View
                  style={{
                    backgroundColor: colors.accentSoft,
                    borderRadius: radius.md,
                    padding: spacing.md,
                    gap: spacing.sm,
                  }}
                >
                  <Row style={{ justifyContent: 'space-between' }} wrap>
                    <Body style={{ fontWeight: '600', color: colors.accent }}>
                      {chosen.length > 0 ? `${chosen.length}개 고름` : '받거나 지울 파일을 누르세요'}
                    </Body>
                    <Row gap={spacing.xs}>
                      <Button
                        label={chosen.length === files.length ? '선택 풀기' : '전부 선택'}
                        variant="ghost"
                        compact
                        onPress={() =>
                          setSelected(chosen.length === files.length ? new Set() : new Set(files.map((file) => file.path)))
                        }
                      />
                      <Button label="끝내기" variant="ghost" compact onPress={stopSelecting} />
                    </Row>
                  </Row>
                  <Row gap={spacing.sm} wrap>
                    <Button
                      label={`고른 파일 ${chosen.length}개 받기`}
                      icon="download-outline"
                      variant="secondary"
                      compact
                      onPress={() => void downloadSelected()}
                      disabled={chosen.length === 0 || bulkBusy}
                      loading={bulkBusy}
                    />
                    {canEdit ? (
                      <Button
                        label={`고른 파일 ${chosen.length}개 옮기기`}
                        icon="arrow-redo-outline"
                        variant="secondary"
                        compact
                        onPress={() => setMoveTarget((prev) => (prev === null ? path : null))}
                        disabled={chosen.length === 0 || bulkBusy}
                      />
                    ) : null}
                    {canEdit ? (
                      <Button
                        label={`고른 파일 ${chosen.length}개 지우기`}
                        icon="trash-outline"
                        variant="danger"
                        compact
                        onPress={() => void deleteSelected()}
                        disabled={chosen.length === 0 || bulkBusy}
                      />
                    ) : null}
                  </Row>
                  {moveTarget !== null && canEdit ? (
                    <View style={{ gap: spacing.sm }}>
                      <Input
                        value={moveTarget}
                        onChangeText={setMoveTarget}
                        autoFocus
                        autoCapitalize="none"
                        autoCorrect={false}
                        placeholder="폴더 경로 (비우면 맨 위, 예: 보관/2024)"
                        accessibilityLabel="옮길 폴더"
                        onSubmitEditing={() => void moveSelected()}
                        style={{ fontFamily: monoFont, fontSize: fontSize.sm }}
                      />
                      <Caption>없는 폴더면 새로 만들어집니다. 변경 이력에는 한 번으로 남습니다.</Caption>
                      <Row gap={spacing.sm} style={{ justifyContent: 'flex-end' }}>
                        <Button label="취소" variant="ghost" compact onPress={() => setMoveTarget(null)} disabled={bulkBusy} />
                        <Button
                          label="여기로 옮기기"
                          compact
                          onPress={() => void moveSelected()}
                          loading={bulkBusy}
                          disabled={chosen.length === 0}
                        />
                      </Row>
                    </View>
                  ) : null}
                </View>
              ) : null}

              {state.loading ? (
                // 폴더를 옮기는 동안 이전 폴더 목록이 새 브레드크럼 아래 남지 않게 한다.
                <Loading label="목록 불러오는 중…" />
              ) : (
                <Card padded={false}>
                  {tree.dirs.length === 0 && tree.files.length === 0 ? (
                    <EmptyState
                      icon="folder-open-outline"
                      title={
                        path !== ''
                          ? '빈 폴더입니다'
                          : snapshotId
                            ? '이 시점에는 파일이 없습니다'
                            : '아직 파일이 없습니다'
                      }
                      description={
                        snapshotId
                          ? undefined
                          : personal
                            ? '이 기기의 파일을 올리면 내 다른 기기의 내 파일함에서 바로 받을 수 있습니다.'
                            : canEdit
                            ? CAN_PICK_FOLDER
                              ? '이 기기의 파일이나 폴더를 올리면 여기에 표시됩니다. 올린 파일은 멤버 모두가 내려받을 수 있습니다.'
                              : '이 기기의 파일을 올리면 여기에 표시됩니다. 올린 파일은 멤버 모두가 내려받을 수 있습니다.'
                            : '편집 권한이 있는 멤버가 파일을 올리면 여기에 표시됩니다. 올리고 싶은 파일이 있으면 변경 제안으로 보내세요.'
                      }
                      action={
                        // 위 버튼(「파일 올리기」·「변경 제안 만들기」)과 이름이 겹치지 않게 — e2e 가 이름 일부로 찾는다.
                        snapshotId || path !== '' ? undefined : canEdit ? (
                          <Button
                            label="올릴 파일 고르기"
                            icon="cloud-upload-outline"
                            onPress={upload}
                            disabled={uploading || preparing || !treeFresh}
                          />
                        ) : (
                          <Button
                            label="제안으로 파일 보내기"
                            icon="git-pull-request-outline"
                            variant="secondary"
                            onPress={() => router.push(`/repo/${repoId}/new-proposal?path=${encodeURIComponent(path)}`)}
                          />
                        )
                      }
                    />
                  ) : (
                    <>
                      {dirs.map((dir, index) => (
                        <View key={dir.path}>
                          {index > 0 ? <Divider /> : null}
                          {editing?.path === dir.path ? (
                            <RenameRow
                              icon="folder"
                              value={editing.value}
                              busy={renaming}
                              hint="폴더 경로를 바꾸면 안의 파일이 모두 함께 옮겨집니다."
                              onChange={(value) => setEditing({ ...editing, value })}
                              onConfirm={() => void confirmRename()}
                              onCancel={() => setEditing(null)}
                            />
                          ) : (
                            <Pressable
                              onPress={() => openFolder(dir.path)}
                              accessibilityRole="button"
                              accessibilityLabel={`${dir.name} 폴더 열기`}
                              style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: spacing.md,
                                paddingVertical: spacing.md,
                                paddingHorizontal: spacing.lg,
                                backgroundColor: pressed ? colors.surfaceAlt : 'transparent',
                              })}
                            >
                              <Ionicons name="folder" size={20} color={colors.accent} />
                              <View style={{ flex: 1 }}>
                                <Text
                                  numberOfLines={1}
                                  ellipsizeMode="middle"
                                  style={{ color: colors.text, fontSize: fontSize.md, fontWeight: '500' }}
                                >
                                  {dir.name}
                                </Text>
                                <Caption>
                                  파일 {dir.fileCount}개 · {formatBytes(dir.totalSize)}
                                </Caption>
                              </View>
                              {newPaths.size > 0 && folderHasNew(dir.path, newPaths) ? <Badge label="새로 옴" tone="accent" /> : null}
                              {busyPath === dir.path ? (
                                <ActivityIndicator size="small" color={colors.textMuted} />
                              ) : (
                                <IconButton
                                  icon="download-outline"
                                  label={`${dir.name} 폴더를 zip 으로 받기`}
                                  onPress={() => void download(dir.path, `${dir.name}.zip`, true)}
                                />
                              )}
                              <IconButton
                                icon="ellipsis-horizontal"
                                label={`${dir.name} 폴더 더보기`}
                                expanded={menuPath === dir.path}
                                onPress={() => toggleMenu(dir.path)}
                              />
                              <Ionicons name="chevron-forward" size={18} color={colors.textFaint} />
                            </Pressable>
                          )}
                          {menuPath === dir.path && editing?.path !== dir.path ? (
                            <RowMenu>
                              <Button
                                label="경로 복사"
                                accessibilityLabel={`${dir.name} 폴더 경로 복사`}
                                icon="copy-outline"
                                variant="secondary"
                                compact
                                onPress={fromMenu(() => void copyPath(dir.path))}
                              />
                              {canEdit ? (
                                <>
                              <Button
                                label="이름 변경"
                                accessibilityLabel={`${dir.name} 폴더 이름 변경`}
                                icon="create-outline"
                                variant="secondary"
                                compact
                                onPress={fromMenu(() => startRename(dir.path, true))}
                              />
                              <Button
                                label="삭제"
                                accessibilityLabel={`${dir.name} 폴더 삭제`}
                                icon="trash-outline"
                                variant="danger"
                                compact
                                onPress={fromMenu(() => void remove(dir.path, true))}
                              />
                                </>
                              ) : null}
                            </RowMenu>
                          ) : null}
                        </View>
                      ))}

                      {files.map((file, index) => (
                        <View key={file.path}>
                          {index > 0 || dirs.length > 0 ? <Divider /> : null}
                          {editing?.path === file.path ? (
                            <RenameRow
                              icon={iconForMime(file.mimeType)}
                              value={editing.value}
                              busy={renaming}
                              hint="전체 경로입니다. 앞의 폴더 부분을 지우면 맨 위로 옮겨집니다."
                              onChange={(value) => setEditing({ ...editing, value })}
                              onConfirm={() => void confirmRename()}
                              onCancel={() => setEditing(null)}
                            />
                          ) : selecting ? (
                            <Pressable
                              onPress={() => toggleSelected(file.path)}
                              accessibilityRole="checkbox"
                              aria-checked={selected.has(file.path)}
                              accessibilityLabel={`${file.name} 고르기`}
                              style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: spacing.md,
                                paddingVertical: spacing.md,
                                paddingHorizontal: spacing.lg,
                                backgroundColor: selected.has(file.path) ? colors.accentSoft : pressed ? colors.surfaceAlt : 'transparent',
                              })}
                            >
                              <Ionicons
                                name={selected.has(file.path) ? 'checkbox' : 'square-outline'}
                                size={20}
                                color={selected.has(file.path) ? colors.accent : colors.textMuted}
                              />
                              <View style={{ flex: 1 }}>
                                <Text numberOfLines={1} ellipsizeMode="middle" style={{ color: colors.text, fontSize: fontSize.md }}>
                                  {file.name}
                                </Text>
                                <Caption>
                                  {formatBytes(file.size)} · {formatRelativeTime(file.updatedAt)}
                                </Caption>
                              </View>
                              {newPaths.has(file.path) ? <Badge label="새로 옴" tone="accent" /> : null}
                            </Pressable>
                          ) : (
                            <Pressable
                              onPress={() => openFile(file)}
                              accessibilityRole="button"
                              accessibilityLabel={`${file.name} ${previewKind(file) ? '미리 보기' : '내려받기'}`}
                              style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: spacing.md,
                                paddingVertical: spacing.md,
                                paddingHorizontal: spacing.lg,
                                backgroundColor: pressed
                                  ? colors.surfaceAlt
                                  : highlight === file.path
                                    ? colors.accentSoft
                                    : 'transparent',
                              })}
                              // 찾기 결과에서 「있는 폴더 열기」로 왔으면 그 줄을 잠시 칠하고 화면 안으로(웹).
                              ref={highlight === file.path ? scrollIntoViewOnWeb : undefined}
                            >
                              <Ionicons
                                name={iconForMime(file.mimeType)}
                                size={20}
                                color={colors.textMuted}
                              />
                              <View style={{ flex: 1 }}>
                                <Text
                                  numberOfLines={1}
                                  ellipsizeMode="middle"
                                  style={{ color: colors.text, fontSize: fontSize.md }}
                                >
                                  {file.name}
                                </Text>
                                <Caption>
                                  {formatBytes(file.size)} · {formatRelativeTime(file.updatedAt)}
                                </Caption>
                              </View>
                              {newPaths.has(file.path) ? <Badge label="새로 옴" tone="accent" /> : null}
                              {busyPath === file.path ? (
                                <ActivityIndicator size="small" color={colors.textMuted} />
                              ) : (
                                <>
                                  <IconButton
                                    icon="download-outline"
                                    label={`${file.name} 내려받기`}
                                    onPress={() => void download(file.path, file.name)}
                                  />
                                  <IconButton
                                    icon="ellipsis-horizontal"
                                    label={`${file.name} 더보기`}
                                    expanded={menuPath === file.path}
                                    onPress={() => toggleMenu(file.path)}
                                  />
                                </>
                              )}
                            </Pressable>
                          )}
                          {menuPath === file.path && editing?.path !== file.path && !selecting ? (
                            <RowMenu>
                              <Button
                                label="경로 복사"
                                accessibilityLabel={`${file.name} 경로 복사`}
                                icon="copy-outline"
                                variant="secondary"
                                compact
                                onPress={fromMenu(() => void copyPath(file.path))}
                              />
                              {!snapshotId ? (
                                <Button
                                  label="버전"
                                  accessibilityLabel={`${file.name} 버전`}
                                  icon="time-outline"
                                  variant="secondary"
                                  compact
                                  onPress={fromMenu(() => openVersions(file.path))}
                                />
                              ) : null}
                              {canEdit ? (
                                <>
                                  <Button
                                    label="이름 변경"
                                    accessibilityLabel={`${file.name} 이름 변경`}
                                    icon="create-outline"
                                    variant="secondary"
                                    compact
                                    onPress={fromMenu(() => startRename(file.path, false))}
                                  />
                                  <Button
                                    label="삭제"
                                    accessibilityLabel={`${file.name} 삭제`}
                                    icon="trash-outline"
                                    variant="danger"
                                    compact
                                    onPress={fromMenu(() => void remove(file.path, false))}
                                  />
                                </>
                              ) : null}
                            </RowMenu>
                          ) : null}
                        </View>
                      ))}
                    </>
                  )}
                </Card>
              )}
            </>
          )}
        </>
      ) : null}
    </Screen>
  );
}

/**
 * 이름 변경 중인 행. 전체 경로를 고쳐 확인하면 movePath 로 옮긴다 —
 * 다른 폴더 경로를 적으면 이동이 된다.
 */
function RenameRow({
  icon,
  value,
  busy,
  hint,
  onChange,
  onConfirm,
  onCancel,
}: {
  icon: ReturnType<typeof iconForMime> | 'folder';
  value: string;
  busy: boolean;
  hint?: string;
  onChange: (value: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={{ paddingVertical: spacing.md, paddingHorizontal: spacing.lg, gap: spacing.sm }}>
      <Row gap={spacing.md}>
        <Ionicons
          name={icon}
          size={20}
          color={icon === 'folder' ? colors.accent : colors.textMuted}
        />
        <Input
          value={value}
          onChangeText={onChange}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          editable={!busy}
          onSubmitEditing={onConfirm}
          placeholder="새 경로 (예: 문서/회의록.md)"
          accessibilityLabel="새 경로"
          style={{ flex: 1, fontFamily: monoFont, fontSize: fontSize.sm }}
        />
      </Row>
      {hint ? <Caption>{hint}</Caption> : null}
      <Row gap={spacing.sm} style={{ justifyContent: 'flex-end' }}>
        <Button label="취소" variant="ghost" compact onPress={onCancel} disabled={busy} />
        <Button label="확인" compact onPress={onConfirm} loading={busy} />
      </Row>
    </View>
  );
}

/**
 * ⋯ 로 펼친 행 동작. 좁은 폰에서 아이콘 넷이 이름을 가려, 행에는 받기와 ⋯ 만 두고 나머지는 여기 글자로 보인다.
 * 왼쪽은 행의 이름 줄에 맞춘다(행 여백 + 아이콘 20 + 간격).
 */
/**
 * 파일을 창 위로 끄는 동안만 보이는 "여기에 놓으세요" 표시. 화면 전체를 덮지만 포인터를 받지 않아(놓기는 window 가 받는다)
 * 아래 화면을 가리지 않고, 장식이라 스크린리더에서는 숨긴다 — 끌어다 놓기는 「파일 올리기」 버튼의 다른 길일 뿐이다.
 */
function DropHint({ target }: { target: string }) {
  const { colors } = useTheme();
  return (
    <View
      aria-hidden
      pointerEvents="none"
      // 웹 전용 표시(네이티브에서는 dragging 이 늘 false) — 스크롤 위치와 상관없이 창에 붙인다.
      style={[
        { position: 'fixed' as 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 50 },
        { alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
      ]}
    >
      <View
        style={{
          backgroundColor: colors.accentSoft,
          borderColor: colors.accent,
          borderWidth: 2,
          borderStyle: 'dashed',
          borderRadius: radius.md,
          paddingVertical: spacing.lg,
          paddingHorizontal: spacing.lg,
          alignItems: 'center',
          gap: spacing.xs,
          maxWidth: 420,
        }}
      >
        <Ionicons name="cloud-upload-outline" size={28} color={colors.accent} />
        <Body style={{ fontWeight: '600', color: colors.accent }}>여기에 놓아 올리기</Body>
        <Caption>{target ? `'${target}' 폴더에 올립니다.` : '저장소 맨 위에 올립니다.'}</Caption>
      </View>
    </View>
  );
}

function RowMenu({ children }: { children: ReactNode }) {
  return (
    <Row
      gap={spacing.sm}
      wrap
      style={{ paddingLeft: spacing.lg + 20 + spacing.md, paddingRight: spacing.lg, paddingBottom: spacing.md }}
    >
      {children}
    </Row>
  );
}

const SORT_LABEL: Record<SortKey, string> = { name: '이름', size: '크기', updated: '최근' };
const SORT_KEYS: SortKey[] = ['name', 'size', 'updated'];

/**
 * 정렬 칩 — 누르면 그 기준으로, 이미 그 기준이면 방향을 뒤집는다. 폴더는 늘 위(lib/pure/file-sort.ts).
 * 화살표는 지금 방향(위 = 작은 것·가나다·오래된 것부터).
 */
function SortBar({ order, onChange }: { order: SortOrder; onChange: (order: SortOrder) => void }) {
  const { colors } = useTheme();
  const direction = (key: SortKey, desc: boolean) =>
    key === 'name' ? (desc ? '가나다 거꾸로' : '가나다순') : key === 'size' ? (desc ? '큰 것부터' : '작은 것부터') : desc ? '새것부터' : '오래된 것부터';
  return (
    <View
      role="toolbar"
      aria-label="정렬"
      style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm }}
    >
      <Caption>정렬</Caption>
      {SORT_KEYS.map((key) => {
        const active = order.key === key;
        return (
          <Pressable
            key={key}
            onPress={() => onChange(nextSortOrder(order, key))}
            accessibilityRole="button"
            accessibilityLabel={`${SORT_LABEL[key]}순 정렬${active ? `, 지금 ${direction(key, order.desc)}` : ''}`}
            aria-pressed={active}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: 2,
              paddingVertical: spacing.xs,
              paddingHorizontal: spacing.md,
              borderRadius: radius.pill,
              backgroundColor: active ? colors.accentSoft : colors.surfaceAlt,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Text style={{ color: active ? colors.accent : colors.textMuted, fontSize: fontSize.sm, fontWeight: '600' }}>
              {SORT_LABEL[key]}
            </Text>
            {active ? (
              <Ionicons name={order.desc ? 'arrow-down' : 'arrow-up'} size={13} color={colors.accent} />
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/** 과거 시점 배너 설명. 이력 화면이 넘겨준 메시지·시간이 있으면 그것을, 없으면 id 일부를 쓴다. */
function describeSnapshot(id: string, message?: string, at?: string): string {
  const createdAt = Number(at);
  if (at && Number.isFinite(createdAt)) {
    return `${message || '변경'} · ${formatRelativeTime(createdAt)}`;
  }
  return `스냅샷 ${id.slice(0, 8)}`;
}

function iconForMime(mimeType: string): 'image-outline' | 'musical-notes-outline' | 'videocam-outline' | 'document-text-outline' | 'archive-outline' | 'document-outline' {
  if (mimeType.startsWith('image/')) return 'image-outline';
  if (mimeType.startsWith('audio/')) return 'musical-notes-outline';
  if (mimeType.startsWith('video/')) return 'videocam-outline';
  if (mimeType.startsWith('text/') || mimeType === 'application/json') return 'document-text-outline';
  if (mimeType === 'application/zip' || mimeType === 'application/gzip') return 'archive-outline';
  return 'document-outline';
}
