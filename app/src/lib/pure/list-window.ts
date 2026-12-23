/** 긴 목록을 한 번에 그리는 줄 수 — 파일 수천 개짜리 폴더를 다 그리면 여는 데 몇 초가 걸리고, 누를 때마다 버벅인다. */
export const LIST_PAGE = 200;

/** 지금 그릴 줄 수. `mustShow` 는 꼭 보여야 하는 줄의 자리(찾기에서 온 파일) — 그 줄이 든 묶음까지 늘린다. 없으면 -1. */
export function rowsToShow(shown: number, mustShow = -1): number {
  return mustShow < shown ? shown : Math.ceil((mustShow + 1) / LIST_PAGE) * LIST_PAGE;
}

/** 폴더 다음에 파일이 오는 목록에서 앞의 `shown` 줄. rest 는 아직 안 그린 줄 수. */
export function windowRows<D, F>(dirs: readonly D[], files: readonly F[], shown: number): { dirs: D[]; files: F[]; rest: number } {
  const shownDirs = dirs.slice(0, shown);
  const shownFiles = files.slice(0, Math.max(0, shown - shownDirs.length));
  return { dirs: shownDirs, files: shownFiles, rest: dirs.length + files.length - shownDirs.length - shownFiles.length };
}
