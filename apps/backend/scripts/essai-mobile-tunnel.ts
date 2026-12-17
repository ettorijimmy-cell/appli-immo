// Garde-fous et contrôles de l'essai du téléphone en https par un tunnel
// temporaire (décision 20 de tmp/decisions-hors-connexion.md, 2026-12-13) :
// le backend de DEV sert l'appli du téléphone sous /mobile/, comme en
// production, et un tunnel rapide Cloudflare le rend joignable en https.
// Orchestration : scripts/essai-mobile-tunnel.sh (racine du dépôt), qui
// appelle ce fichier par `tsx` pour chaque contrôle ci-dessous. Ce fichier
// n'écrit jamais dans la base de données (une seule lecture, dans une
// transaction en lecture seule : le nombre de migrations appliquées), et
// n'affiche jamais un mot de passe.
//
// Sous-commandes (code de sortie 0 = accepté, 1 = refusé) :
//   verifier-config            base de dev et verrou Basic de /mobile/
//   verifier-migrations        base de dev au niveau des migrations du dépôt
//   verifier-gotenberg         Gotenberg joignable (PDF de la signature)
//   verifier-build <dossier>   build de mobile-web prêt pour la production
//   adresse-tunnel <journal>   affiche l'adresse https du tunnel, si écrite
//   verifier-adresse <url> [s] /mobile/ conforme derrière cette adresse, en
//                              attendant au plus s secondes (90) que
//                              Cloudflare publie son nom
import { Resolver } from "node:dns/promises";
import { readdirSync, readFileSync } from "node:fs";
import { request } from "node:https";
import type { LookupFunction } from "node:net";
import { join, relative } from "node:path";
import { parseEnv } from "node:util";
import { createDbClient, DEFAULT_DEV_DATABASE_URL } from "db";
import { sql } from "drizzle-orm";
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

// Migrations appliquées à la base de dev (drizzle.__drizzle_migrations) :
// nombre de lignes et created_at le plus récent (null : aucune).
export interface MigrationsAppliquees {
  nombre: number;
  derniere: number | null;
}

const MESSAGE_RETARD = "Base de dev en retard : lancez pnpm --filter db db:migrate (DATABASE_URL non défini)";

// La base de dev doit avoir toutes les migrations du dépôt (essai du
// 2026-12-13 : sans la 0084, les photos échouaient en 500). Comparaison au
// journal de drizzle-kit (packages/db/migrations/meta/_journal.json) : le
// nombre de migrations, et la date de la dernière (drizzle-kit n'applique
// que celles plus récentes que la dernière enregistrée). appliquees null :
// table des migrations absente.
export function refusMigrations(journal: unknown, appliquees: MigrationsAppliquees | null): string | null {
  const entrees = (journal as { entries?: unknown } | null)?.entries;
  if (
    !Array.isArray(entrees) ||
    entrees.length === 0 ||
    !entrees.every((e) => typeof (e as { when?: unknown } | null)?.when === "number")
  ) {
    return "Refus : journal des migrations du dépôt illisible (packages/db/migrations/meta/_journal.json).";
  }
  const derniereDuDepot = Math.max(...entrees.map((e) => (e as { when: number }).when));
  const nombre = appliquees?.nombre ?? 0;
  if (appliquees === null || nombre < entrees.length || (appliquees.derniere ?? 0) < derniereDuDepot) {
    return `Refus : ${MESSAGE_RETARD}. Migrations appliquées : ${nombre} ; dans le dépôt : ${entrees.length}.`;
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

// Publication du nom du tunnel par Cloudflare. Le soir du 2026-12-17, elle a
// pris de 66 s à environ 12 min sur ses propres serveurs DNS, tunnel
// pourtant connecté : défaut reconnu par Cloudflare
// (github.com/cloudflare/cloudflared/issues/1835), délai réglable (--attente).
export const ATTENTE_PAR_DEFAUT_MS = 90_000;

// IPv4 du nom, ou null tant qu'il n'est pas publié.
export type ResoudreNom = (nom: string) => Promise<string | null>;

export interface Horloge {
  maintenant: () => number;
  pause: (ms: number) => Promise<void>;
  annoncer: (message: string) => void;
}

export async function attendrePublication(
  nom: string,
  attenteMs: number,
  resoudre: ResoudreNom,
  { maintenant, pause, annoncer }: Horloge
): Promise<{ ip: string } | { refus: string }> {
  const debut = maintenant();
  let prochaineAnnonce = debut + 30_000;
  let derniereErreur: string | null;
  for (;;) {
    try {
      const ip = await resoudre(nom);
      derniereErreur = null;
      if (ip) return { ip };
    } catch (erreur) {
      derniereErreur = erreur instanceof Error ? erreur.message : String(erreur);
    }
    const ecoule = maintenant() - debut;
    if (ecoule >= attenteMs) break;
    if (maintenant() >= prochaineAnnonce) {
      annoncer(`  Nom pas encore publié par Cloudflare (${Math.round(ecoule / 1000)} s sur ${attenteMs / 1000} s)...`);
      prochaineAnnonce += 30_000;
    }
    await pause(3_000);
  }
  if (derniereErreur !== null) {
    return { refus: `serveurs DNS de Cloudflare injoignables depuis ce poste (${derniereErreur}). Vérifie la connexion Internet, puis relance.` };
  }
  return {
    refus:
      `Cloudflare n'a pas publié le nom du tunnel en ${attenteMs / 1000} s (nom inconnu de ses propres serveurs DNS). ` +
      "Ni ce poste, ni la box, ni Briky ne sont en cause. Relance plus tard, ou laisse plus de temps : " +
      "bash scripts/essai-mobile-tunnel.sh --attente 30"
  };
}

// Fonction `lookup` de node:https qui rend toujours `ip` (IPv4). Node
// demande une liste (all) ou une seule adresse selon sa façon de se
// connecter.
export function resolutionFixe(ip: string): LookupFunction {
  return (_nom, options, rappel) => {
    if (options.all) {
      rappel(null, [{ address: ip, family: 4 }]);
    } else {
      rappel(null, ip, 4);
    }
  };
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

const RESOLVEURS_CLOUDFLARE = ["1.1.1.1", "1.0.0.1"];
// Réponses normales pour un nom qui n'existe pas (encore).
const NOM_INCONNU = new Set(["ENOTFOUND", "ENODATA"]);

function resolveur(serveurs: string[]): Resolver {
  const r = new Resolver({ timeout: 3_000, tries: 2 });
  r.setServers(serveurs);
  return r;
}

// Adresse IPv4 d'un nom par DNS sur HTTPS (port 443), si le réseau bloque
// le DNS ordinaire vers Cloudflare (port 53).
async function resoudreParHttps(nom: string): Promise<string | null> {
  const reponse = await fetch(`https://1.1.1.1/dns-query?type=A&name=${encodeURIComponent(nom)}`, {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(5_000)
  });
  if (!reponse.ok) throw new Error(`DNS sur HTTPS : statut ${reponse.status}`);
  const { Answer } = (await reponse.json()) as { Answer?: { type: number; data: string }[] };
  return Answer?.find((r) => r.type === 1)?.data ?? null;
}

// Résolution du nom du tunnel auprès des serveurs qui font autorité pour
// trycloudflare.com : ils répondent sans mémoire. Un résolveur ordinaire
// (box, Windows, et même 1.1.1.1) garde une réponse « inconnu » ; le
// téléphone en Wi-Fi, qui passe par la box, en hériterait. La box n'est
// donc jamais interrogée ici. null : nom pas encore publié.
async function creerResolutionTunnel(): Promise<ResoudreNom> {
  let autorite: Resolver | null = null;
  try {
    const cloudflare = resolveur(RESOLVEURS_CLOUDFLARE);
    const noms = await cloudflare.resolveNs("trycloudflare.com");
    const adresses = (await Promise.all(noms.map((n) => cloudflare.resolve4(n)))).flat();
    if (adresses.length > 0) autorite = resolveur(adresses);
  } catch {
    // DNS ordinaire bloqué par le réseau : DNS sur HTTPS.
  }
  return async (nom) => {
    if (autorite) {
      try {
        return (await autorite.resolve4(nom))[0] ?? null;
      } catch (erreur) {
        if (NOM_INCONNU.has((erreur as NodeJS.ErrnoException).code ?? "")) return null;
      }
    }
    return resoudreParHttps(nom);
  };
}

// Requête vers `ip`, en gardant le nom pour TLS (SNI, certificat) et
// l'en-tête Host : seule la résolution du nom est remplacée.
function observer(url: string, ip: string, identifiants?: string): Promise<ReponseObservee> {
  return new Promise((resolve, reject) => {
    const requete = request(
      url,
      {
        lookup: resolutionFixe(ip),
        agent: false,
        signal: AbortSignal.timeout(15_000),
        headers: identifiants ? { Authorization: `Basic ${Buffer.from(identifiants).toString("base64")}` } : {}
      },
      (reponse) => {
        const morceaux: Buffer[] = [];
        reponse.on("data", (morceau: Buffer) => morceaux.push(morceau));
        reponse.on("error", reject);
        reponse.on("end", () => {
          const entetes: Record<string, string> = {};
          for (const [cle, valeur] of Object.entries(reponse.headers)) {
            if (valeur !== undefined) entetes[cle] = Array.isArray(valeur) ? valeur.join(", ") : valeur;
          }
          resolve({ statut: reponse.statusCode ?? 0, entetes, corps: Buffer.concat(morceaux).toString("utf8") });
        });
      }
    );
    requete.on("error", reject);
    requete.end();
  });
}

async function observerAdresse(adresse: string, ip: string, identifiants: string): Promise<ReponsesObservees> {
  const base = `${adresse}/mobile/`;
  const page = await observer(base, ip, identifiants);
  const script = /src="\/mobile\/(assets\/[^"]+\.js)"/.exec(page.corps ?? "")?.[1] ?? "assets/introuvable.js";
  return {
    sansIdentifiants: await observer(base, ip),
    page,
    serviceWorker: await observer(`${base}sw.js`, ip, identifiants),
    manifeste: await observer(`${base}manifest.webmanifest`, ip, identifiants),
    fichierEmpreinte: await observer(`${base}${script}`, ip, identifiants),
    api: await observer(`${adresse}/baux`, ip)
  };
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// D'abord la publication du nom par Cloudflare (attenteMs), puis le
// contrôle de /mobile/ : un tunnel tout juste publié peut encore répondre
// 502/530, nouvel essai jusqu'à 90 s.
async function verifierAdresse(adresse: string, attenteMs: number): Promise<string[]> {
  const env = lireEnvBackend();
  const identifiants = `${env["MOBILE_WEB_BASIC_AUTH_USER"] ?? ""}:${env["MOBILE_WEB_BASIC_AUTH_PASSWORD"] ?? ""}`;
  const publication = await attendrePublication(new URL(adresse).hostname, attenteMs, await creerResolutionTunnel(), {
    maintenant: Date.now,
    pause,
    annoncer: (message) => console.log(message)
  });
  if ("refus" in publication) {
    return [publication.refus];
  }
  const limite = Date.now() + ATTENTE_PAR_DEFAUT_MS;
  let derniers: string[] = [];
  while (Date.now() < limite) {
    try {
      derniers = controlerAdresse(adresse, await observerAdresse(adresse, publication.ip, identifiants));
      const tunnelPasPret = derniers.some((p) => / (502|530)\b/.test(p));
      if (!tunnelPasPret) {
        return derniers;
      }
    } catch (erreur) {
      derniers = [`nom publié, mais adresse injoignable : ${erreur instanceof Error ? erreur.message : String(erreur)}`];
    }
    await pause(3_000);
  }
  return derniers;
}

// Lecture seule (transaction READ ONLY) de la table des migrations de
// drizzle-kit ; null si elle n'existe pas (aucune migration appliquée).
async function lireMigrationsAppliquees(url: string): Promise<MigrationsAppliquees | null> {
  const db = createDbClient(url);
  try {
    return await db.transaction(
      async (tx) => {
        const [table] = await tx.execute<{ existe: boolean }>(
          sql`SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS existe`
        );
        if (!table?.existe) {
          return null;
        }
        const [ligne] = await tx.execute<{ nombre: number; derniere: string | null }>(
          sql`SELECT count(*)::int AS nombre, max(created_at)::text AS derniere FROM drizzle.__drizzle_migrations`
        );
        return { nombre: ligne?.nombre ?? 0, derniere: ligne?.derniere == null ? null : Number(ligne.derniere) };
      },
      { accessMode: "read only" }
    );
  } finally {
    await db.$client.end({ timeout: 5 });
  }
}

async function principal(argv: string[]): Promise<number> {
  const [commande, argument, attente] = argv;
  switch (commande) {
    case "verifier-config": {
      const env = lireEnvBackend();
      const refus = [refusBaseDeDonnees(env["DATABASE_URL"]), refusVerrou(env)].filter((r): r is string => r !== null);
      refus.forEach((r) => console.error(r));
      return refus.length === 0 ? 0 : 1;
    }
    case "verifier-migrations": {
      // Base déjà contrôlée par verifier-config (jamais une autre que la
      // base de dev) ; contrôlée de nouveau ici, cette commande lisant la base.
      const url = lireEnvBackend()["DATABASE_URL"];
      const refusBase = refusBaseDeDonnees(url);
      if (refusBase) {
        console.error(refusBase);
        return 1;
      }
      let refus: string | null;
      try {
        const journal: unknown = JSON.parse(
          readFileSync(join(__dirname, "../../../packages/db/migrations/meta/_journal.json"), "utf8")
        );
        refus = refusMigrations(journal, await lireMigrationsAppliquees(url ?? DEFAULT_DEV_DATABASE_URL));
      } catch (erreur) {
        refus = `Refus : migrations de la base de dev illisibles (${erreur instanceof Error ? erreur.message : String(erreur)}).`;
      }
      if (refus) console.error(refus);
      return refus ? 1 : 0;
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
      const attenteMs = attente === undefined ? ATTENTE_PAR_DEFAUT_MS : Number(attente) * 1000;
      if (!Number.isInteger(attenteMs) || attenteMs <= 0) {
        console.error("Durée d'attente invalide (secondes attendues).");
        return 1;
      }
      const problemes = await verifierAdresse(argument ?? "", attenteMs);
      problemes.forEach((p) => console.error(`Contrôle refusé : ${p}`));
      return problemes.length === 0 ? 0 : 1;
    }
    default:
      console.error(
        "Sous-commande attendue : verifier-config | verifier-migrations | verifier-gotenberg | verifier-build | adresse-tunnel | verifier-adresse"
      );
      return 1;
  }
}

if (require.main === module) {
  void principal(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
