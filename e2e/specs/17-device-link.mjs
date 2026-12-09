import { api, screen } from '../lib.mjs';

export const title = '기기 연결 — QR 의 링크를 다른 기기에서 열어 한 번 눌러 같은 계정으로';

export default async function run(t, env) {
  // localhost 는 "이 기기 자신"이라 다른 기기에 건넬 주소에서 빠진다(QR 이 안 뜬다) — 브라우저가 같은 곳으로 풀어 주는
  // 이름(*.localhost)으로 연다. 폰이 공유기 안 주소로 서버를 여는 것과 같은 모양이다.
  const H = env.A.replace('//localhost', '//pc.localhost');
  const owner = (await api(env.A, '/api/auth/signup', { username: `link-${env.run}`, password: 'password-1', displayName: '연결주인' })).json;

  // ── 만드는 쪽(PC): 저장소 목록 → 내 기기 연결 → QR ─────────
  const ctx = await env.newContext();
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: H });
  const page = await ctx.newPage();
  page.on('dialog', (d) => void d.accept());
  await page.goto(H + '/api/health');
  await page.evaluate(
    ({ token, user }) =>
      localStorage.setItem(
        'listup.servers',
        JSON.stringify({ version: 1, activeId: 'default', servers: [{ id: 'default', url: '', label: null, token, user, lastUsedAt: null, signedOut: false }] }),
      ),
    { token: owner.token, user: owner.user },
  );
  await page.goto(H + '/repos');
  await screen(page).onRepos('연결주인').waitFor();
  await page.getByRole('button', { name: '내 기기 연결', exact: true }).click();
  await page.waitForURL('**/link-device', { timeout: 10000 });
  await page.getByLabel('기기 연결 QR 코드').waitFor({ timeout: 10000 });
  t.ok('저장소 목록의 「내 기기 연결」 → QR 이 보인다');

  await page.getByRole('button', { name: '연결 링크 복사' }).click();
  await page.getByText('연결 링크를 복사했습니다.').waitFor();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  t.must(link.startsWith(`${H}/link?code=`), `「연결 링크 복사」 → 서버 주소와 코드가 한 링크에 (${link.slice(0, 60)}…)`);

  // ── 받는 쪽(폰): 로그인 안 된 브라우저에서 링크를 연다 ─────
  {
    const ctx2 = await env.newContext();
    const phone = await ctx2.newPage();
    phone.on('dialog', (d) => void d.accept());
    await phone.goto(link);
    const connect = phone.getByRole('button', { name: '이 기기 연결' });
    await connect.waitFor({ timeout: 10000 });
    await phone.getByText(H.replace(/^https?:\/\//, ''), { exact: false }).first().waitFor();
    // 저절로 쓰지 않는다 — 누르기 전에는 아직 들어오지 않았다.
    await phone.waitForTimeout(500);
    t.must((await screen(phone).store())?.servers?.[0]?.token == null, '링크를 열기만 해서는 연결되지 않는다 (서버 주소를 보여 주고 한 번 누르게)');
    await connect.click();
    await phone.waitForURL('**/repo/*', { timeout: 15000 });
    await phone.getByText('내 파일함', { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 10000 });
    const store = await screen(phone).store();
    t.must(store.servers[0].user?.id === owner.user.id, '「이 기기 연결」 → 같은 계정으로 들어와 내 파일함이 열린다');
    const repos = (await api(env.A, '/api/repos', undefined, owner.token)).json.repos;
    const inbox = repos.find((r) => r.personal);
    t.must(!!inbox && new URL(phone.url()).pathname === `/repo/${inbox.id}`, '열린 곳이 그 계정의 내 파일함');
    await phone.goBack();
    await screen(phone).onRepos('연결주인').waitFor({ timeout: 10000 });
    t.ok('내 파일함에서 뒤로 가면 저장소 목록');
    await ctx2.close();
  }

  // 만든 쪽은 다른 기기가 연결했다는 것을 안다(2초마다 묻는다).
  await page.getByText('그 기기에서 내 파일함이 열립니다. 올린 파일은 양쪽에서 바로 보입니다.').waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: '다른 기기 더 연결' }).waitFor();
  t.ok('만든 기기에 "기기를 연결했습니다" 안내');

  // ── 이미 쓴 코드 ────────────────────────────────────────
  {
    const ctx3 = await env.newContext();
    const again = await ctx3.newPage();
    await again.goto(link);
    await again.getByRole('button', { name: '이 기기 연결' }).click();
    await again.getByText(/연결 코드가 올바르지 않거나 만료됐습니다/).waitFor({ timeout: 10000 });
    t.must((await screen(again).store())?.servers?.[0]?.token == null, '한 번 쓴 코드는 다시 못 쓴다 — 오류를 보이고 들어가지 않는다');

    // ── 모양이 아닌 링크 ──────────────────────────────────
    await again.goto(`${H}/link?code=abc`);
    await again.getByText(/연결 링크가 올바르지 않습니다/).waitFor({ timeout: 10000 });
    t.must((await again.getByRole('button', { name: '이 기기 연결' }).count()) === 0, '코드 모양이 아닌 링크 → 올바르지 않다고 알리고 연결 버튼을 주지 않는다');
    await ctx3.close();
  }

  await ctx.close();
}
