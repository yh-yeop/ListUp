import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FileEntry } from '@listup/shared';
import { compareFolder, type RepoFile } from '../src/lib/pure/compare-core';
import { prepareSearch, searchFiles, searchPrepared } from '../src/lib/pure/file-search';

const file = (path: string) => ({ path, name: path.slice(path.lastIndexOf('/') + 1) }) as FileEntry;
const paths = (items: { path: string }[]) => items.map((item) => item.path);

/** Collator 로 바꾸기 전의 순서 — 정렬 결과가 그대로인지 견주는 기준. */
const oldOrder = (a: string, b: string) => a.localeCompare(b, 'ko', { numeric: true });

/** Collator 로 바꾸기 전의 searchFiles 그대로. */
function searchFilesBefore<T extends FileEntry>(files: T[], query: string): T[] {
  const fold = (value: string) => value.normalize('NFC').toLocaleLowerCase();
  const terms = fold(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const byName: T[] = [];
  const byPath: T[] = [];
  for (const item of files) {
    const path = fold(item.path);
    if (!terms.every((term) => path.includes(term))) continue;
    const name = fold(item.name);
    (terms.every((term) => name.includes(term)) ? byName : byPath).push(item);
  }
  const order = (a: T, b: T) => oldOrder(a.path, b.path);
  return [...byName.sort(order), ...byPath.sort(order)];
}

// 한글 · 숫자 섞인 이름 · 대소문자 · 조합형(NFD)이 섞인 목록. 일부러 순서를 흩어 둔다.
const MIXED = [
  'photo/img10.jpg',
  'Photo/IMG2.jpg',
  'photo/img2.jpg',
  'photo/img1.jpg',
  '사진/여행 10.png',
  '사진/여행 2.png',
  '사진/가족.png',
  '문서/photo 목록.txt',
  '문서/회의록 3.md',
  '문서/회의록 12.md',
  'a/B.txt',
  'A/b.txt',
  'a/b.txt',
  'photo.zip',
  'Zeta/photo/readme.md',
  '여행'.normalize('NFD') + '/img3.jpg',
  '0.txt',
  '_note.txt',
].map(file);

describe('searchFiles', () => {
  it('띄어 쓴 낱말이 모두 경로에 있어야 찾는다', () => {
    assert.deepEqual(paths(searchFiles(MIXED, '사진 여행')), ['사진/여행 2.png', '사진/여행 10.png']);
    assert.deepEqual(searchFiles(MIXED, '사진 없는말'), []);
    assert.deepEqual(searchFiles(MIXED, '   '), []);
  });

  it('이름에서 찾은 것이 폴더 이름에서만 찾은 것보다 앞', () => {
    const found = paths(searchFiles(MIXED, 'photo'));
    // 이름에 photo 가 있는 둘이 먼저, 그 뒤가 폴더 이름에서만 찾은 것.
    assert.deepEqual(found.slice(0, 2), ['문서/photo 목록.txt', 'photo.zip']);
    assert.ok(found.slice(2).every((path) => /photo\//i.test(path)));
    assert.equal(found.length, 7);
  });

  it('숫자는 크기로 견준다(2 가 10 보다 앞)', () => {
    assert.deepEqual(paths(searchFiles(MIXED, '회의록')), ['문서/회의록 3.md', '문서/회의록 12.md']);
  });

  it('대소문자를 가리지 않고 찾는다', () => {
    assert.deepEqual(paths(searchFiles(MIXED, 'IMG2')).sort(), ['Photo/IMG2.jpg', 'photo/img2.jpg']);
  });

  it('조합형(NFD)으로 친 한글이 NFC 경로를, NFC 로 친 한글이 NFD 경로를 찾는다', () => {
    assert.deepEqual(paths(searchFiles(MIXED, '가족'.normalize('NFD'))), ['사진/가족.png']);
    assert.ok(paths(searchFiles(MIXED, '여행 img3')).length === 1);
  });

  it('순서가 localeCompare(…, ko, numeric) 때와 같다', () => {
    for (const query of ['photo', 'img', 'b', 'a', '사진', '여행', '문서', 't', '.', '1', 'O']) {
      assert.deepEqual(paths(searchFiles(MIXED, query)), paths(searchFilesBefore(MIXED, query)), query);
    }
  });

  it('미리 접어 둔 목록으로 찾아도 결과가 같고, 원본 배열은 건드리지 않는다', () => {
    const before = paths(MIXED);
    const prepared = prepareSearch(MIXED);
    for (const query of ['photo', '여행', 'IMG 2']) {
      assert.deepEqual(searchPrepared(prepared, query), searchFiles(MIXED, query), query);
    }
    assert.deepEqual(paths(MIXED), before);
  });
});

describe('compareFolder 정렬', () => {
  it('순서가 localeCompare(…, ko, numeric) 때와 같다', () => {
    const repo = MIXED.map((entry) => ({ ...entry, size: 1, relativePath: entry.path }) as RepoFile);
    const half = repo.filter((_, index) => index % 2 === 0);
    const local = [...half.map((entry) => entry.relativePath), 'Local/z10.txt', 'local/z9.txt', '로컬/b.txt'].map(
      (relativePath) => ({ relativePath, name: relativePath.slice(relativePath.lastIndexOf('/') + 1), size: 1 }),
    );
    const result = compareFolder(repo, local as Parameters<typeof compareFolder>[1], false);
    const keys = result.both.map((match) => match.key);
    const repoOnly = result.repoOnly.map((entry) => entry.relativePath);
    const localOnly = result.localOnly.map((entry) => entry.relativePath);
    assert.ok(keys.length > 3 && repoOnly.length > 3 && localOnly.length === 3);
    assert.deepEqual(keys, [...keys].sort(oldOrder));
    assert.deepEqual(repoOnly, [...repoOnly].sort(oldOrder));
    assert.deepEqual(localOnly, [...localOnly].sort(oldOrder));
  });
});
