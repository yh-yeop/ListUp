/**
 * 기기 파일의 크기를 정하는 규칙 — 플랫폼 import 가 없는 순수 함수(app/test 가 검사한다). 재는 것은 lib/files.ts measureFile.
 *
 * 안드로이드는 클라우드 앱이 내준 파일처럼 크기를 모르는 것을 undefined 나 **0** 으로 준다. 그것을 그대로 믿고 올리면 서버에는
 * 0바이트 파일이 생겨, 덮어쓰기면 멀쩡한 파일이 빈 파일로 바뀌었다. 0 이라고 하면 정말 비었는지 한 바이트를 읽어 본다.
 */

export interface SizeProbe {
  /** 파일을 열어 잰 크기. 모르면 null */
  measure(): number | null | undefined;
  /** 앞에서 읽힌 바이트 수(많아야 1). 못 열면 던진다 */
  peek(): number;
}

const known = (size: number | null | undefined): size is number => typeof size === 'number' && Number.isFinite(size) && size > 0;

/** 올려도 되는 크기. 알 수 없으면 null — 올리지 않고 읽지 못했다고 알린다. */
export function settleSize(reported: number | null | undefined, probe: SizeProbe): number | null {
  if (known(reported)) return reported;
  try {
    const measured = probe.measure();
    if (known(measured)) return measured;
    // 재어도 0(또는 모름) — 내용이 있으면 크기를 모르는 파일이다.
    return probe.peek() === 0 ? 0 : null;
  } catch {
    return null;
  }
}
