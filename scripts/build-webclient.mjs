#!/usr/bin/env node
// 따로 올리는 웹 클라이언트 — 서버와 무관하게 늘 열리는 브라우저판 (GitHub Pages: https://yh-yeop.github.io/ListUp/).
//
//   node scripts/build-webclient.mjs [--out <폴더>] [--base /ListUp]
//
// 클라이언트 모드(EXPO_PUBLIC_LISTUP_CLIENT=1)로 웹을 하위 경로에 빌드하고, 앱으로 설치할 수 있게
// manifest.json · 아이콘 · apple-touch-icon 을 넣는다. 깊은 주소로 새로 고쳐도 열리게 404.html 도 같은 내용으로.
// https 페이지라 http 서버(공유기 안 주소)에는 브라우저가 막아 붙지 못한다 — 앱이 이유를 알려 준다(servers.ts blockedHere).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const OUT = path.resolve(opt('--out', path.join(ROOT, 'app', 'dist-webclient')));
const BASE = '/' + opt('--base', '/ListUp').replace(/^\/+|\/+$/g, '');

const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'app.json'), 'utf8')).expo;

function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', ...options });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(command)} 실패 (${code})`))));
  });
}

const env = { ...process.env, CI: '1', EXPO_PUBLIC_LISTUP_CLIENT: '1', EXPO_PUBLIC_LISTUP_BASE_URL: BASE, EXPO_PUBLIC_LISTUP_HOSTED: '1' };
delete env.EXPO_PUBLIC_LISTUP_API_URL;
fs.rmSync(OUT, { recursive: true, force: true });
console.log(`웹 클라이언트를 빌드합니다 (${BASE}/ → ${path.relative(ROOT, OUT)})…`);
await run(process.execPath, [path.join(ROOT, 'node_modules', 'expo', 'bin', 'cli'), 'export', '--platform', 'web', '--clear', '--output-dir', OUT], {
  cwd: path.join(ROOT, 'app'),
  env,
});

// 앱으로 설치 — 아이콘은 app/assets/web/ (app/assets/icon.png 를 줄인 것).
for (const name of ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png']) {
  fs.copyFileSync(path.join(ROOT, 'app', 'assets', 'web', name), path.join(OUT, name));
}
const manifest = {
  name: 'ListUp',
  short_name: 'ListUp',
  description: '내 PC 를 서버 삼아 초대한 사람끼리 파일을 나누는 작은 공용 클라우드 — 웹 클라이언트',
  lang: 'ko',
  start_url: `${BASE}/`,
  scope: `${BASE}/`,
  display: 'standalone',
  background_color: app.web?.backgroundColor ?? '#f6f7f9',
  theme_color: app.web?.themeColor ?? '#f6f7f9',
  icons: [
    { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
};
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

const indexPath = path.join(OUT, 'index.html');
let html = fs.readFileSync(indexPath, 'utf8');
const head = [
  `<link rel="manifest" href="${BASE}/manifest.json">`,
  `<link rel="apple-touch-icon" href="${BASE}/apple-touch-icon.png">`,
  // 사이트 공용 "앱으로 설치" 안내 (yh-yeop.github.io README 「앱으로 설치 (PWA)」). defer 없이.
  '<script src="/install.js"></script>',
].join('');
if (!html.includes('</head>')) throw new Error('index.html 에 </head> 가 없습니다');
html = html.replace('</head>', `${head}</head>`);
fs.writeFileSync(indexPath, html);
fs.writeFileSync(path.join(OUT, '404.html'), html);
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
console.log('웹 클라이언트를 만들었습니다:', path.relative(ROOT, OUT));
