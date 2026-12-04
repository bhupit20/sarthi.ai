import {
  app,
  BrowserWindow,
  net,
  Notification,
  protocol,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  powerSaveBlocker,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
  type BrowserWindowConstructorOptions,
} from 'electron';
import { existsSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ProviderId } from '../core/shared/types';
import { CHANNELS, type CopilotAction, type Shortcut } from '../shared/api';
import { toWire } from '../shared/wire';
import { AiService, TEST_IMAGE, fakeProviders } from './ai';
import { extractWordText } from './extract';
import { CallWatcher } from './calls';
import { CrashReloader, MeetingAwake } from './resilience';
import { macVoice, silentVoice, Speaker } from './speech';
import { KeyStore, type Cipher } from './secrets';
import { ApprovedFolders, githubBranches, githubRepos, githubUser, readFolder, readGitHub, readZip, type ReadSummary } from './projects';
import type { ExcludeRules } from '../core/project/files';

const TEST = process.env.SARTHI_TEST === '1';
if (process.env.SARTHI_USER_DATA) app.setPath('userData', process.env.SARTHI_USER_DATA);
process.env.SARTHI_VERSION = app.getVersion();

/** In automated tests on Linux there is no keyring; a reversible stand-in is used. */
const testCipher: Cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
};

let dashboard: BrowserWindow | null = null;
let copilot: BrowserWindow | null = null;

/** Widest screenshot sent to a provider: enough to read text, small enough to send quickly. */
const SCREENSHOT_MAX_WIDTH = 1920;

/**
 * One screenshot of the display the mouse is on, only when the owner asks.
 * The copilot is hidden while it is taken so it does not cover what they
 * want to ask about. The picture is returned to the window and never saved.
 */
async function captureScreen(): Promise<{ image?: string; width?: number; height?: number; error?: string }> {
  if (TEST) return { image: TEST_IMAGE, width: 64, height: 64 };
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
    return {
      error: 'SARTHI is not allowed to see your screen. In System Settings → Privacy & Security → Screen & System Audio Recording, turn SARTHI on, then quit and reopen it.',
    };
  }
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const scale = Math.min(display.scaleFactor, SCREENSHOT_MAX_WIDTH / display.size.width);
  const size = { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) };
  const hidden = copilot?.isVisible() ? copilot : null;
  try {
    if (hidden) {
      hidden.hide();
      await new Promise((r) => setTimeout(r, 250));
    }
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
    if (!source || source.thumbnail.isEmpty()) return { error: 'The screenshot came back empty. Check that SARTHI is allowed to record the screen.' };
    const jpeg = source.thumbnail.toJPEG(80);
    const { width, height } = source.thumbnail.getSize();
    return { image: `data:image/jpeg;base64,${jpeg.toString('base64')}`, width, height };
  } catch {
    return { error: 'SARTHI could not take a screenshot.' };
  } finally {
    hidden?.showInactive();
  }
}
let quitting = false;

/**
 * Pages load from sarthi://app/… rather than file://, so the speech worker,
 * WebAssembly and the model cache get a proper secure origin.
 */
protocol.registerSchemesAsPrivileged([
  { scheme: 'sarthi', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);
const RENDERER_DIR = join(__dirname, '..', 'renderer');
const renderer = (file: string) => `sarthi://app/${file}`;
const preload = join(__dirname, '..', 'preload', 'index.js');

const BASE: BrowserWindowConstructorOptions = {
  show: false,
  backgroundColor: '#f3efe4',
  webPreferences: { preload, contextIsolation: true, sandbox: false, nodeIntegration: false, backgroundThrottling: false },
};

/** A crashed or killed window is loaded again (a live session can then be resumed from Home). */
function reloadOnCrash(win: BrowserWindow, name: string): void {
  const reloader = new CrashReloader();
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[sarthi] ${name} renderer gone: ${details.reason} (exit ${details.exitCode})`);
    if (name === 'dashboard') awake.set(false);
    if (!quitting && !win.isDestroyed() && reloader.shouldReload(details.reason)) setTimeout(() => !win.isDestroyed() && win.webContents.reload(), 1000);
  });
}

/** macOS must not suspend SARTHI (App Nap) while a meeting is live. */
const awake = new MeetingAwake(powerSaveBlocker);

function createDashboard(): BrowserWindow {
  const win = new BrowserWindow({
    ...BASE,
    width: 1240,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    title: 'SARTHI.AI',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
  });
  // Keep SARTHI out of screen recordings and shares where macOS allows it.
  win.setContentProtection(true);
  void win.loadURL(renderer('dashboard.html'));
  reloadOnCrash(win, 'dashboard');
  win.once('ready-to-show', () => win.show());
  // Closing the dashboard hides it: a live session keeps running.
  win.on('close', (event) => {
    if (!quitting && process.platform === 'darwin') {
      event.preventDefault();
      win.hide();
    }
  });
  return win;
}

function createCopilot(): BrowserWindow {
  const area = screen.getPrimaryDisplay().workArea;
  const width = 400;
  const height = Math.min(660, area.height - 40);
  const win = new BrowserWindow({
    ...BASE,
    width,
    height,
    minWidth: 320,
    minHeight: 360,
    x: area.x + area.width - width - 20,
    y: area.y + 20,
    frame: false,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: false,
    title: 'SARTHI copilot',
    backgroundColor: '#fbf8f0',
  });
  win.setAlwaysOnTop(true, 'floating');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setContentProtection(true);
  void win.loadURL(renderer('copilot.html'));
  reloadOnCrash(win, 'copilot');
  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  return win;
}

function showCopilot(): void {
  copilot ??= createCopilot();
  copilot.showInactive();
}

function sendShortcut(shortcut: Shortcut): void {
  dashboard?.webContents.send(CHANNELS.shortcut, shortcut);
}

async function permissionStatus() {
  if (process.platform !== 'darwin') return { microphone: 'granted', screen: 'granted' };
  return {
    microphone: systemPreferences.getMediaAccessStatus('microphone'),
    screen: systemPreferences.getMediaAccessStatus('screen'),
  };
}

app.whenReady().then(() => {
  protocol.handle('sarthi', (request) => {
    const path = decodeURIComponent(new URL(request.url).pathname).replace(/^\/+/, '');
    if (TEST && path === '__test__/call.wav' && process.env.SARTHI_TEST_CALL_AUDIO) {
      return net.fetch(pathToFileURL(process.env.SARTHI_TEST_CALL_AUDIO).href);
    }
    if (TEST && path === '__test__/voice.wav' && process.env.SARTHI_TEST_VOICE_AUDIO) {
      return net.fetch(pathToFileURL(process.env.SARTHI_TEST_VOICE_AUDIO).href);
    }
    if (TEST && path.startsWith('__models__/') && process.env.SARTHI_TEST_MODELS) {
      const model = join(process.env.SARTHI_TEST_MODELS, path.slice('__models__/'.length));
      // The speech library asks for optional files and expects a 404 when one is absent.
      if (!existsSync(model)) return new Response('Not found', { status: 404 });
      return net.fetch(pathToFileURL(model).href);
    }
    const file = normalize(join(RENDERER_DIR, path));
    if (!file.startsWith(RENDERER_DIR + sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).href);
  });

  const keys = new KeyStore(join(app.getPath('userData'), 'keys.json'), TEST ? testCipher : safeStorage);
  const ai = new AiService(keys, TEST ? fakeProviders() : undefined, {
    // Chromium's network stack keeps connections (and HTTP/2) open between
    // replies, so each reply skips the TCP and TLS handshake.
    fetchFn: ((input: string | URL | Request, init?: RequestInit) => net.fetch(input as string, init)) as typeof fetch,
    preconnect: (url) => session.defaultSession.preconnect({ url, numSockets: 1 }),
  });

  // Hearing the call: the dashboard asks for display media, and gets the
  // system audio ("loopback") of the whole Mac. The video track is dropped.
  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      desktopCapturer
        .getSources({ types: ['screen'] })
        .then((sources) => callback(sources[0] ? { video: sources[0], audio: 'loopback' } : {}))
        .catch(() => callback({}));
    },
    { useSystemPicker: false },
  );
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(['media', 'display-capture', 'clipboard-sanitized-write'].includes(permission));
  });

  ipcMain.handle(CHANNELS.keysStatus, () => keys.status());
  ipcMain.handle(CHANNELS.keysSet, (_e, provider: ProviderId, key: string) => {
    try {
      keys.set(provider, key);
      return null;
    } catch (error) {
      return toWire(error);
    }
  });
  ipcMain.on(CHANNELS.aiStart, (event, id, job, request, settings) => ai.start(event.sender, id, job, request, settings));
  ipcMain.on(CHANNELS.aiCancel, (_e, id: string) => ai.cancel(id));
  ipcMain.on(CHANNELS.aiWarm, (_e, job, settings) => ai.warm(job, settings));
  ipcMain.handle(CHANNELS.aiTest, (_e, provider: ProviderId, model: string, withImage?: boolean) => ai.test(provider, model, withImage === true));
  ipcMain.handle(CHANNELS.screenCapture, () => captureScreen());

  // Call detection: reads window titles (with Screen Recording) and app names
  // on this Mac, and tells the dashboard when a call starts or ends.
  const calls = new CallWatcher({
    windowTitles: async () => {
      if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') return [];
      const windows = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
      return windows.map((w) => w.name);
    },
    onChange: (call) => dashboard?.webContents.send(CHANNELS.callsState, call),
    testTitlesFile: TEST ? process.env.SARTHI_TEST_CALL_TITLES : undefined,
    pollMs: TEST ? 1000 : undefined,
  });
  ipcMain.on(CHANNELS.callsWatch, (_e, enabled: unknown) => calls.setEnabled(enabled === true));
  ipcMain.on(CHANNELS.callsNotify, (_e, title: unknown, body: unknown) => {
    if (TEST || !Notification.isSupported()) return;
    const note = new Notification({ title: String(title).slice(0, 120), body: String(body).slice(0, 300) });
    note.on('click', () => {
      dashboard?.show();
      dashboard?.focus();
    });
    note.show();
  });
  // Read-aloud with the Mac's own voice; both windows hear what is being read.
  const speaker = new Speaker(TEST ? silentVoice(1500) : macVoice, (state) => {
    dashboard?.webContents.send(CHANNELS.speechState, state);
    copilot?.webContents.send(CHANNELS.speechState, state);
  });
  ipcMain.on(CHANNELS.speechSay, (_e, text: unknown, rate: unknown) => {
    if (process.platform === 'darwin' || TEST) speaker.say(String(text ?? ''), Number(rate));
  });
  ipcMain.on(CHANNELS.speechStop, () => speaker.stop());
  app.on('before-quit', () => speaker.stop());
  // Projects: reading code from a folder the owner chose, a ZIP or GitHub.
  // Only paths picked in a macOS dialog can be read; the GitHub token never
  // leaves this process.
  const approved = new ApprovedFolders(join(app.getPath('userData'), 'approved-folders.json'));
  const pickedZips = new Set<string>();
  const github = new KeyStore<'github'>(join(app.getPath('userData'), 'github.json'), TEST ? testCipher : safeStorage, ['github']);
  const githubOptions = () => ({ token: github.get('github'), fetchFn: net.fetch.bind(net) as unknown as typeof fetch });
  const readJobs = new Map<string, AbortController>();
  const failure = (error: unknown) => ({ error: error instanceof Error ? error.message : 'Something went wrong.' });
  const cleanRules = (rules: unknown): ExcludeRules => {
    const r = (rules ?? {}) as Partial<ExcludeRules>;
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 200) : []);
    return { dirs: list(r.dirs), patterns: list(r.patterns) };
  };

  ipcMain.handle(CHANNELS.projectsPickFolder, async () => {
    const chosen = TEST
      ? process.env.SARTHI_TEST_PROJECT_DIR
      : (await dialog.showOpenDialog({ title: 'Choose the project folder', properties: ['openDirectory'], buttonLabel: 'Use this folder' })).filePaths[0];
    if (!chosen) return null;
    approved.add(chosen);
    return { path: chosen };
  });
  ipcMain.handle(CHANNELS.projectsPickZip, async () => {
    const chosen = TEST
      ? process.env.SARTHI_TEST_PROJECT_ZIP
      : (await dialog.showOpenDialog({ title: 'Choose the project ZIP', properties: ['openFile'], filters: [{ name: 'ZIP archive', extensions: ['zip'] }] })).filePaths[0];
    if (!chosen) return null;
    pickedZips.add(chosen);
    return { path: chosen, name: chosen.split('/').pop() ?? 'project.zip' };
  });
  ipcMain.handle(CHANNELS.projectsRead, async (event, jobId: unknown, source: unknown, rules: unknown) => {
    const id = String(jobId);
    const src = (source ?? {}) as { kind?: string; path?: string; repo?: string; branch?: string };
    const abort = new AbortController();
    readJobs.set(id, abort);
    const onBatch = (files: unknown[]) => event.sender.send(CHANNELS.projectsBatch, { jobId: id, files });
    try {
      let summary: ReadSummary;
      if (src.kind === 'folder' && src.path && approved.allows(src.path)) summary = await readFolder(src.path, cleanRules(rules), onBatch, abort.signal);
      else if (src.kind === 'zip' && src.path && pickedZips.has(src.path)) summary = await readZip(src.path, cleanRules(rules), onBatch, abort.signal);
      else if (src.kind === 'github' && src.repo && src.branch) {
        if (!github.get('github')) throw new Error('Connect GitHub first: paste a read-only token in Projects.');
        summary = await readGitHub(src.repo, src.branch, cleanRules(rules), onBatch, githubOptions(), abort.signal);
      } else if (src.kind === 'folder' || src.kind === 'zip') {
        throw new Error('Choose the folder or ZIP again, so SARTHI is allowed to read it.');
      } else throw new Error('Unknown project source.');
      return { summary };
    } catch (error) {
      return failure(error);
    } finally {
      readJobs.delete(id);
    }
  });
  ipcMain.on(CHANNELS.projectsCancel, (_e, jobId: unknown) => readJobs.get(String(jobId))?.abort());
  ipcMain.handle(CHANNELS.githubStatus, async () => {
    if (!github.get('github')) return { connected: false };
    try {
      return { connected: true, login: await githubUser(githubOptions()) };
    } catch (error) {
      return { connected: true, ...failure(error) };
    }
  });
  ipcMain.handle(CHANNELS.githubSetToken, async (_e, token: unknown) => {
    const value = String(token ?? '').trim();
    if (!value) {
      github.set('github', '');
      return { connected: false };
    }
    try {
      const login = await githubUser({ token: value, fetchFn: githubOptions().fetchFn });
      github.set('github', value);
      return { connected: true, login };
    } catch (error) {
      return failure(error);
    }
  });
  ipcMain.handle(CHANNELS.githubRepos, async () => {
    try {
      return { repos: await githubRepos(githubOptions()) };
    } catch (error) {
      return failure(error);
    }
  });
  ipcMain.handle(CHANNELS.githubBranches, async (_e, repo: unknown) => {
    try {
      return { branches: await githubBranches(String(repo), githubOptions()) };
    } catch (error) {
      return failure(error);
    }
  });
  // Only a mailto: link built here, from text: the window cannot open other links this way.
  ipcMain.on(CHANNELS.mailCompose, (_e, subject: unknown, body: unknown) => {
    const text = (v: unknown, max: number) => String(v ?? '').slice(0, max);
    const url = `mailto:?subject=${encodeURIComponent(text(subject, 300))}&body=${encodeURIComponent(text(body, 8000))}`;
    if (!TEST) void shell.openExternal(url);
  });
  ipcMain.handle(CHANNELS.aiModels, (_e, provider: ProviderId) => ai.models(provider));
  ipcMain.handle(CHANNELS.docsExtract, async (_e, name: string, data: ArrayBuffer) => {
    try {
      return { text: await extractWordText(String(name), new Uint8Array(data)) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'SARTHI could not read this file.' };
    }
  });

  ipcMain.on(CHANNELS.copilotShow, () => showCopilot());
  ipcMain.on(CHANNELS.copilotHide, () => copilot?.hide());
  ipcMain.on(CHANNELS.copilotToggle, () => (copilot?.isVisible() ? copilot.hide() : showCopilot()));
  ipcMain.on(CHANNELS.copilotPublish, (_e, state) => {
    awake.update(state);
    copilot?.webContents.send(CHANNELS.copilotState, state);
  });
  ipcMain.on(CHANNELS.copilotAct, (_e, action: CopilotAction) => {
    if (action.type === 'openDashboard') {
      dashboard?.show();
      dashboard?.focus();
      return;
    }
    dashboard?.webContents.send(CHANNELS.copilotAction, action);
  });

  ipcMain.handle(CHANNELS.permStatus, () => permissionStatus());
  ipcMain.handle(CHANNELS.permMic, () =>
    process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : Promise.resolve(true),
  );
  ipcMain.on(CHANNELS.permOpen, (_e, kind: 'microphone' | 'screen') => {
    const pane = kind === 'microphone' ? 'Privacy_Microphone' : 'Privacy_ScreenCapture';
    const open = () => void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`);
    // macOS lists an app under Screen & System Audio Recording only after it has
    // asked to capture once, so ask first (this shows the macOS prompt), then open the page.
    if (kind === 'screen' && process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
      desktopCapturer
        .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
        .catch(() => [])
        .finally(open);
      return;
    }
    open();
  });

  dashboard = createDashboard();
  copilot = createCopilot();

  if (!TEST) {
    globalShortcut.register('CommandOrControl+Shift+Space', () =>
      copilot?.isVisible() ? copilot.hide() : showCopilot(),
    );
    globalShortcut.register('CommandOrControl+Shift+Enter', () => sendShortcut('suggest'));
  }

  app.on('activate', () => dashboard?.show());
});

app.on('before-quit', () => {
  quitting = true;
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
