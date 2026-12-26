const { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, screen, session, shell, Tray } = require('electron');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const readline = require('node:readline');
const providers = require('../vision-providers.json');

const root = path.resolve(__dirname, '..', '..');
const python = path.join(root, '.venv', 'Scripts', 'python.exe');
const bridge = path.join(root, 'app', 'desktop_bridge.py');
const page = path.join(root, 'app', 'dist', 'index.html');
const pageUrl = pathToFileURL(page).href;
let window;
let running = null;
let confirming = false;
let approvalDialog = null;
let tray;
let returnToWindow = false;
let hud;
let hudStage = 'Freefall is working';
let shortcutReady = false;
let quitRequested = false;

function spawnBridge(request, onEvent, keepOpen = false) {
  if (!existsSync(python) || !existsSync(bridge)) throw new Error('Freefall’s Python environment is missing.');
  const process = spawn(python, ['-u', bridge], { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const reader = readline.createInterface({ input: process.stdout, crlfDelay: Infinity });
  reader.on('line', line => {
    try { onEvent(JSON.parse(line)); }
    catch { onEvent({ event: 'error', message: 'Unexpected response from the local brain.' }); }
  });
  // Python diagnostics are deliberately not forwarded verbatim to the renderer.
  process.stderr.resume();
  process.stdin.on('error', () => {});
  process.stdin.write(JSON.stringify(request) + '\n');
  if (!keepOpen) process.stdin.end();
  return process;
}

function once(request) {
  return new Promise((resolve, reject) => {
    let result, error;
    const child = spawnBridge(request, event => {
      if (event.event === 'result') result = event;
      else if (event.event === 'error') error = event.message;
    });
    child.on('error', () => reject(new Error('Could not start the local Python service.')));
    child.on('close', code => {
      if (error || code !== 0 || !result) reject(new Error(error || 'The local Python service failed.'));
      else resolve(result);
    });
  });
}

function sendEvent(event) {
  if (window && !window.isDestroyed()) window.webContents.send('freefall:run-event', event);
  if (event.event === 'stage') updateHud(event.message);
}

function updateHud(stage) {
  hudStage = stage;
  if (hud && !hud.isDestroyed()) hud.webContents.send('freefall:hud-stage', stage);
}

function showHud() {
  if (hud && !hud.isDestroyed()) return;
  const area = screen.getPrimaryDisplay().workArea;
  hud = new BrowserWindow({ width: 292, height: 62, x: area.x + area.width - 312, y: area.y + 16,
    frame: false, alwaysOnTop: true, focusable: false, resizable: false, skipTaskbar: true, show: false,
    backgroundColor: '#192219', webPreferences: { preload: path.join(__dirname, 'hud-preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true } });
  hud.setContentProtection(true);
  hud.setIgnoreMouseEvents(true);
  hud.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  hud.webContents.on('will-navigate', event => event.preventDefault());
  hud.webContents.once('did-finish-load', () => { if (hud && !hud.isDestroyed()) { updateHud(hudStage); hud.showInactive(); } });
  hud.loadFile(path.join(root, 'app', 'dist', 'hud.html'));
}

function closeHud() {
  if (hud && !hud.isDestroyed()) hud.destroy();
  hud = null;
}

function validated(handler) {
  return (event, ...args) => {
    if (!window || event.sender !== window.webContents || event.senderFrame?.url !== pageUrl ||
        event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('Unexpected desktop request.');
    }
    return handler(...args);
  };
}

function providerId(id) {
  if (typeof id !== 'string' || !Object.hasOwn(providers, id)) throw new Error('Choose a supported vision provider.');
  return id;
}

async function consentFor(request) {
  const scope = request.kind === 'verify' ? 'the harmless Freefall test window' : 'your entire primary display';
  const drive = request.mode === 'drive';
  const provider = providers[request.provider];
  const recipient = provider.credential
    ? `${provider.name} (${new URL(provider.endpoint).hostname})`
    : 'Ollama on this computer (127.0.0.1)';
  const desktopDetails = ['task', 'watch'].includes(request.kind) ? ', your open app names, and the active window title' : '';
  const hostedScreen = provider.credential && desktopDetails
    ? ' Close any documents or windows with sensitive information before sharing.' : '';
  const watch = request.kind === 'watch';
  const result = await dialog.showMessageBox(window, {
    type: 'question', title: drive ? 'Allow Freefall to use your computer?' : 'Allow screen sharing?',
    message: drive ? 'Let Freefall click and type for this task?' : watch ? 'Let Freefall watch and narrate what you are doing?' : `Share ${scope}?`,
    detail: `Freefall will send screenshots of ${scope}${desktopDetails}, and your task text to ${recipient}.${hostedScreen} ${drive ? 'It may move the pointer, click, type and navigate between apps. Risky actions require a separate confirmation.' : watch ? 'It will only watch and narrate what you are doing, and will post no mouse or keyboard actions.' : 'It will only answer your question and will post no mouse or keyboard actions.'} Password-manager masking and the local safety checker stay on. Press Esc twice or Ctrl+Shift+Space to stop.`,
    buttons: ['Cancel', 'Allow and run'], defaultId: 0, cancelId: 0, noLink: true,
  });
  return result.response === 1;
}

function showWindow() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function openOrStop() {
  if (running) { returnToWindow = true; stopRun(); }
  else showWindow();
}

function stopRun() {
  approvalDialog?.abort();
  if (running && !running.stdin.destroyed && !running.stdin.writableEnded) {
    updateHud('Stopping safely…');
    running.stdin.end();
  }
}

function updateTray() {
  if (!tray) return;
  tray.setToolTip(running ? 'Freefall is working. Esc twice to stop.' : 'Freefall — Ctrl+Shift+Space');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Freefall', click: openOrStop },
    { label: 'Stop task', enabled: Boolean(running), click: stopRun },
    { type: 'separator' },
    { label: 'Quit', click: () => { stopRun(); app.quit(); } },
  ]));
}

async function confirmAction(child, event) {
  if (child !== running || approvalDialog || typeof event.confirm_id !== 'string' || !event.confirm_id) return;
  const abort = new AbortController();
  approvalDialog = abort;
  updateHud('Waiting for your approval');
  let approved = false;
  try {
    const seconds = Math.max(0, Math.min(50, Number(event.seconds) || 0));
    const timeout = setTimeout(() => abort.abort(), seconds * 1000);
    try {
      const result = await dialog.showMessageBox({
        type: 'warning', title: 'Freefall needs your approval', message: 'Allow this action?',
        detail: String(event.summary || 'Freefall requested confirmation.').slice(0, 600),
        buttons: ['Deny', 'Allow once'], defaultId: 0, cancelId: 0, noLink: true, signal: abort.signal,
      });
      approved = result.response === 1 && !abort.signal.aborted;
    } finally { clearTimeout(timeout); }
  } catch { /* Timeout or closed dialog is a denial. */ }
  finally {
    approvalDialog = null;
    if (running === child && !child.stdin.destroyed && !child.stdin.writableEnded) {
      child.stdin.write(JSON.stringify({ confirm_id: event.confirm_id, approved }) + '\n');
    }
  }
}

async function startRun(input) {
  if (running || confirming) throw new Error('A task is already running.');
  if (!input || !['task', 'verify', 'demo', 'watch'].includes(input.kind)) throw new Error('Choose a valid task.');
  const request = { action: 'run', kind: input.kind };
  if (input.kind === 'watch') {
    // Watch only narrates: dry-run, bounded session length.
    request.mode = 'dry-run';
    request.seconds = 1800;
  }
  if (input.kind === 'task') {
    if (typeof input.task !== 'string' || !input.task.trim() || input.task.length > 4000) {
      throw new Error('Enter a task of 1–4000 characters.');
    }
    if (!['dry-run', 'drive'].includes(input.mode)) throw new Error('Choose Ask or Do it.');
    request.mode = input.mode;
    request.task = input.task.trim();
  }
  confirming = true;
  try {
    if (request.kind !== 'demo') {
      request.provider = providerId(input.provider);
      const status = await once({
        action: 'status', provider: request.provider, task: request.task, mode: request.mode,
      });
      if (!status.configured) throw new Error(status.issue || `Add your ${providers[request.provider].name} key in Settings first.`);
      if (request.kind === 'task' && status.mode === 'dry-run') request.mode = 'dry-run';
      if (!await consentFor(request)) return { started: false };
      request.consent = true;
      request.control_consent = request.mode === 'drive';
    }
    returnToWindow = request.kind === 'task';
    if (request.kind !== 'demo') window.setContentProtection(true);
    if (returnToWindow) { window.hide(); updateHud('Starting Freefall'); showHud(); }
    let finished = false;
    const child = spawnBridge(request, event => {
      if (event.event === 'confirm') { confirmAction(child, event); return; }
      if (event.event === 'done' || event.event === 'error') {
        finished = true;
        approvalDialog?.abort();
        child.stdin.end();
      }
      sendEvent(event);
    }, true);
    running = child;
    updateTray();
    child.on('error', () => {
      if (!finished) sendEvent({ event: 'error', message: 'Could not start the Freefall task.' });
      finished = true;
    });
    child.on('close', () => {
      if (running === child) running = null;
      approvalDialog?.abort();
      if (!finished) sendEvent({ event: 'error', message: 'The local task process exited unexpectedly.' });
      sendEvent({ event: 'idle' });
      updateTray();
      closeHud();
      window?.setContentProtection(false);
      if (quitRequested) { app.quit(); return; }
      if (returnToWindow) showWindow();
      returnToWindow = false;
    });
    return { started: true, mode: request.mode };
  } catch (error) {
    if (!running) window?.setContentProtection(false);
    if (returnToWindow && !running) { closeHud(); showWindow(); }
    returnToWindow = false;
    throw error;
  } finally { confirming = false; }
}

function registerIpc() {
  ipcMain.handle('freefall:status', validated(async provider => ({
    ...await once({ action: 'status', provider: providerId(provider) }), shortcutReady
  })));
  ipcMain.handle('freefall:diagnose', validated(provider => {
    if (running || confirming) throw new Error('Finish the current task first.');
    return once({ action: 'diagnose', provider: providerId(provider) });
  }));
  ipcMain.handle('freefall:dictate', validated(() => {
    if (running || confirming) throw new Error('Finish the current task first.');
    return once({ action: 'dictate' });
  }));
  ipcMain.handle('freefall:save-key', validated((provider, key) => {
    if (typeof key !== 'string' || key.length > 1024) throw new Error('Enter a valid key.');
    return once({ action: 'save-key', provider: providerId(provider), key });
  }));
  ipcMain.handle('freefall:start', validated(startRun));
  ipcMain.handle('freefall:stop', validated(stopRun));
  ipcMain.handle('freefall:provider-key', validated(provider => {
    const url = providers[providerId(provider)].keyUrl;
    if (url) return shell.openExternal(url);
  }));
  ipcMain.handle('freefall:answer-link', validated(href => {
    const url = typeof href === 'string' && href.length <= 4096 ? URL.parse(href) : null;
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('This link can’t be opened.');
    }
    return shell.openExternal(url.href);
  }));
}

function openWindow() {
  window = new BrowserWindow({
    width: 980, height: 750, minWidth: 690, minHeight: 540, show: false,
    backgroundColor: '#101411', title: 'Freefall', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false,
      contextIsolation: true, sandbox: true, webSecurity: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== pageUrl) event.preventDefault(); });
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => { stopRun(); window = null; });
  window.loadFile(page);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.setName('Freefall');
  app.on('second-instance', openOrStop);
  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    registerIpc();
    openWindow();
    const logo = nativeImage.createFromPath(path.join(root, 'assets', 'freefall-logo-dark.png')).resize({ width: 24, height: 24 });
    tray = new Tray(logo);
    tray.on('click', openOrStop);
    updateTray();
    shortcutReady = globalShortcut.register('Ctrl+Shift+Space', () => { if (running) stopRun(); else showWindow(); });
  });
  app.on('before-quit', event => {
    if (running) {
      event.preventDefault();
      quitRequested = true;
      stopRun();
      return;
    }
    closeHud();
    globalShortcut.unregisterAll();
  });
  app.on('window-all-closed', () => app.quit());
}
