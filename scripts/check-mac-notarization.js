// Vérifie, avant un build Mac, que les identifiants de notarisation Apple sont là.
//
// Sans eux, electron-builder signe l'appli mais saute la notarisation sans
// erreur : macOS refuse alors de l'ouvrir après téléchargement (« Apple n'a pas
// pu confirmer que Geswork ne contenait pas de logiciel malveillant »).
//
// package.json déclare "notarize": true : l'équipe (R5TR4GT5CG) vient du profil
// du trousseau ou de la clé d'API. Avec cette config, electron-builder 24 envoie
// la méthode identifiant Apple + mot de passe vers altool, qu'Apple a arrêté :
// elle est donc refusée ici.
//
// SKIP_NOTARIZATION=1 pour un build de test qui ne sera pas distribué.

if (process.platform !== 'darwin' || process.env.SKIP_NOTARIZATION === '1') {
  process.exit(0);
}

const env = process.env;
const keychain = env.APPLE_KEYCHAIN_PROFILE;
const apiKey = env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER;
const appleId = env.APPLE_ID || env.APPLE_APP_SPECIFIC_PASSWORD;

if (appleId) {
  console.error(`
Notarisation Apple : APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD ne sont plus pris en charge.

Avec "notarize": true, electron-builder les enverrait vers altool, qu'Apple a arrêté.
Retirez-les de l'environnement (unset APPLE_ID APPLE_APP_SPECIFIC_PASSWORD) et utilisez
le profil du trousseau (voir le README, « Création du package de l'application »).
`);
  process.exit(1);
}

if (keychain || apiKey) {
  process.exit(0);
}

console.error(`
Notarisation Apple : identifiants manquants, le build est arrêté.

Sans notarisation, macOS bloque l'appli téléchargée. Définissez l'une de ces options :

  1. Profil du trousseau (recommandé), créé une fois avec une clé d'API App Store Connect :
       xcrun notarytool store-credentials geswork-notary \\
         --key ~/.appstoreconnect/private_keys/AuthKey_<KEY_ID>.p8 \\
         --key-id <KEY_ID> --issuer <ISSUER_ID>
     puis :
       export APPLE_KEYCHAIN_PROFILE="geswork-notary"

  2. Clé d'API directement :
       export APPLE_API_KEY=~/.appstoreconnect/private_keys/AuthKey_<KEY_ID>.p8
       export APPLE_API_KEY_ID=<KEY_ID>
       export APPLE_API_ISSUER=<ISSUER_ID>

Pour un build de test non distribué : SKIP_NOTARIZATION=1 npm run build
`);
process.exit(1);
