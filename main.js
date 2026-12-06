const { app, BrowserWindow, ipcMain, Notification, Menu, Tray, nativeImage } = require('electron');
const path = require('path');
const { execFile } = require('child_process');
const { autoUpdater } = require('electron-updater');

let mainWindow = null;
let tray = null;
let isQuitting = false;
let cachedTasks = [];
const lastNotifiedMap = new Map();

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 760,
    minHeight: 540,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    backgroundColor: '#fafafc',
    vibrancy: 'under-window',
    visualEffectState: 'active',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Keep running in macOS background so reminders still fire when window is closed
  mainWindow.on('close', (event) => {
    if (!isQuitting && process.platform === 'darwin') {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function createTray() {
  // Minimalist 16x16 monochrome template dot icon for macOS menu bar
  const svgIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18"><circle cx="9" cy="9" r="6" fill="none" stroke="black" stroke-width="2"/><circle cx="9" cy="9" r="2.2" fill="black"/></svg>`;
  const img = nativeImage.createFromDataURL('data:image/svg+xml;base64,' + Buffer.from(svgIcon).toString('base64'));
  img.setTemplateImage(true);

  tray = new Tray(img);
  tray.setToolTip('PulseDDL');
  const contextMenu = Menu.buildFromTemplate([
    { label: '打开 PulseDDL', click: () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } } },
    { label: '检查更新', click: () => checkForUpdatesManual() },
    { type: 'separator' },
    { label: '退出 PulseDDL', click: () => { isQuitting = true; app.quit(); } }
  ]);
  tray.setContextMenu(contextMenu);
  tray.on('click', () => {
    if (mainWindow) {
      mainWindow.isVisible() ? mainWindow.focus() : mainWindow.show();
    }
  });
}

// ==================== NATIVE MACOS NOTIFICATIONS ====================
function showNativeNotification({ title, body }) {
  if (!Notification.isSupported()) return false;
  const notif = new Notification({
    title: title || 'PulseDDL 提醒',
    body: body || '',
    silent: false
  });
  notif.on('click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
  notif.show();
  return true;
}

// Background Reminder Scheduler (checks every 60 seconds)
function runReminderCheck() {
  const now = Date.now();
  for (const task of cachedTasks) {
    if (task.completed || !task.dueDate) continue;
    const dueStr = task.dueTime ? `${task.dueDate}T${task.dueTime}:00` : `${task.dueDate}T23:59:00`;
    const dueMs = new Date(dueStr).getTime();
    if (Number.isNaN(dueMs)) continue;

    const leadMs = (Number(task.reminderLeadHours) || 24) * 3600 * 1000;
    const intervalMs = (Number(task.reminderIntervalHours) || 0) * 3600 * 1000;
    const startRemindMs = dueMs - leadMs;

    if (now >= startRemindMs && now <= dueMs + 3600 * 1000) {
      const lastFired = lastNotifiedMap.get(task.id) || 0;
      const shouldFire = lastFired === 0 || (intervalMs > 0 && now - lastFired >= intervalMs);
      if (shouldFire) {
        const hoursLeft = Math.max(0, Math.round((dueMs - now) / 3600000));
        const timeHint = hoursLeft >= 24 ? `剩约 ${Math.round(hoursLeft / 24)} 天` : `剩约 ${hoursLeft} 小时`;
        showNativeNotification({
          title: `DDL 提醒：${task.title}`,
          body: `截止 ${task.dueDate}${task.dueTime ? ' ' + task.dueTime : ''}（${timeHint}）`
        });
        lastNotifiedMap.set(task.id, now);
      }
    }
  }
}

// ==================== APPLE CALENDAR SYNC (APPLESCRIPT) ====================
function escapeAppleScript(str) {
  return String(str || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');
}

function syncTasksToAppleCalendar(tasks) {
  return new Promise((resolve) => {
    if (process.platform !== 'darwin') {
      return resolve({ ok: false, message: '仅支持 macOS 系统日历' });
    }

    const activeTasks = (tasks || []).filter((t) => !t.completed && t.dueDate);
    const lines = [
      'tell application "Calendar"',
      '  set calName to "PulseDDL"',
      '  if not (exists calendar calName) then',
      '    make new calendar with properties {name:calName}',
      '  end if',
      '  tell calendar calName',
      '    delete (every event whose description contains "[PulseDDL]")'
    ];

    for (const t of activeTasks) {
      const [y, m, d] = t.dueDate.split('-').map(Number);
      const summary = escapeAppleScript(t.title);
      const desc = escapeAppleScript(`[PulseDDL] ${t.notes || ''}`.trim());
      const hasTime = Boolean(t.dueTime && /^\d{2}:\d{2}$/.test(t.dueTime));
      const [hh, mm] = hasTime ? t.dueTime.split(':').map(Number) : [9, 0];

      lines.push('    set startDate to current date');
      lines.push(`    set year of startDate to ${y}`);
      lines.push(`    set month of startDate to ${m}`);
      lines.push(`    set day of startDate to ${d}`);
      lines.push(`    set hours of startDate to ${hh}`);
      lines.push(`    set minutes of startDate to ${mm}`);
      lines.push('    set seconds of startDate to 0');
      lines.push('    set endDate to startDate + (1 * hours)');
      lines.push(
        `    make new event with properties {summary:"${summary}", start date:startDate, end date:endDate, allday event:${!hasTime}, description:"${desc}"}`
      );
    }

    lines.push('  end tell');
    lines.push('end tell');

    execFile('osascript', ['-e', lines.join('\n')], (err) => {
      if (err) {
        return resolve({ ok: false, message: '请先在「系统设置 → 隐私与安全性 → 自动化」中允许 PulseDDL 控制日历' });
      }
      resolve({ ok: true, count: activeTasks.length });
    });
  });
}

// ==================== AUTO-UPDATER (GITHUB RELEASES) ====================
function setupAutoUpdater() {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  const sendStatus = (status, detail = '') => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('updater:status', { status, detail });
    }
  };

  autoUpdater.on('checking-for-update', () => sendStatus('checking', '正在检查新版本...'));
  autoUpdater.on('update-available', (info) => {
    sendStatus('available', `发现新版本 v${info.version}，正在后台下载...`);
    showNativeNotification({ title: 'PulseDDL 发现新版本', body: `正在后台下载 v${info.version}，完成后可一键重启更新。` });
  });
  autoUpdater.on('update-not-available', () => sendStatus('latest', `已是最新版本 (v${app.getVersion()})`));
  autoUpdater.on('update-downloaded', (info) => {
    sendStatus('downloaded', `v${info.version} 已下载完成，点击立即重启更新`);
  });
  autoUpdater.on('error', () => sendStatus('error', '检查更新失败（请确认已发布 GitHub Release）'));
}

function checkForUpdatesManual() {
  if (!app.isPackaged) {
    if (mainWindow) {
      mainWindow.webContents.send('updater:status', { status: 'dev', detail: '开发模式不检查更新，打包后自动启用' });
    }
    return { ok: false, dev: true };
  }
  autoUpdater.checkForUpdates().catch(() => {});
  return { ok: true };
}

// ==================== IPC HANDLERS ====================
ipcMain.handle('notify:send', (_e, payload) => showNativeNotification(payload));
ipcMain.handle('calendar:sync', (_e, tasks) => syncTasksToAppleCalendar(tasks));
ipcMain.on('scheduler:update', (_e, tasks) => { cachedTasks = Array.isArray(tasks) ? tasks : []; });
ipcMain.handle('updater:check', () => checkForUpdatesManual());
ipcMain.handle('updater:install', () => {
  isQuitting = true;
  autoUpdater.quitAndInstall();
});

app.whenReady().then(() => {
  createWindow();
  createTray();
  setupAutoUpdater();

  setInterval(runReminderCheck, 60 * 1000);
  if (app.isPackaged) {
    setTimeout(() => autoUpdater.checkForUpdates().catch(() => {}), 4000);
  }

  app.on('activate', () => {
    if (mainWindow) mainWindow.show();
    else createWindow();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
});
