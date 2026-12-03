import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dedupeNames, dropPath, isFileDrag, pastedFileName, planDrop } from '../src/lib/pure/drop-plan';

const f = (path: string) => ({ path });

describe('끌어다 놓기 판정', () => {
  it('파일을 끄는 것만 받는다 — 글자 · 링크 끌기는 그대로 둔다', () => {
    assert.equal(isFileDrag(['Files']), true);
    assert.equal(isFileDrag(['text/plain', 'Files']), true);
    assert.equal(isFileDrag(['text/plain', 'text/uri-list']), false);
    assert.equal(isFileDrag([]), false);
    assert.equal(isFileDrag(null), false);
  });

  it('entry.fullPath → 상대 경로', () => {
    assert.equal(dropPath('/a.txt'), 'a.txt');
    assert.equal(dropPath('/폴더/하위/a.txt'), '폴더/하위/a.txt');
    assert.equal(dropPath('폴더\\a.txt'), '폴더/a.txt');
    assert.equal(dropPath('/폴더//a.txt'), '폴더/a.txt');
    assert.equal(dropPath('/'), null);
    assert.equal(dropPath('/폴더/../a.txt'), null, '지금 폴더 밖으로 나가는 경로는 만들지 않는다');
    assert.equal(dropPath('/./a.txt'), null);
  });

  it('낱개 파일 → 파일 올리기', () => {
    const plan = planDrop([f('a.txt'), f('b.txt')], { folders: [], maxFiles: 10 });
    assert.deepEqual(plan, { kind: 'files', items: [f('a.txt'), f('b.txt')] });
  });

  it('폴더 하나 → 폴더 올리기 (구조 그대로)', () => {
    const plan = planDrop([f('사진/a.jpg'), f('사진/여름/b.jpg')], { folders: ['사진'], maxFiles: 10 });
    assert.deepEqual(plan, {
      kind: 'folder',
      folderName: '사진',
      items: [f('사진/a.jpg'), f('사진/여름/b.jpg')],
      truncated: false,
    });
  });

  it('아무것도 없거나 빈 폴더만 → empty', () => {
    assert.deepEqual(planDrop([], { folders: [], maxFiles: 10 }), { kind: 'empty', folderName: null });
    assert.deepEqual(planDrop([], { folders: ['빈'], maxFiles: 10 }), { kind: 'empty', folderName: '빈' });
  });

  it('폴더 여럿이나 폴더 + 낱개 파일 → mixed (받지 않음)', () => {
    assert.equal(planDrop([f('가/a'), f('나/b')], { folders: ['가', '나'], maxFiles: 10 }).kind, 'mixed');
    assert.equal(planDrop([f('가/a'), f('c.txt')], { folders: ['가'], maxFiles: 10 }).kind, 'mixed');
    assert.equal(planDrop([f('c.txt')], { folders: ['빈'], maxFiles: 10 }).kind, 'mixed', '빈 폴더 + 파일도 섞인 것');
    assert.equal(planDrop([f('가/a')], { folders: ['가', '빈'], maxFiles: 10 }).kind, 'mixed');
  });

  it('한도에서 자르고 잘랐다고 알린다', () => {
    const many = [f('가/1'), f('가/2'), f('가/3')];
    const cut = planDrop(many, { folders: ['가'], maxFiles: 2 });
    assert.equal(cut.kind, 'folder');
    if (cut.kind !== 'folder') return;
    assert.deepEqual(cut.items, [f('가/1'), f('가/2')]);
    assert.equal(cut.truncated, true);

    const exact = planDrop(many, { folders: ['가'], maxFiles: 3 });
    assert.equal(exact.kind === 'folder' && exact.truncated, false);
    // 모으는 쪽이 한도에서 읽기를 그만뒀다고 알려 오면, 넘긴 개수가 한도 이하여도 잘린 것이다.
    const stopped = planDrop(many, { folders: ['가'], maxFiles: 3, more: true });
    assert.equal(stopped.kind === 'folder' && stopped.truncated, true);
  });

  it('같은 이름의 폴더를 두 번 알려 와도 하나로 본다', () => {
    assert.equal(planDrop([f('가/a')], { folders: ['가', '가'], maxFiles: 10 }).kind, 'folder');
  });
});

describe('붙여넣은 파일 이름', () => {
  const now = new Date(2026, 11, 3, 9, 5, 7);

  it('제 이름이 있으면 그대로', () => {
    assert.equal(pastedFileName('보고서.pdf', 'application/pdf', now), '보고서.pdf');
    assert.equal(pastedFileName('사진.png', 'image/png', now), '사진.png');
  });

  it("브라우저가 붙인 'image.png' · 빈 이름은 시각을 붙여 — 붙여넣을 때마다 덮어쓰지 않게", () => {
    assert.equal(pastedFileName('image.png', 'image/png', now), '붙여넣기-20261203-090507.png');
    assert.equal(pastedFileName('', 'image/jpeg', now), '붙여넣기-20261203-090507.jpg');
    assert.equal(pastedFileName('', '', now), '붙여넣기-20261203-090507.bin');
    assert.equal(pastedFileName('image.png', '', now), '붙여넣기-20261203-090507.png');
  });

  it('겹치는 이름에는 번호', () => {
    assert.deepEqual(dedupeNames(['a.png', 'a.png', 'b', 'b', 'a.png']), ['a.png', 'a (2).png', 'b', 'b (2)', 'a (3).png']);
  });
});
