import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { api, screen } from '../lib.mjs';

export const title = '내 파일함 — 맨 위 카드·새로 온 것 받기·글 보내기 (같은 계정의 두 기기)';

export default async function run(t, env) {
  const { A } = env;
  const me = (await api(A, '/api/auth/signup', { username: `inbox-${env.run}`, password: 'password-1', displayName: '혼자' })).json;
  await api(A, '/api/repos', { name: '보통저장소' }, me.token);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'listup-e2e-inbox-'));
  const personalRepo = async () => (await api(A, '/api/repos', undefined, me.token)).json.repos.find((r) => r.personal);

  /** 같은 계정으로 들어온 기기 하나. */
  const device = async () => {
    const ctx = await env.newContext();
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: A });
    const page = await ctx.newPage();
    page.on('dialog', (d) => void d.accept());
    await page.goto(A + '/api/health');
    await page.evaluate(
      ({ token, user }) =>
        localStorage.setItem(
          'listup.servers',
          JSON.stringify({ version: 1, activeId: 'default', servers: [{ id: 'default', url: '', label: null, token, user, lastUsedAt: null, signedOut: false }] }),
        ),
      { token: me.token, user: me.user },
    );
    return { ctx, page };
  };
  const fresh = (page) => page.getByText('새로 옴', { exact: true }).filter({ visible: true });
  const card = (page) => page.getByRole('button', { name: '내 파일함 열기', exact: true });
  const cardWithNews = (page) => page.getByRole('button', { name: '내 파일함 열기, 새로 옴', exact: true });

  try {
    // ── 맨 위 카드 → 처음 누르면 만들어진다 ───────────────────
    const pc = await device();
    await pc.page.goto(A + '/repos');
    await screen(pc.page).onRepos('혼자').waitFor();
    await card(pc.page).waitFor();
    t.must(!(await personalRepo()), '아직 만들지 않았어도 저장소 목록 맨 위에 내 파일함 카드');
    const body = await pc.page.locator('body').innerText();
    t.must(body.indexOf('내 파일함') < body.indexOf('보통저장소'), '카드는 보통 저장소들 위에');
    await card(pc.page).click();
    await pc.page.waitForURL('**/repo/*', { timeout: 15000 });
    await pc.page.getByRole('button', { name: '파일 올리기' }).waitFor({ timeout: 10000 });
    const inbox = await personalRepo();
    t.must(!!inbox && new URL(pc.page.url()).pathname === `/repo/${inbox.id}`, '카드를 누르면 내 파일함이 만들어져 열린다');

    // ── 혼자 쓰는 곳 — 멤버·초대·제안으로 가는 길이 없다 ───────
    await pc.page.getByRole('tab', { name: '변경 이력' }).waitFor();
    const tabs = (await pc.page.getByRole('tab').filter({ visible: true }).allInnerTexts()).map((x) => x.replace(/[^가-힣 ]/g, '').trim());
    t.must(
      !tabs.some((x) => /멤버|초대|변경 제안/.test(x)) && tabs.some((x) => x.includes('파일')),
      `내 파일함에는 멤버·초대·변경 제안 탭이 없다 (${tabs.map((x) => x.trim()).join(', ')})`,
    );
    t.must(
      (await screen(pc.page).visibleCount(pc.page.getByRole('button', { name: '변경 제안 만들기' }))) === 0,
      '「변경 제안 만들기」도 없다',
    );
    await pc.page.getByRole('tab', { name: '변경 이력' }).click();
    await pc.page.waitForURL('**/history', { timeout: 10000 });
    await pc.page.waitForTimeout(300);
    const historyTabs = await pc.page.getByRole('tab').filter({ visible: true }).allInnerTexts();
    t.must(!historyTabs.some((x) => /멤버|초대|변경 제안/.test(x)), '변경 이력 화면의 탭에도 없다');
    await pc.page.getByRole('tab', { name: '파일' }).click();
    await pc.page.getByRole('button', { name: '파일 올리기' }).waitFor({ timeout: 10000 });

    // ── 둘째 기기(폰): 목록에서 카드로 들어갔다가 나온다 ────────
    const phone = await device();
    await phone.page.goto(A + '/repos');
    await card(phone.page).waitFor();
    t.must(
      (await screen(phone.page).visibleCount(phone.page.getByText('내 파일함', { exact: true }))) === 1,
      '내 파일함은 카드로만 보이고 아래 목록에는 다시 나오지 않는다',
    );
    await card(phone.page).click();
    await phone.page.waitForURL(`**/repo/${inbox.id}`, { timeout: 10000 });
    await phone.page.getByRole('button', { name: '파일 올리기' }).waitFor({ timeout: 10000 });
    await phone.page.goBack();
    await card(phone.page).waitFor({ timeout: 10000 });
    await phone.page.waitForTimeout(300);

    // ── PC 가 올린다 — 올린 기기에는 새로 온 것이 아니다 ────────
    fs.writeFileSync(path.join(work, 'from-pc.txt'), 'PC 에서 보냄');
    const chooser = pc.page.waitForEvent('filechooser');
    await pc.page.getByRole('button', { name: '파일 올리기' }).click();
    await (await chooser).setFiles(path.join(work, 'from-pc.txt'));
    await pc.page.getByRole('button', { name: 'from-pc.txt 내려받기' }).first().waitFor({ timeout: 30000 });
    await pc.page.waitForTimeout(800);
    t.must(
      (await fresh(pc.page).count()) === 0 && (await pc.page.getByRole('button', { name: /새로 온 것 받기/ }).count()) === 0,
      '올린 기기에서는 「새로 옴」이 붙지 않는다',
    );
    await pc.page.goBack();
    await card(pc.page).waitFor({ timeout: 10000 });
    await pc.page.getByText('파일 1개').filter({ visible: true }).first().waitFor({ timeout: 10000 });
    t.must((await cardWithNews(pc.page).count()) === 0, '올린 기기의 저장소 목록 카드에도 표시가 없다');

    // ── 폰: 카드에 새로 옴 → 들어가면 파일에 표시 → 한 번에 받기 ──
    await phone.page.reload();
    await cardWithNews(phone.page).waitFor({ timeout: 10000 });
    t.ok('다른 기기가 올리면 저장소 목록의 카드에 「새로 옴」');
    await cardWithNews(phone.page).click();
    await phone.page.getByRole('button', { name: 'from-pc.txt 내려받기' }).first().waitFor({ timeout: 10000 });
    const receive = phone.page.getByRole('button', { name: '새로 온 것 받기 (1)' });
    await receive.waitFor({ timeout: 10000 });
    t.must((await fresh(phone.page).count()) === 1, '들어가면 그 파일에 「새로 옴」, 「새로 온 것 받기 (1)」');
    const download = phone.page.waitForEvent('download');
    await receive.click();
    t.must((await download).suggestedFilename() === 'from-pc.txt', '「새로 온 것 받기」 → 그 파일을 받는다');
    await receive.waitFor({ state: 'detached', timeout: 10000 });
    t.must((await fresh(phone.page).count()) === 0, '받고 나면 표시가 사라진다');
    await phone.page.reload();
    await phone.page.getByRole('button', { name: 'from-pc.txt 내려받기' }).first().waitFor({ timeout: 10000 });
    await phone.page.waitForTimeout(500);
    t.must((await fresh(phone.page).count()) === 0, '새로 고쳐도 다시 붙지 않는다 (기기에 기억)');

    // ── 글 · 링크 ──────────────────────────────────────────
    const url = `https://example.com/e2e-${env.run}`;
    await card(pc.page).click();
    const input = pc.page.getByLabel('나에게 보낼 글');
    await input.waitFor({ timeout: 10000 });
    await input.fill(url);
    await input.press('Enter');
    await pc.page.getByText('보냈습니다.', { exact: true }).waitFor({ timeout: 10000 });
    await pc.page.getByText(url, { exact: true }).filter({ visible: true }).waitFor();
    t.must((await input.inputValue()) === '', 'Enter 로 보내면 목록 맨 위에 생기고 칸이 비워진다');
    t.must((await fresh(pc.page).count()) === 0, '보낸 기기에서는 새로 온 메모가 아니다');

    await phone.page.reload();
    await phone.page.getByText(url, { exact: true }).filter({ visible: true }).waitFor({ timeout: 10000 });
    t.must((await fresh(phone.page).count()) === 1, '다른 기기에는 그 메모가 「새로 옴」으로 보인다');
    t.must((await phone.page.getByRole('button', { name: /^메모 .* 열기$/ }).count()) === 1, '주소 하나짜리 메모에는 「열기」');
    await phone.page.getByRole('button', { name: /^메모 .* 복사$/ }).click();
    await phone.page.getByText('복사했습니다.', { exact: true }).waitFor();
    t.must((await phone.page.evaluate(() => navigator.clipboard.readText())) === url, '「복사」 → 메모 내용이 클립보드에');

    // 「보내기」 버튼으로도 — 주소가 아닌 글에는 「열기」가 없다.
    const phoneInput = phone.page.getByLabel('나에게 보낼 글');
    await phoneInput.fill('폰에서 적은 글');
    await phone.page.getByRole('button', { name: '보내기', exact: true }).click();
    await phone.page.getByText('폰에서 적은 글', { exact: true }).filter({ visible: true }).waitFor({ timeout: 10000 });
    t.must((await phone.page.getByRole('button', { name: /^메모 .* 열기$/ }).count()) === 1, '글 메모에는 「열기」가 없다');

    await phone.page.getByRole('button', { name: /^메모 https.* 지우기$/ }).click();
    await phone.page.getByText('메모를 지웠습니다.').waitFor({ timeout: 10000 });
    t.must((await phone.page.getByText(url, { exact: true }).filter({ visible: true }).count()) === 0, '「지우기」(확인 뒤) → 목록에서 사라진다');
    const left = (await api(A, '/api/inbox/notes', undefined, me.token)).json.notes;
    t.must(left.length === 1 && left[0].body === '폰에서 적은 글', '서버에서도 지워졌다');
    await pc.page.reload();
    await pc.page.getByText('폰에서 적은 글', { exact: true }).filter({ visible: true }).waitFor({ timeout: 10000 });
    t.must((await pc.page.getByText(url, { exact: true }).filter({ visible: true }).count()) === 0, '다른 기기에서도 사라진다');

    // 메모가 쌓여도 파일 목록을 밀어내지 않는다 — 다섯 개만 보이고 나머지는 접힌다.
    for (let i = 1; i <= 6; i += 1) await api(A, '/api/inbox/notes', { body: `쌓인 메모 ${i}` }, me.token);
    await pc.page.reload();
    const more = pc.page.getByRole('button', { name: '메모 2개 더 보기' });
    await more.waitFor({ timeout: 10000 });
    t.must((await pc.page.getByRole('button', { name: /^메모 .* 복사$/ }).count()) === 5, '메모는 다섯 개까지만 펼쳐 보인다');
    await more.click();
    await pc.page.getByRole('button', { name: '메모 접기' }).waitFor();
    t.must((await pc.page.getByRole('button', { name: /^메모 .* 복사$/ }).count()) === 7, '「더 보기」로 나머지도');

    // 보통 저장소는 그대로 — 메모 칸이 없고 탭이 다 있다.
    const normal = (await api(A, '/api/repos', undefined, me.token)).json.repos.find((r) => !r.personal);
    await pc.page.goto(`${A}/repo/${normal.id}`);
    await pc.page.getByRole('tab', { name: '멤버' }).waitFor({ timeout: 10000 });
    await pc.page.getByRole('button', { name: '변경 제안 만들기' }).waitFor();
    t.must((await pc.page.getByLabel('나에게 보낼 글').count()) === 0, '보통 저장소에는 메모 칸이 없고 멤버 탭 · 변경 제안이 그대로');

    await pc.ctx.close();
    await phone.ctx.close();
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
