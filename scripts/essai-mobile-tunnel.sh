#!/usr/bin/env bash
# Essai réel du téléphone (brouillon local de l'état des lieux) sur la base
# de DEV, en https par un tunnel rapide Cloudflare (décision 20 de
# tmp/decisions-hors-connexion.md, 2026-12-13 : jamais en production,
# tunnel fermé juste après l'essai, la base de dev contient des données
# réelles).
#
# Lancement, depuis Git Bash, à la racine du dépôt :
#   bash scripts/essai-mobile-tunnel.sh
#   bash scripts/essai-mobile-tunnel.sh --attente 30
# Ctrl+C ferme le tunnel et le backend.
# --attente N : laisse N minutes (1 à 60) à Cloudflare pour publier le nom du
# tunnel, au lieu de 90 s (environ 12 min le 2026-12-17 : défaut
# reconnu par Cloudflare, github.com/cloudflare/cloudflared/issues/1835).
#
# Ce que fait le script, dans l'ordre (arrêt au premier refus) :
#   1. refuse sans cloudflared, sans base de dev (DATABASE_URL), sans
#      verrou Basic de /mobile/ complet, sans Postgres de dev ni Gotenberg,
#      si la base de dev n'a pas toutes les migrations du dépôt (lecture
#      seule), ou si le port 3000 est déjà pris (pnpm dev ouvert) ;
#   2. construit backend et mobile-web comme le Dockerfile (base /mobile/,
#      API relative), contrôle le build, le copie dans
#      apps/backend/dist/mobile-web-dist (chemin lu par main.ts) ;
#   3. lance le backend compilé (port 3000, sans mode watch) avec un
#      JWT_SECRET aléatoire, jamais affiché : sans JWT_SECRET dans
#      apps/backend/.env, le backend de dev signe ses jetons avec un secret
#      écrit dans le code, inacceptable derrière une adresse publique ;
#   4. ouvre le tunnel, contrôle /mobile/ derrière l'adresse https (verrou,
#      CSP, service worker, manifeste, no-cache, API même origine), puis
#      affiche l'adresse.
# Le script n'écrit rien dans la base (il n'y lit que le nombre de
# migrations appliquées). Le backend lancé est le backend de
# dev ordinaire (mêmes tâches planifiées que `pnpm dev`).
# Garde-fous et contrôles : apps/backend/scripts/essai-mobile-tunnel.ts.
set -euo pipefail

ATTENTE_SECONDES=90
if [ $# -gt 0 ]; then
  if [ $# -ne 2 ] || [ "$1" != "--attente" ] || ! [[ "$2" =~ ^([1-9]|[1-5][0-9]|60)$ ]]; then
    echo "Usage : bash scripts/essai-mobile-tunnel.sh [--attente <minutes, de 1 à 60>]" >&2
    exit 1
  fi
  ATTENTE_SECONDES=$(($2 * 60))
fi

RACINE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DOSSIER_BACKEND="$RACINE/apps/backend"
PORT_ESSAI=3000
TSX="$DOSSIER_BACKEND/node_modules/.bin/tsx"
PID_BACKEND=""
PID_TUNNEL=""
JOURNAUX=""

chemin_natif() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s\n' "$1"; fi
}

controle() {
  (cd "$DOSSIER_BACKEND" && "$TSX" scripts/essai-mobile-tunnel.ts "$@")
}

# Arrête un processus lancé par ce script et ses enfants (Windows : par
# son identifiant natif, taskkill /T ; ailleurs : kill).
arreter() {
  local pid="$1" pid_natif
  [ -n "$pid" ] || return 0
  if kill -0 "$pid" 2>/dev/null; then
    pid_natif="$(cat "/proc/$pid/winpid" 2>/dev/null || true)"
    if [ -n "$pid_natif" ]; then
      taskkill //PID "$pid_natif" //T //F >/dev/null 2>&1 || true
    fi
    kill "$pid" 2>/dev/null || true
  fi
}

fermer() {
  local code=$?
  trap - EXIT INT TERM
  if [ -n "$PID_TUNNEL$PID_BACKEND" ]; then
    echo
    echo "Fermeture du tunnel et du backend..."
    arreter "$PID_TUNNEL"
    arreter "$PID_BACKEND"
    wait 2>/dev/null || true
    echo "Tunnel et backend fermés : l'adresse ne répond plus."
  fi
  if [ -n "$JOURNAUX" ]; then
    echo "Journaux de cette session : $JOURNAUX"
  fi
  exit "$code"
}
trap fermer EXIT
trap 'exit 130' INT TERM

# --- 1. Refus avant toute commande -------------------------------------
if ! command -v cloudflared >/dev/null 2>&1; then
  cat >&2 <<'MESSAGE'
Refus : cloudflared est introuvable. À faire une fois, par toi :
  1. télécharger cloudflared-windows-amd64.exe depuis
     https://github.com/cloudflare/cloudflared/releases/latest
  2. le renommer en cloudflared.exe et le placer dans le dossier bin de ton
     profil (C:\Users\<toi>\bin, à créer s'il n'existe pas : Git Bash le
     met déjà dans son PATH) ;
  3. rouvrir Git Bash, vérifier avec : cloudflared --version
Aucun compte Cloudflare n'est nécessaire (tunnel rapide).
MESSAGE
  exit 1
fi
if [ ! -x "$TSX" ]; then
  echo "Refus : $TSX introuvable, lance d'abord : pnpm install" >&2
  exit 1
fi

controle verifier-config
if ! (exec 3<>/dev/tcp/127.0.0.1/5433) 2>/dev/null; then
  echo "Refus : Postgres de dev injoignable (port 5433). Lance-le : docker compose up -d" >&2
  exit 1
fi
# Base de dev au niveau des migrations du dépôt (lecture seule) : sans la
# dernière migration, l'essai échoue de façon trompeuse (essai du
# 2026-12-13, photos en 500 sans la 0084).
controle verifier-migrations
controle verifier-gotenberg

# Code 7 de curl = connexion refusée, donc port libre (sous Windows, le
# refus arrive après 1 à 2 s : délai large, sinon un port libre passerait
# pour pris).
code_port=0
curl -s -o /dev/null --max-time 8 "http://127.0.0.1:$PORT_ESSAI/" || code_port=$?
if [ "$code_port" -ne 7 ]; then
  echo "Refus : le port $PORT_ESSAI est déjà pris (pnpm dev ouvert ?). Ferme-le, puis relance." >&2
  exit 1
fi

# --- 2. Build comme pour la production ---------------------------------
# Le Dockerfile construit mobile-web sans aucun fichier .env (.dockerignore).
# Ici, Vite lirait le .env.production versionné de la racine (URL du
# backend de PRODUCTION, pour l'installeur desktop) : VITE_API_URL vide
# dans l'environnement du build, qui l'emporte sur les fichiers .env (API
# relative, même origine), et MOBILE_WEB_BASE_PATH retirée (/mobile/).
# mobile-web est construit hors turbo, qui ne transmettrait pas forcément
# ces variables ; verifier-build refuse de toute façon un build dont la
# CSP ouvre l'API à une autre origine.
echo "Construction du backend et de l'appli du téléphone (comme le Dockerfile)..."
(cd "$RACINE" && pnpm turbo run build --filter=backend --filter='mobile-web^...' --force)
(cd "$RACINE/apps/mobile-web" && env -u MOBILE_WEB_BASE_PATH VITE_API_URL= pnpm run build)
controle verifier-build ../mobile-web/dist
mkdir -p "$DOSSIER_BACKEND/dist/mobile-web-dist"
cp -R "$RACINE/apps/mobile-web/dist/." "$DOSSIER_BACKEND/dist/mobile-web-dist/"

# --- 3. Backend de dev compilé ------------------------------------------
JOURNAUX="$(mktemp -d -t essai-mobile-XXXXXX)"
JWT_SECRET_ESSAI="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(48).toString("base64url"))')"
echo "Démarrage du backend (port $PORT_ESSAI, journal : $JOURNAUX/backend.log)..."
(cd "$DOSSIER_BACKEND" && PORT="$PORT_ESSAI" JWT_SECRET="$JWT_SECRET_ESSAI" exec node dist/main.js) \
  >"$JOURNAUX/backend.log" 2>&1 </dev/null &
PID_BACKEND=$!
unset JWT_SECRET_ESSAI

pret=""
for _ in $(seq 1 90); do
  if ! kill -0 "$PID_BACKEND" 2>/dev/null; then
    echo "Refus : le backend s'est arrêté au démarrage. Fin de son journal :" >&2
    tail -n 30 "$JOURNAUX/backend.log" >&2
    exit 1
  fi
  if [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:$PORT_ESSAI/health" || true)" = "200" ]; then
    pret="oui"
    break
  fi
  sleep 1
done
if [ -z "$pret" ]; then
  echo "Refus : le backend ne répond pas après 90 s. Fin de son journal :" >&2
  tail -n 30 "$JOURNAUX/backend.log" >&2
  exit 1
fi

# --- 4. Tunnel et contrôles derrière l'adresse https -------------------
echo "Ouverture du tunnel..."
cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$PORT_ESSAI" >"$JOURNAUX/tunnel.log" 2>&1 </dev/null &
PID_TUNNEL=$!

ADRESSE=""
for _ in $(seq 1 30); do
  if ! kill -0 "$PID_TUNNEL" 2>/dev/null; then
    echo "Refus : cloudflared s'est arrêté. Fin de son journal :" >&2
    tail -n 30 "$JOURNAUX/tunnel.log" >&2
    exit 1
  fi
  ADRESSE="$(controle adresse-tunnel "$(chemin_natif "$JOURNAUX/tunnel.log")" || true)"
  [ -n "$ADRESSE" ] && break
  sleep 2
done
if [ -z "$ADRESSE" ]; then
  echo "Refus : aucune adresse de tunnel après 60 s. Fin du journal de cloudflared :" >&2
  tail -n 30 "$JOURNAUX/tunnel.log" >&2
  exit 1
fi

# Le contrôle ne passe ni par la box ni par Windows : leur demander un nom pas
# encore publié leur ferait garder la réponse « inconnu », et le téléphone en
# Wi-Fi (même box) en hériterait. Même raison de ne pas l'ouvrir trop tôt.
echo "Tunnel : $ADRESSE"
echo "N'ouvre PAS encore cette adresse (ni téléphone, ni PC) : attends « Prêt »."
echo "Attente de sa publication par Cloudflare (jusqu'à $ATTENTE_SECONDES s), puis contrôle de /mobile/..."
controle verifier-adresse "$ADRESSE" "$ATTENTE_SECONDES"

cat <<BANNIERE

==========================================================================
 Prêt. Adresse à ouvrir sur le téléphone :

     $ADRESSE/mobile/

 Adresse introuvable sur le téléphone : coupe son Wi-Fi (4G/5G), ou
 attends 2 minutes et recharge la page.
 Verrou : l'identifiant et le mot de passe MOBILE_WEB_BASIC_AUTH_* de
 apps/backend/.env. Puis ton compte de dev (e-mail et mot de passe).
 Desktop pour l'étape « conflit » : pnpm --filter desktop dev (autre
 terminal), reconnexion demandée (secret des jetons propre à cet essai).
 Journal du backend : tail -f "$JOURNAUX/backend.log"

 Ctrl+C ici ferme le tunnel et le backend, à faire juste après l'essai.
==========================================================================
BANNIERE

code_arret=0
wait -n "$PID_BACKEND" "$PID_TUNNEL" || code_arret=$?
echo "Le backend ou le tunnel s'est arrêté de lui-même (code $code_arret)." >&2
exit 1
