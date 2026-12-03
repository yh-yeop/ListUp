import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { MAX_FILES_PER_REPO } from '@listup/shared';
import type { UploadSource } from '../api/client';
import { dedupeNames, dropPath, isFileDrag, pastedFileName, planDrop, type DropPlan } from './pure/drop-plan';

export type { DropPlan } from './pure/drop-plan';

/** 끌어다 놓기 · 붙여넣기는 웹과 PC 앱(같은 웹 묶음)에서만. 네이티브에서는 훅이 아무 일도 하지 않는다. */
export const fileDropSupported = Platform.OS === 'web';

export type FileDropVia = 'drop' | 'paste';

/** 놓인 파일 하나 — path 는 놓은 것의 맨 위부터의 경로(폴더 안이면 '폴더/…'), source 는 그대로 올리기에 넘길 수 있다. */
export interface DroppedItem {
  path: string;
  source: UploadSource;
}

interface Options {
  /** 지금 올릴 수 있는가. false 면 놓을 자리 표시를 띄우지 않고, 놓거나 붙여넣으면 onRefused 만 부른다. */
  accept: boolean;
  onDrop: (plan: DropPlan<DroppedItem>, via: FileDropVia) => void;
  onRefused: (via: FileDropVia) => void;
  /** 놓은 것을 읽다 실패했다(권한 · 사라진 파일). */
  onError: () => void;
}

function isEditing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable === true;
}

function toItem(file: File, path: string, inFolder: boolean): DroppedItem {
  const name = path.split('/').pop() ?? file.name;
  return {
    path,
    source: {
      kind: 'web',
      file,
      name,
      size: file.size,
      // 폴더 안 파일만 relativePath 를 단다 — 폴더 선택 입력(lib/files.ts pickFolderOnWeb)과 같은 꼴.
      ...(inFolder ? { relativePath: path } : {}),
      lastModified: file.lastModified,
    },
  };
}

const fileOf = (entry: FileSystemFileEntry) => new Promise<File>((resolve, reject) => entry.file(resolve, reject));

/** 폴더 안을 끝까지 — readEntries 는 한 번에 일부(크롬 100개)만 주므로 빈 배열이 올 때까지 다시 부른다. */
async function readAll(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader();
  const all: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) return all;
    all.push(...batch);
  }
}

/**
 * DataTransfer 에서 파일을 모은다. **항목(entry · File)은 이벤트 처리기 안에서 동기로 꺼내야 한다** — 처리기가 끝나면
 * 브라우저가 DataTransfer 를 비운다. 그래서 앞부분(동기)에서 꺼내 두고, 폴더를 훑는 것만 뒤에서 기다린다.
 */
function collect(data: DataTransfer, via: FileDropVia): () => Promise<DropPlan<DroppedItem>> {
  const entries: FileSystemEntry[] = [];
  const plain: File[] = [];
  const items = Array.from(data.items ?? []).filter((item) => item.kind === 'file');
  if (items.length > 0) {
    for (const item of items) {
      // 스크립트가 만든 DataTransfer 나 옛 브라우저는 entry 를 주지 않는다 — 그때는 파일로만 받는다(폴더는 못 알아본다).
      // 붙여넣기는 늘 파일로만 — 클립보드의 그림에 이름을 새로 붙여야 해서 File 이 필요하고, 폴더는 붙여넣기로 받지 않는다.
      const raw = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
      // 탐색기에서 복사한 폴더를 붙여넣으면 크기 0 의 깨진 File 로 온다 — 올리지 않고 버린다(폴더는 끌어다 놓기로).
      if (via === 'paste' && raw?.isDirectory) continue;
      const entry = via === 'drop' ? raw : null;
      if (entry) entries.push(entry);
      else {
        const file = item.getAsFile();
        if (file) plain.push(file);
      }
    }
  } else plain.push(...Array.from(data.files ?? []));

  return async () => {
    const found: DroppedItem[] = [];
    const folders: string[] = [];
    let more = false;
    // 한도보다 하나 더 읽으면 "잘렸다"를 알 수 있다 — 수만 개짜리 폴더를 끝까지 훑지 않는다.
    const full = () => found.length > MAX_FILES_PER_REPO;

    const walk = async (entry: FileSystemEntry): Promise<void> => {
      if (full()) {
        more = true;
        return;
      }
      if (entry.isDirectory) {
        for (const child of await readAll(entry as FileSystemDirectoryEntry)) await walk(child);
        return;
      }
      const path = dropPath(entry.fullPath);
      if (path === null) return;
      found.push(toItem(await fileOf(entry as FileSystemFileEntry), path, path.includes('/')));
    };
    for (const entry of entries) {
      if (entry.isDirectory) folders.push(entry.name);
      await walk(entry);
    }

    // 붙여넣은 그림은 이름이 늘 image.png 라 시각을 붙인다(pure/drop-plan.ts pastedFileName). 끌어 놓은 파일은 제 이름 그대로.
    const now = new Date();
    const names = dedupeNames(plain.map((file) => (via === 'paste' ? pastedFileName(file.name, file.type, now) : file.name)));
    plain.forEach((file, index) => {
      const path = dropPath(names[index]);
      if (path !== null && !path.includes('/')) found.push(toItem(file, path, false));
    });

    return planDrop(found, { folders, maxFiles: MAX_FILES_PER_REPO, more });
  };
}

/**
 * 화면이 보이는 동안 창에 놓은 파일 · 붙여넣은 파일을 받는다(스택 아래에 깔린 화면은 받지 않는다).
 * `dragging` 은 파일을 창 위로 끌고 있고 받을 수 있는 동안만 true — 화면이 "여기에 놓으세요" 표시를 그린다.
 *
 * - 파일이 아닌 것(글자 · 링크)을 끄는 것, 이 창 안에서 시작한 끌기(그림 · 링크)는 건드리지 않는다.
 * - 파일 끌기는 받을 수 없을 때도 기본 동작을 막는다 — 브라우저가 그 파일로 이동해 앱 화면을 떠나 버리지 않게.
 * - 붙여넣기는 글 쓰는 칸에 포커스가 있으면 건드리지 않는다(파일이 들어 있어도).
 */
export function useFileDrop(options: Options): { dragging: boolean } {
  const latest = useRef(options);
  latest.current = options;
  const [dragging, setDragging] = useState(false);

  useFocusEffect(
    useCallback(() => {
      if (!fileDropSupported || typeof window === 'undefined') return undefined;
      // dragenter/dragleave 는 자식 요소를 넘나들 때마다 짝지어 오므로 깊이를 센다. 0 이면 창을 벗어난 것.
      let depth = 0;
      let internal = false;
      const reset = () => {
        depth = 0;
        setDragging(false);
      };
      const wanted = (event: DragEvent) => !internal && isFileDrag(event.dataTransfer?.types);

      // 큰 폴더는 훑는 데 오래 걸린다. 그 사이 또 놓으면 준비 흐름이 둘이 되고, 화면을 떠난 뒤 끝나면 숨은 화면이
      // 올리기를 시작한다 — 읽는 동안은 새로 받지 않고, 떠났으면 결과를 버린다.
      let reading = false;
      let left = false;
      const deliver = (read: () => Promise<DropPlan<DroppedItem>>, via: FileDropVia) => {
        reading = true;
        // 훑는 동안 화면 상태가 바뀔 수 있다 — 다 모은 뒤의 최신 처리기에 넘겨, 그때 보고 있는 폴더 기준으로 판정하게 한다.
        read()
          .then(
            (plan) => {
              if (!left) latest.current.onDrop(plan, via);
            },
            () => {
              if (!left) latest.current.onError();
            },
          )
          .finally(() => {
            reading = false;
          });
      };

      const onDragStart = () => {
        internal = true;
      };
      const onDragEnd = () => {
        internal = false;
        reset();
      };
      const onDragEnter = (event: DragEvent) => {
        if (!wanted(event)) return;
        event.preventDefault();
        depth += 1;
        if (latest.current.accept) setDragging(true);
      };
      const onDragOver = (event: DragEvent) => {
        if (!wanted(event)) return;
        // dragover 를 막아야 drop 이 온다. 받을 수 없을 때도 drop 을 받아 이유를 알린다(막지 않으면 브라우저가 파일을 연다).
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      };
      const onDragLeave = (event: DragEvent) => {
        if (!wanted(event)) return;
        depth = Math.max(0, depth - 1);
        if (depth === 0) setDragging(false);
      };
      const onDrop = (event: DragEvent) => {
        const mine = wanted(event);
        internal = false;
        reset();
        if (!mine || !event.dataTransfer) return;
        event.preventDefault();
        if (!latest.current.accept || reading) {
          latest.current.onRefused('drop');
          return;
        }
        deliver(collect(event.dataTransfer, 'drop'), 'drop');
      };
      const onPaste = (event: ClipboardEvent) => {
        if (event.defaultPrevented || isEditing(event.target) || isEditing(document.activeElement)) return;
        const data = event.clipboardData;
        // 글자만 붙여넣는 것은 우리 일이 아니다.
        if (!data || data.files.length === 0) return;
        // 표 · 글을 복사하면 클립보드에 글자와 함께 그 모양의 그림이 실린다(Excel · Word) — 글을 붙여넣으려던 것이지
        // 그림을 올리려던 것이 아니다. 글자가 같이 있으면 건드리지 않는다.
        if (Array.from(data.types ?? []).includes('text/plain')) return;
        event.preventDefault();
        if (!latest.current.accept || reading) {
          latest.current.onRefused('paste');
          return;
        }
        deliver(collect(data, 'paste'), 'paste');
      };

      window.addEventListener('dragstart', onDragStart);
      window.addEventListener('dragend', onDragEnd);
      window.addEventListener('dragenter', onDragEnter);
      window.addEventListener('dragover', onDragOver);
      window.addEventListener('dragleave', onDragLeave);
      window.addEventListener('drop', onDrop);
      window.addEventListener('paste', onPaste);
      return () => {
        left = true;
        window.removeEventListener('dragstart', onDragStart);
        window.removeEventListener('dragend', onDragEnd);
        window.removeEventListener('dragenter', onDragEnter);
        window.removeEventListener('dragover', onDragOver);
        window.removeEventListener('dragleave', onDragLeave);
        window.removeEventListener('drop', onDrop);
        window.removeEventListener('paste', onPaste);
        setDragging(false);
      };
    }, []),
  );

  // 끄는 도중에 받을 수 없게 되면(올리기가 시작됨 등) 표시도 내린다.
  return { dragging: dragging && options.accept };
}
