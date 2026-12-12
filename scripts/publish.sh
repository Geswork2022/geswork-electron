#!/bin/sh
# Publie Geswork (Mac signé et notarisé + Windows x64) dans un brouillon de release GitHub.
#
# Les identifiants viennent du trousseau macOS, jamais d'un fichier du dépôt :
#   - notarisation : profil notarytool "geswork-notary" (APPLE_KEYCHAIN_PROFILE pour un autre nom)
#   - GitHub : token rangé une fois avec
#       security add-generic-password -a "$USER" -s geswork-github-token -w
#     (GH_TOKEN déjà défini dans l'environnement reste prioritaire)
set -e

: "${APPLE_KEYCHAIN_PROFILE:=geswork-notary}"
export APPLE_KEYCHAIN_PROFILE

if [ -z "$GH_TOKEN" ]; then
  if ! GH_TOKEN=$(security find-generic-password -s geswork-github-token -w 2>/dev/null); then
    echo "Token GitHub introuvable dans le trousseau. Rangez-le une fois avec :" >&2
    echo '  security add-generic-password -a "$USER" -s geswork-github-token -w' >&2
    exit 1
  fi
  export GH_TOKEN
fi

node scripts/check-mac-notarization.js
exec electron-builder build --mac --win --publish always "$@"
