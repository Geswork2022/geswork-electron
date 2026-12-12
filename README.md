# Geswork Electron

Une application desktop pour Geswork, enveloppant l'interface web de Geswork dans une application Electron.

## Description

Geswork Electron permet d'accéder à l'interface web pro.geswork.fr dans une application native, offrant une meilleure intégration avec le système d'exploitation.

## Fonctionnalités

- Interface native macOS/Windows
- Barre de menu personnalisée pour macOS
- Navigation via la sidebar
- Expérience utilisateur optimisée pour desktop
- Plusieurs fenêtres (par exemple la messagerie sur un écran, le reste de Geswork sur un autre), restaurées au lancement suivant

## Fenêtres

| Action | Raccourci |
|---|---|
| Nouvelle fenêtre (accueil) | `Cmd/Ctrl+N` |
| Ouvrir la page actuelle dans une nouvelle fenêtre | `Cmd/Ctrl+Maj+N` |
| Fenêtre principale | `Cmd/Ctrl+1` |
| Messagerie (`/webmail`) | `Cmd/Ctrl+2` |

- Zoom de l'interface (menu Présentation > Zoom, de 67 % à 150 %, ou `Cmd/Ctrl` + `+` / `-` / `0`, ou `Ctrl` + molette). Il s'applique à toutes les fenêtres et reste d'un lancement à l'autre. Sur un écran Retina, 80 ou 90 % donne plus de place.
- Clic droit sur un lien Geswork : « Ouvrir dans une nouvelle fenêtre ». Le clic droit propose aussi copier / coller et les corrections d'orthographe.
- La fenêtre Messagerie est unique : la rouvrir la remet au premier plan.
- La disposition (adresse, taille, position, écran) est enregistrée dans `window-state.json`, dans le dossier de données de l'appli. Une fenêtre enregistrée sur un écran débranché depuis réapparaît au centre de l'écran principal.
- Sous Windows, la Messagerie a son propre bouton dans la barre des tâches. L'épingler relance l'appli directement sur la messagerie (`--open-window=messagerie`).
- Une notification demandée par plusieurs fenêtres en même temps (même titre, même texte) ne s'affiche qu'une fois.

Pour ajouter une fenêtre dédiée, il suffit d'une entrée dans `WINDOW_KINDS` (`window-manager.js`). Le menu suit automatiquement.

## API disponible pour le site (`window.electron`)

```js
window.electron.windowKind            // 'main', 'messagerie', 'page' ou 'popup'
window.electron.windows.open('messagerie')   // fenêtre dédiée
window.electron.windows.open('/missions/12') // page dans une nouvelle fenêtre
window.electron.windows.openMain()
window.electron.badge.setCount(3)     // non-lus sur l'icône (0 pour effacer)
```

La page reçoit aussi `data-geswork-window` sur la balise `<html>`. Par exemple, pour masquer la barre latérale dans la fenêtre Messagerie :

```css
html[data-geswork-window="messagerie"] .sidebar { display: none; }
```

## Installation

### Prérequis

- Node.js (version 14 ou supérieure)
- npm (inclus avec Node.js)

### Installation des dépendances

```bash
# Cloner le dépôt
git clone https://github.com/Geswork2022/geswork-electron.git
cd geswork-electron

# Installer les dépendances
npm install
```

### Démarrage de l'application en mode développement

```bash
npm start
```

Pour pointer vers un front local (hors application packagée) :

```bash
GESWORK_APP_URL=http://localhost:3000 npm start
```

### Création du package de l'application

Version à distribuer : Mac (Apple Silicon + Intel, signée et notarisée par Apple) et Windows x64, envoyée en brouillon de release sur GitHub.

Prérequis sur le Mac qui publie (une seule fois) :

- Le certificat « Developer ID Application: GSME (R5TR4GT5CG) » **avec sa clé privée** dans le trousseau « session ». Vérification : `security find-identity -v -p codesigning` doit afficher 1 identité valide. Si elle est listée mais pas valide, il manque l'intermédiaire Apple [Developer ID G2](https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer).
- Un profil de notarisation dans le trousseau, créé à partir d'une clé d'API App Store Connect (Utilisateurs et accès › Intégrations › Clés de l'équipe, accès Developer). Garder le fichier `.p8` hors du dépôt :

  ```bash
  xcrun notarytool store-credentials geswork-notary --key ~/.appstoreconnect/private_keys/AuthKey_<KEY_ID>.p8 --key-id <KEY_ID> --issuer <ISSUER_ID>
  ```

- Sur un Mac Apple Silicon, Rosetta 2 (`softwareupdate --install-rosetta`) : electron-builder s'en sert pour préparer l'exécutable Windows.

- Un token GitHub avec droit d'écriture sur le dépôt, rangé dans le trousseau (la commande le demande sans l'afficher) :

  ```bash
  security add-generic-password -a "$USER" -s geswork-github-token -w
  ```

Publication (`scripts/publish.sh` lit le profil `geswork-notary` et le token dans le trousseau) :

```bash
npm run publish
```

Les fichiers arrivent dans un brouillon de release : rien n'est proposé aux utilisateurs avant « Publish release » sur GitHub.

Sans notarisation, macOS refuse d'ouvrir l'appli téléchargée (« Apple n'a pas pu confirmer que Geswork ne contenait pas de logiciel malveillant »), et une appli Mac non signée ne peut pas se mettre à jour automatiquement. `npm run build` et `npm run publish` s'arrêtent donc sur Mac si les identifiants manquent (voir `scripts/check-mac-notarization.js`). La méthode identifiant Apple + mot de passe pour app n'est plus acceptée : avec `"notarize": true`, electron-builder 24 la confierait à `altool`, qu'Apple a arrêté. Pour un build de test non distribué : `SKIP_NOTARIZATION=1 npm run build`.

Ancienne méthode, sans signature ni notarisation (tests uniquement) :

Pour macOS :

```bash
npx electron-packager . "Geswork" --platform=darwin --arch=x64 --icon=./assets/icon.icns --overwrite
```

Pour Windows (nécessite Wine sur macOS) :

```bash
npx electron-packager . "Geswork" --platform=win32 --arch=x64 --icon=./assets/icon.ico --overwrite
```

## Structure du projet

- `main.js` - Point d'entrée de l'application Electron
- `window-manager.js` - Fenêtres, disposition enregistrée, pastille de non-lus
- `preload.js` - Script préchargé pour l'intégration avec le contenu web
- `assets/` - Ressources graphiques comme les icônes
- `package.json` - Configuration du projet et dépendances

## Licence

ISC 