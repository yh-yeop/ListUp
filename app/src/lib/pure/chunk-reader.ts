/**
 * 올릴 파일에서 조각을 읽는 규칙 — 플랫폼 import 가 없는 순수 함수(app/test 가 검사한다). 쓰는 곳은 lib/transfer.ts.
 *
 * 브라우저에서 고른 뒤 디스크에서 고치거나 옮긴 파일은 읽을 때 실패한다. 예전에는 File 조각을 그대로 XHR 에 넘겨 그 실패가
 * "연결 끊김"으로 보였고, 5분을 기다린 뒤 남은 파일까지 모두 그만뒀다. 보내기 전에 메모리로 읽어(한 번에 조각 하나, 최대 8MB)
 * 파일의 문제를 연결의 문제와 가른다.
 */

export class FileUnreadable extends Error {
  constructor() {
    super('파일을 읽지 못했습니다 — 그 사이 바뀌었거나 옮겨졌습니다.');
    this.name = 'FileUnreadable';
  }
}

/**
 * 조각 하나를 읽는다. 읽기가 실패했거나 아무것도 읽히지 않으면(파일이 짧아졌다) FileUnreadable. 덜 읽힌 것은 그대로
 * 돌려준다 — 서버가 받은 위치부터 이어서 읽는다.
 */
export async function readPiece(read: () => Promise<Uint8Array>): Promise<Uint8Array> {
  let bytes: Uint8Array;
  try {
    bytes = await read();
  } catch {
    throw new FileUnreadable();
  }
  if (bytes.byteLength === 0) throw new FileUnreadable();
  return bytes;
}

/** 브라우저 File 의 조각을 메모리로. File.slice 는 복사하지 않고, 읽는 것은 여기서다. */
export async function readSlice(file: Pick<Blob, 'slice'>, offset: number, length: number): Promise<Uint8Array> {
  return readPiece(async () => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()));
}
