/**
 * 루트 package-lock.json 에서 한 워크스페이스가 돌아가는 데 필요한 것만 뽑아 새 package-lock 을 만든다.
 *
 * 설치 파일과 서버 묶음은 저장소 밖에서 따로 `npm install` 을 한다. package.json 만 주면 그 아래의 의존성(간접)은 그날의
 * 최신으로 깔려, 테스트를 통과한 것과 다른 조합이 나간다. 뽑은 lock 을 함께 두면 버전과 내용(integrity)이 모두 같다.
 */

/** `from` 폴더에서 `name` 을 부르면 잡히는 lock 의 키 — node 가 위로 올라가며 node_modules 를 찾는 것과 같다. */
function resolveKey(packages, from, name) {
  for (let dir = from; ; ) {
    const key = `${dir ? `${dir}/` : ''}node_modules/${name}`;
    if (packages[key]) return key;
    if (!dir) return null;
    dir = dir.slice(0, Math.max(0, dir.lastIndexOf('node_modules/') - 1));
  }
}

/** 설치할 때 따라오는 것 — 선택적 peer 는 npm 도 깔지 않는다. */
function edges(entry, dev) {
  const optionalPeer = (name) => entry.peerDependenciesMeta?.[name]?.optional === true;
  return [
    ...Object.keys(entry.dependencies ?? {}).map((name) => ({ name, optional: false })),
    ...Object.keys(entry.peerDependencies ?? {}).filter((name) => !optionalPeer(name)).map((name) => ({ name, optional: false })),
    ...Object.keys(entry.optionalDependencies ?? {}).map((name) => ({ name, optional: true })),
    ...(dev ? Object.keys(entry.devDependencies ?? {}).map((name) => ({ name, optional: false })) : []),
  ];
}

/**
 * `starts` 의 폴더들에서 `names`(없으면 그 폴더의 의존성 전부)를 따라가 닿는 lock 항목 — 키 → 항목.
 * 워크스페이스 링크(@listup/shared)를 만나면 그 폴더의 항목도 담는다.
 *
 * @param {{ packages: Record<string, any> }} lock  lockfileVersion 3
 * @param {{ from: string, names?: string[], dev?: boolean }[]} starts
 */
export function collectLocked(lock, starts) {
  const { packages } = lock;
  const found = new Map();
  const visit = (from, list) => {
    for (const { name, optional } of list) {
      const key = resolveKey(packages, from, name);
      if (!key) {
        if (optional) continue;
        throw new Error(`package-lock.json 에 ${name} 이(가) 없습니다 (${from || '루트'} 에서). npm install 로 lock 을 맞추세요.`);
      }
      if (found.has(key)) continue;
      const entry = packages[key];
      found.set(key, entry);
      if (entry.link) {
        found.set(entry.resolved, packages[entry.resolved]);
        visit(entry.resolved, edges(packages[entry.resolved], false));
      } else {
        visit(key, edges(entry, false));
      }
    }
  };
  for (const { from, names, dev = false } of starts) {
    visit(from, names ? names.map((name) => ({ name, optional: false })) : edges(packages[from], dev));
  }
  return found;
}

/**
 * 뽑은 항목으로 package-lock 하나를 만든다. `rootPkg` 는 그 폴더에 둘 package.json 의 내용.
 * `hoist` 를 주면 그 워크스페이스 안에 따로 깔린 것(`server/node_modules/x`)을 맨 위로 올린다.
 */
export function makeLock(rootPkg, entries, { hoist = null } = {}) {
  const packages = {};
  for (const [key, entry] of entries) {
    const place = hoist && key.startsWith(`${hoist}/node_modules/`) ? key.slice(hoist.length + 1) : key;
    if (packages[place] && packages[place].version !== entry.version) {
      throw new Error(`${place} 이(가) 두 버전(${packages[place].version}, ${entry.version})이라 한 자리에 둘 수 없습니다.`);
    }
    packages[place] = entry;
  }
  const { name, version, license, workspaces, dependencies, engines } = rootPkg;
  return {
    name,
    version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name, version, license, workspaces, dependencies, engines },
      ...Object.fromEntries(Object.entries(packages).sort(([a], [b]) => (a < b ? -1 : 1))),
    },
  };
}

/**
 * PC 앱 설치 파일에 담을 서버 의존성 — 묶은 서버(server.mjs) 옆에 둘 package.json 과 package-lock.json.
 * 우리 워크스페이스(shared)와 tsx 는 묶었으니 뺀다.
 */
export function serverRuntime(lock) {
  const names = Object.keys(lock.packages.server.dependencies).filter((name) => !name.startsWith('@listup/') && name !== 'tsx');
  const entries = collectLocked(lock, [{ from: 'server', names }]);
  const pkg = {
    name: 'listup-server-runtime',
    private: true,
    type: 'module',
    dependencies: Object.fromEntries(names.map((name) => [name, entries.get(resolveKey(lock.packages, 'server', name)).version])),
    // better-sqlite3 는 N-API 바이너리가 들어 있다 — node-gyp 로 다시 빌드하지 않는다.
    allowScripts: { 'better-sqlite3': false },
  };
  return { pkg, lock: makeLock(pkg, entries, { hoist: 'server' }) };
}

/** 서버 묶음(release.mjs)의 package-lock.json — 앱 워크스페이스를 뺀 루트 package.json 에 맞춘다. */
export function releaseLock(lock, releasePkg) {
  const workspaces = releasePkg.workspaces.map((dir) => ({ from: dir, dev: true }));
  const names = [...Object.keys(releasePkg.dependencies), ...releasePkg.workspaces.map((dir) => lock.packages[dir].name)];
  return makeLock(releasePkg, collectLocked(lock, [{ from: '', names }, ...workspaces]));
}
