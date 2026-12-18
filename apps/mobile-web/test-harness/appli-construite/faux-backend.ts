import type { IncomingMessage, ServerResponse } from "node:http";

// Faux backend des tests de l'appli construite (appli-construite/*.spec.ts),
// servi par le serveur `vite preview` de test lui-même (vite.config.e2e.ts),
// à la même origine que l'appli, comme en production (API relative).
//
// Pourquoi pas page.route() comme dans le harnais : sous WebKit, une fois
// la page contrôlée par le service worker, Playwright ne voit plus ses
// appels à l'API (vérifié le 2026-12-13 : interception vide, la requête
// arrive au serveur). Ici, rien n'est intercepté : le navigateur fait de
// vraies requêtes, en Chromium comme en WebKit.
//
// Une session par compte (sub du jeton) : chaque test se connecte sous un
// compte qui lui est propre, les tests lancés en parallèle ne se voient
// pas. Le test pilote sa session par /__faux-backend/<compte> (lecture,
// changement de l'état), hors navigateur.

export const PREFIXE_CONTROLE = "/__faux-backend/";

export interface SessionFausse {
  // Serveur injoignable (lectures comprises) : connexion coupée.
  coupureTotale: boolean;
  // Seuls les envois d'étape (PATCH) sont coupés.
  coupure: boolean;
  // PATCH d'étape acceptés, dans l'ordre d'arrivée.
  patchs: { segment: string; corps: unknown }[];
  // Lignes de pièce : un envoi accepté monte leur version (comme le vrai
  // serveur).
  pieces: Record<string, { id: string; etatDesLieuxId: string; version: number }>;
}

const sessions = new Map<string, SessionFausse>();

function session(compte: string): SessionFausse {
  let s = sessions.get(compte);
  if (!s) {
    s = { coupureTotale: false, coupure: false, patchs: [], pieces: {} };
    sessions.set(compte, s);
  }
  return s;
}

const BAIL = {
  id: "bail-test",
  appartementId: "appt",
  typeBail: "vide",
  statut: "actif",
  dateDebut: "2026-08-01",
  dateFin: null,
  archivedAt: null
};

const APPARTEMENT = {
  id: "appt",
  bienId: "bien",
  numero: "12",
  nombreChambres: 0,
  nombreSallesDeBain: 0,
  nombreWc: 0,
  autrePiece1: null,
  autrePiece2: null
};

const BIEN = { id: "bien", sciId: null, nom: "Résidence Test", adresse: "3 rue de Lyon" };

const EDL = {
  id: "edl-1",
  bailId: "bail-test",
  dateEntree: null,
  dateSortie: null,
  lieuEntree: null,
  lieuSortie: null,
  nouvelleAdresseLocataire: null,
  statut: "non_commence",
  archivedAt: null,
  entreeSigneeParTous: false,
  entreePapier: null,
  sortieSigneeParTous: false,
  entree: null,
  sejour: null,
  cuisine: null,
  chambres: [],
  sallesDeBain: [],
  wc: [],
  autres: [],
  compteurs: null,
  cles: [],
  equipementsDivers: [],
  inventaire: []
};

function json(res: ServerResponse, corps: unknown, status = 200): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(corps));
}

// sub du jeton, lu sans vérification (faux jetons des tests).
function compteDuJeton(req: IncomingMessage): string | null {
  const entete = req.headers.authorization ?? "";
  const charge = /^Bearer [^.]+\.([^.]+)\./.exec(entete)?.[1];
  if (!charge) {
    return null;
  }
  try {
    const sub: unknown = JSON.parse(Buffer.from(charge, "base64url").toString("utf8")).sub;
    return typeof sub === "string" && sub !== "" ? sub : null;
  } catch {
    return null;
  }
}

async function lireCorps(req: IncomingMessage): Promise<unknown> {
  const morceaux: Buffer[] = [];
  for await (const morceau of req) {
    morceaux.push(morceau as Buffer);
  }
  const texte = Buffer.concat(morceaux).toString("utf8");
  return texte === "" ? null : JSON.parse(texte);
}

// Comme une panne de réseau : la connexion tombe sans réponse.
function couper(req: IncomingMessage): void {
  req.socket.destroy();
}

export async function fauxBackend(req: IncomingMessage, res: ServerResponse, suite: () => void): Promise<void> {
  const { pathname } = new URL(req.url ?? "/", "http://localhost");
  if (pathname === "/mobile" || pathname.startsWith("/mobile/")) {
    suite();
    return;
  }
  const methode = req.method ?? "GET";

  if (pathname.startsWith(PREFIXE_CONTROLE)) {
    const s = session(decodeURIComponent(pathname.slice(PREFIXE_CONTROLE.length)));
    if (methode === "POST") {
      const changements = (await lireCorps(req)) as Partial<Pick<SessionFausse, "coupure" | "coupureTotale">>;
      Object.assign(s, {
        ...(typeof changements.coupure === "boolean" ? { coupure: changements.coupure } : {}),
        ...(typeof changements.coupureTotale === "boolean" ? { coupureTotale: changements.coupureTotale } : {})
      });
    }
    json(res, s);
    return;
  }

  // Connexion par l'écran (deconnexion.spec.ts) : n'importe quel mot de
  // passe ; le compte est l'adresse saisie (sub du faux jeton).
  if (methode === "POST" && pathname === "/auth/login") {
    const { email } = ((await lireCorps(req)) ?? {}) as { email?: unknown };
    if (typeof email !== "string" || email === "") {
      json(res, { statusCode: 401, message: "Identifiants invalides" }, 401);
      return;
    }
    const base64Url = (objet: unknown): string => Buffer.from(JSON.stringify(objet), "utf8").toString("base64url");
    json(res, { accessToken: `${base64Url({ alg: "HS256" })}.${base64Url({ sub: email, email })}.signature` });
    return;
  }

  const compte = compteDuJeton(req);
  if (!compte) {
    json(res, { statusCode: 401, message: "Non authentifié" }, 401);
    return;
  }
  const s = session(compte);
  if (s.coupureTotale) {
    couper(req);
    return;
  }
  if (methode === "GET" && pathname === "/baux") {
    json(res, [BAIL]);
  } else if (methode === "GET" && pathname === "/baux/bail-test") {
    json(res, BAIL);
  } else if (methode === "GET" && pathname === "/appartements/appt") {
    json(res, APPARTEMENT);
  } else if (methode === "GET" && pathname === "/biens/bien") {
    json(res, BIEN);
  } else if (methode === "GET" && pathname === "/bail-locataires") {
    json(res, []);
  } else if (methode === "GET" && pathname === "/etats-des-lieux") {
    json(res, { ...EDL, ...s.pieces });
  } else if (methode === "PATCH" && pathname.startsWith("/etats-des-lieux/edl-1/")) {
    if (s.coupure) {
      couper(req);
      return;
    }
    const segment = pathname.slice("/etats-des-lieux/edl-1/".length);
    s.patchs.push({ segment, corps: await lireCorps(req) });
    const piece = /^piece-(entree|sejour|cuisine)$/.exec(segment)?.[1];
    if (piece) {
      const avant = s.pieces[piece];
      s.pieces[piece] = { id: `piece-${piece}`, etatDesLieuxId: "edl-1", version: (avant?.version ?? 0) + 1 };
    }
    json(res, {});
  } else {
    json(res, { statusCode: 404, message: `Inconnu du faux backend : ${methode} ${pathname}` }, 404);
  }
}
