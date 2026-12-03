import { api, screen } from '../lib.mjs';

export const title = '초대 링크 — 링크 하나로 가입·로그인 뒤 참여';

export default async function run(t, env) {
  const { A, C } = env;
  const owner = await api(A, '/api/auth/signup', { email: `own-${env.run}@a.test`, password: 'password-1', displayName: 'owner' });
  const repo = (await api(A, '/api/repos', { name: '초대저장소' }, owner.json.token)).json.repo;
  const makeInvite = async () =>
    (await api(A, `/api/repos/${repo.id}/invites`, { role: 'viewer', maxUses: 5 }, owner.json.token)).json.invite;

  // 초대 화면: 링크 복사 — 서버 주소와 코드가 한 링크에. localhost 는 같은 네트워크 경고.
  {
    const invite = await makeInvite();
    const ctx = await env.newContext();
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: A });
    const page = await ctx.newPage();
    const dialogs = [];
    page.on('dialog', async (d) => {
      dialogs.push(d.message());
      await d.accept();
    });
    await page.goto(A + '/api/health');
    await page.evaluate(
      ({ token, user }) =>
        localStorage.setItem(
          'listup.servers',
          JSON.stringify({ version: 1, activeId: 'default', servers: [{ id: 'default', url: '', label: null, token, user, lastUsedAt: null, signedOut: false }] }),
        ),
      { token: owner.json.token, user: owner.json.user },
    );
    await page.goto(`${A}/repo/${repo.id}/invites`);
    const expected = `${A}/join?code=${invite.code}`;
    await page.getByText(expected).first().waitFor();
    t.ok('초대마다 링크가 보인다');
    await page.getByRole('button', { name: '링크 복사' }).first().click();
    await page.waitForTimeout(500);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    t.must(clip === expected, `링크 복사 → ${expected}`);
    // 안내는 모달이 아니라 화면 안 토스트로 뜬다.
    const toast = page.getByRole('status').filter({ hasText: '같은 공유기(네트워크) 안에서만' });
    t.must((await toast.count()) === 1 && dialogs.length === 0, 'localhost 주소면 같은 네트워크에서만 열린다고 토스트로 경고');

    // 초대 만들기: 만든 직후 토스트의 버튼으로 바로 복사, 새 줄 강조, 고른 설정은 다음에도 그대로.
    // 떠 있는 복사 토스트는 화면 아래에 붙어 있어 버튼을 가릴 수 있다 — 눌러 닫고 시작한다.
    await toast.click();
    await toast.waitFor({ state: 'hidden' });
    const roleChips = page.getByRole('radiogroup', { name: '참여 권한' });
    const useChips = page.getByRole('radiogroup', { name: '사용 가능 횟수' });
    await roleChips.getByRole('radio', { name: '편집', exact: true }).click();
    await useChips.getByRole('radio', { name: '1회', exact: true }).click();
    await page.getByRole('button', { name: '초대 코드 만들기' }).click();
    const made = page.getByRole('status').filter({ hasText: '초대 코드를 만들었습니다.' });
    await made.waitFor();
    const list = (await api(A, `/api/repos/${repo.id}/invites`, undefined, owner.json.token)).json.invites;
    const fresh = list.find((i) => i.role === 'editor' && i.maxUses === 1);
    t.must(!!fresh && fresh.expiresAt !== null, '고른 대로(편집 · 1회 · 기본 7일) 초대가 만들어졌다');
    t.must((await made.textContent()).includes('편집 권한'), '만들었다는 토스트에 어떤 권한인지');
    await page.getByText('방금 만듦').waitFor();
    t.must((await page.getByText('방금 만듦').count()) === 1, '새로 만든 초대 줄만 「방금 만듦」');
    // 토스트 버튼은 목록의 「링크 복사」와 이름이 겹치지 않는다 — 토스트 안에서 찾는다.
    await made.getByRole('button', { name: '링크 바로 복사' }).click();
    await page.waitForTimeout(500);
    const freshClip = await page.evaluate(() => navigator.clipboard.readText());
    t.must(freshClip === `${A}/join?code=${fresh.code}`, '토스트의 버튼으로 방금 만든 초대의 링크를 복사');
    t.must((await made.count()) === 0, '버튼을 누르면 그 토스트는 닫힌다');
    await page.reload();
    await roleChips.getByRole('radio', { name: '편집', exact: true, checked: true }).waitFor();
    await useChips.getByRole('radio', { name: '1회', exact: true, checked: true }).waitFor();
    await page.getByText(/지난번에 만든 설정으로 시작합니다/).waitFor();
    t.ok('다시 열면 마지막으로 만든 권한 · 횟수가 골라져 있고, 지난번 설정이라고 알린다');
    await ctx.close();
  }

  // 서버가 주는 웹: 로그인 안 된 사람이 링크 → 가입 → 미리보기 → 참여
  {
    const invite = await makeInvite();
    const ctx = await env.newContext();
    const page = await ctx.newPage();
    page.on('dialog', (d) => d.accept());
    const s = screen(page);
    await page.goto(`${A}/join?code=${invite.code}`);
    await page.getByText('초대받은 저장소에 참여').waitFor();
    t.must(await page.getByText('설치한 앱에서 열기').isVisible(), '웹에는 설치한 앱에서 열기 링크');
    const appHref = await page.getByText('설치한 앱에서 열기').evaluate((el) => el.closest('a')?.getAttribute('href') ?? el.getAttribute('href'));
    t.must(appHref === `listup://join?server=${encodeURIComponent(A)}&code=${invite.code}`, '앱 링크에 서버 주소와 코드');
    await page.getByText('초대저장소').filter({ visible: true }).waitFor();
    t.ok('로그인 전에 미리보기 — 어떤 저장소인지 먼저 보인다');
    await page.getByRole('button', { name: '가입하기' }).click();
    await page.getByRole('button', { name: '가입하고 시작하기' }).waitFor();
    await page.getByText('가입하면 이 저장소에 바로 참여합니다.').waitFor();
    t.ok('가입 화면에도 어떤 저장소인지');
    await s.inputs().nth(0).fill('guest');
    await s.inputs().nth(1).fill(`guest-${env.run}@a.test`);
    await s.inputs().nth(2).fill('password-1');
    await page.getByRole('button', { name: '가입하고 시작하기' }).click();
    await page.waitForURL(`**/repo/${repo.id}`, { timeout: 10000 });
    t.ok('미리보기를 봤으니 가입하면 다시 묻지 않고 바로 참여 → 저장소로');
    const members = (await api(A, `/api/repos/${repo.id}/members`, undefined, owner.json.token)).json.members;
    t.must(members.some((m) => m.displayName === 'guest'), '멤버로 들어갔다');
    // 링크로 들어와 참여하면 화면이 replace 로만 이어진다 — 저장소 목록을 밑에 깔아 돌아갈 곳이 있어야 한다.
    await page.goBack();
    await page.waitForURL('**/repos', { timeout: 10000 });
    await page.getByText('초대저장소').filter({ visible: true }).first().waitFor();
    t.ok('참여한 저장소에서 뒤로 가면 내 저장소 목록');
    await ctx.close();
  }

  // 못 쓰는 초대(회수됨) 링크: 로그인 전에 알리고, 들고 가지 않는다
  {
    const invite = await makeInvite();
    const revoked = await fetch(`${A}/api/invites/${invite.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${owner.json.token}` },
    });
    t.must(revoked.ok, '초대 회수');
    const ctx = await env.newContext();
    const page = await ctx.newPage();
    page.on('dialog', (d) => d.accept());
    await page.goto(`${A}/join?code=${invite.code}`);
    await page.getByText('회수된 초대 코드입니다.').waitFor();
    await page.getByText(/이 초대는 쓸 수 없습니다/).waitFor();
    t.ok('회수된 초대 링크 → 로그인 전에 쓸 수 없다고 안내');
    await page.getByRole('button', { name: '로그인' }).click();
    await page.waitForURL('**/login', { timeout: 10000 });
    await page.waitForTimeout(500);
    t.must(
      !(await page.getByText(/로 참여를 이어 갑니다|이 저장소에 바로 참여합니다/).count()),
      '로그인 화면이 "참여를 이어 갑니다" 라고 하지 않는다',
    );
    await ctx.close();
  }

  // 클라이언트 모드: 앱 링크(server+code) — 목록에 없는 서버를 더하고 들어가 가입 뒤 참여
  {
    const invite = await makeInvite();
    const ctx = await env.newContext();
    const page = await ctx.newPage();
    const dialogs = [];
    page.on('dialog', async (d) => {
      dialogs.push(d.message());
      await d.accept();
    });
    const s = screen(page);
    await page.goto(`${C}/join?server=${encodeURIComponent(A)}&code=${invite.code}`);
    await page.getByText(/^서버: /).waitFor({ timeout: 15000 });
    t.must(dialogs.some((m) => m.includes('이 서버를 목록에 더할까요?')), '목록에 없는 서버 → 더할지 묻는다');
    t.must(s.path() === '/login', '더하고 들어가 그 서버 로그인 화면');
    const st = await s.store();
    t.must(st.servers.length === 1 && st.servers[0].url === A, '서버가 목록에 들어갔다');
    await page.getByText('로그인하면 이 저장소에 바로 참여합니다.').waitFor();
    t.ok('로그인 화면에 어떤 저장소인지(다른 서버에서도 로그인 없이 미리보기)');
    await page.getByText('회원가입').click();
    await page.getByRole('button', { name: '가입하고 시작하기' }).waitFor();
    await s.inputs().nth(0).fill('client');
    await s.inputs().nth(1).fill(`client-${env.run}@a.test`);
    await s.inputs().nth(2).fill('password-1');
    await page.getByRole('button', { name: '가입하고 시작하기' }).click();
    await page.waitForURL(`**/repo/${repo.id}`, { timeout: 10000 });
    t.ok('클라이언트 모드: 서버 추가 → 가입 → 바로 참여');
    await ctx.close();
  }
}
