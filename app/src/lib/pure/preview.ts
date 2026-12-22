/**
 * 앱 안에서 미리 볼 수 있는 파일인지, 앞뒤로 넘길 이웃은 무엇인지 — 순수 함수(app/test 가 검사, 화면은 repo/[repoId]/preview.tsx).
 *
 * 형식은 서버가 확장자로 정한 mimeType 을 본다(server/src/lib/mime.ts). SVG 는 스크립트를 품을 수 있고 폰에서 그려지지도
 * 않아 그림이 아니라 뺀다. HTML 은 글로만 보인다 — 실행하지 않는다.
 */

export type PreviewKind = 'image' | 'text';

export interface PreviewFile {
  path: string;
  size: number;
  mimeType: string;
}

/** 글은 통째로 화면에 그린다 — 이보다 크면 폰에서 멈칫하므로 받아서 보게 한다. */
export const MAX_TEXT_PREVIEW_BYTES = 512 * 1024;
/** 그림은 풀어서 메모리에 올라간다. 폰 카메라 원본(10MB 안팎)은 보이게. */
export const MAX_IMAGE_PREVIEW_BYTES = 30 * 1024 * 1024;

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export function previewKind(file: PreviewFile): PreviewKind | null {
  if (IMAGE_TYPES.has(file.mimeType)) return file.size <= MAX_IMAGE_PREVIEW_BYTES ? 'image' : null;
  const text =
    file.mimeType.startsWith('text/') || file.mimeType === 'application/json' || file.mimeType === 'application/xml';
  return text && file.size <= MAX_TEXT_PREVIEW_BYTES ? 'text' : null;
}

/** 보이는 순서대로, 미리 볼 수 있는 앞뒤 파일. 그 파일이 목록에 없으면(지워짐) 둘 다 null. */
export function previewNeighbors<T extends PreviewFile>(files: T[], path: string): { prev: T | null; next: T | null; index: number; total: number } {
  const list = files.filter((file) => previewKind(file) !== null);
  const index = list.findIndex((file) => file.path === path);
  if (index < 0) return { prev: null, next: null, index: -1, total: list.length };
  return { prev: list[index - 1] ?? null, next: list[index + 1] ?? null, index, total: list.length };
}

/**
 * 글 파일의 바이트 → 글. UTF-8 이 아니면 EUC-KR(옛 메모장)로 읽어 본다. 둘 다 아니거나 글이 아닌 것(널 바이트)이면 null.
 * 폰의 엔진은 EUC-KR 을 모를 수 있다 — 그때도 null 이고 화면이 받아서 보라고 한다.
 */
export function decodeText(bytes: Uint8Array): string | null {
  for (const encoding of ['utf-8', 'euc-kr']) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
      if (text.includes('\u0000')) return null;
      return text.replace(/^\uFEFF/, '');
    } catch {
      // 이 방식이 아니다 — 다음 것으로
    }
  }
  return null;
}
