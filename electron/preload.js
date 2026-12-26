const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopPet", {
  isDesktop: true,
  setIgnoreMouse: (ignore) => ipcRenderer.send("pet:set-ignore-mouse", Boolean(ignore)),
  startDrag: () => ipcRenderer.send("pet:start-drag"),
  dragOffset: (totalDx, totalDy) => ipcRenderer.send("pet:drag-offset", totalDx, totalDy),
  endDrag: () => ipcRenderer.send("pet:end-drag"),
  moveBy: (dx, dy) => ipcRenderer.send("pet:move-by", dx, dy),
  showContextMenu: () => ipcRenderer.send("pet:show-context-menu"),
  onDebugToggled: (cb) => ipcRenderer.on("pet:debug-toggled", (_e, visible) => cb(visible)),
  onLockChanged: (cb) => ipcRenderer.on("pet:lock-changed", (_e, locked) => cb(locked)),
  onScaleChanged: (cb) => ipcRenderer.on("pet:scale-changed", (_e, scale) => cb(scale)),
});
