const { app, BrowserWindow, screen, Menu, Notification, ipcMain, dialog, shell, clipboard, session } = require('electron');
const fs = require('fs');
const path = require('path');
const { autoUpdater } = require('electron-updater');

const APP_URL = 'https://pro.geswork.fr';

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

let mainWindow = null;

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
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
    if (win && win !== mainWindow && isBlankUrl(contents.getURL())) {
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

function createMainWindow() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;

  mainWindow = new BrowserWindow({
    width: width,
    height: height,
    icon: windowIcon(),
    frame: process.platform === 'darwin' ? false : true,
    titleBarStyle: process.platform === 'darwin' ? 'hidden' : 'default',
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: {
      spellcheck: true,
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  setupWindowOpenHandling(mainWindow.webContents);

  mainWindow.loadURL(APP_URL);

  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents.insertCSS(`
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

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function loadNotificationTest() {
  const notifWindow = new BrowserWindow({
    width: 500,
    height: 500,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  notifWindow.loadFile(path.join(__dirname, 'notification-test.html'));
}

function focusedContents() {
  const win = BrowserWindow.getFocusedWindow() || mainWindow;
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
        { role: 'resetZoom', label: 'Taille réelle' },
        { role: 'zoomIn', label: 'Zoom avant' },
        { role: 'zoomOut', label: 'Zoom arrière' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Plein écran' }
      ]
    },
    {
      label: 'Fenêtre',
      role: 'window',
      submenu: [
        { role: 'minimize', label: 'Réduire' },
        { role: 'zoom', label: 'Agrandir' },
        { role: 'close', label: 'Fermer la fenêtre' }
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
  buildMenu();
  setupDownloads();
  createMainWindow();

  // Configurer les mises à jour automatiques
  setupAutoUpdater();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (mainWindow === null) {
    createMainWindow();
  } else {
    mainWindow.show();
  }
});

// Fonction pour envoyer une notification
function sendNotification(title, body, icon, url) {
  if (Notification.isSupported()) {
    const notification = new Notification({
      title: title,
      body: body,
      icon: icon || path.join(__dirname, 'assets/icon.png'),
      silent: false
    });

    // Ajouter un gestionnaire d'événement pour le clic sur la notification
    if (url) {
      notification.on('click', () => {
        // Vérifier si la fenêtre principale existe
        if (mainWindow) {
          // Si l'URL est absolue (commence par http ou https)
          if (url.startsWith('http://') || url.startsWith('https://')) {
            mainWindow.loadURL(url);
          }
          // Si c'est une URL relative au site déjà chargé
          else {
            // Obtenir l'URL actuelle
            const currentURL = mainWindow.webContents.getURL();
            // Extraire la base de l'URL (domaine)
            const baseURL = new URL(currentURL).origin;
            // Construire l'URL complète
            const fullURL = `${baseURL}${url.startsWith('/') ? '' : '/'}${url}`;
            mainWindow.loadURL(fullURL);
          }

          // Remettre le focus sur la fenêtre principale
          mainWindow.show();
          mainWindow.focus();
        }
      });
    }

    notification.show();
    return true;
  }
  return false;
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
