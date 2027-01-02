import { spawn } from "node:child_process";
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, powerMonitor, session, shell, Tray } from "electron";
import { xdgAutostart } from "../core/autostart.ts";
import { appImage, installer } from "../core/news.ts";
import { Quarry } from "../core/quarry.ts";
import { createServer, listen } from "../core/server.ts";
import { configHome } from "../core/util.ts";
import { language, setSystemLocale, t } from "../core/i18n.ts";

const dist = path.join(__dirname, "..");
const icon = path.join(dist, "icon.png");
const headless = process.argv.includes("--headless") || process.argv.includes("--hidden");
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let url = "";
let quitting = false;
/** What to start once Quarry is closed: itself, in its new version. */
let next: (() => void) | null = null;

app.setPath("userData", path.join(configHome(), "window"));
app.setName("Quarry");
// The interface is plain text and lines: leave all VRAM to the models.
app.disableHardwareAcceleration();

/** Starts a program that outlives this one. */
const open = (file: string, args: string[], env = process.env) => spawn(file, args, { detached: true, stdio: "ignore", env, cwd: path.dirname(file) }).unref();

/** The environment without what the AppImage added: its folder goes away with it. */
function outside(): NodeJS.ProcessEnv {
  const { APPIMAGE: _a, APPDIR: dir, ARGV0: _b, OWD: _c, ...env } = process.env;
  if (dir) for (const [k, v] of Object.entries(env)) if (v?.includes(dir)) { const rest = v.split(":").filter((x) => x && !x.startsWith(dir)).join(":"); if (rest) env[k] = rest; else delete env[k]; }
  return env;
}

/** The copy that an update replaces. Another AppImage that started this program is not it. */
function ownCopy() {
  const { APPIMAGE: image, APPDIR: dir } = process.env;
  // The answer to the click goes out first.
  const restart = (f: () => void) => { next = f; setTimeout(() => app.quit(), 200); };
  if (process.platform === "win32") return installer(process.execPath, (setup) => restart(() => open(setup, ["--updated", "/S", "--force-run"])));
  return image && dir && process.execPath.startsWith(dir + path.sep) ? appImage(image, () => restart(() => open(image, [], outside()))) : null;
}

function show() {
  if (win) { win.show(); win.focus(); return; }
  win = new BrowserWindow({
    width: 1240, height: 820, minWidth: 480, minHeight: 420, title: "Quarry", icon, autoHideMenuBar: true, backgroundColor: "#1b1b1a", show: false,
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.once("ready-to-show", () => win?.show());
  win.on("closed", () => { win = null; });
  win.webContents.setWindowOpenHandler(({ url: u }) => { if (u.startsWith("https://")) void shell.openExternal(u); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, u) => { if (!u.startsWith(url)) e.preventDefault(); });
  void win.loadURL(url);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", show);
  const q = new Quarry(configHome());
  q.gallery.dir = path.join(app.getPath("pictures"), "Quarry");
  q.sounds.dir = path.join(app.getPath("music"), "Quarry");
  q.voices.shipped = path.join(app.isPackaged ? process.resourcesPath : dist, "voices");
  q.gallery.trash = q.sounds.trash = (file) => shell.trashItem(file);
  if (app.isPackaged) {
    const login = { path: process.execPath, args: ["--hidden"] };
    q.autostart = process.platform === "win32"
      ? { get: async () => app.getLoginItemSettings(login).openAtLogin, set: async (on) => app.setLoginItemSettings({ ...login, openAtLogin: on }) }
      : xdgAutostart(process.env.APPIMAGE ?? process.execPath, app.getPath("appData"));
  }
  const server = createServer(q, { uiDir: path.join(dist, "ui") });

  app.whenReady().then(async () => {
    // Chromium installs its own handlers while starting: ours must come after, or a logout would leave the engine on.
    for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, () => app.quit());
    powerMonitor.on("shutdown", () => app.quit());
    setSystemLocale(app.getPreferredSystemLanguages()[0] ?? app.getLocale());
    try {
      await q.store.load();
      q.port = await listen(server, q.store.config.port);
      url = `http://127.0.0.1:${q.port}/`;
      if (app.isPackaged) q.news.copy = await ownCopy();
      await q.start();
    } catch (e) {
      dialog.showErrorBox(t`Quarry cannot start`, t`${(e as Error).message}\n\nClose the other program, or change "port" in ${q.store.file}.`);
      quitting = true;
      return app.exit(1);
    }
    session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
    ipcMain.handle("pick", async (_e, kind: string) => {
      const r = await dialog.showOpenDialog(win!, { properties: [kind === "folder" ? "openDirectory" : "openFile"], filters: kind === "folder" ? [] : [{ name: t`Models`, extensions: ["gguf", "basalt", "json", "safetensors"] }, { name: t`All files`, extensions: ["*"] }] });
      return r.canceled ? null : r.filePaths[0] ?? null;
    });
    ipcMain.handle("reveal", async (_e, name: string) => { shell.showItemInFolder(await (/\.wav$/i.test(name) ? q.sounds : q.gallery).file(name)); });
    Menu.setApplicationMenu(null);
    try {
      tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 22, height: 22 }));
      tray.setToolTip("Quarry");
      let written = "";
      const menu = () => {
        if (written === language()) return;
        written = language();
        tray!.setContextMenu(Menu.buildFromTemplate([
          { label: t`Open Quarry`, click: show }, { label: t`Unload the model`, click: () => void q.engine.unload().catch((e) => dialog.showErrorBox("Quarry", e.message)) },
          { type: "separator" }, { label: t`Quit`, click: () => app.quit() },
        ]));
      };
      menu();
      q.onChange(menu);
      tray.on("click", show);
    } catch { tray = null; }
    if (!headless) show();
  });

  // Closing the window keeps the service on for OpenCode; quitting frees the memory first.
  app.on("window-all-closed", () => { if (!tray) app.quit(); });
  app.on("before-quit", (e) => {
    e.preventDefault(); // every time: only app.exit below ends Quarry, once the engine is off
    if (quitting) return;
    quitting = true;
    server.closeAllConnections();
    server.close();
    void q.close().finally(() => {
      app.releaseSingleInstanceLock();
      try { next?.(); } finally { app.exit(0); }
    });
  });
}
