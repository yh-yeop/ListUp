import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SaveSlot, uniqueName } from '../src/lib/pure/save-tree';

/** 메모리 안의 폴더 — 목록을 읽은 횟수를 센다. */
class Folder {
  readonly items = new Map<string, Folder | null>();
  lists = 0;
  add(name: string, dir: Folder | null = null) {
    this.items.set(name, dir);
    return this;
  }
}

const open = (root: Folder) =>
  new SaveSlot<Folder>(root, {
    list: (dir) => {
      dir.lists += 1;
      return [...dir.items].map(([name, child]) => ({ name, dir: child }));
    },
    create: (parent, name) => {
      const dir = new Folder();
      parent.add(name, dir);
      return dir;
    },
  });

describe('SaveSlot', () => {
  it('파일이 몇 개든 폴더마다 목록은 한 번만 읽는다', () => {
    const album = new Folder().add('0.mp3');
    const root = new Folder().add('앨범', album);
    const tree = open(root);
    for (let i = 0; i < 1000; i += 1) {
      const slot = tree.folder(['앨범', `CD${i % 2}`]);
      slot.dir.add(slot.claim(`${i}.mp3`));
    }
    assert.equal(tree.folder(['앨범']).claim('0.mp3'), '0 (1).mp3', '있던 하위 폴더를 쓴다');
    assert.equal(root.lists, 1);
    assert.equal(album.lists, 1);
    assert.deepEqual([...album.items.keys()], ['0.mp3', 'CD0', 'CD1'], '하위 폴더는 한 번만 만든다');
    assert.equal(album.items.get('CD0')!.lists, 1);
    assert.equal(album.items.get('CD0')!.items.size, 500);
  });

  it('이번에 받은 것끼리도 이름이 겹치지 않는다', () => {
    const tree = open(new Folder().add('a.txt'));
    assert.deepEqual([tree.claim('a.txt'), tree.claim('a.txt'), tree.claim('b')], ['a (1).txt', 'a (2).txt', 'b']);
  });

  it('저장하지 못한 이름은 돌려놓는다', () => {
    const tree = open(new Folder());
    tree.release(tree.claim('a.txt'));
    assert.equal(tree.claim('a.txt'), 'a.txt');
  });
});

describe('uniqueName', () => {
  it('확장자 앞에 번호, 점으로 시작하는 이름은 통째로', () => {
    assert.equal(uniqueName('.env', new Set(['.env'])), '.env (1)');
    assert.equal(uniqueName('a.tar.gz', new Set(['a.tar.gz'])), 'a.tar (1).gz');
  });
});
