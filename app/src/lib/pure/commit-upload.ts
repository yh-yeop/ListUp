import type { CommitResult } from '@listup/shared';

/**
 * 다 올린 파일을 커밋 하나로 반영하는 차례 — 플랫폼 import 가 없는 순수 함수(app/test 가 가짜 서버로 검사한다). 쓰는 곳은
 * lib/transfer.ts 의 uploadAndCommit.
 *
 * - **연결이 끊기면 다시 보낸다.** 몇 GB 를 다 올린 뒤 커밋 한 번이 30초를 넘겼다고 버리지 않게. 같은 내용을 다시
 *   커밋해도 서버는 바꾸지 않으므로(unchanged) 안전하다.
 * - **올리는 사이 다른 사람이 바꾼 파일은 말없이 덮지 않는다.** 확인할 때 본 내용(seen)을 expect 로 보내, 어긋나면(409
 *   `details.stale`) 덮어쓸지 그 파일만 뺄지 묻는다. 첫 커밋이 되고 응답만 잃었으면 다시 보낸 커밋은 **자기 결과**를 남의
 *   변경으로 본다 — 어긋난 경로의 지금 내용이 우리 것과 같으면 남이 바꾼 것이 아니다.
 */

export interface UploadedFile {
  path: string;
  blobHash: string;
  /** 올리기로 했을 때 본 그 경로의 내용 — null 이면 없던 파일, undefined 면 모른다(expect 를 보내지 않는다). */
  seen?: string | null;
}

export interface CommitChange {
  path: string;
  blobHash: string;
  expect?: string | null;
}

export interface CommitDeps {
  commit(changes: CommitChange[]): Promise<CommitResult>;
  /** 다시 보내기 전에 기다린다. 창이 끝났으면 던진다 — 그러면 마지막 연결 오류로 끝난다. */
  wait(): Promise<void>;
  isConnectionLoss(err: unknown): boolean;
  /** 409 의 details.stale. 그 오류가 아니면 null. */
  staleOf(err: unknown): string[] | null;
  /** 저장소의 지금 내용(경로 → 해시). 알 수 없으면 null. */
  currentHashes(): Promise<ReadonlyMap<string, string> | null>;
  /** 다른 사람이 바꾼 파일을 덮어쓸지, 그 파일만 뺄지. */
  askStale(paths: string[]): Promise<'overwrite' | 'skip'>;
  /** 서버를 바꿨거나 로그아웃했으면 던진다 — 다른 서버로 커밋을 보내지 않게, 보낼 때마다 본다. */
  assertAlive(): void;
}

/** 경로가 stale 인 409 를 푼 결과. */
export interface CommittedUpload {
  /** 커밋 결과. 남은 파일이 없어 커밋하지 않았으면 null. */
  commit: CommitResult | null;
  /** 다른 사람이 바꿔 빼고 반영한 경로. */
  leftOut: string[];
}

/** seen 은 사용자에게 알릴 수를 셀 때(무엇이 바뀌었나), expect 는 다음에 보낼 조건이다. 처음에는 같다. */
interface Pending extends UploadedFile {
  expect: string | null | undefined;
}

const toChange = ({ path, blobHash, expect }: Pending): CommitChange =>
  expect === undefined ? { path, blobHash } : { path, blobHash, expect };

/** 응답을 잃은 커밋이 한 일 — 본 것과 견줘 센다. 하나라도 모르면 null(서버가 준 결과를 그대로 쓴다). */
function countsOf(files: readonly Pending[]): CommitResult | null {
  let added = 0;
  let updated = 0;
  for (const file of files) {
    if (file.seen === undefined) return null;
    if (file.seen === null) added += 1;
    else if (file.seen !== file.blobHash) updated += 1;
  }
  return { snapshotId: null, unchanged: added + updated === 0, added, updated, deleted: 0 };
}

export async function commitUploaded(files: readonly UploadedFile[], deps: CommitDeps): Promise<CommittedUpload> {
  let pending: Pending[] = files.map((file) => ({ ...file, expect: file.seen }));
  const leftOut: string[] = [];
  /** 응답을 못 받은 커밋이 있다 — 그것이 이미 반영됐을 수 있다. */
  let lostResponse = false;

  const waitOrGiveUp = async (err: unknown) => {
    try {
      await deps.wait();
    } catch {
      throw err;
    }
  };

  while (pending.length > 0) {
    deps.assertAlive();
    try {
      const result = await deps.commit(pending.map(toChange));
      // 앞선 커밋이 이미 반영했으면 이번 답은 "바뀐 것 없음"이다 — 사용자에게는 올라간 것이 맞다.
      return { commit: (lostResponse && result.unchanged ? countsOf(pending) : null) ?? result, leftOut };
    } catch (err) {
      if (deps.isConnectionLoss(err)) {
        lostResponse = true;
        await waitOrGiveUp(err);
        continue;
      }
      const stale = deps.staleOf(err);
      if (!stale || stale.length === 0) throw err;

      let current: ReadonlyMap<string, string> | null;
      try {
        current = await deps.currentHashes();
      } catch (listErr) {
        if (!deps.isConnectionLoss(listErr)) throw err;
        await waitOrGiveUp(listErr);
        continue;
      }
      const staleSet = new Set(stale);
      const isOurs = (file: Pending) => current?.get(file.path) === file.blobHash;
      const theirs = pending.filter((file) => staleSet.has(file.path) && !isOurs(file));
      const waiting = pending.filter((file) => !staleSet.has(file.path) && file.expect !== file.blobHash);
      if (theirs.length === 0 && waiting.length === 0) {
        // 모두 이미 우리 내용 그대로다 — 응답을 잃은 커밋이 됐거나, 남이 같은 파일을 올렸다.
        const nothing: CommitResult = { snapshotId: null, unchanged: true, added: 0, updated: 0, deleted: 0 };
        return { commit: (lostResponse ? countsOf(pending) : null) ?? nothing, leftOut };
      }
      const answer = theirs.length > 0 ? await deps.askStale(theirs.map((file) => file.path)) : null;
      const theirPaths = new Set(theirs.map((file) => file.path));
      if (answer === 'skip') leftOut.push(...theirPaths);
      pending = pending.flatMap((file): Pending[] => {
        if (theirPaths.has(file.path)) {
          if (answer !== 'overwrite') return [];
          // 덮어쓰기로 한 것은 지금 본 그 내용까지다 — 조건 없이 보내면, 다시 보내는 사이 또 올라온 것을 묻지 않고 덮는다.
          return [{ ...file, expect: current ? (current.get(file.path) ?? null) : undefined }];
        }
        // 이미 우리 내용인 파일은 그것을 본 것으로 — 다시 어긋나지 않는다.
        return staleSet.has(file.path) ? [{ ...file, expect: file.blobHash }] : [file];
      });
    }
  }
  return { commit: null, leftOut };
}
