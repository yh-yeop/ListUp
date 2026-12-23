import { api, screen } from '../lib.mjs';

export const title = '마감 — 미리 보기 · 없는 주소 · 막다른 화면 · 좁은 폰의 탭';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

export default async function run(t, env) {
  const { A } = env;
  const me = (await api(A, '/api/auth/signup', { username: `finish-${env.run}`, password: 'password-1', displayName: '마감이' })).json;
  const { repo } = (await api(A, '/api/repos', { name: '마감저장소' }, me.token)).json;
  const put = async (name, bytes) => {
    const form = new FormData();
    form.append('file', new Blob([bytes]), name);
    const res = await fetch(`${A}/api/repos/${repo.id}/files?path=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${me.token}` },
      body: form,
    });
    if (!res.ok) throw new Error(`올리기 실패 ${res.status}`);
  };
  await put('1-글.txt', '첫 줄\n<b>굵게</b>');
  await put('2-묶음.zip', 'zip');
  await put('3-옛글.txt', Buffer.from([0xb0, 0xa1, 0xb3, 0xaa]));
  await put('4-그림.png', PNG);
  await put('5-깨진.png', 'not an image');

  const ctx = await env.newContext();
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(A + '/api/health');
  await page.evaluate(
    ({ token, user }) =>
      localStorage.setItem(
        'listup.servers',
        JSON.stringify({ version: 1, activeId: 'default', servers: [{ id: 'default', url: '', label: null, token, user, lastUsedAt: null, signedOut: false }] }),
      ),
    { token: me.token, user: me.user },
  );
  const button = (name) => page.getByRole('button', { name, exact: true }).filter({ visible: true });

  // ── 미리 보기 ───────────────────────────────────────────
  await page.goto(`${A}/repo/${repo.id}`);
  await button('1-글.txt 미리 보기').click();
  await page.getByText('<b>굵게</b>', { exact: false }).waitFor({ timeout: 10000 });
  t.ok('글 파일을 누르면 받지 않고 내용이 보인다(태그는 글자 그대로)');
  await page.getByText('1 / 4', { exact: false }).waitFor();
  t.must(await button('이전 파일').isDisabled(), '맨 앞이면 「이전」은 눌리지 않는다');
  await button('다음 파일').click();
  await page.getByText('가나', { exact: true }).waitFor({ timeout: 10000 });
  t.ok('「다음」은 볼 수 없는 zip 을 건너뛰고, EUC-KR 글도 읽는다');
  await page.keyboard.press('ArrowRight');
  const image = page.getByRole('img', { name: '4-그림.png 그림' });
  await image.waitFor({ timeout: 10000 });
  t.ok('→ 키로 넘겨 그림이 보인다');
  await button('다음 파일').click();
  await page.getByText('그림을 보여 주지 못했습니다', { exact: false }).waitFor({ timeout: 10000 });
  t.ok('깨진 그림은 이유와 받을 길을 알린다');
  const download = page.waitForEvent('download');
  await button('내려받기').click();
  t.must((await download).suggestedFilename() === '5-깨진.png', '미리 보기에서 내려받기');
  await page.goBack();
  await button('1-글.txt 미리 보기').waitFor({ timeout: 10000 });
  t.ok('몇 개를 넘겨 봤어도 뒤로 한 번이면 목록');
  const zip = page.waitForEvent('download');
  await button('2-묶음.zip 내려받기').first().click();
  t.must((await zip).suggestedFilename() === '2-묶음.zip', '볼 수 없는 파일은 줄을 누르면 전처럼 바로 받는다');

  // ── 막다른 화면이 없다 ──────────────────────────────────
  await page.goto(`${A}/repo/${repo.id}/trash`);
  await button('저장소로').click();
  await page.waitForURL(`**/repo/${repo.id}`, { timeout: 10000 });
  t.ok('바로 연 휴지통에서 저장소로 갈 수 있다');
  await page.goto(`${A}/repo/${repo.id}`);
  await button('첫 화면으로').click();
  await screen(page).onRepos('마감이').waitFor({ timeout: 10000 });
  t.ok('새로고침한 저장소 화면에서 목록으로 갈 수 있다');
  t.must((await button('첫 화면으로').count()) === 0, '저장소 목록에는 그 버튼이 없다');
  await page.goto(`${A}/no/such/page`);
  await page.getByText('이 주소에는 화면이 없습니다', { exact: true }).waitFor({ timeout: 10000 });
  await button('첫 화면으로').last().click();
  await screen(page).onRepos('마감이').waitFor({ timeout: 10000 });
  t.ok('없는 주소는 우리말로 알리고 첫 화면으로 보낸다');

  // ── 좁은 폰 ─────────────────────────────────────────────
  await page.goto(`${A}/repo/${repo.id}/history`);
  const tab = page.getByRole('tab', { name: '변경 이력' });
  await tab.waitFor();
  await page.waitForTimeout(300);
  const box = await tab.boundingBox();
  t.must(box.x >= 0 && box.x + box.width <= 390, '좁은 폰에서도 고른 탭이 화면 안에 다 보인다');

  // ── 로그인 전에 받은 저장소 주소 ────────────────────────
  const guest = await (await env.newContext()).newPage();
  await guest.goto(`${A}/repo/${repo.id}/history`);
  const login = guest.getByRole('button', { name: '로그인', exact: true });
  await login.waitFor({ timeout: 10000 });
  await guest.getByPlaceholder('아이디').fill(`finish-${env.run}`);
  await guest.getByPlaceholder('8자 이상').fill('password-1');
  await login.click();
  await guest.waitForURL(`**/repo/${repo.id}/history`, { timeout: 10000 });
  t.ok('로그인 전에 저장소 주소로 들어오면 로그인한 뒤 그 화면이 열린다');
}
