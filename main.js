const { app, BrowserWindow, screen, Menu, Notification, ipcMain, dialog, shell, clipboard, session } = require('electron');
const fs = require('fs');
const path = require('path');
const { autoUpdater } = require('electron-updater');
const windowManager = require('./window-manager');

// GESWORK_APP_URL permet de pointer vers un front local pendant le développement
const APP_URL = (!app.isPackaged && process.env.GESWORK_APP_URL) || 'https://pro.geswork.fr';
const APP_ORIGIN = new URL(APP_URL).origin;

if (process.platform === 'darwin') {
  // Ces deux lignes sont cruciales pour macOS
  app.setName('Geswork');
  // Force le changement de nom au niveau système
  app.setAboutPanelOptions({
    applicationName: 'Geswork',
    applicationVersion: app.getVersion(),
  });
}

// Une seule instance : relancer l'appli remet la fenêtre existante au premier plan
const isPrimaryInstance = app.requestSingleInstanceLock();
if (!isPrimaryInstance) {
  app.quit();
}

// --open-window=messagerie : lancement depuis un bouton épinglé (Windows)
function requestedKind(argv) {
  const arg = argv.find((a) => a.startsWith('--open-window='));
  return arg ? arg.slice('--open-window='.length) : null;
}

app.on('second-instance', (event, argv) => {
  if (!app.isReady()) return;
  const kind = requestedKind(argv);
  if (kind && windowManager.WINDOW_KINDS[kind]) {
    windowManager.openKind(kind);
  } else {
    windowManager.showMain();
  }
});

// ---------------------------------------------------------------------------
// Liens et nouvelles fenêtres
// ---------------------------------------------------------------------------

// Pages qui ont besoin de la session Geswork : elles restent dans l'appli.
// Le reste (sites tiers, fichiers signés sur un stockage externe...) part dans
// le navigateur par défaut, qui a une barre d'adresse et des onglets.
function isInternalUrl(url) {
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol !== 'https:' && protocol !== 'http:') return false;
    if (new URL(url).origin === APP_ORIGIN) return true;
    return hostname.endsWith('.geswork.fr') && hostname !== 'www.geswork.fr';
  } catch {
    return false;
  }
}

function isBlankUrl(url) {
  return !url || url === 'about:blank';
}

function openExternally(url) {
  try {
    const { protocol } = new URL(url);
    if (['http:', 'https:', 'mailto:', 'tel:'].includes(protocol)) {
      shell.openExternal(url);
    }
  } catch {
    // URL invalide : on ignore
  }
}

// Le site ouvre souvent un onglet vide au clic (window.open('', '_blank')) puis
// lui donne l'adresse quand l'API a répondu. Il appelle aussi .focus() sur la
// fenêtre renvoyée : on ne refuse donc jamais l'ouverture (window.open
// renverrait null et l'action planterait). On crée la fenêtre, puis on la
// ferme si sa destination doit partir dans le navigateur.
function setupWindowOpenHandling(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    if (isBlankUrl(url) || isInternalUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1200,
          height: 850,
          frame: true,
          titleBarStyle: 'default',
          autoHideMenuBar: true,
          icon: windowIcon(),
          webPreferences: {
            spellcheck: true,
            nodeIntegration: false,
            contextIsolation: true,
            preload: PRELOAD,
            zoomFactor: windowManager.getZoom(),
            // Sans ça, la fenêtre hériterait du type de sa fenêtre d'origine
            additionalArguments: ['--geswork-window-kind=popup'],
          },
        },
      };
    }

    openExternally(url);
    // Fenêtre invisible, fermée aussitôt créée (voir did-create-window)
    return { action: 'allow', overrideBrowserWindowOptions: { show: false } };
  });

  contents.on('did-create-window', (child, { url }) => {
    if (!isBlankUrl(url) && !isInternalUrl(url)) {
      setImmediate(() => !child.isDestroyed() && child.destroy());
      return;
    }
    setupChildWindow(child);
  });
}

function setupChildWindow(child) {
  const contents = child.webContents;
  setupWindowOpenHandling(contents);
  setupContextMenu(contents);
  windowManager.setupZoom(contents);

  // L'onglet vide reçoit son adresse depuis la page d'origine : si elle est
  // externe, on l'ouvre dans le navigateur et on ferme la fenêtre vide.
  contents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame || isInternalUrl(event.url) || isBlankUrl(event.url)) return;
    if (event.url.startsWith('blob:') || event.url.startsWith('data:')) return;

    event.preventDefault();
    openExternally(event.url);
    if (isBlankUrl(contents.getURL())) {
      setImmediate(() => !child.isDestroyed() && child.close());
    }
  });
}

// ---------------------------------------------------------------------------
// Téléchargements
// ---------------------------------------------------------------------------

function uniqueDownloadPath(filename) {
  const dir = app.getPath('downloads');
  const ext = path.extname(filename);
  const base = path.basename(filename, ext) || 'telechargement';
  let candidate = path.join(dir, `${base}${ext}`);
  for (let i = 1; fs.existsSync(candidate); i++) {
    candidate = path.join(dir, `${base} (${i})${ext}`);
  }
  return candidate;
}

function setupDownloads() {
  session.defaultSession.on('will-download', (event, item, contents) => {
    const savePath = uniqueDownloadPath(item.getFilename());
    item.setSavePath(savePath);

    // Une fenêtre ouverte juste pour lancer le téléchargement resterait vide
    const win = contents && BrowserWindow.fromWebContents(contents);
    if (win && !windowManager.isManaged(win) && isBlankUrl(contents.getURL())) {
      setImmediate(() => !win.isDestroyed() && win.close());
    }

    item.once('done', (e, state) => {
      if (state !== 'completed') {
        if (state === 'interrupted') {
          dialog.showErrorBox('Téléchargement', `Le téléchargement de « ${item.getFilename()} » a échoué.`);
        }
        return;
      }
      if (process.platform === 'darwin') {
        app.dock.downloadFinished(savePath);
      }
      if (Notification.isSupported()) {
        const notification = new Notification({
          title: 'Téléchargement terminé',
          body: path.basename(savePath),
        });
        notification.on('click', () => shell.openPath(savePath));
        notification.show();
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Fenêtre principale
// ---------------------------------------------------------------------------

function windowIcon() {
  return process.platform === 'darwin'
    ? path.join(__dirname, 'assets/icon.icns')
    : path.join(__dirname, 'assets/icon.ico');
}

const PRELOAD = path.join(__dirname, 'preload.js');

// Appelé pour chaque fenêtre de l'appli (principale, Messagerie, page...)
function setupAppContents(contents, { isMain }) {
  setupWindowOpenHandling(contents);
  setupContextMenu(contents);

  // Fenêtre principale sur Mac : sans barre de titre, l'en-tête et la barre
  // latérale servent à déplacer la fenêtre. Les autres ont une barre de titre.
  if (!isMain) return;
  contents.on('did-finish-load', () => {
    contents.insertCSS(`
            .header, #header, .app-header {
                -webkit-app-region: drag;
            }
            /* Les éléments interactifs dans la barre d'en-tête ne doivent pas être draggable */
            .header button, .header input, #header button, #header input, .app-header button, .app-header input {
                -webkit-app-region: no-drag;
            }
            /* Rendre la sidebar dragable */
            .h-screen.overflow-y-auto.scrollbar.Sidebar_scrollbar__RcHWr {
                -webkit-app-region: drag;
            }
            /* Empêcher les éléments interactifs dans la sidebar d'être dragable */
            .h-screen.overflow-y-auto.scrollbar.Sidebar_scrollbar__RcHWr a,
            .h-screen.overflow-y-auto.scrollbar.Sidebar_scrollbar__RcHWr button,
            .h-screen.overflow-y-auto.scrollbar.Sidebar_scrollbar__RcHWr input,
            .h-screen.overflow-y-auto.scrollbar.Sidebar_scrollbar__RcHWr div {
                -webkit-app-region: no-drag;
            }
        `).catch(err => console.error('Failed to insert CSS', err));
  });
}

// ---------------------------------------------------------------------------
// Clic droit
// ---------------------------------------------------------------------------

function setupContextMenu(contents) {
  contents.on('context-menu', (event, params) => {
    const items = [];
    const separate = () => {
      if (items.length && items[items.length - 1].type !== 'separator') {
        items.push({ type: 'separator' });
      }
    };

    // Correcteur orthographique
    if (params.misspelledWord) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
        items.push({ label: suggestion, click: () => contents.replaceMisspelling(suggestion) });
      }
      items.push({
        label: 'Ajouter au dictionnaire',
        click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
      });
      separate();
    }

    // Liens
    if (params.linkURL) {
      if (isInternalUrl(params.linkURL)) {
        items.push({
          label: 'Ouvrir dans une nouvelle fenêtre',
          click: () => windowManager.openPage(params.linkURL),
        });
      } else if (/^(https?|mailto|tel):/.test(params.linkURL)) {
        items.push({ label: 'Ouvrir dans le navigateur', click: () => openExternally(params.linkURL) });
      }
      items.push({ label: "Copier l'adresse du lien", click: () => clipboard.writeText(params.linkURL) });
      separate();
    }

    // Images
    if (params.mediaType === 'image' && params.srcURL) {
      items.push({ label: "Copier l'image", click: () => contents.copyImageAt(params.x, params.y) });
      separate();
    }

    // Texte
    const { editFlags } = params;
    if (params.isEditable) {
      items.push(
        { label: 'Couper', enabled: editFlags.canCut, click: () => contents.cut() },
        { label: 'Copier', enabled: editFlags.canCopy, click: () => contents.copy() },
        { label: 'Coller', enabled: editFlags.canPaste, click: () => contents.paste() },
        { type: 'separator' },
        { label: 'Tout sélectionner', enabled: editFlags.canSelectAll, click: () => contents.selectAll() },
      );
    } else if (params.selectionText.trim()) {
      items.push({ label: 'Copier', click: () => contents.copy() });
    }

    // Rien de particulier sous la souris : la page elle-même
    if (!items.length && isInternalUrl(params.pageURL)) {
      items.push({
        label: 'Ouvrir la page dans une nouvelle fenêtre',
        click: () => windowManager.openPage(contents.getURL()),
      });
    }

    while (items.length && items[items.length - 1].type === 'separator') items.pop();
    if (!items.length) return;

    const win = BrowserWindow.fromWebContents(contents);
    Menu.buildFromTemplate(items).popup(win ? { window: win } : {});
  });
}

function loadNotificationTest() {
  const notifWindow = new BrowserWindow({
    width: 500,
    height: 500,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: PRELOAD,
      additionalArguments: ['--geswork-window-kind=popup'],
    }
  });

  notifWindow.loadFile(path.join(__dirname, 'notification-test.html'));
}

function focusedContents() {
  const win = BrowserWindow.getFocusedWindow() || windowManager.getMain();
  return win ? win.webContents : null;
}

function buildMenu() {
  const template = [
    {
      label: 'Geswork',  // Ce label définit le nom du premier menu
      submenu: [
        { label: 'À propos de Geswork', role: 'about' },
        { type: 'separator' },
        {
          label: 'Tester les notifications',
          click: () => loadNotificationTest()
        },
        { type: 'separator' },
        {
          label: 'Vérifier les mises à jour',
          click: () => {
            autoUpdater.checkForUpdatesAndNotify();
          }
        },
        { type: 'separator' },
        { role: 'hide', label: 'Masquer Geswork' },
        { type: 'separator' },
        { role: 'quit', label: 'Quitter Geswork' }
      ]
    },
    {
      label: 'Édition',
      submenu: [
        { role: 'undo', label: 'Annuler' },
        { role: 'redo', label: 'Rétablir' },
        { type: 'separator' },
        { role: 'cut', label: 'Couper' },
        { role: 'copy', label: 'Copier' },
        { role: 'paste', label: 'Coller' },
        { role: 'pasteAndMatchStyle', label: 'Coller et adapter le style' },
        { role: 'delete', label: 'Supprimer' },
        { role: 'selectAll', label: 'Tout sélectionner' }
      ]
    },
    {
      label: 'Présentation',
      submenu: [
        {
          label: 'Précédent',
          accelerator: 'CmdOrCtrl+[',
          click: () => {
            const c = focusedContents();
            if (c && c.navigationHistory.canGoBack()) c.navigationHistory.goBack();
          }
        },
        {
          label: 'Suivant',
          accelerator: 'CmdOrCtrl+]',
          click: () => {
            const c = focusedContents();
            if (c && c.navigationHistory.canGoForward()) c.navigationHistory.goForward();
          }
        },
        { type: 'separator' },
        { role: 'reload', label: 'Recharger' },
        { role: 'forceReload', label: 'Forcer le rechargement' },
        { role: 'toggleDevTools', label: 'Outils de développement' },
        { type: 'separator' },
        {
          label: 'Zoom',
          submenu: [
            ...windowManager.ZOOM_LEVELS.map((zoom) => ({
              label: `${Math.round(zoom * 100)} %`,
              type: 'radio',
              checked: Math.abs(windowManager.getZoom() - zoom) < 0.001,
              click: () => windowManager.setZoom(zoom)
            }))
          ]
        },
        {
          label: 'Taille réelle (100 %)',
          accelerator: 'CmdOrCtrl+0',
          click: () => windowManager.setZoom(1)
        },
        {
          label: 'Zoom avant',
          accelerator: 'CmdOrCtrl+Plus',
          click: () => windowManager.stepZoom(1)
        },
        // Même action sans Maj (Cmd + =), comme dans les navigateurs
        {
          label: 'Zoom avant',
          accelerator: 'CmdOrCtrl+=',
          visible: false,
          acceleratorWorksWhenHidden: true,
          click: () => windowManager.stepZoom(1)
        },
        {
          label: 'Zoom arrière',
          accelerator: 'CmdOrCtrl+-',
          click: () => windowManager.stepZoom(-1)
        },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Plein écran' }
      ]
    },
    {
      label: 'Fenêtre',
      role: 'window',
      submenu: [
        {
          label: 'Nouvelle fenêtre',
          accelerator: 'CmdOrCtrl+N',
          click: () => windowManager.openPage(APP_URL)
        },
        {
          label: 'Ouvrir la page dans une nouvelle fenêtre',
          accelerator: 'CmdOrCtrl+Shift+N',
          click: () => {
            const c = focusedContents();
            const url = c && c.getURL();
            windowManager.openPage(isInternalUrl(url) ? url : APP_URL);
          }
        },
        { type: 'separator' },
        {
          label: 'Fenêtre principale',
          accelerator: 'CmdOrCtrl+1',
          click: () => windowManager.showMain()
        },
        ...Object.entries(windowManager.WINDOW_KINDS).map(([kind, config]) => ({
          label: config.label,
          accelerator: config.accelerator,
          click: () => windowManager.openKind(kind)
        })),
        { type: 'separator' },
        { role: 'minimize', label: 'Réduire' },
        { role: 'zoom', label: 'Agrandir' },
        { role: 'close', label: 'Fermer la fenêtre' },
        ...(process.platform === 'darwin'
          ? [{ type: 'separator' }, { role: 'front', label: 'Tout ramener au premier plan' }]
          : [])
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Configuration des mises à jour automatiques
function setupAutoUpdater() {
  // Logging pour le débogage
  autoUpdater.logger = require('electron-log');
  autoUpdater.logger.transports.file.level = 'info';

  // Vérifier les mises à jour au démarrage
  autoUpdater.checkForUpdatesAndNotify();

  // Vérifier périodiquement les mises à jour (toutes les 4 heures)
  setInterval(() => {
    autoUpdater.checkForUpdates();
  }, 4 * 60 * 60 * 1000);

  // Écouteurs d'événements pour les mises à jour
  autoUpdater.on('update-available', (info) => {
    // Informer l'utilisateur qu'une mise à jour est disponible
    const dialogOpts = {
      type: 'info',
      buttons: ['Ok'],
      title: 'Mise à jour disponible',
      message: `Une nouvelle version (${info.version}) de Geswork est disponible et sera téléchargée automatiquement.`
    };
    dialog.showMessageBox(dialogOpts);
  });

  autoUpdater.on('update-downloaded', (info) => {
    // Informer l'utilisateur que la mise à jour est prête à être installée
    const dialogOpts = {
      type: 'info',
      buttons: ['Redémarrer', 'Plus tard'],
      title: 'Mise à jour prête',
      message: 'Une mise à jour a été téléchargée. Redémarrez l\'application pour appliquer les changements.'
    };

    dialog.showMessageBox(dialogOpts).then((returnValue) => {
      if (returnValue.response === 0) {
        // Si l'utilisateur clique sur "Redémarrer"
        // Les fenêtres ouvertes seront rouvertes après la mise à jour
        windowManager.prepareForQuit();
        autoUpdater.quitAndInstall();
      }
    });
  });

  autoUpdater.on('error', (err) => {
    // En cas d'erreur lors de la mise à jour
    console.error('Erreur lors de la mise à jour:', err);
  });
}

app.whenReady().then(() => {
  if (!isPrimaryInstance) return;
  windowManager.init({
    appUrl: APP_URL,
    isInternalUrl,
    preload: PRELOAD,
    icon: windowIcon(),
    setupContents: setupAppContents,
    // Le menu montre le niveau choisi
    onZoomChanged: () => buildMenu(),
  });
  buildMenu();
  setupDownloads();
  windowManager.restoreLayout();

  const kind = requestedKind(process.argv);
  if (kind && windowManager.WINDOW_KINDS[kind]) windowManager.openKind(kind);

  // Configurer les mises à jour automatiques
  setupAutoUpdater();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Mac : clic sur l'icône du Dock
app.on('activate', (event, hasVisibleWindows) => {
  if (!app.isReady() || !isPrimaryInstance) return;
  if (!hasVisibleWindows) windowManager.showMain();
});

// Avec plusieurs fenêtres ouvertes, chacune reçoit le même événement du serveur
// et demande la même notification : on n'en affiche qu'une.
const NOTIFICATION_DEDUP_MS = 5000;
const recentNotifications = new Map();

function isDuplicateNotification(key) {
  const now = Date.now();
  for (const [k, time] of recentNotifications) {
    if (now - time > NOTIFICATION_DEDUP_MS) recentNotifications.delete(k);
  }
  if (recentNotifications.has(key)) return true;
  recentNotifications.set(key, now);
  return false;
}

// Ouvre l'adresse d'une notification : dans la fenêtre dédiée qui lui
// correspond si elle est ouverte (ex. un mail dans Messagerie), sinon dans la
// fenêtre principale.
function openNotificationUrl(url) {
  let fullURL;
  try {
    // Adresse absolue, ou relative au site (« ?openchat=12 », « /webmail »)
    fullURL = /^https?:\/\//.test(url)
      ? url
      : `${APP_ORIGIN}${url.startsWith('/') ? '' : '/'}${url}`;
    new URL(fullURL);
  } catch {
    return;
  }

  const kind = windowManager.kindForUrl(fullURL);
  const win = (kind && windowManager.findKind(kind)) || windowManager.showMain();
  win.loadURL(fullURL);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// Fonction pour envoyer une notification
function sendNotification(title, body, icon, url) {
  if (!Notification.isSupported()) return false;
  if (isDuplicateNotification(JSON.stringify([title, body, url || '']))) return true;

  const notification = new Notification({
    title: title,
    body: body,
    icon: icon || path.join(__dirname, 'assets/icon.png'),
    silent: false
  });

  notification.on('click', () => {
    if (url) {
      openNotificationUrl(url);
    } else {
      windowManager.showMain();
    }
  });

  notification.show();
  return true;
}

// Écouteur d'événement IPC pour les notifications
ipcMain.handle('send-notification', (event, args) => {
  const { title, body, icon, url } = args;
  return sendNotification(title, body, icon, url);
});

// Presse-papiers : le preload est isolé et n'a pas accès au module clipboard
ipcMain.handle('clipboard-read-text', () => clipboard.readText());
ipcMain.handle('clipboard-write-text', (event, text) => {
  clipboard.writeText(String(text ?? ''));
  return true;
});

// Ajoutez également un écouteur IPC pour permettre à l'interface utilisateur de vérifier les mises à jour
ipcMain.handle('check-for-updates', async () => {
  if (process.env.NODE_ENV === 'development') {
    return { updateAvailable: false, message: 'Mises à jour désactivées en mode développement' };
  }

  try {
    return await autoUpdater.checkForUpdates();
  } catch (error) {
    console.error('Erreur lors de la vérification des mises à jour:', error);
    return { updateAvailable: false, error: error.message };
  }
});

// ---------------------------------------------------------------------------
// Fenêtres et pastille, à disposition du site (voir preload.js)
// ---------------------------------------------------------------------------

function isFromGeswork(event) {
  const url = event.senderFrame && event.senderFrame.url;
  return !!url && isInternalUrl(url);
}

// Ouvre une fenêtre dédiée (« messagerie ») ou une page dans une nouvelle fenêtre
ipcMain.handle('windows:open', (event, target) => {
  if (!isFromGeswork(event) || typeof target !== 'string') return false;
  if (windowManager.WINDOW_KINDS[target]) {
    return !!windowManager.openKind(target);
  }
  let url;
  try {
    url = new URL(target, event.senderFrame.url).toString();
  } catch {
    return false;
  }
  return !!windowManager.openPage(url);
});

ipcMain.handle('windows:open-main', (event) => {
  if (!isFromGeswork(event)) return false;
  windowManager.showMain();
  return true;
});

// Nombre de messages non lus, affiché sur l'icône de l'appli
ipcMain.handle('badge:set-count', (event, count) => {
  if (!isFromGeswork(event)) return false;
  windowManager.setBadgeCount(count);
  return true;
});
