import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { api, screen } from '../lib.mjs';

export const title = '사용 흐름 — 서버 이름·올리기 멈추기·토스트·오류 번호·아이디';

export default async function run(t, env) {
  const { A, C, NAMED } = env;

  // 서버 이름: 연결을 확인하면 비어 있는 이름 칸에 서버가 알려준 이름이 들어간다.
  {
    const ctx = await env.newContext();
    const page = await ctx.newPage();
    page.on('dialog', (d) => d.accept());
    const s = screen(page);
    await page.goto(C + '/');
    await page.getByRole('button', { name: '서버 추가' }).click();
    await page.getByRole('button', { name: '연결 확인' }).waitFor();
    await s.inputs().nth(1).fill(NAMED);
    await page.getByRole('button', { name: '연결 확인' }).click();
    await page.getByText('연결을 확인했습니다', { exact: false }).waitFor();
    t.must((await s.inputs().nth(0).inputValue()) === '우리집 음악서버', '이름 칸이 비어 있으면 서버 이름으로 채운다');

    // 사람이 적은 이름은 건드리지 않는다.
    await s.inputs().nth(0).fill('내가 붙인 이름');
    await s.inputs().nth(1).fill(`${NAMED}/`);
    await page.getByRole('button', { name: '연결 확인' }).click();
    await page.getByText('연결을 확인했습니다', { exact: false }).waitFor();
    t.must((await s.inputs().nth(0).inputValue()) === '내가 붙인 이름', '적어 둔 이름은 그대로');
    await ctx.close();
  }

  // 올리기 멈추기
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'listup-e2e-polish-'));
  try {
    const reg = await api(A, '/api/auth/signup', { email: `po-${env.run}@a.test`, password: 'password-1', displayName: 'po' });
    const token = reg.json.token;
    const repo = (await api(A, '/api/repos', { name: '멈추기' }, token)).json.repo;
    const history = async () => (await api(A, `/api/repos/${repo.id}/history`, undefined, token)).json.snapshots;
    const files = async () => (await api(A, `/api/repos/${repo.id}/files`, undefined, token)).json.tree.files.map((f) => f.name);

    const ctx = await env.newContext();
    const page = await ctx.newPage();
    const dialogs = [];
    page.on('dialog', (d) => {
      dialogs.push(d.message());
      void d.accept();
    });
    await page.goto(A + '/api/health');
    await page.evaluate(
      ({ token, user }) =>
        localStorage.setItem(
          'listup.servers',
          JSON.stringify({ version: 1, activeId: 'default', servers: [{ id: 'default', url: '', label: null, token, user, lastUsedAt: null, signedOut: false }] }),
        ),
      { token, user: reg.json.user },
    );
    await page.goto(`${A}/repo/${repo.id}`);
    await page.getByRole('button', { name: '파일 올리기' }).waitFor();

    // 조각마다 늦춰 멈출 틈을 만든다.
    const puts = [];
    const deletes = [];
    await page.route('**/api/uploads/**', async (route) => {
      const method = route.request().method();
      if (method === 'PUT') {
        puts.push(route.request().url());
        await new Promise((r) => setTimeout(r, 1500));
      }
      if (method === 'DELETE') deletes.push(route.request().url());
      await route.continue().catch(() => {});
    });
    // 작은 파일(2MB 까지)은 셋을 함께 보낸다 — 하나씩 가는 차례를 보려고 그보다 크게.
    for (const name of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(work, name), name.repeat(500_000));
    const pick = async () => {
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: '파일 올리기' }).click();
      await (await chooser).setFiles(['a.txt', 'b.txt', 'c.txt'].map((n) => path.join(work, n)));
      await page.getByRole('progressbar', { name: /^올리는 중/ }).waitFor({ timeout: 10000 });
    };

    // ① 첫 파일을 보내는 중에 멈춘다 → 아무것도 반영하지 않는다.
    const before = (await history()).length;
    await pick();
    while (puts.length < 1) await page.waitForTimeout(50);
    await page.getByRole('button', { name: '멈추기' }).click();
    await page.getByText('멈췄습니다 — 0/3개 올림').waitFor({ timeout: 10000 });
    t.must(dialogs.some((m) => m.includes('멈출까요?')), '멈추기 → 먼저 묻는다');
    t.ok('첫 파일 도중 멈춤 → 0/3 안내 토스트');
    await page.getByRole('progressbar').waitFor({ state: 'detached', timeout: 10000 });
    t.must((await history()).length === before, '하나도 못 올렸으면 커밋 없음');
    t.must(deletes.length >= 1, '끊은 파일의 업로드 세션을 서버에서 치운다');

    // ② 첫 파일이 끝나고 둘째를 보내는 중에 멈춘다 → 다 올린 첫 파일만 반영한다.
    puts.length = 0;
    await pick();
    while (puts.length < 2) await page.waitForTimeout(50);
    await page.getByRole('button', { name: '멈추기' }).click();
    await page.getByText('멈췄습니다 — 1/3개 올림').waitFor({ timeout: 10000 });
    await page.getByRole('progressbar').waitFor({ state: 'detached', timeout: 10000 });
    t.must((await history()).length === before + 1, '멈춰도 다 올린 파일은 커밋 하나로 반영');
    const names = await files();
    t.must(names.includes('a.txt') && !names.includes('b.txt') && !names.includes('c.txt'), '반영된 것은 a.txt 뿐');

    // 토스트는 모달이 아니다 — 누르면 닫힌다.
    const toast = page.getByRole('status').filter({ hasText: '멈췄습니다 — 1/3개 올림' });
    await toast.click();
    await toast.waitFor({ state: 'detached', timeout: 5000 });
    t.ok('토스트를 누르면 닫힌다');

    // ③ 올리는 중에 다른 탭에 다녀와도 진행 카드가 남고, 돌아오면 다시 올리지 못하며, 끝나면 목록이 저절로 바뀐다.
    // 예전에는 화면 안에 진행 상태가 있어 탭을 옮기면 카드가 사라지고 같은 파일을 또 올릴 수 있었다(U2-1).
    const repo2 = (await api(A, '/api/repos', { name: '탭 이동' }, token)).json.repo;
    const posts = [];
    await page.route('**/api/repos/*/uploads', async (route) => {
      if (route.request().method() === 'POST') posts.push(route.request().url());
      await route.continue().catch(() => {});
    });
    puts.length = 0;
    await page.goto(`${A}/repo/${repo2.id}`);
    await page.getByRole('button', { name: '파일 올리기' }).waitFor();
    await pick();
    await page.getByRole('tab', { name: '변경 이력' }).click();
    await page.waitForURL(/\/history/);
    await page.waitForTimeout(300);
    t.must((await page.getByRole('progressbar', { name: /^올리는 중/ }).count()) === 1, '다른 탭으로 가도 진행 카드가 남는다');
    await page.getByRole('tab', { name: '파일' }).click();
    const again = page.getByRole('button', { name: '파일 올리기' });
    await again.waitFor();
    t.must(await again.isDisabled(), '돌아오면 올리는 중이라 「파일 올리기」가 막혀 있다');
    await page.getByRole('button', { name: 'c.txt 내려받기' }).first().waitFor({ timeout: 30000 });
    t.ok('끝나면 누르지 않아도 목록에 올린 파일이 나온다');
    await page.getByRole('progressbar').waitFor({ state: 'detached', timeout: 10000 });
    t.must(posts.length === 3, `업로드 세션은 파일마다 한 번씩 3번뿐 (${posts.length}번)`);

    // ④ 제안에 파일을 담는 중에 뒤로 가서 버리면, 담던 전송도 멈춰 더는 조각을 보내지 않는다.
    await page.getByRole('button', { name: '변경 제안 만들기' }).click();
    await page.getByRole('button', { name: '파일 담기' }).waitFor();
    puts.length = 0;
    deletes.length = 0;
    const stage = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '파일 담기' }).click();
    await (await stage).setFiles(['a.txt', 'b.txt', 'c.txt'].map((n) => path.join(work, n)));
    await page.getByRole('progressbar', { name: /^담는 중/ }).waitFor({ timeout: 10000 });
    while (puts.length < 1) await page.waitForTimeout(50);
    dialogs.length = 0;
    await page.getByLabel(/back$/i).first().click();
    await page.getByRole('progressbar').waitFor({ state: 'detached', timeout: 10000 });
    t.must(dialogs.some((m) => m.includes('작성 중인 제안을 버릴까요?')), '담는 중에 나가면 먼저 묻는다');
    const sent = puts.length;
    await page.waitForTimeout(3500);
    t.must(puts.length === sent, `버린 뒤에는 조각을 더 보내지 않는다 (${sent} → ${puts.length})`);
    t.must(deletes.length >= 1, '버리면서 끊은 업로드 세션을 서버에서 치운다');

    // ⑤ 이미 담은 파일을 고쳐 다시 담으면 두 줄이 되지 않고 새 파일로 바뀐다. 경로 칸을 고쳐 다른 줄과 같아지면
    // 그 줄에 바로 표시하고 「제안 올리기」를 막는다. 예전에는 둘 다 제출을 눌러야 "같은 경로가 두 번"으로 알았다.
    // (저장소에 같은 내용이 있으면 서버가 "내용이 그대로"로 거절하므로 내용을 바꿔 담는다.)
    const stageOne = async (name, content) => {
      fs.writeFileSync(path.join(work, name), content);
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: '파일 담기' }).click();
      await (await chooser).setFiles(path.join(work, name));
    };
    await page.getByRole('button', { name: '변경 제안 만들기' }).click();
    await page.getByRole('button', { name: '파일 담기' }).waitFor();
    await stageOne('a.txt', '고친 a');
    await page.getByText('담은 변경 (1)').waitFor({ timeout: 15000 });
    await stageOne('a.txt', '다시 고친 a');
    await page.getByText('이미 담은 1개는 새 파일로 바꿨습니다').waitFor({ timeout: 15000 });
    t.must((await page.getByText('담은 변경 (1)').count()) === 1, '같은 파일을 다시 담으면 한 줄로 남는다');
    t.must((await page.getByRole('button', { name: '이 변경 빼기' }).count()) === 1, '담은 줄이 하나뿐이다');
    await stageOne('b.txt', '고친 b');
    await page.getByText('담은 변경 (2)').waitFor({ timeout: 15000 });
    await page.getByPlaceholder('예: 3월 회의록 오타 수정').fill('겹침 시험');
    const submitProposal = page.getByRole('button', { name: '제안 올리기 (2개 변경)' });
    t.must(await submitProposal.isEnabled(), '겹치는 줄이 없으면 올릴 수 있다');
    const pathInputs = page.getByPlaceholder('저장할 경로 (예: 문서/회의록.md)');
    await pathInputs.nth(1).fill('a.txt');
    await page.getByText('다른 줄과 경로가 같습니다', { exact: false }).first().waitFor({ timeout: 5000 });
    t.must((await page.getByText('다른 줄과 경로가 같습니다', { exact: false }).count()) === 2, '겹치는 두 줄에 바로 표시한다');
    t.must(await submitProposal.isDisabled(), '경로가 겹치면 「제안 올리기」가 막혀 있다');
    await pathInputs.nth(1).fill('b.txt');
    await page.getByText('다른 줄과 경로가 같습니다', { exact: false }).first().waitFor({ state: 'detached', timeout: 5000 });
    await submitProposal.click();
    await page.waitForURL(/\/proposal\//, { timeout: 15000 });
    const made = (await api(A, `/api/repos/${repo2.id}/proposals`, undefined, token)).json.proposals;
    t.must(made.length === 1 && made[0].title === '겹침 시험', '겹침을 고치면 제안이 올라간다');
    await ctx.close();
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }

  // 오류 번호 — 서버 오류(500)는 서버가 준 requestId 를 화면에 붙여 로그와 대조할 수 있게, 4xx 에는 붙이지 않는다.
  {
    const reg = await api(A, '/api/auth/signup', { email: `rid-${env.run}@a.test`, password: 'password-1', displayName: 'rid' });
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
      { token: reg.json.token, user: reg.json.user },
    );
    await page.goto(A + '/');
    await s.onRepos('rid').waitFor();
    let reply = { status: 500, body: { error: { code: 'internal', message: '서버 오류가 발생했습니다.' }, requestId: '3f9c0a7b21' } };
    await page.route('**/api/repos', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: reply.status, contentType: 'application/json', body: JSON.stringify(reply.body) })
        : route.continue(),
    );
    await page.getByRole('button', { name: '새 저장소' }).click();
    await page.getByPlaceholder('예: 동아리 사진첩').fill('번호 시험');
    await page.getByRole('button', { name: '만들기' }).click();
    await page.getByText('서버 오류가 발생했습니다. (오류 번호 3f9c0a7b21)').waitFor({ timeout: 10000 });
    t.ok('500 → 오류 문장 끝에 오류 번호');
    reply = { status: 409, body: { error: { code: 'conflict', message: '같은 이름이 있습니다.' }, requestId: '0d4e8a1c55' } };
    await page.getByRole('button', { name: '만들기' }).click();
    await page.getByText('같은 이름이 있습니다.', { exact: true }).waitFor({ timeout: 10000 });
    t.must((await page.getByText('오류 번호', { exact: false }).count()) === 0, '4xx → 오류 번호를 붙이지 않는다');
    await ctx.close();
  }

  // 아이디 — 이메일이 아닌 아이디로 가입하고, 대소문자가 달라도 로그인된다.
  {
    const ctx = await env.newContext();
    const page = await ctx.newPage();
    page.on('dialog', (d) => void d.accept());
    const s = screen(page);
    const id = `Hong-${env.run}`;
    await page.goto(A + '/');
    await page.getByText('회원가입').click();
    await page.getByText('아이디', { exact: true }).filter({ visible: true }).waitFor();
    t.must(
      (await page.getByText('이메일', { exact: true }).filter({ visible: true }).count()) === 0,
      '가입 화면에 "이메일" 칸이 없고 "아이디"',
    );
    await s.inputs().nth(0).fill('홍');
    await s.inputs().nth(1).fill(id);
    await s.inputs().nth(2).fill('password-1');
    await page.getByRole('button', { name: '가입하고 시작하기' }).click();
    await s.onRepos('홍').waitFor();
    t.ok('이메일 모양이 아닌 아이디로 가입');
    await s.openSettings();
    t.must(await page.getByText(`아이디 ${id.toLowerCase()}`).isVisible(), '내 정보에 아이디(소문자로 정리)');
    await page.getByRole('button', { name: '로그아웃', exact: true }).click();
    await page.getByRole('button', { name: '로그인' }).waitFor();
    await s.inputs().nth(0).fill(id.toUpperCase());
    await s.inputs().nth(1).fill('password-1');
    await page.getByRole('button', { name: '로그인' }).click();
    await s.onRepos('홍').waitFor();
    t.ok('대문자로 넣어도 같은 아이디로 로그인');
    await ctx.close();
  }
}
