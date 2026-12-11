const { app, BrowserWindow, ipcMain, Notification, Menu, Tray, nativeImage, shell, net } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const https = require('https');
const { execFile, spawn } = require('child_process');

const GITHUB_RELEASE_API = 'https://api.github.com/repos/lcq-svg/PulseDDL/releases/latest';

let mainWindow = null;
let tray = null;
let isQuitting = false;
let cachedTasks = [];
const lastNotifiedMap = new Map();

let latestReleaseInfo = null;
let isCheckingUpdate = false;
let isDownloadingUpdate = false;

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
    { label: '检查更新', click: () => checkForUpdatesManual(false) },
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

// ==================== UNSIGNED ONE-CLICK UPDATER (GITHUB RELEASES) ====================
function sendUpdaterStatus(status, detail = '') {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('updater:status', { status, detail });
  }
}

function compareVersions(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

async function fetchLatestRelease() {
  const request = (url, options = {}) => net.fetch(url, {
    ...options, signal: AbortSignal.timeout(15000)
  });
  const res = await request(GITHUB_RELEASE_API);
  if (res.ok) return res.json();
  if (![403, 429].includes(res.status)) {
    throw new Error(res.status === 404 ? '未找到公开的正式 Release（HTTP 404）' : `GitHub API HTTP ${res.status}`);
  }

  // The public release page remains available when the anonymous API quota is exhausted.
  const repo = 'https://github.com/lcq-svg/PulseDDL';
  const page = await request(repo + '/releases/latest');
  const html = page.ok ? await page.text() : '';
  const match = /<meta\s+property="og:url"\s+content="(?:https:\/\/github\.com)?\/lcq-svg\/PulseDDL\/releases\/tag\/(v\d+\.\d+\.\d+)"/i.exec(html);
  if (!match) throw new Error(`GitHub API HTTP ${res.status}，网页未能确认最新正式版（HTTP ${page.status}）`);
  const tag = match[1];
  const assets = [];
  if (compareVersions(tag, app.getVersion()) > 0) {
    const name = `PulseDDL-${tag.slice(1)}-arm64-mac.zip`;
    const url = `${repo}/releases/download/${tag}/${name}`;
    const asset = await request(url, { method: 'HEAD' });
    if (asset.ok) assets.push({ name, browser_download_url: url });
    else if (asset.status !== 404) throw new Error(`检查 Release 附件失败（HTTP ${asset.status}）`);
  }
  return { tag_name: tag, html_url: `${repo}/releases/tag/${tag}`, assets };
}

function downloadFile(url, destPath, onProgress, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    const req = client.get(
      url,
      {
        headers: {
          'User-Agent': `PulseDDL/${app.getVersion()}`,
          Accept: 'application/octet-stream'
        }
      },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && maxRedirects > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          return downloadFile(nextUrl, destPath, onProgress, maxRedirects - 1).then(resolve, reject);
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return reject(new Error(`Download HTTP ${res.statusCode}`));
        }
        const total = parseInt(res.headers['content-length'] || '0', 10);
        let downloaded = 0;
        let lastPercent = -1;
        const fileStream = fs.createWriteStream(destPath);

        res.on('data', (chunk) => {
          downloaded += chunk.length;
          if (total > 0 && typeof onProgress === 'function') {
            const pct = Math.min(100, Math.floor((downloaded / total) * 100));
            if (pct !== lastPercent) {
              lastPercent = pct;
              onProgress(pct);
            }
          }
        });

        res.pipe(fileStream);
        fileStream.on('finish', () => {
          fileStream.close(() => resolve(destPath));
        });
        fileStream.on('error', (err) => {
          fs.unlink(destPath, () => {});
          reject(err);
        });
      }
    );
    req.setTimeout(60000, () => req.destroy(new Error('Download timeout')));
    req.on('error', (err) => {
      fs.unlink(destPath, () => {});
      reject(err);
    });
  });
}

function pickMacZipAsset(assets) {
  if (!Array.isArray(assets)) return null;
  const zips = assets.filter((a) => a && typeof a.name === 'string' && a.name.toLowerCase().endsWith('.zip') && a.browser_download_url);
  if (zips.length === 0) return null;
  return (
    zips.find((a) => /arm64/i.test(a.name) && /mac/i.test(a.name)) ||
    zips.find((a) => /arm64/i.test(a.name)) ||
    zips.find((a) => /mac/i.test(a.name)) ||
    zips[0]
  );
}

async function checkForUpdatesManual(silent = false) {
  if (isCheckingUpdate || isDownloadingUpdate) {
    return { ok: true, busy: true };
  }
  isCheckingUpdate = true;
  if (!silent) {
    sendUpdaterStatus('checking', '正在检查新版本...');
  }

  try {
    const release = await fetchLatestRelease();
    const tag = release.tag_name || release.name || '';
    const remoteVersion = tag.replace(/^v/i, '');
    const currentVersion = app.getVersion();

    if (!remoteVersion || compareVersions(remoteVersion, currentVersion) <= 0) {
      if (!silent) {
        sendUpdaterStatus('latest', `已是最新版本 (v${currentVersion})`);
      }
      return { ok: true, hasUpdate: false, version: currentVersion };
    }

    const zipAsset = pickMacZipAsset(release.assets);
    latestReleaseInfo = {
      version: remoteVersion,
      tag: tag || `v${remoteVersion}`,
      zipUrl: zipAsset ? zipAsset.browser_download_url : null,
      htmlUrl: release.html_url || 'https://github.com/lcq-svg/PulseDDL/releases/latest',
      downloadedZipPath: null
    };

    if (!latestReleaseInfo.zipUrl) {
      sendUpdaterStatus('available', `发现新版本 v${remoteVersion}，请前往 Release 页面下载`);
      showNativeNotification({
        title: 'PulseDDL 发现新版本',
        body: `发现 v${remoteVersion}，可前往 GitHub Releases 下载更新。`
      });
      return { ok: true, hasUpdate: true, version: remoteVersion };
    }

    sendUpdaterStatus('available', `发现新版本 v${remoteVersion}，正在后台下载...`);
    showNativeNotification({
      title: 'PulseDDL 发现新版本',
      body: `正在后台下载 v${remoteVersion}，完成后可一键重启替换更新（保留全部本地数据）。`
    });

    isDownloadingUpdate = true;
    const destZip = path.join(os.tmpdir(), `PulseDDL-update-${remoteVersion}.zip`);
    try {
      await downloadFile(latestReleaseInfo.zipUrl, destZip, (pct) => {
        sendUpdaterStatus('downloading', `正在下载 v${remoteVersion} (${pct}%)...`);
      });
      latestReleaseInfo.downloadedZipPath = destZip;
      sendUpdaterStatus('downloaded', `v${remoteVersion} 已下载完成，点击立即重启更新`);
      showNativeNotification({
        title: 'PulseDDL 更新已就绪',
        body: `v${remoteVersion} 已下载完成，打开设置点击「立即重启更新」即可完成替换。`
      });
    } finally {
      isDownloadingUpdate = false;
    }

    return { ok: true, hasUpdate: true, downloaded: true, version: remoteVersion };
  } catch (err) {
    if (!silent) {
      sendUpdaterStatus('error', `更新失败：${err.message}`);
    }
    return { ok: false, error: err.message };
  } finally {
    isCheckingUpdate = false;
  }
}

function getCurrentAppBundlePath() {
  const match = process.execPath.match(/^(.*?\.app)\/Contents\/MacOS\//);
  return match ? match[1] : null;
}

function findAppBundleInDir(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name.endsWith('.app')) {
      return path.join(dir, entry.name);
    }
  }
  return null;
}

async function installDownloadedUpdate() {
  if (!latestReleaseInfo) {
    sendUpdaterStatus('error', '暂无待安装的更新');
    return { ok: false, message: '暂无待安装的更新' };
  }

  if (!latestReleaseInfo.downloadedZipPath || !fs.existsSync(latestReleaseInfo.downloadedZipPath)) {
    if (latestReleaseInfo.htmlUrl) {
      shell.openExternal(latestReleaseInfo.htmlUrl);
    }
    return { ok: false, message: '未找到已下载的更新包，已打开下载页面' };
  }

  if (process.platform !== 'darwin' || !app.isPackaged) {
    sendUpdaterStatus('dev', '开发模式不支持直接替换 .app，打包后自动启用');
    return { ok: false, dev: true };
  }

  const currentAppPath = getCurrentAppBundlePath();
  if (!currentAppPath) {
    shell.openExternal(latestReleaseInfo.htmlUrl);
    return { ok: false, message: '无法定位当前 .app 路径' };
  }

  sendUpdaterStatus('installing', '正在解压并替换应用（用户数据将自动保留）...');

  try {
    const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulseddl-extract-'));
    await new Promise((resolve, reject) => {
      execFile('ditto', ['-xk', latestReleaseInfo.downloadedZipPath, extractDir], (err) => {
        if (err) reject(err);
        else resolve();
      });
    });

    const newAppPath = findAppBundleInDir(extractDir);
    if (!newAppPath) {
      throw new Error('更新包中未找到 .app 文件');
    }

    // Replace .app bundle after current process exits; ~/Library/Application Support user data is untouched
    const scriptPath = path.join(os.tmpdir(), `pulseddl-apply-update-${Date.now()}.sh`);
    const backupAppPath = `${currentAppPath}.bak-${Date.now()}`;
    const shellScript = `#!/bin/sh
OLD_PID="${process.pid}"
OLD_APP="${currentAppPath.replace(/"/g, '\\"')}"
NEW_APP="${newAppPath.replace(/"/g, '\\"')}"
BACKUP_APP="${backupAppPath.replace(/"/g, '\\"')}"
EXTRACT_DIR="${extractDir.replace(/"/g, '\\"')}"
ZIP_FILE="${latestReleaseInfo.downloadedZipPath.replace(/"/g, '\\"')}"

while kill -0 "$OLD_PID" 2>/dev/null; do
  sleep 0.3
done

mv "$OLD_APP" "$BACKUP_APP" || exit 1
if mv "$NEW_APP" "$OLD_APP"; then
  rm -rf "$BACKUP_APP" "$EXTRACT_DIR" "$ZIP_FILE"
  xattr -dr com.apple.quarantine "$OLD_APP" 2>/dev/null || true
  open -n "$OLD_APP"
else
  mv "$BACKUP_APP" "$OLD_APP"
fi
rm -f "$0"
`;

    fs.writeFileSync(scriptPath, shellScript, { mode: 0o755 });
    const child = spawn('/bin/sh', [scriptPath], {
      detached: true,
      stdio: 'ignore'
    });
    child.unref();

    isQuitting = true;
    app.quit();
    return { ok: true };
  } catch (err) {
    sendUpdaterStatus('error', `安装更新失败：${err.message}`);
    return { ok: false, error: err.message };
  }
}

// ==================== IPC HANDLERS ====================
ipcMain.handle('notify:send', (_e, payload) => showNativeNotification(payload));
ipcMain.handle('calendar:sync', (_e, tasks) => syncTasksToAppleCalendar(tasks));
ipcMain.on('scheduler:update', (_e, tasks) => { cachedTasks = Array.isArray(tasks) ? tasks : []; });
ipcMain.handle('updater:check', () => checkForUpdatesManual(false));
ipcMain.handle('updater:install', () => installDownloadedUpdate());

app.whenReady().then(() => {
  createWindow();
  createTray();

  setInterval(runReminderCheck, 60 * 1000);
  if (app.isPackaged) {
    setTimeout(() => checkForUpdatesManual(true).catch(() => {}), 4000);
  }

  app.on('activate', () => {
    if (mainWindow) mainWindow.show();
    else createWindow();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
});
