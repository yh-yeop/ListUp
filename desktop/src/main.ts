/**
 * ListUp PC 앱.
 *
 * 창에는 앱의 클라이언트 모드 웹 빌드를 `app://listup` 에 띄운다 — 주소가 늘 같아 서버 목록(localStorage)이
 * 남고, 보안 컨텍스트가 아니라 공유기 안의 http 서버에도 요청이 간다. 서버를 열면 서버는 utilityProcess
 * 에서 돌고(host.ts), 창을 닫아도 트레이에 남아 계속 돈다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  Notification,
  protocol,
  shell,
  Tray,
} from 'electron';
import type { DesktopUpdateState, HostSettingsPatch, HostStatus } from '@listup/shared';
import { allowRoot, readChunk, saveUrl, scanFolder } from './folders.ts';
import { credentialsAvailable, getCredential, removeCredential, setCredential } from './credentials.ts';
import { routeFromDeepLink } from './deep-link.ts';
import { Host, serverLogFile } from './host.ts';
import { startupPlan } from './host-policy.ts';
import { IPC } from './protocol.ts';
import { readSettings, settingsForDisplay, settingsNotice, writeSettings, type Settings } from './settings.ts';
import { registerTelemetryIpc } from './telemetry.ts';
import { inspectTools } from './tunnel.ts';
import { Updater } from './updater.ts';

const ORIGIN = 'app://listup';

// 테스트가 설정·로그인 정보·서버 데이터를 임시 폴더에 두게 한다.
if (process.env.LISTUP_DESKTOP_USER_DATA) app.setPath('userData', process.env.LISTUP_DESKTOP_USER_DATA);

/**
 * 파일 위치. 창에 띄우는 것은 main 과 함께(개발은 `.build`, 설치본은 app.asar 안), 서버가 쓰는 것은
 * 개발은 `.build`, 설치본은 resources 폴더(asar 밖 — 서버 프로세스가 네이티브 모듈과 함께 읽는다).
 *   web-client   창에 띄우는 웹 (클라이언트 모드)
 *   web-server   서버가 함께 서빙하는 웹 (서버 모드)
 *   server/      묶은 서버와 그 의존성
 */
const RESOURCES = app.isPackaged ? process.resourcesPath : __dirname;
const paths = {
  webClient: path.join(__dirname, 'web-client'),
  preload: path.join(__dirname, 'preload.cjs'),
  webServer: path.join(RESOURCES, 'web-server'),
  serverEntry: path.join(RESOURCES, 'server', 'server.mjs'),
  icon: path.join(RESOURCES, 'icon.png'),
};

protocol.registerSchemesAsPrivileged([
  // secure: false — https 페이지는 http 서버(공유기 안)에 요청하지 못한다.
  { scheme: 'app', privileges: { standard: true, secure: false, supportFetchAPI: true, corsEnabled: true } },
]);

// 같은 앱을 두 번 켜면 서버가 둘이 된다 — 이미 켜진 창을 앞으로.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const host = new Host({ serverEntry: paths.serverEntry, serverWeb: paths.webServer });
const updater = new Updater();
let win: BrowserWindow | null = null;
/** 창의 앱이 경로를 받을 준비가 됐는지(IPC.navigationReady). 다시 불러오면 처음부터다. */
let navigationReady = false;
let tray: Tray | null = null;
let quitting = false;

/** 웹 빌드를 app:// 로 서빙한다. 파일이 없으면 SPA 라 index.html. */
function serveWebClient(): void {
  const root = paths.webClient;
  protocol.handle('app', (request) => {
    const { pathname } = new URL(request.url);
    const relative = path.normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
    let file = path.join(root, relative);
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(root, 'index.html');
    }
    return net.fetch(pathToFileURL(file).toString());
  });
}

function isDownloadLink(url: string): boolean {
  try {
    return new URL(url).pathname.endsWith('/api/dl');
  } catch {
    return false;
  }
}

/** 안 적혀도 하던 일을 막지 않을 것(안내를 보였는지 따위)을 적는다. */
function rememberSettings(patch: Partial<Settings>): void {
  try {
    writeSettings(patch);
  } catch (err) {
    console.warn(err instanceof Error ? err.message : err);
  }
}

function notify(title: string, body: string): void {
  if (!Notification.isSupported()) return;
  const notice = new Notification({ title, body, icon: paths.icon });
  notice.on('click', () => showWindow());
  notice.show();
}

function createWindow(route: string | null): BrowserWindow {
  const window = new BrowserWindow({
    width: 1100,
    height: 780,
    minWidth: 380,
    minHeight: 500,
    show: false,
    title: 'ListUp',
    icon: paths.icon,
    autoHideMenuBar: true,
    backgroundColor: '#f6f7f9',
    webPreferences: {
      preload: paths.preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  Menu.setApplicationMenu(null);

  // 링크는 브라우저로. 앱 창은 app:// 밖으로 나가지 않는다.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isDownloadLink(url)) window.webContents.downloadURL(url);
    else if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${ORIGIN}/`)) return;
    event.preventDefault();
    // 내려받기는 짧게 사는 링크로 온다 — 저장 위치를 물어 받는다.
    if (isDownloadLink(url)) window.webContents.downloadURL(url);
    else if (/^https?:/i.test(url)) void shell.openExternal(url);
  });

  window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) navigationReady = false;
  });
  window.webContents.on('render-process-gone', () => {
    navigationReady = false;
  });

  window.on('close', (event) => {
    if (quitting || !host.keepsRunning) return;
    // 서버가 돌고 있으면 창만 숨긴다 — 들어와 있는 사람들이 끊기지 않게.
    event.preventDefault();
    window.hide();
    if (!settingsForDisplay().trayNoticeShown && Notification.isSupported()) {
      new Notification({
        title: 'ListUp 서버는 계속 실행 중입니다',
        body: '작업 표시줄 오른쪽 트레이의 ListUp 아이콘에서 열거나 끝낼 수 있습니다.',
        icon: paths.icon,
      }).show();
      rememberSettings({ trayNoticeShown: true });
    }
  });
  window.on('closed', () => {
    if (win === window) win = null;
  });
  window.once('ready-to-show', () => window.show());
  navigationReady = false;
  void window.loadURL(`${ORIGIN}${route ?? '/'}`);
  return window;
}

/** 창을 앞으로. `route` 를 주면 그 화면으로 — 앱이 떠 있으면 앱이 옮겨 가게 해, 올리던 파일이 끊기지 않는다. */
function showWindow(route: string | null = null): void {
  if (!win) {
    win = createWindow(route);
    return;
  }
  if (route) {
    if (navigationReady) win.webContents.send(IPC.navigate, route);
    else void win.loadURL(`${ORIGIN}${route}`);
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** 백업하는 중이면 끝내기 전에 묻는다. 끝내도 되면 'wait'(백업이 끝난 뒤) 나 'now', 아니면 null. */
async function askWhileBackingUp(action: string): Promise<'wait' | 'now' | null> {
  if (!host.backingUp) return 'now';
  const options: Electron.MessageBoxOptions = {
    type: 'question',
    title: 'ListUp',
    message: '백업하는 중입니다',
    detail: `지금 ${action} 이번 백업은 완성되지 않습니다. 이전 백업은 그대로 남습니다.`,
    buttons: ['백업이 끝난 뒤에', '지금 바로', '취소'],
    defaultId: 0,
    cancelId: 2,
  };
  // 트레이에서 끝낼 때는 창이 숨어 있다 — 숨은 창에 붙이면 물음도 보이지 않는다.
  const { response } = await (win?.isVisible() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
  return response === 0 ? 'wait' : response === 1 ? 'now' : null;
}

async function quit(): Promise<void> {
  if (quitting) return;
  quitting = true;
  const choice = await askWhileBackingUp('끝내면');
  if (choice === null) {
    quitting = false;
    // 창을 닫아서 온 길이면 창이 없다 — 앱이 안 보이는 채로 남지 않게 다시 연다.
    showWindow();
    return;
  }
  await host.stop({ force: choice === 'now' });
  app.quit();
}

/** 받아 둔 새 버전을 설치한다 — 서버를 먼저 깔끔히 끄고, 켜 있었으면 다시 켜지게 적어 둔다. */
async function installUpdate(): Promise<void> {
  if (updater.getState().status !== 'ready' || quitting) return;
  quitting = true;
  const choice = await askWhileBackingUp('설치하면');
  if (choice === null) {
    quitting = false;
    return;
  }
  if (host.keepsRunning) rememberSettings({ resumeServerAfterUpdate: true });
  await host.stop({ force: choice === 'now' });
  if (!updater.install()) {
    // 설치를 시작하지 못했다 — 앱은 그대로 둔다.
    quitting = false;
    rememberSettings({ resumeServerAfterUpdate: false });
  }
}

function trayMenu(status: HostStatus, update: DesktopUpdateState = updater.getState()): Menu {
  const label: Record<HostStatus['state'], string> = {
    stopped: '서버 꺼짐',
    starting: '서버 켜는 중…',
    running: `서버 실행 중 — ${status.tunnel.url ?? status.localUrl}`,
    stopping: '서버 끄는 중…',
    error: '서버 오류',
  };
  return Menu.buildFromTemplate([
    { label: 'ListUp 열기', click: () => showWindow() },
    { type: 'separator' },
    { label: label[status.state], enabled: false },
    status.state === 'running' || status.state === 'starting'
      ? { label: '서버 끄기', click: () => void host.stop() }
      : { label: '서버 켜기', click: () => void host.start().catch(() => {}), enabled: status.state !== 'stopping' },
    { type: 'separator' },
    ...(update.status === 'ready'
      ? [{ label: `다시 시작해 v${update.version} 설치`, click: () => void installUpdate() }, { type: 'separator' as const }]
      : []),
    { label: '끝내기', click: () => void quit() },
  ]);
}

function createTray(): void {
  const image = nativeImage.createFromPath(paths.icon).resize({ width: 16, height: 16 });
  tray = new Tray(image);
  tray.setToolTip('ListUp');
  tray.setContextMenu(trayMenu(host.status()));
  tray.on('click', () => showWindow());
}

function pickFolder(options: { title: string; defaultPath?: string }) {
  const props: Electron.OpenDialogOptions = { ...options, properties: ['openDirectory', 'createDirectory'] };
  return win ? dialog.showOpenDialog(win, props) : dialog.showOpenDialog(props);
}

function registerIpc(): void {
  ipcMain.handle(IPC.credentialsGet, (_e, key: string) => getCredential(key));
  ipcMain.handle(IPC.credentialsSet, (_e, key: string, value: string) => setCredential(key, value));
  ipcMain.handle(IPC.credentialsRemove, (_e, key: string) => removeCredential(key));

  ipcMain.handle(IPC.hostStatus, () => host.status());
  ipcMain.handle(IPC.hostStart, () => host.start());
  ipcMain.handle(IPC.hostStop, () => host.stop());
  ipcMain.handle(IPC.hostUpdate, async (_e, patch: HostSettingsPatch) => {
    const status = await host.update(patch);
    if (patch.openAtLogin !== undefined && app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: patch.openAtLogin, args: ['--hidden'] });
    }
    return status;
  });
  ipcMain.handle(IPC.hostTools, () => inspectTools());
  ipcMain.handle(IPC.hostResetCode, (_e, email: string) => host.issueResetCode(email));
  ipcMain.handle(IPC.hostFindUsers, (_e, query: string) => host.findUsers(String(query ?? '')));
  ipcMain.handle(IPC.hostBackup, async () => {
    const picked = await pickFolder({ title: '백업을 담을 폴더' });
    if (picked.canceled || !picked.filePaths[0]) return null;
    const { missing } = await host.backup(picked.filePaths[0]);
    if (missing > 0) {
      throw new Error(`백업은 담았지만, 서버 데이터 폴더에 없는 파일 ${missing}개가 빠졌습니다. 디스크를 점검하고 이전 백업을 지우지 마세요.`);
    }
    return picked.filePaths[0];
  });
  ipcMain.handle(IPC.hostChooseData, async () => {
    const picked = await pickFolder({ title: '서버 데이터 폴더', defaultPath: host.status().dataDir });
    if (picked.canceled || !picked.filePaths[0]) return host.status();
    return host.setDataDir(picked.filePaths[0]);
  });
  ipcMain.handle(IPC.hostOpenData, async () => {
    const dir = host.status().dataDir;
    fs.mkdirSync(dir, { recursive: true });
    await shell.openPath(dir);
  });
  ipcMain.handle(IPC.hostLogs, () => host.logs());
  ipcMain.handle(IPC.hostOpenLogs, async () => {
    const dir = path.dirname(serverLogFile());
    fs.mkdirSync(dir, { recursive: true });
    await shell.openPath(dir);
  });

  ipcMain.on(IPC.navigationReady, (event, ready: boolean) => {
    if (event.sender === win?.webContents) navigationReady = ready === true;
  });

  ipcMain.handle(IPC.updatesState, () => updater.getState());
  ipcMain.handle(IPC.updatesCheck, () => updater.check());
  ipcMain.handle(IPC.updatesInstall, () => installUpdate());

  ipcMain.handle(IPC.foldersPick, async () => {
    const picked = await pickFolder({ title: '저장소와 견줄 내 폴더' });
    const root = picked.canceled ? undefined : picked.filePaths[0];
    if (!root) return null;
    allowRoot(root);
    return { root, name: path.basename(root) || root };
  });
  ipcMain.handle(IPC.foldersScan, (_e, root: string) => scanFolder(root));
  ipcMain.handle(IPC.foldersRead, (_e, root: string, relativePath: string, offset: number, length: number) =>
    readChunk(root, relativePath, offset, length),
  );
  ipcMain.handle(IPC.foldersSave, (_e, root: string, relativePath: string, url: string) => saveUrl(root, relativePath, url));

  registerTelemetryIpc(ipcMain, () => BrowserWindow.getFocusedWindow() ?? win);
}

app.on('second-instance', (_event, argv) => showWindow(routeFromDeepLink(argv)));

app.on('window-all-closed', () => {
  // 서버가 돌고 있으면 트레이에 남는다.
  if (!host.keepsRunning) void quit();
});

app.on('before-quit', (event) => {
  if (quitting) return;
  event.preventDefault();
  void quit();
});

void app.whenReady().then(() => {
  // 테스트(임시 데이터 폴더)로 띄운 설치본은 OS 에 listup:// 을 등록하지 않는다 — 지워질 실행 파일을 가리키게 된다.
  if (app.isPackaged && !process.env.LISTUP_DESKTOP_USER_DATA) app.setAsDefaultProtocolClient('listup');
  if (!credentialsAvailable()) console.warn('safeStorage 를 쓸 수 없습니다 — 로그인 정보 저장이 동작하지 않습니다.');
  serveWebClient();
  registerIpc();
  createTray();
  host.on('change', (status: HostStatus) => {
    tray?.setContextMenu(trayMenu(status));
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send(IPC.hostChanged, status);
  });
  host.on('notice', ({ title, body }: { title: string; body: string }) => notify(title, body));
  let notifiedVersion: string | null = null;
  updater.onChange((state) => {
    tray?.setContextMenu(trayMenu(host.status(), state));
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send(IPC.updatesChanged, state);
    // 서버 PC 는 창을 닫고 트레이에 둔 채 쓰는 일이 많아 창 안의 제안을 못 본다 — 다 받으면 Windows 알림도 한 번.
    if (state.status === 'ready' && state.version && state.version !== notifiedVersion && Notification.isSupported()) {
      notifiedVersion = state.version;
      const notice = new Notification({
        title: `ListUp v${state.version} 을 받아 두었습니다`,
        body: host.running
          ? '눌러서 다시 시작해 설치하세요. 켜 둔 서버는 설치 뒤 다시 켜집니다. 미뤄도 끝낼 때 설치됩니다.'
          : '눌러서 다시 시작해 설치하세요. 미뤄도 끝낼 때 설치됩니다.',
        icon: paths.icon,
      });
      notice.on('click', () => showWindow());
      notice.show();
    }
  });
  updater.start();

  const hidden = process.argv.includes('--hidden');
  let settings: Settings | null = null;
  let problem: string | null = null;
  try {
    settings = readSettings();
    problem = settingsNotice();
  } catch (err) {
    problem = err instanceof Error ? err.message : String(err);
  }
  // 업데이트를 설치하느라 껐다 켜졌으면(resumeServerAfterUpdate) 그때 켜져 있던 서버를 다시 켠다 — 한 번만.
  const plan = startupPlan({ hidden, settings, problem });
  if (settings?.resumeServerAfterUpdate) rememberSettings({ resumeServerAfterUpdate: false });
  if (plan.start) {
    void host.start().then((status) => {
      // 창 없이 켜졌으면 실패가 어디에도 보이지 않는다.
      if (hidden && status.state === 'error') notify('ListUp 서버를 켜지 못했습니다', status.error ?? '');
    });
  }
  // 창이 있으면 이 PC 서버 화면의 안내(settingsNotice)로 보인다.
  else if (plan.blocked && hidden) notify('ListUp 서버를 켜지 않았습니다', plan.blocked);
  if (!hidden) showWindow(routeFromDeepLink(process.argv));
});
