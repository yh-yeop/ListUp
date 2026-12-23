import { api, screen } from '../lib.mjs';

export const title = '목록 — 저장소 찾기·제안 더 보기';

export default async function run(t, env) {
  const { A } = env;
  const reg = (await api(A, '/api/auth/signup', { email: `ls-${env.run}@a.test`, password: 'password-1', displayName: 'ls' })).json;
  const { token } = reg;
  const makeRepo = async (name, description) => (await api(A, '/api/repos', { name, description }, token)).json.repo;

  const ctx = await env.newContext();
  const page = await ctx.newPage();
  page.on('dialog', (d) => void d.accept());
  const s = screen(page);
  await page.goto(A + '/api/health');
  await page.evaluate(
    ({ token, user }) =>
      localStorage.setItem(
        'listup.servers',
        JSON.stringify({ version: 1, activeId: 'default', servers: [{ id: 'default', url: '', label: null, token, user, lastUsedAt: null, signedOut: false }] }),
      ),
    { token, user: reg.user },
  );

  // 저장소 찾기 — 몇 개뿐이면 칸이 없고, 5개부터 보인다.
  for (const [name, description] of [['동아리 사진', '봄 MT'], ['음악', '집 서버 노래'], ['회의록', '동아리 운영 회의'], ['Backup', '']]) {
    await makeRepo(name, description);
  }
  await page.goto(A + '/');
  await s.onRepos('ls').waitFor();
  await page.getByText('회의록', { exact: true }).waitFor();
  t.must((await page.getByLabel('저장소 찾기').count()) === 0, '저장소 4개 — 찾기 칸이 없다');

  await makeRepo('잡동사니', '');
  await page.reload();
  const search = page.getByLabel('저장소 찾기').filter({ visible: true });
  await search.waitFor();
  t.ok('저장소 5개 — 찾기 칸이 보인다');

  const visible = (name) => page.getByText(name, { exact: true }).filter({ visible: true });
  await search.fill('동아리');
  await visible('음악').waitFor({ state: 'hidden' });
  const top = async (name) => (await visible(name).boundingBox())?.y ?? Number.NaN;
  t.must((await top('동아리 사진')) < (await top('회의록')), '이름에서 찾은 것("동아리 사진")이 설명에서만 찾은 것("회의록")보다 위');
  t.must((await visible('Backup').count()) === 0, '맞지 않는 저장소는 숨긴다');
  await search.fill('backup');
  await visible('Backup').waitFor();
  t.ok('대소문자를 가리지 않는다');
  await search.fill('없는낱말');
  await page.getByText('찾는 저장소가 없습니다').waitFor();
  t.ok('없으면 없다고');
  await search.fill('');
  await visible('음악').waitFor();
  t.ok('지우면 다시 전부');

  // 제안 더 보기 — 한 번에 30개, 나머지는 '더 보기' 로.
  const repo = await makeRepo('제안 많음', '');
  const bytes = Buffer.from('x');
  const { upload } = (await api(A, `/api/repos/${repo.id}/uploads`, { name: 'x.txt', size: bytes.length }, token)).json;
  await fetch(`${A}/api/uploads/${upload.id}?offset=0`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' },
    body: bytes,
  });
  const { blob } = (await api(A, `/api/uploads/${upload.id}/complete`, {}, token)).json;
  const made = [];
  for (let i = 1; i <= 32; i++) {
    const n = String(i).padStart(2, '0');
    const res = await api(A, `/api/repos/${repo.id}/proposals`, { title: `제안 ${n}`, changes: [{ path: `p${n}.txt`, blobHash: blob.hash }] }, token);
    if (res.status !== 201) throw new Error(`제안을 만들지 못했습니다 (${res.status}): ${JSON.stringify(res.json)}`);
    made.push(res.json.proposal);
  }

  await page.goto(`${A}/repo/${repo.id}/proposals`);
  await visible('제안 32').waitFor();
  t.must((await visible('제안 03').count()) === 1 && (await visible('제안 02').count()) === 0, '처음에는 최근 30개(#32~#3)');
  const more = page.getByRole('button', { name: '더 보기' }).filter({ visible: true });
  await more.click();
  await visible('제안 01').waitFor();
  t.must((await visible('제안 02').count()) === 1, '더 보기 → 나머지 #2·#1');
  await more.waitFor({ state: 'hidden' });
  t.ok('다 받으면 더 보기가 사라진다');
  // 펼친 아래쪽 제안을 보고 돌아와도 처음 30개로 접히지 않는다.
  await visible('제안 01').click();
  await page.getByRole('button', { name: '제안 닫기' }).filter({ visible: true }).waitFor();
  await page.goBack();
  await visible('제안 02').waitFor();
  await page.waitForTimeout(800); // 돌아온 뒤의 새로고침까지 끝나게
  t.must((await visible('제안 01').count()) === 1, '상세를 보고 돌아와도 펼쳐 둔 페이지가 그대로');

  // ── 제안 상세 — 반영 뒤 새 상세가 올 때까지 버튼이 되살아나지 않는다 (REFACTOR U3-8) ──
  const toMerge = made[31];
  await page.goto(`${A}/proposal/${toMerge.id}`);
  const mergeButton = page.getByRole('button', { name: '저장소에 반영' }).filter({ visible: true });
  await mergeButton.waitFor();
  // 반영 뒤의 상세 다시 받기(GET)만 늦춘다 — 그 사이가 옛 status 로 버튼이 되살아나던 틈이다.
  const detailCall = (url) => url.pathname === `/api/proposals/${toMerge.id}`;
  await page.route(detailCall, async (route) => {
    if (route.request().method() === 'GET') await new Promise((r) => setTimeout(r, 2500));
    await route.continue().catch(() => {});
  });
  await mergeButton.click(); // 확인 창은 위의 dialog 처리기가 받는다
  await page.getByText('제안을 반영했습니다.').waitFor();
  t.ok('반영 → 「제안을 반영했습니다.」 토스트');
  await page.waitForTimeout(400);
  t.must((await mergeButton.count()) === 1 && (await mergeButton.isDisabled()), '새 상세가 오기 전에는 「저장소에 반영」이 막혀 있다(다시 못 누른다)');
  await page.getByText('저장소에 반영되었습니다. 파일 목록에서 확인할 수 있습니다.').filter({ visible: true }).waitFor({ timeout: 10_000 });
  t.must((await mergeButton.count()) === 0, '새 상세가 오면 반영 버튼이 사라진다');
  await page.unroute(detailCall);

  // ── 제안 상세 — 의견 등록 실패는 의견 칸 안에 (화면 위쪽이 아니라 누른 자리 가까이) ──
  const toComment = made[30];
  await page.goto(`${A}/proposal/${toComment.id}`);
  const commentInput = page.getByPlaceholder('검토 의견을 적어 주세요.').filter({ visible: true });
  const commentButton = page.getByRole('button', { name: '의견 등록' }).filter({ visible: true });
  await commentInput.fill('이름을 고쳐 주세요');
  const commentCall = (url) => url.pathname === `/api/proposals/${toComment.id}/comments`;
  await page.route(commentCall, (route) =>
    route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'bad_request', message: '의견을 받지 못했습니다(시험).' } }),
    }),
  );
  await commentButton.click();
  const commentError = page.getByRole('alert').filter({ hasText: '의견을 받지 못했습니다(시험).' }).filter({ visible: true });
  await commentError.waitFor();
  const y = async (locator) => (await locator.boundingBox())?.y ?? Number.NaN;
  t.must(
    (await y(commentInput)) < (await y(commentError)) && (await y(commentError)) < (await y(commentButton)),
    '의견 등록 실패 → 오류가 의견 칸과 「의견 등록」 버튼 사이에 보인다',
  );
  t.must((await commentInput.inputValue()) === '이름을 고쳐 주세요', '실패해도 적던 의견은 남는다');
  await page.unroute(commentCall);
  await commentButton.click();
  await visible('이름을 고쳐 주세요').waitFor();
  await commentError.waitFor({ state: 'hidden' });
  t.ok('다시 누르면 의견이 남고 오류가 사라진다');

  await ctx.close();
}
