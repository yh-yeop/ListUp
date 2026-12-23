import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { duplicateKeys, isPathStaged, mergeStaged, stagedPathSet, type StagedChange } from '../src/lib/pure/staged-changes';

let seq = 0;
const upload = (path: string, hash = 'h'): StagedChange => ({
  key: `upload:${++seq}`,
  path,
  blobHash: hash,
  size: 10,
  originalName: path.split('/').pop() ?? path,
});
const deletion = (path: string): StagedChange => ({ key: `delete:${path}`, path, blobHash: null, size: 0, originalName: path });

describe('mergeStaged', () => {
  it('겹치지 않으면 뒤에 붙인다', () => {
    const a = upload('a.txt');
    const b = upload('b.txt');
    const result = mergeStaged([a], [b]);
    assert.deepEqual(result.staged, [a, b]);
    assert.deepEqual(result.replacedPaths, []);
  });

  // 예전에는 그대로 뒤에 붙어 두 줄이 되고 제출 때에야 "같은 경로가 두 번"으로 막혔다.
  it('같은 경로를 다시 담으면 그 자리에서 새 파일로 바꾼다', () => {
    const first = upload('문서/a.txt', 'old');
    const other = upload('b.txt');
    const again = upload('문서/a.txt', 'new');
    const result = mergeStaged([first, other], [again]);
    assert.deepEqual(result.staged, [again, other]);
    assert.deepEqual(result.replacedPaths, ['문서/a.txt']);
  });

  it('삭제로 담아 둔 경로에 파일을 올리면 올림으로 바뀐다', () => {
    const gone = deletion('a.txt');
    const put = upload('a.txt', 'new');
    const result = mergeStaged([gone], [put]);
    assert.equal(result.staged.length, 1);
    assert.equal(result.staged[0].blobHash, 'new');
    assert.deepEqual(result.replacedPaths, ['a.txt']);
  });

  it('슬래시·역슬래시·앞뒤 공백·NFC/NFD 차이는 같은 경로로 본다 (서버 normalizePath 와 같은 규칙)', () => {
    const nfd = '한글.txt'.normalize('NFD');
    assert.notEqual(nfd, '한글.txt');
    const prev = [upload('문서//a.txt', 'old1'), upload(' 문서\\b.txt ', 'old2'), upload(nfd, 'old3')];
    const added = [upload('문서/a.txt', 'n1'), upload('문서/b.txt', 'n2'), upload('한글.txt', 'n3')];
    const result = mergeStaged(prev, added);
    assert.deepEqual(result.staged, added);
    assert.deepEqual(result.replacedPaths, ['문서/a.txt', '문서/b.txt', '한글.txt']);
  });

  it('대소문자가 다르면 다른 경로다 (서버가 구분한다)', () => {
    const lower = upload('a.txt');
    const upper = upload('A.txt');
    const result = mergeStaged([lower], [upper]);
    assert.deepEqual(result.staged, [lower, upper]);
    assert.deepEqual(result.replacedPaths, []);
  });

  it('한 번에 담은 것끼리 경로가 같으면 마지막 것만 남긴다', () => {
    const one = upload('a.txt', 'one');
    const two = upload('a.txt', 'two');
    const result = mergeStaged([], [one, two]);
    assert.deepEqual(result.staged, [two]);
    assert.deepEqual(result.replacedPaths, []);
  });

  it('경로가 올바르지 않은(고치다 만) 줄은 바꾸지 않는다', () => {
    const editing = upload('', 'draft');
    const dots = upload('../x', 'draft2');
    const put = upload('a.txt');
    const result = mergeStaged([editing, dots], [put]);
    assert.deepEqual(result.staged, [editing, dots, put]);
    assert.deepEqual(result.replacedPaths, []);
  });

  it('이미 같은 경로가 여러 줄이었으면 첫 줄만 바꾸고 나머지는 뺀다', () => {
    const first = upload('a.txt', 'x');
    const mid = upload('b.txt');
    const second = upload('a.txt', 'y');
    const put = upload('a.txt', 'new');
    const result = mergeStaged([first, mid, second], [put]);
    assert.deepEqual(result.staged, [put, mid]);
    assert.deepEqual(result.replacedPaths, ['a.txt']);
  });

  it('넘겨받은 배열을 고치지 않는다', () => {
    const prev = [upload('a.txt', 'old')];
    const copy = [...prev];
    mergeStaged(prev, [upload('a.txt', 'new')]);
    assert.deepEqual(prev, copy);
  });
});

describe('duplicateKeys', () => {
  it('겹치는 줄이 없으면 비어 있다', () => {
    assert.equal(duplicateKeys([upload('a.txt'), upload('b.txt'), deletion('c.txt')]).size, 0);
  });

  it('정규화한 경로가 같은 줄을 모두 고른다 (삭제 줄 포함)', () => {
    const a = upload('문서/a.txt');
    const edited = upload('문서//a.txt ');
    const gone = deletion('b.txt');
    const onGone = upload('b.txt');
    const alone = upload('c.txt');
    assert.deepEqual(duplicateKeys([a, edited, gone, onGone, alone]), new Set([a.key, edited.key, gone.key, onGone.key]));
  });

  it('올바르지 않은 경로끼리는 겹침으로 보지 않는다', () => {
    assert.equal(duplicateKeys([upload(''), upload('')]).size, 0);
  });
});

describe('stagedPathSet', () => {
  it('isPathStaged 와 같은 판정 — 정규화한 경로로, 쓸 수 없는 경로는 뺀다', () => {
    const line = (path: string) => ({ key: path, path, blobHash: null, size: 0, originalName: path });
    const staged = [line('문서//a.txt'), line('../x'), line('b.txt')];
    assert.deepEqual([...stagedPathSet(staged)], ['문서/a.txt', 'b.txt']);
    assert.equal(isPathStaged(staged, '문서/a.txt'), true);
  });
});

describe('isPathStaged', () => {
  // 예전의 글자 그대로 비교(change.path === file.path)는 이 경우를 놓쳤다.
  it('경로 칸에 다르게 적어도 같은 파일이면 담긴 것으로 본다', () => {
    const staged = [upload('문서//a.txt')];
    assert.equal(isPathStaged(staged, '문서/a.txt'), true);
    assert.equal(isPathStaged(staged, '문서/b.txt'), false);
    assert.equal(isPathStaged(staged, '문서/A.txt'), false);
  });
});
