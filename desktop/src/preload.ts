import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge, DesktopUpdateState, HostStatus } from '@listup/shared';
import { IPC } from './protocol.ts';

/** 창(앱 웹 빌드)에 `window.listupDesktop` 을 넣는다. 계약은 shared 의 DesktopBridge. */
const bridge: DesktopBridge = {
  version: process.env.LISTUP_DESKTOP_VERSION ?? '0.0.0',
  credentials: {
    get: (key) => ipcRenderer.invoke(IPC.credentialsGet, key),
    set: (key, value) => ipcRenderer.invoke(IPC.credentialsSet, key, value),
    remove: (key) => ipcRenderer.invoke(IPC.credentialsRemove, key),
  },
  host: {
    getStatus: () => ipcRenderer.invoke(IPC.hostStatus),
    subscribe(listener) {
      const handler = (_event: unknown, status: HostStatus) => listener(status);
      ipcRenderer.on(IPC.hostChanged, handler);
      return () => {
        ipcRenderer.removeListener(IPC.hostChanged, handler);
      };
    },
    start: () => ipcRenderer.invoke(IPC.hostStart),
    stop: () => ipcRenderer.invoke(IPC.hostStop),
    update: (patch) => ipcRenderer.invoke(IPC.hostUpdate, patch),
    inspectTools: () => ipcRenderer.invoke(IPC.hostTools),
    issueResetCode: (email) => ipcRenderer.invoke(IPC.hostResetCode, email),
    findUsers: (query) => ipcRenderer.invoke(IPC.hostFindUsers, query),
    backup: () => ipcRenderer.invoke(IPC.hostBackup),
    chooseDataFolder: () => ipcRenderer.invoke(IPC.hostChooseData),
    openDataFolder: () => ipcRenderer.invoke(IPC.hostOpenData),
    logs: () => ipcRenderer.invoke(IPC.hostLogs),
    openLogFolder: () => ipcRenderer.invoke(IPC.hostOpenLogs),
  },
  updates: {
    getState: () => ipcRenderer.invoke(IPC.updatesState),
    subscribe(listener) {
      const handler = (_event: unknown, state: DesktopUpdateState) => listener(state);
      ipcRenderer.on(IPC.updatesChanged, handler);
      return () => {
        ipcRenderer.removeListener(IPC.updatesChanged, handler);
      };
    },
    check: () => ipcRenderer.invoke(IPC.updatesCheck),
    install: () => ipcRenderer.invoke(IPC.updatesInstall),
  },
  folders: {
    pick: () => ipcRenderer.invoke(IPC.foldersPick),
    scan: (root) => ipcRenderer.invoke(IPC.foldersScan, root),
    read: (root, relativePath, offset, length) => ipcRenderer.invoke(IPC.foldersRead, root, relativePath, offset, length),
    save: (root, relativePath, url) => ipcRenderer.invoke(IPC.foldersSave, root, relativePath, url),
  },
  telemetry: {
    systemInfo: () => ipcRenderer.invoke(IPC.telemetrySystem),
    memoryMb: () => ipcRenderer.invoke(IPC.telemetryMemory),
    read: (name) => ipcRenderer.invoke(IPC.telemetryRead, name),
    write: (name, text) => ipcRenderer.invoke(IPC.telemetryWrite, name, text),
    append: (name, text, header) => ipcRenderer.invoke(IPC.telemetryAppend, name, text, header),
    remove: (name) => ipcRenderer.invoke(IPC.telemetryRemove, name),
    // 창이 닫히기 직전이라 기다려야 한다 — main 이 붙이고 지울 때까지 동기로.
    finishSync(appends) {
      ipcRenderer.sendSync(IPC.telemetryFinish, appends);
    },
    folder: () => ipcRenderer.invoke(IPC.telemetryFolder),
    exportFiles: () => ipcRenderer.invoke(IPC.telemetryExport),
    openFolder: () => ipcRenderer.invoke(IPC.telemetryOpenFolder),
    debugCrash() {
      ipcRenderer.send(IPC.telemetryDebugCrash);
    },
  },
  onNavigate(listener) {
    const handler = (_event: unknown, route: string) => listener(route);
    ipcRenderer.on(IPC.navigate, handler);
    ipcRenderer.send(IPC.navigationReady, true);
    return () => {
      ipcRenderer.send(IPC.navigationReady, false);
      ipcRenderer.removeListener(IPC.navigate, handler);
    };
  },
};

contextBridge.exposeInMainWorld('listupDesktop', bridge);
