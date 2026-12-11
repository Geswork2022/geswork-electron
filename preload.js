const { contextBridge, ipcRenderer } = require('electron');

// Type de fenêtre, donné par le processus principal :
// 'main' (fenêtre principale), 'messagerie', 'page' (page ouverte dans une
// nouvelle fenêtre) ou 'popup' (fenêtre ouverte par le site).
const KIND_ARG = '--geswork-window-kind=';
const windowKind = (process.argv.find((a) => a.startsWith(KIND_ARG)) || '').slice(KIND_ARG.length) || 'main';

// Repère pour le CSS du site, par exemple pour masquer la barre latérale dans
// la fenêtre Messagerie :
//   html[data-geswork-window="messagerie"] .sidebar { display: none; }
function markDocument() {
  const html = document.documentElement;
  if (html) {
    html.dataset.gesworkDesktop = 'true';
    html.dataset.gesworkWindow = windowKind;
  }
}
markDocument();
window.addEventListener('DOMContentLoaded', markDocument);

// Exposez des fonctionnalités de l'API Electron au navigateur
contextBridge.exposeInMainWorld('electron', {
  // Type de la fenêtre où la page est affichée (voir plus haut)
  windowKind,

  // Fonction pour créer une région de drag
  createDragRegion: (selector) => {
    document.addEventListener('DOMContentLoaded', () => {
      const element = document.querySelector(selector);
      if (element) {
        element.style.webkitAppRegion = 'drag';
      }
    });
  },

  // Exposer les fonctions de notification dans un sous-objet
  notification: {
    sendNotification: async (title, body, icon, url) => {
      return await ipcRenderer.invoke('send-notification', { title, body, icon, url });
    }
  },
  clipboard: {
    readText: () => ipcRenderer.invoke('clipboard-read-text'),
    writeText: (text) => ipcRenderer.invoke('clipboard-write-text', text)
  },

  // Fenêtres
  windows: {
    // open('messagerie') : fenêtre dédiée (remise au premier plan si déjà ouverte)
    // open('/missions/12') : page dans une nouvelle fenêtre
    open: (target) => ipcRenderer.invoke('windows:open', target),
    openMain: () => ipcRenderer.invoke('windows:open-main')
  },

  // Nombre de non-lus affiché sur l'icône de l'appli (0 pour l'effacer)
  badge: {
    setCount: (count) => ipcRenderer.invoke('badge:set-count', count)
  },

  // Ajouter les fonctions de mise à jour
  updater: {
    checkForUpdates: async () => {
      return await ipcRenderer.invoke('check-for-updates');
    }
  }
});

// Fenêtre principale uniquement : espace pour les boutons de fenêtre du Mac
// au-dessus de la barre latérale (les autres fenêtres ont une barre de titre).
if (windowKind === 'main') {
  window.addEventListener('DOMContentLoaded', () => {
    const applyPadding = () => {
        const targetDiv = document.querySelector('.h-screen.overflow-y-auto.scrollbar.Sidebar_scrollbar__RcHWr');
        if (targetDiv) {
            targetDiv.style.paddingTop = '20px';
        }
    };

    // Exécute immédiatement après le chargement initial
    applyPadding();

    // Observe les changements dans le DOM au cas où la div est chargée plus tard
    const observer = new MutationObserver(() => applyPadding());
    observer.observe(document.body, { childList: true, subtree: true });
  });
}
