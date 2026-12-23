import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LIST_PAGE, rowsToShow, windowRows } from '../src/lib/pure/list-window';

const many = (n: number) => Array.from({ length: n }, (_, i) => i);

describe('긴 목록을 나눠 그리기', () => {
  it('폴더부터 채우고 남는 자리에 파일 — 나머지 수를 센다', () => {
    const view = windowRows(many(150), many(100), 200);
    assert.deepEqual([view.dirs.length, view.files.length, view.rest], [150, 50, 50]);
    const onlyDirs = windowRows(many(250), many(10), 200);
    assert.deepEqual([onlyDirs.dirs.length, onlyDirs.files.length, onlyDirs.rest], [200, 0, 60]);
  });

  it('짧으면 전부', () => {
    const view = windowRows(many(3), many(4), LIST_PAGE);
    assert.deepEqual([view.dirs.length, view.files.length, view.rest], [3, 4, 0]);
  });

  it('찾아온 파일이 뒤에 있으면 그 줄이 든 묶음까지 보인다', () => {
    assert.equal(rowsToShow(200, 199), 200);
    assert.equal(rowsToShow(200, 200), 400);
    assert.equal(rowsToShow(200, 4321), 4400);
    const at = 4321;
    assert.ok(windowRows([], many(5000), rowsToShow(200, at)).files.includes(at));
  });

  it('찾아온 파일이 없거나 이미 보이면 그대로 — 펼쳐 둔 것을 접지 않는다', () => {
    assert.equal(rowsToShow(600), 600);
    assert.equal(rowsToShow(600, 5), 600);
  });
});
