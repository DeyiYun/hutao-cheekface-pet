const { app, BrowserWindow, Tray, Menu, ipcMain, screen, nativeImage } = require("electron");
const path = require("path");

const BASE_WIN_W = 420;
const BASE_WIN_H = 500;
const DEBUG_EXTRA_W = 320;
const SCALE_OPTIONS = [0.5, 0.75, 1.0, 1.25, 1.5];

let mainWindow = null;
let tray = null;

const state = {
  scale: 1.0,
  locked: false,
  debugVisible: false,
  ignoreMouse: true,
  width: BASE_WIN_W,
  height: BASE_WIN_H,
};

let dragStartWin = null;

function getWindowSize() {
  const w = Math.round(BASE_WIN_W * state.scale) + (state.debugVisible ? DEBUG_EXTRA_W : 0);
  const h = Math.max(Math.round(BASE_WIN_H * state.scale), state.debugVisible ? 640 : 0);
  return { width: w, height: h };
}

function getDefaultPosition(width, height) {
  const primary = screen.getPrimaryDisplay().workArea;
  return {
    x: primary.x + primary.width - width - 24,
    y: primary.y + primary.height - height - 8,
  };
}

function createPetWindow() {
  const { width, height } = getWindowSize();
  state.width = width;
  state.height = height;
  const pos = getDefaultPosition(width, height);
  const iconPath = path.join(__dirname, "..", "assets", "icons", "icon-64.png");

  mainWindow = new BrowserWindow({
    width,
    height,
    x: pos.x,
    y: pos.y,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.setBackgroundColor("#00000000");

  // Stay above standard windows cleanly
  mainWindow.setAlwaysOnTop(true, "screen-saver");

  // Default: click-through transparent background, still forwarding mousemove for hit-testing
  mainWindow.setIgnoreMouseEvents(true, { forward: true });

  mainWindow.loadFile(path.join(__dirname, "..", "index.html"), {
    query: { desktop: "1" },
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function applyScale(newScale) {
  if (!mainWindow) return;
  const oldBounds = mainWindow.getBounds();
  const bottomCenterX = oldBounds.x + Math.round(BASE_WIN_W * state.scale) / 2;
  const bottomY = oldBounds.y + state.height;

  state.scale = newScale;
  const { width, height } = getWindowSize();
  state.width = width;
  state.height = height;
  const newX = Math.round(bottomCenterX - (BASE_WIN_W * state.scale) / 2);
  const newY = Math.round(bottomY - height);

  mainWindow.setBounds({ x: newX, y: newY, width, height });
  mainWindow.webContents.send("pet:scale-changed", state.scale);
  rebuildTrayMenu();
}

function setDebugVisible(visible) {
  if (!mainWindow) return;
  const oldBounds = mainWindow.getBounds();
  state.debugVisible = visible;
  const { width, height } = getWindowSize();
  const oldHeight = state.height;
  state.width = width;
  state.height = height;
  const newY = Math.max(0, oldBounds.y + oldHeight - height);
  mainWindow.setBounds({ x: oldBounds.x, y: newY, width, height });
  mainWindow.webContents.send("pet:debug-toggled", visible);
  if (visible) {
    mainWindow.setIgnoreMouseEvents(false);
    state.ignoreMouse = false;
  }
  rebuildTrayMenu();
}

function toggleLock() {
  state.locked = !state.locked;
  if (mainWindow) {
    mainWindow.webContents.send("pet:lock-changed", state.locked);
  }
  rebuildTrayMenu();
}

function resetPosition() {
  if (!mainWindow) return;
  const { width, height } = getWindowSize();
  const pos = getDefaultPosition(width, height);
  mainWindow.setBounds({ x: pos.x, y: pos.y, width, height });
}

function buildMenuTemplate() {
  return [
    { label: "胡桃嘟嘟臉桌寵", enabled: false },
    { type: "separator" },
    {
      label: "縮放比例",
      submenu: SCALE_OPTIONS.map((s) => ({
        label: `${Math.round(s * 100)}%`,
        type: "radio",
        checked: Math.abs(state.scale - s) < 0.01,
        click: () => applyScale(s),
      })),
    },
    {
      label: state.debugVisible ? "隱藏 Debug 面板" : "顯示 Debug 面板",
      click: () => setDebugVisible(!state.debugVisible),
    },
    {
      label: "鎖定位置",
      type: "checkbox",
      checked: state.locked,
      click: () => toggleLock(),
    },
    {
      label: "重設位置",
      click: () => resetPosition(),
    },
    { type: "separator" },
    {
      label: "關閉程式",
      click: () => app.quit(),
    },
  ];
}

function createTray() {
  const iconPath = path.join(__dirname, "..", "assets", "icons", "icon-32.png");
  const icon = nativeImage.createFromPath(iconPath);
  tray = new Tray(icon);
  tray.setToolTip("胡桃嘟嘟臉桌寵");
  rebuildTrayMenu();
  tray.on("double-click", () => {
    if (mainWindow) mainWindow.show();
  });
}

function rebuildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate(buildMenuTemplate()));
}

// ---------------------------------------------------------------------------
// IPC Handlers
// ---------------------------------------------------------------------------
ipcMain.on("pet:set-ignore-mouse", (_event, ignore) => {
  if (!mainWindow || state.debugVisible) return;
  if (state.ignoreMouse === ignore) return;
  state.ignoreMouse = ignore;
  if (ignore) {
    mainWindow.setIgnoreMouseEvents(true, { forward: true });
  } else {
    mainWindow.setIgnoreMouseEvents(false);
  }
});

ipcMain.on("pet:start-drag", () => {
  if (!mainWindow || state.locked) return;
  const [x, y] = mainWindow.getPosition();
  dragStartWin = { x, y };
});

ipcMain.on("pet:drag-offset", (_event, totalDx, totalDy) => {
  if (!mainWindow || state.locked || !dragStartWin) return;
  // Use setBounds with fixed logical width/height to prevent Windows DPI scaling growth bug
  mainWindow.setBounds({
    x: Math.round(dragStartWin.x + totalDx),
    y: Math.round(dragStartWin.y + totalDy),
    width: state.width,
    height: state.height,
  });
});

ipcMain.on("pet:end-drag", () => {
  dragStartWin = null;
});

ipcMain.on("pet:move-by", (_event, dx, dy) => {
  if (!mainWindow || state.locked) return;
  const [x, y] = mainWindow.getPosition();
  mainWindow.setBounds({
    x: Math.round(x + dx),
    y: Math.round(y + dy),
    width: state.width,
    height: state.height,
  });
});

ipcMain.on("pet:show-context-menu", () => {
  if (!mainWindow) return;
  const menu = Menu.buildFromTemplate(buildMenuTemplate());
  menu.popup({ window: mainWindow });
});

// Single-instance lock
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.whenReady().then(() => {
    createPetWindow();
    createTray();
  });

  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.on("window-all-closed", () => {
    app.quit();
  });
}
