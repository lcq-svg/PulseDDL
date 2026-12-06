const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('macBridge', {
  isMacApp: true,
  platform: process.platform,
  sendNativeNotification: (payload) => ipcRenderer.invoke('notify:send', payload),
  syncCalendarTasks: (tasks) => ipcRenderer.invoke('calendar:sync', tasks),
  updateScheduledTasks: (tasks) => ipcRenderer.send('scheduler:update', tasks),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  onUpdateStatus: (cb) => {
    ipcRenderer.on('updater:status', (_event, data) => cb(data));
  }
});
