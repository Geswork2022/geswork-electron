// Vérifie, avant un build Mac, que les identifiants de notarisation Apple sont là.
//
// Sans eux, electron-builder signe l'appli mais saute la notarisation sans
// erreur : macOS refuse alors de l'ouvrir après téléchargement (« Apple n'a pas
// pu confirmer que Geswork ne contenait pas de logiciel malveillant »).
//
// SKIP_NOTARIZATION=1 pour un build de test qui ne sera pas distribué.

if (process.platform !== 'darwin' || process.env.SKIP_NOTARIZATION === '1') {
  process.exit(0);
}

const env = process.env;
const appleId = env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD;
const apiKey = env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER;
const keychain = env.APPLE_KEYCHAIN_PROFILE;

if (appleId || apiKey || keychain) {
  process.exit(0);
}

console.error(`
Notarisation Apple : identifiants manquants, le build est arrêté.

Sans notarisation, macOS bloque l'appli téléchargée. Définissez l'une de ces options :

  1. Identifiant Apple + mot de passe pour app (appleid.apple.com > Mots de passe pour app)
       export APPLE_ID="adresse@exemple.fr"
       export APPLE_APP_SPECIFIC_PASSWORD="xxxx-xxxx-xxxx-xxxx"

  2. Profil du trousseau, créé une fois avec :
       xcrun notarytool store-credentials geswork-notary --apple-id ... --team-id R5TR4GT5CG
     puis :
       export APPLE_KEYCHAIN_PROFILE="geswork-notary"

Pour un build de test non distribué : SKIP_NOTARIZATION=1 npm run build
`);
process.exit(1);
