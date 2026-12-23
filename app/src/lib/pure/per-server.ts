/**
 * 서버 하나에서 받은 값을 기억한다 — 어느 서버의 것인지 함께 적는다(플랫폼 import 없는 순수 코드, app/test 가 검사한다).
 *
 * 주소가 바뀔 때 비우기만 하면, 바꾸기 전에 물어본 답이 늦게 와 새 서버의 것으로 기억된다 — 새 서버의 업로드 한도와 API 수준을
 * 앱을 다시 열 때까지 틀리게 알았다.
 */
export class PerServer<T> {
  private entry: { server: string | null; value: T } | null = null;

  /** 그 서버에서 받은 값. 다른 서버의 것이거나 없으면 null. */
  get(server: string | null): T | null {
    return this.entry !== null && this.entry.server === server ? this.entry.value : null;
  }

  /** server 는 **물어본** 서버다 — 답이 온 때의 지금 서버가 아니다. */
  set(server: string | null, value: T): void {
    this.entry = { server, value };
  }

  clear(): void {
    this.entry = null;
  }
}
