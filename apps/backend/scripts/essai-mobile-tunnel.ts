// Garde-fous et contrôles de l'essai du téléphone en https par un tunnel
// temporaire (décision 20 de tmp/decisions-hors-connexion.md, 2026-12-13) :
// le backend de DEV sert l'appli du téléphone sous /mobile/, comme en
// production, et un tunnel rapide Cloudflare le rend joignable en https.
// Orchestration : scripts/essai-mobile-tunnel.sh (racine du dépôt), qui
// appelle ce fichier par `tsx` pour chaque contrôle ci-dessous. Ce fichier
// ne lit ni n'écrit jamais la base de données, et n'affiche jamais un mot
// de passe.
//
// Sous-commandes (code de sortie 0 = accepté, 1 = refusé) :
//   verifier-config            base de dev et verrou Basic de /mobile/
//   verifier-gotenberg         Gotenberg joignable (PDF de la signature)
//   verifier-build <dossier>   build de mobile-web prêt pour la production
//   adresse-tunnel <journal>   affiche l'adresse https du tunnel, si écrite
//   verifier-adresse <url>     /mobile/ conforme derrière cette adresse
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseEnv } from "node:util";
import { DEFAULT_DEV_DATABASE_URL } from "db";
import { lireConfigVerrouDepuisEnv } from "../src/mobile-web/mobile-web-basic-auth.middleware";

type Env = Record<string, string | undefined>;

// Même résolution que @nestjs/config au démarrage du backend : une variable
// présente dans le processus, même vide, l'emporte sur le .env
// (`!(key in process.env)`, voir docs/backlog.md, Gotenberg, 2026-10-31).
export function lireEnvEffectif(envProcessus: Env, contenuEnvFichier: string | undefined): Env {
  const fichier = contenuEnvFichier === undefined ? {} : parseEnv(contenuEnvFichier);
  const effectif: Env = { ...fichier };
  for (const [cle, valeur] of Object.entries(envProcessus)) {
    effectif[cle] = valeur;
  }
  return effectif;
}

const HOTES_LOCAUX = new Set(["localhost", "127.0.0.1"]);

// La base de dev est celle de DEFAULT_DEV_DATABASE_URL (packages/db), seul
// repli du backend : même hôte local, même port, même base. Jamais la
// production, jamais la base jetable des tests. Le message ne cite que
// l'hôte, le port et la base, jamais l'identifiant ni le mot de passe.
export function refusBaseDeDonnees(url: string | undefined): string | null {
  if (url === undefined) {
    return null;
  }
  const dev = new URL(DEFAULT_DEV_DATABASE_URL);
  let cible: URL;
  try {
    cible = new URL(url);
  } catch {
    return "Refus : DATABASE_URL est vide ou illisible. Aucune commande lancée.";
  }
  const ecarts: string[] = [];
  if (cible.protocol !== "postgres:" && cible.protocol !== "postgresql:") ecarts.push(`protocole ${cible.protocol}`);
  if (!HOTES_LOCAUX.has(cible.hostname)) ecarts.push(`hôte ${cible.hostname}`);
  if (cible.port !== dev.port) ecarts.push(`port ${cible.port || "(défaut)"}`);
  if (cible.pathname !== dev.pathname) ecarts.push(`base ${cible.pathname.slice(1) || "(vide)"}`);
  if (ecarts.length > 0) {
    return (
      `Refus : DATABASE_URL ne vise pas la base de dev (localhost:${dev.port}, base ${dev.pathname.slice(1)}) — ` +
      `${ecarts.join(", ")}. Aucune commande lancée.`
    );
  }
  return null;
}

// /mobile/ devient joignable depuis Internet le temps de l'essai : le
// verrou Basic doit être actif, et le mot de passe assez long. Même lecture
// que le backend (lireConfigVerrouDepuisEnv).
export const LONGUEUR_MINIMALE_MOT_DE_PASSE = 12;

export function refusVerrou(env: Env): string | null {
  const config = lireConfigVerrouDepuisEnv(env);
  if (!config.actif) {
    return "Refus : le verrou Basic de /mobile/ est désactivé (MOBILE_WEB_BASIC_AUTH_ENABLED=false).";
  }
  if (!config.utilisateur || !config.motDePasse) {
    return (
      "Refus : le verrou Basic de /mobile/ n'a pas d'identifiant ou de mot de passe. Ajoute toi-même " +
      "MOBILE_WEB_BASIC_AUTH_USER et MOBILE_WEB_BASIC_AUTH_PASSWORD dans apps/backend/.env."
    );
  }
  if (config.motDePasse.length < LONGUEUR_MINIMALE_MOT_DE_PASSE) {
    return (
      `Refus : le mot de passe du verrou Basic fait moins de ${LONGUEUR_MINIMALE_MOT_DE_PASSE} caractères ` +
      "(l'adresse du tunnel est publique)."
    );
  }
  return null;
}

const CSP_INDEX = /Content-Security-Policy"\s+content="([^"]+)"/i;

function directive(csp: string, nom: string): string | undefined {
  return csp
    .split(";")
    .map((morceau) => morceau.trim())
    .find((morceau) => morceau.startsWith(`${nom} `));
}

function problemesCsp(csp: string): string[] {
  const problemes: string[] = [];
  if (directive(csp, "connect-src") !== "connect-src 'self'") {
    problemes.push(`la CSP doit limiter l'API à la même origine (connect-src 'self'), trouvé : ${directive(csp, "connect-src") ?? "rien"}`);
  }
  if (csp.includes("'unsafe-inline'")) {
    problemes.push("la CSP est celle du mode dev ('unsafe-inline')");
  }
  return problemes;
}

// Build « comme pour la production » (Dockerfile) : base /mobile/, API
// relative (aucune VITE_API_URL), service worker et manifeste présents.
export function refusBuild(indexHtml: string, fichiers: string[]): string[] {
  const problemes: string[] = [];
  const csp = CSP_INDEX.exec(indexHtml)?.[1];
  if (!csp) {
    problemes.push("index.html n'a pas de CSP");
  } else {
    problemes.push(...problemesCsp(csp));
  }
  if (!/src="\/mobile\/assets\//.test(indexHtml) || !indexHtml.includes('href="/mobile/manifest.webmanifest"')) {
    problemes.push("index.html n'est pas construit pour la base /mobile/");
  }
  for (const attendu of ["sw.js", "manifest.webmanifest"]) {
    if (!fichiers.includes(attendu)) {
      problemes.push(`${attendu} absent du build`);
    }
  }
  return problemes;
}

// Adresse d'un tunnel rapide : des mots séparés par des tirets, sous
// trycloudflare.com. Jamais api.trycloudflare.com (cité dans les erreurs).
const ADRESSE_TUNNEL = /https:\/\/[a-z0-9]+(?:-[a-z0-9]+)+\.trycloudflare\.com/;

export function extraireAdresseTunnel(journal: string): string | null {
  return ADRESSE_TUNNEL.exec(journal)?.[0] ?? null;
}

export interface ReponseObservee {
  statut: number;
  entetes: Record<string, string>;
  corps?: string;
}

export interface ReponsesObservees {
  sansIdentifiants: ReponseObservee;
  page: ReponseObservee;
  serviceWorker: ReponseObservee;
  manifeste: ReponseObservee;
  fichierEmpreinte: ReponseObservee;
  api: ReponseObservee;
}

function sansCache(reponse: ReponseObservee): boolean {
  return (reponse.entetes["cache-control"] ?? "").includes("no-cache");
}

// Ce que le téléphone recevra derrière l'adresse du tunnel : https (le
// service worker et l'installation l'exigent hors localhost), verrou Basic,
// CSP, no-cache des fichiers à nom fixe, cache long des fichiers à
// empreinte, API à la même origine sans fenêtre Basic.
export function controlerAdresse(adresse: string, r: ReponsesObservees): string[] {
  const problemes: string[] = [];
  if (!adresse.startsWith("https://")) {
    problemes.push("l'adresse n'est pas en https (service worker et installation impossibles)");
  }
  if (r.sansIdentifiants.statut !== 401 || !(r.sansIdentifiants.entetes["www-authenticate"] ?? "").startsWith("Basic")) {
    problemes.push(`/mobile/ sans identifiants : verrou Basic absent (statut ${r.sansIdentifiants.statut})`);
  }
  if (r.page.statut !== 200) {
    problemes.push(`/mobile/ avec les identifiants du .env : statut ${r.page.statut} (identifiants refusés ?)`);
  } else {
    const csp = r.page.entetes["content-security-policy"];
    if (!csp) {
      problemes.push("/mobile/ : en-tête CSP absent");
    } else {
      problemes.push(...problemesCsp(csp).map((p) => `/mobile/ : ${p}`));
    }
    if (!sansCache(r.page)) problemes.push("/mobile/ : pas de Cache-Control no-cache");
    if (r.page.entetes["x-content-type-options"] !== "nosniff") problemes.push("/mobile/ : X-Content-Type-Options absent");
  }
  if (r.serviceWorker.statut !== 200) {
    problemes.push(`/mobile/sw.js : statut ${r.serviceWorker.statut}`);
  } else {
    if (!(r.serviceWorker.entetes["content-type"] ?? "").includes("javascript")) {
      problemes.push("/mobile/sw.js : type autre que javascript (le navigateur refuserait le service worker)");
    }
    if (!sansCache(r.serviceWorker)) problemes.push("/mobile/sw.js : pas de Cache-Control no-cache");
  }
  if (r.manifeste.statut !== 200) {
    problemes.push(`/mobile/manifest.webmanifest : statut ${r.manifeste.statut}`);
  } else {
    if (!sansCache(r.manifeste)) problemes.push("/mobile/manifest.webmanifest : pas de Cache-Control no-cache");
    try {
      const manifeste = JSON.parse(r.manifeste.corps ?? "") as { start_url?: unknown; scope?: unknown };
      // Chemins relatifs au manifeste lui-même ("./" dans
      // apps/mobile-web/public/manifest.webmanifest).
      const urlManifeste = `${adresse}/mobile/manifest.webmanifest`;
      const resoudre = (valeur: unknown) => (typeof valeur === "string" ? new URL(valeur, urlManifeste).pathname : undefined);
      if (resoudre(manifeste.start_url) !== "/mobile/" || resoudre(manifeste.scope) !== "/mobile/") {
        problemes.push("manifeste : start_url et scope doivent désigner /mobile/");
      }
    } catch {
      problemes.push("manifeste illisible (JSON attendu)");
    }
  }
  if (r.fichierEmpreinte.statut !== 200 || !(r.fichierEmpreinte.entetes["cache-control"] ?? "").includes("immutable")) {
    problemes.push(`fichier à empreinte : statut ${r.fichierEmpreinte.statut}, cache long (immutable) attendu`);
  }
  if (r.api.statut !== 401 || r.api.entetes["www-authenticate"] !== undefined) {
    problemes.push(`API à la même origine : 401 sans fenêtre Basic attendu, reçu ${r.api.statut}`);
  }
  return problemes;
}

// ---------------------------------------------------------------------
// Exécution (scripts/essai-mobile-tunnel.sh). Le .env lu est celui du
// backend (apps/backend/.env, dossier courant de `pnpm --filter backend`).

function lireEnvBackend(): Env {
  let contenu: string | undefined;
  try {
    contenu = readFileSync(".env", "utf8");
  } catch {
    contenu = undefined;
  }
  return lireEnvEffectif(process.env, contenu);
}

function listerFichiers(dossier: string): string[] {
  return readdirSync(dossier, { recursive: true, withFileTypes: true })
    .filter((entree) => entree.isFile())
    .map((entree) => relative(dossier, join(entree.parentPath, entree.name)).replaceAll("\\", "/"));
}

async function observer(url: string, identifiants?: string): Promise<ReponseObservee> {
  const reponse = await fetch(url, {
    headers: identifiants ? { Authorization: `Basic ${Buffer.from(identifiants).toString("base64")}` } : {},
    redirect: "manual"
  });
  const entetes: Record<string, string> = {};
  reponse.headers.forEach((valeur, cle) => {
    entetes[cle] = valeur;
  });
  return { statut: reponse.status, entetes, corps: await reponse.text() };
}

async function observerAdresse(adresse: string, identifiants: string): Promise<ReponsesObservees> {
  const base = `${adresse}/mobile/`;
  const page = await observer(base, identifiants);
  const script = /src="\/mobile\/(assets\/[^"]+\.js)"/.exec(page.corps ?? "")?.[1] ?? "assets/introuvable.js";
  return {
    sansIdentifiants: await observer(base),
    page,
    serviceWorker: await observer(`${base}sw.js`, identifiants),
    manifeste: await observer(`${base}manifest.webmanifest`, identifiants),
    fichierEmpreinte: await observer(`${base}${script}`, identifiants),
    api: await observer(`${adresse}/baux`)
  };
}

// Un tunnel tout juste ouvert peut répondre 502/530 ou ne pas encore être
// connu des DNS pendant quelques secondes : nouvel essai jusqu'à 90 s.
async function verifierAdresse(adresse: string): Promise<string[]> {
  const env = lireEnvBackend();
  const identifiants = `${env["MOBILE_WEB_BASIC_AUTH_USER"] ?? ""}:${env["MOBILE_WEB_BASIC_AUTH_PASSWORD"] ?? ""}`;
  const limite = Date.now() + 90_000;
  let derniers: string[] = [];
  while (Date.now() < limite) {
    try {
      derniers = controlerAdresse(adresse, await observerAdresse(adresse, identifiants));
      const tunnelPasPret = derniers.some((p) => / (502|530)\b/.test(p));
      if (!tunnelPasPret) {
        return derniers;
      }
    } catch (erreur) {
      derniers = [`adresse injoignable : ${erreur instanceof Error ? (erreur.cause as Error | undefined)?.message ?? erreur.message : String(erreur)}`];
    }
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  return derniers;
}

async function principal(argv: string[]): Promise<number> {
  const [commande, argument] = argv;
  switch (commande) {
    case "verifier-config": {
      const env = lireEnvBackend();
      const refus = [refusBaseDeDonnees(env["DATABASE_URL"]), refusVerrou(env)].filter((r): r is string => r !== null);
      refus.forEach((r) => console.error(r));
      return refus.length === 0 ? 0 : 1;
    }
    case "verifier-gotenberg": {
      // La signature produit le PDF par Gotenberg : sans lui, l'essai
      // s'arrêterait à la signature. Conteneur de dev : gotenberg-dev.
      const url = lireEnvBackend()["GOTENBERG_URL"];
      try {
        if (!url) throw new Error("GOTENBERG_URL absente de apps/backend/.env");
        const reponse = await fetch(`${url}/health`, { signal: AbortSignal.timeout(5_000) });
        if (!reponse.ok) throw new Error(`statut ${reponse.status}`);
        return 0;
      } catch (erreur) {
        console.error(
          `Refus : Gotenberg injoignable (${erreur instanceof Error ? erreur.message : String(erreur)}), ` +
            "le PDF de la signature échouerait. Lance-le : docker start gotenberg-dev"
        );
        return 1;
      }
    }
    case "verifier-build": {
      const dossier = argument ?? "";
      const problemes = refusBuild(readFileSync(join(dossier, "index.html"), "utf8"), listerFichiers(dossier));
      problemes.forEach((p) => console.error(`Build refusé : ${p}`));
      return problemes.length === 0 ? 0 : 1;
    }
    case "adresse-tunnel": {
      let journal: string;
      try {
        journal = readFileSync(argument ?? "", "utf8");
      } catch {
        journal = "";
      }
      const adresse = extraireAdresseTunnel(journal);
      if (adresse) console.log(adresse);
      return adresse ? 0 : 1;
    }
    case "verifier-adresse": {
      const problemes = await verifierAdresse(argument ?? "");
      problemes.forEach((p) => console.error(`Contrôle refusé : ${p}`));
      return problemes.length === 0 ? 0 : 1;
    }
    default:
      console.error(
        "Sous-commande attendue : verifier-config | verifier-gotenberg | verifier-build | adresse-tunnel | verifier-adresse"
      );
      return 1;
  }
}

if (require.main === module) {
  void principal(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
