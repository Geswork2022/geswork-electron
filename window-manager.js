// Gestion des fenêtres de l'appli : fenêtre principale, fenêtres dédiées
// (Messagerie...) et pages ouvertes dans une nouvelle fenêtre.
//
// La disposition (adresse, taille, position, écran) est enregistrée dans
// window-state.json, dans le dossier de données de l'appli, puis restaurée au
// lancement suivant.
//
// Les fenêtres que le site ouvre lui-même (window.open) ne passent pas par ici :
// ce sont des fenêtres temporaires (aperçu, téléchargement...), qu'on ne
// restaure pas.

const { app, BrowserWindow, screen } = require('electron');
const fs = require('fs');
const path = require('path');

const isMac = process.platform === 'darwin';

// Fenêtres dédiées : une seule fenêtre de chaque type à la fois.
// Pour en ajouter une, il suffit d'une entrée ici (le menu suit).
const WINDOW_KINDS = {
  messagerie: {
    label: 'Messagerie',
    path: '/webmail',
    accelerator: 'CmdOrCtrl+2',
    // Windows : bouton à part dans la barre des tâches (épinglable)
    windowsAppId: 'com.geswork.electron.messagerie',
  },
};

const SECONDARY_SIZE = { width: 1200, height: 850 };

// Zoom de l'interface, commun à toutes les fenêtres et gardé d'un lancement à
// l'autre. Sur un écran Retina, 80 ou 90 % donne plus de place.
const ZOOM_LEVELS = [0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5];
const STATE_VERSION = 1;
const SAVE_DELAY_MS = 500;

let options = null; // { appUrl, isInternalUrl, preload, icon, setupContents }
let records = new Map(); // id de BrowserWindow -> { win, kind, key }
let mainRecord = null;
let state = { version: STATE_VERSION, main: null, windows: [], zoom: 1 };
let isQuitting = false;
let saveTimer = null;
let nextKey = 1;
let badgeCount = 0;
let badgeImage = null;

// ---------------------------------------------------------------------------
// Enregistrement de la disposition
// ---------------------------------------------------------------------------

function stateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (raw && raw.version === STATE_VERSION) {
      return {
        version: STATE_VERSION,
        main: raw.main || null,
        windows: Array.isArray(raw.windows) ? raw.windows : [],
        zoom: validZoom(raw.zoom) || 1,
      };
    }
  } catch {
    // Premier lancement ou fichier illisible : disposition par défaut
  }
  return { version: STATE_VERSION, main: null, windows: [], zoom: 1 };
}

function writeState() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    const file = stateFile();
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, file);
  } catch (err) {
    console.error("Impossible d'enregistrer la disposition des fenêtres", err);
  }
}

function scheduleSave() {
  if (isQuitting) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeState, SAVE_DELAY_MS);
}

function entryFor(record, previous) {
  const { win } = record;
  const fullScreen = win.isFullScreen();
  const currentUrl = win.webContents.getURL();
  return {
    key: record.key,
    kind: record.kind,
    url: options.isInternalUrl(currentUrl) ? currentUrl : previous?.url || null,
    // En plein écran, les dimensions ne veulent rien dire : on garde les dernières
    bounds: fullScreen && previous?.bounds ? previous.bounds : win.getNormalBounds(),
    maximized: win.isMaximized(),
    fullScreen,
  };
}

function updateEntry(record) {
  if (isQuitting || record.win.isDestroyed()) return;
  if (record.kind === 'main') {
    state.main = entryFor(record, state.main);
  } else {
    const index = state.windows.findIndex((e) => e.key === record.key);
    const entry = entryFor(record, state.windows[index]);
    if (index === -1) state.windows.push(entry);
    else state.windows[index] = entry;
  }
  scheduleSave();
}

function removeEntry(record) {
  // La fenêtre principale garde sa place : elle est toujours rouverte
  if (record.kind === 'main') return;
  state.windows = state.windows.filter((e) => e.key !== record.key);
  scheduleSave();
}

// À appeler avant de quitter (y compris pour une mise à jour) : les fenêtres
// qui se ferment ensuite restent dans la disposition enregistrée.
function prepareForQuit() {
  if (isQuitting) return;
  for (const record of records.values()) updateEntry(record);
  isQuitting = true;
  writeState();
}

// ---------------------------------------------------------------------------
// Position sur les écrans
// ---------------------------------------------------------------------------

// Une fenêtre enregistrée sur un écran débranché depuis réapparaît au centre de
// l'écran principal. On exige que le haut de la fenêtre (de quoi l'attraper)
// soit visible sur un écran.
function visibleBounds(bounds) {
  if (!bounds || !['x', 'y', 'width', 'height'].every((k) => Number.isFinite(bounds[k]))) {
    return null;
  }
  const top = { x: bounds.x, y: bounds.y, width: bounds.width, height: 40 };
  const reachable = screen.getAllDisplays().some(({ workArea: a }) => {
    const w = Math.min(top.x + top.width, a.x + a.width) - Math.max(top.x, a.x);
    const h = Math.min(top.y + top.height, a.y + a.height) - Math.max(top.y, a.y);
    return w >= 100 && h >= 20;
  });
  if (reachable) return bounds;
  return centeredOn(screen.getPrimaryDisplay(), bounds);
}

function centeredOn(display, size) {
  const a = display.workArea;
  const width = Math.min(size.width, a.width);
  const height = Math.min(size.height, a.height);
  return {
    x: a.x + Math.round((a.width - width) / 2),
    y: a.y + Math.round((a.height - height) / 2),
    width,
    height,
  };
}

// Nouvelle fenêtre : sur l'écran de la fenêtre active, pour que « ouvrir dans
// une nouvelle fenêtre » ne l'envoie pas sur un autre écran.
function defaultSecondaryBounds() {
  const focused = BrowserWindow.getFocusedWindow();
  const display = focused
    ? screen.getDisplayMatching(focused.getBounds())
    : screen.getPrimaryDisplay();
  return centeredOn(display, SECONDARY_SIZE);
}

// ---------------------------------------------------------------------------
// Création des fenêtres
// ---------------------------------------------------------------------------

function webPreferences(kind) {
  return {
    zoomFactor: state.zoom,
    spellcheck: true,
    nodeIntegration: false,
    contextIsolation: true,
    preload: options.preload,
    // Le preload le lit pour indiquer au site dans quel type de fenêtre il est
    additionalArguments: [`--geswork-window-kind=${kind}`],
  };
}

function urlForKind(kind) {
  return new URL(WINDOW_KINDS[kind].path, options.appUrl).toString();
}

function createWindow({ kind, url, entry }) {
  const isMain = kind === 'main';
  const bounds = visibleBounds(entry?.bounds) || (isMain ? null : defaultSecondaryBounds());

  const windowOptions = {
    ...(bounds || {}),
    icon: options.icon,
    show: false,
    autoHideMenuBar: !isMac,
    webPreferences: webPreferences(kind),
  };

  if (isMain) {
    if (!bounds) {
      const { width, height } = screen.getPrimaryDisplay().workAreaSize;
      Object.assign(windowOptions, { width, height });
    }
    // Présentation d'origine : sur Mac, pas de barre de titre, la barre
    // latérale du site sert à déplacer la fenêtre.
    windowOptions.frame = !isMac;
    windowOptions.titleBarStyle = isMac ? 'hidden' : 'default';
  } else {
    // Barre de titre standard : la fenêtre se déplace toujours, quelle que
    // soit la page affichée, et son titre la distingue dans Mission Control.
    windowOptions.frame = true;
    windowOptions.titleBarStyle = 'default';
  }

  const win = new BrowserWindow(windowOptions);
  const record = { win, kind, key: entry?.key || `w${Date.now()}-${nextKey++}` };
  records.set(win.id, record);
  if (isMain) mainRecord = record;

  setupWindowsTaskbar(win, kind);
  if (badgeCount > 0) applyBadgeToWindow(win);

  options.setupContents(win.webContents, { kind, isMain });
  setupZoom(win.webContents);

  win.once('ready-to-show', () => {
    if (entry?.maximized) win.maximize();
    win.show();
    if (entry?.fullScreen) win.setFullScreen(true);
  });

  const update = () => updateEntry(record);
  for (const event of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) {
    win.on(event, update);
  }
  win.webContents.on('did-navigate', update);
  win.webContents.on('did-navigate-in-page', (event, navigationUrl, isMainFrame) => {
    if (isMainFrame) update();
  });

  win.on('closed', () => {
    const wasLast = records.size === 1;
    records.delete(win.id);
    if (mainRecord === record) mainRecord = null;
    if (isQuitting) return;
    // Windows / Linux : fermer la dernière fenêtre quitte l'appli. On garde la
    // disposition telle quelle pour la retrouver au prochain lancement.
    if (wasLast && !isMac) {
      prepareForQuit();
      return;
    }
    removeEntry(record);
  });

  win.loadURL(url);
  updateEntry(record);
  return win;
}

// Windows : la fenêtre dédiée a son propre bouton dans la barre des tâches.
// L'épingler relance l'appli directement sur cette fenêtre.
function setupWindowsTaskbar(win, kind) {
  const config = WINDOW_KINDS[kind];
  if (process.platform !== 'win32' || !config?.windowsAppId || !app.isPackaged) return;
  win.setAppDetails({
    appId: config.windowsAppId,
    appIconPath: process.execPath,
    appIconIndex: 0,
    relaunchCommand: `"${process.execPath}" --open-window=${kind}`,
    relaunchDisplayName: `Geswork – ${config.label}`,
  });
}

function reveal(win) {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

function init(opts) {
  options = opts;
  state = loadState();
  app.on('before-quit', prepareForQuit);
  // Windows : fermeture de session ou arrêt de l'ordinateur
  app.on('session-end', prepareForQuit);
}

// Lancement : fenêtre principale et fenêtres ouvertes à la dernière fermeture
function restoreLayout() {
  createWindow({ kind: 'main', url: options.appUrl, entry: state.main });

  const seenKinds = new Set();
  for (const entry of [...state.windows]) {
    if (entry.kind === 'page') {
      if (entry.url && options.isInternalUrl(entry.url)) {
        createWindow({ kind: 'page', url: entry.url, entry });
        continue;
      }
    } else if (WINDOW_KINDS[entry.kind] && !seenKinds.has(entry.kind)) {
      seenKinds.add(entry.kind);
      const url = entry.url && options.isInternalUrl(entry.url) ? entry.url : urlForKind(entry.kind);
      createWindow({ kind: entry.kind, url, entry });
      continue;
    }
    // Entrée inutilisable (type supprimé, adresse externe...) : on l'oublie
    state.windows = state.windows.filter((e) => e !== entry);
  }
  scheduleSave();
}

function getMain() {
  return mainRecord && !mainRecord.win.isDestroyed() ? mainRecord.win : null;
}

function showMain() {
  const win = getMain() || createWindow({ kind: 'main', url: options.appUrl, entry: state.main });
  reveal(win);
  return win;
}

function findKind(kind) {
  for (const record of records.values()) {
    if (record.kind === kind && !record.win.isDestroyed()) return record.win;
  }
  return null;
}

// Fenêtre dédiée : remise au premier plan si elle existe déjà
function openKind(kind) {
  if (!WINDOW_KINDS[kind]) return null;
  const existing = findKind(kind);
  if (existing) {
    reveal(existing);
    return existing;
  }
  const win = createWindow({ kind, url: urlForKind(kind) });
  win.focus();
  return win;
}

function openPage(url) {
  if (!options.isInternalUrl(url)) return null;
  const win = createWindow({ kind: 'page', url: url });
  win.focus();
  return win;
}

// Fenêtre dédiée dont la page correspond à l'adresse (ex. /webmail/... -> Messagerie)
function kindForUrl(url) {
  try {
    const { pathname } = new URL(url);
    return Object.keys(WINDOW_KINDS).find((kind) => {
      const base = WINDOW_KINDS[kind].path;
      return pathname === base || pathname.startsWith(`${base}/`);
    }) || null;
  } catch {
    return null;
  }
}

function isManaged(win) {
  return !!win && records.has(win.id);
}

function kindOf(win) {
  return (win && records.get(win.id)?.kind) || null;
}

function allWindows() {
  return [...records.values()].map((r) => r.win).filter((w) => !w.isDestroyed());
}

// ---------------------------------------------------------------------------
// Zoom
// ---------------------------------------------------------------------------

function validZoom(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= ZOOM_LEVELS[0] && n <= ZOOM_LEVELS[ZOOM_LEVELS.length - 1]
    ? n
    : null;
}

function getZoom() {
  return state.zoom;
}

// Toutes les fenêtres, y compris celles ouvertes par le site
function applyZoom(contents) {
  if (!contents.isDestroyed()) contents.setZoomFactor(state.zoom);
}

function setZoom(value) {
  const zoom = validZoom(value);
  if (!zoom || zoom === state.zoom) return;
  state.zoom = zoom;
  for (const win of BrowserWindow.getAllWindows()) applyZoom(win.webContents);
  scheduleSave();
  options.onZoomChanged?.(zoom);
}

// direction : 1 pour agrandir, -1 pour réduire
function stepZoom(direction) {
  const current = state.zoom;
  const next = direction > 0
    ? ZOOM_LEVELS.find((z) => z > current + 0.001)
    : [...ZOOM_LEVELS].reverse().find((z) => z < current - 0.001);
  if (next) setZoom(next);
}

// Le niveau suit la fenêtre d'une page à l'autre, et Ctrl + molette (ou Cmd +
// molette) change le zoom de toutes les fenêtres.
function setupZoom(contents) {
  contents.on('did-finish-load', () => applyZoom(contents));
  contents.on('zoom-changed', (event, direction) => stepZoom(direction === 'in' ? 1 : -1));
}

// ---------------------------------------------------------------------------
// Pastille de messages non lus
// ---------------------------------------------------------------------------

// Pastille rouge pour la barre des tâches Windows (dessinée en mémoire, 16 px)
function windowsBadgeImage() {
  if (badgeImage) return badgeImage;
  const { nativeImage } = require('electron');
  const size = 16;
  const buffer = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c);
      const alpha = Math.max(0, Math.min(1, size / 2 - d)); // bord adouci
      const i = (y * size + x) * 4; // BGRA
      buffer[i] = 0x30;
      buffer[i + 1] = 0x3b;
      buffer[i + 2] = 0xe5;
      buffer[i + 3] = Math.round(alpha * 255);
    }
  }
  badgeImage = nativeImage.createFromBitmap(buffer, { width: size, height: size });
  return badgeImage;
}

function applyBadgeToWindow(win) {
  if (process.platform !== 'win32') return;
  if (badgeCount > 0) {
    win.setOverlayIcon(windowsBadgeImage(), `${badgeCount} non lu${badgeCount > 1 ? 's' : ''}`);
  } else {
    win.setOverlayIcon(null, '');
  }
}

function setBadgeCount(count) {
  const value = Math.max(0, Math.floor(Number(count) || 0));
  if (value === badgeCount) return;
  badgeCount = value;
  if (process.platform === 'win32') {
    for (const win of allWindows()) applyBadgeToWindow(win);
  } else {
    app.setBadgeCount(value);
  }
}

module.exports = {
  WINDOW_KINDS,
  ZOOM_LEVELS,
  getZoom,
  setZoom,
  stepZoom,
  setupZoom,
  init,
  restoreLayout,
  getMain,
  showMain,
  openKind,
  openPage,
  kindForUrl,
  findKind,
  isManaged,
  kindOf,
  allWindows,
  prepareForQuit,
  setBadgeCount,
};
