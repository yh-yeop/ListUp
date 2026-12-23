import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PathIndex } from '../src/services/snapshots.ts';

/** 색인을 쓰기 전의 판정 그대로 — 경로마다 목록 전체를 훑는다. 답이 같은지 견주는 기준. */
function naiveConflict(manifest: Map<string, unknown>, path: string): string | null {
  const prefix = `${path}/`;
  for (const key of manifest.keys()) {
    if (key.startsWith(prefix)) return key;
  }
  for (let idx = path.indexOf('/'); idx !== -1; idx = path.indexOf('/', idx + 1)) {
    const ancestor = path.slice(0, idx);
    if (manifest.has(ancestor)) return ancestor;
  }
  return null;
}

/** 씨앗을 정한 난수 — 실패하면 같은 나무로 다시 볼 수 있게. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

/** 이름 종류가 적을수록 파일과 폴더가 자주 겹친다. 서로 앞부분이 같은 이름(`a`, `a.b`, `ab`)도 섞는다. */
function randomPaths(count: number, names: number, next: () => number): string[] {
  const suffixes = ['', '.b', 'b', ' 1', '가'];
  const paths = new Set<string>();
  for (let tries = 0; paths.size < count && tries < count * 20; tries += 1) {
    const depth = 1 + Math.floor(next() * 5);
    const segments = Array.from(
      { length: depth },
      () => `n${Math.floor(next() * names)}${suffixes[Math.floor(next() * suffixes.length)]}`,
    );
    paths.add(segments.join('/'));
  }
  return [...paths];
}

const toManifest = (paths: string[]) => new Map(paths.map((path) => [path, {}]));

describe('이름 겹침 색인', () => {
  it('무작위 나무에서 목록을 훑는 판정과 늘 같은 답을 준다', () => {
    let conflicts = 0;
    for (let seed = 1; seed <= 200; seed += 1) {
      const next = random(seed);
      const manifest = toManifest(randomPaths(Math.floor(next() * 60), 1 + Math.floor(next() * 8), next));
      const index = new PathIndex(manifest);
      for (const path of [...randomPaths(40, 8, next), ...manifest.keys()]) {
        const want = naiveConflict(manifest, path);
        assert.equal(index.conflictOf(path), want, `seed ${seed}, ${path}`);
        if (want !== null) conflicts += 1;
      }
    }
    assert.ok(conflicts > 1000, '겹치는 경우가 충분히 나와야 뜻이 있다');
  });

  for (const existing of [0, 20_000]) {
    it(`파일 ${existing}개인 저장소에 5,000개를 더할 때도 같다`, () => {
      const next = random(existing + 7);
      // 커밋은 새 파일을 목록에 넣은 뒤에 새 경로마다 본다.
      const added = randomPaths(5000, 40, next);
      const manifest = toManifest([...randomPaths(existing, 60, next), ...added]);

      const index = new PathIndex(manifest);
      const started = performance.now();
      const got = added.map((path) => index.conflictOf(path));
      const elapsed = performance.now() - started;
      assert.ok(elapsed < 500, `경로 수에 비례해야 한다: ${elapsed.toFixed(0)}ms`);

      // 기준 판정은 느리므로 골고루 500개만.
      for (let i = 0; i < added.length; i += 10) assert.equal(got[i], naiveConflict(manifest, added[i]), added[i]);
    });
  }
});
