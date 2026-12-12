import type { Page, Route } from "@playwright/test";
import { expect, test } from "./fixtures";

// Brouillon local de l'état des lieux (chantier B, commit 1) : la vraie page
// et le vrai parcours dans Chromium, avec le vrai IndexedDB du navigateur.
// Backend simulé par page.route(). Chaque test a son propre contexte, donc
// un stockage local vide au départ.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET,POST,PATCH,OPTIONS"
};
const CLE_JETON = "appli-immo-mobile:access-token";
const BASE_LOCALE = "briky-mobile";

function json(route: Route, corps: unknown, status = 200): Promise<void> {
  return route.fulfill({ status, contentType: "application/json", headers: CORS, body: JSON.stringify(corps) });
}

function jetonPour(sub: string): string {
  const base64Url = (objet: unknown): string =>
    Buffer.from(JSON.stringify(objet), "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${base64Url({ alg: "HS256" })}.${base64Url({ sub, email: `${sub}@exemple.fr` })}.signature`;
}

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

interface LigneCleEnvoyee {
  id?: string;
  typeCle: string;
  nombreEntree?: number;
}

interface Backend {
  patchs: { segment: string; corps: unknown }[];
  refuserProchainPatch: string | null;
  // Réponse du prochain PATCH retenue jusqu'à ce que le test la libère.
  retenirProchainPatch: Promise<void> | null;
  // Comme le vrai serveur (upsertEtArchiverParId) : une ligne sans id est
  // toujours insérée, avec un nouvel id.
  cles: (LigneCleEnvoyee & { id: string })[];
}

async function simulerBackend(page: Page): Promise<Backend> {
  const backend: Backend = { patchs: [], refuserProchainPatch: null, retenirProchainPatch: null, cles: [] };
  await page.route("http://localhost:3000/**", async (route) => {
    const requete = route.request();
    const { pathname } = new URL(requete.url());
    const methode = requete.method();
    if (methode === "OPTIONS") {
      return route.fulfill({ status: 204, headers: CORS });
    }
    if (pathname === "/baux/bail-test") {
      return json(route, {
        id: "bail-test",
        appartementId: "appt",
        typeBail: "vide",
        statut: "actif",
        dateDebut: "2026-08-01",
        dateFin: null,
        archivedAt: null
      });
    }
    if (pathname === "/appartements/appt") {
      return json(route, {
        id: "appt",
        bienId: "bien",
        numero: "12",
        nombreChambres: 0,
        nombreSallesDeBain: 0,
        nombreWc: 0,
        autrePiece1: null,
        autrePiece2: null
      });
    }
    if (pathname === "/etats-des-lieux" && methode === "GET") {
      return json(route, {
        ...EDL,
        cles: backend.cles.map((l) => ({
          etatDesLieuxId: "edl-1",
          libelleAutre: null,
          nombreSortie: null,
          commentaire: null,
          commentaireSortie: null,
          archivedAt: null,
          nombreEntree: null,
          ...l
        }))
      });
    }
    if (methode === "PATCH" && pathname.startsWith("/etats-des-lieux/edl-1/")) {
      if (backend.refuserProchainPatch) {
        const message = backend.refuserProchainPatch;
        backend.refuserProchainPatch = null;
        return json(route, { statusCode: 400, message, error: "Bad Request" }, 400);
      }
      const segment = pathname.slice("/etats-des-lieux/edl-1/".length);
      const corps: unknown = requete.postDataJSON();
      backend.patchs.push({ segment, corps });
      if (segment === "cles") {
        for (const ligne of (corps as { lignes: LigneCleEnvoyee[] }).lignes) {
          const existante = ligne.id ? backend.cles.find((l) => l.id === ligne.id) : undefined;
          if (existante) {
            Object.assign(existante, ligne);
          } else {
            // Comme le vrai serveur depuis l'option A : un id neuf fourni
            // par le téléphone est gardé, sinon un id est créé.
            backend.cles.push({ ...ligne, id: ligne.id ?? `cle-${backend.cles.length + 1}` });
          }
        }
      }
      const retenue = backend.retenirProchainPatch;
      backend.retenirProchainPatch = null;
      if (retenue) {
        await retenue;
      }
      return json(route, {});
    }
    return json(route, []);
  });
  return backend;
}

// Le jeton n'est posé qu'une fois : un rechargement ne doit pas remettre
// l'utilisateur de départ si le test l'a changé entre-temps.
async function connecter(page: Page, sub: string): Promise<void> {
  await page.addInitScript(
    ({ cle, jeton }) => {
      if (localStorage.getItem(cle) === null) {
        localStorage.setItem(cle, jeton);
      }
    },
    { cle: CLE_JETON, jeton: jetonPour(sub) }
  );
}

// Lecture directe d'IndexedDB, sans jamais créer la base si elle n'existe
// pas (une base créée vide par le test casserait l'ouverture par l'appli).
async function brouillonsEnregistres(page: Page): Promise<{ cle: string; indexEtape: number; saisies: Record<string, unknown> }[]> {
  return page.evaluate(async (nomBase) => {
    const bases = await indexedDB.databases();
    if (!bases.some((b) => b.name === nomBase)) {
      return [];
    }
    return new Promise((resolve, reject) => {
      const ouverture = indexedDB.open(nomBase);
      ouverture.onerror = () => reject(ouverture.error);
      ouverture.onsuccess = () => {
        const base = ouverture.result;
        const lecture = base.transaction("brouillons", "readonly").objectStore("brouillons").getAll();
        lecture.onerror = () => reject(lecture.error);
        lecture.onsuccess = () => {
          base.close();
          resolve(lecture.result);
        };
      };
    });
  }, BASE_LOCALE);
}

function boutonEtat(page: Page, etat: "M" | "P" | "B" | "TB"): ReturnType<Page["getByRole"]> {
  return page.getByRole("button", { name: etat, exact: true }).first();
}

const SELECTIONNE = /bg-indigo-700/;

test("brouillon : une saisie non envoyée revient après un rechargement, à la même étape", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await expect(page.getByText("Entrée 1/8")).toBeVisible();

  await boutonEtat(page, "TB").click();
  await expect(boutonEtat(page, "TB")).toHaveClass(SELECTIONNE);
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(1);

  await page.reload();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect(boutonEtat(page, "TB")).toHaveClass(SELECTIONNE);
  expect(backend.patchs).toEqual([]);
});

test("brouillon : après une étape envoyée, la reprise se fait à l'étape en cours avec sa saisie", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  await boutonEtat(page, "B").click();
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText("Séjour 2/8")).toBeVisible();
  await boutonEtat(page, "M").click();
  await expect.poll(async () => (await brouillonsEnregistres(page))[0]?.indexEtape).toBe(1);

  await page.reload();
  await expect(page.getByText("Séjour 2/8")).toBeVisible();
  await expect(boutonEtat(page, "M")).toHaveClass(SELECTIONNE);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree"]);
  const [brouillon] = await brouillonsEnregistres(page);
  expect(Object.keys(brouillon?.saisies ?? {})).toEqual(["piece-sejour-"]);
});

test("brouillon : une fois l'étape confirmée par le serveur, il est effacé et le parcours repart comme avant", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  await boutonEtat(page, "TB").click();
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(1);
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText("Séjour 2/8")).toBeVisible();
  expect(backend.patchs).toHaveLength(1);
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(0);

  await page.reload();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
});

test("brouillon : une erreur de validation du serveur ne perd pas la saisie", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  await boutonEtat(page, "P").click();
  backend.refuserProchainPatch = "Valeur refusée par le serveur";
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByRole("alert")).toHaveText("Valeur refusée par le serveur");
  await expect(page.getByText("Entrée 1/8")).toBeVisible();

  await page.reload();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect(boutonEtat(page, "P")).toHaveClass(SELECTIONNE);
  expect(backend.patchs).toEqual([]);
});

test("brouillon : rattaché au compte, jamais restitué sous un autre utilisateur ni effacé par lui", async ({ page }) => {
  await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  await boutonEtat(page, "TB").click();
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText("Séjour 2/8")).toBeVisible();
  await boutonEtat(page, "M").click();
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(1);

  await page.evaluate(({ cle, jeton }) => localStorage.setItem(cle, jeton), {
    cle: CLE_JETON,
    jeton: jetonPour("utilisateur-2")
  });
  await page.reload();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect(boutonEtat(page, "TB")).not.toHaveClass(SELECTIONNE);

  const brouillons = await brouillonsEnregistres(page);
  expect(brouillons.map((b) => b.cle)).toEqual(["utilisateur-1:edl-1"]);
});

// Une ligne de clé sans id est toujours insérée par le serveur : une saisie
// déjà acceptée ne doit jamais repartir, même si l'on a tapé pendant
// l'envoi (sinon doublons dans le document).
test("brouillon : une étape acceptée par le serveur n'est jamais renvoyée depuis le téléphone (clés sans doublon)", async ({
  page
}) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  for (const suivante of ["Séjour 2/8", "Cuisine 3/8", "Compteurs 4/8", "Clés 5/8"]) {
    await page.getByRole("button", { name: "Suivant" }).click();
    await expect(page.getByText(suivante)).toBeVisible();
  }

  await page.getByRole("spinbutton").first().fill("2");
  let liberer: () => void = () => undefined;
  backend.retenirProchainPatch = new Promise<void>((resolve) => {
    liberer = resolve;
  });
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByRole("button", { name: "Envoi…" })).toBeVisible();
  await page.getByRole("spinbutton").nth(1).fill("3");
  liberer();
  await expect(page.getByText("Équipements divers 6/8")).toBeVisible();

  await page.getByRole("button", { name: "Précédent" }).click();
  await expect(page.getByText("Clés 5/8")).toBeVisible();
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText("Équipements divers 6/8")).toBeVisible();

  const envoisCles = backend.patchs.filter((p) => p.segment === "cles");
  expect(envoisCles).toHaveLength(2);
  const second = (envoisCles[1]?.corps as { lignes: LigneCleEnvoyee[] }).lignes;
  expect(second.every((l) => typeof l.id === "string")).toBe(true);
  expect(backend.cles).toHaveLength(6);
});

// Option A (2026-12-12) : chaque ligne neuve part avec un UUID v7 créé par
// le téléphone ; renvoyer le même envoi met à jour les mêmes lignes.
test("clés : chaque ligne neuve part avec un identifiant UUID v7 créé par le téléphone", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  for (const suivante of ["Séjour 2/8", "Cuisine 3/8", "Compteurs 4/8", "Clés 5/8"]) {
    await page.getByRole("button", { name: "Suivant" }).click();
    await expect(page.getByText(suivante)).toBeVisible();
  }
  await page.getByRole("button", { name: "+ Ajouter une autre clé" }).click();
  await page.getByPlaceholder("Autre clé (libellé)").fill("Cadenas");
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText("Équipements divers 6/8")).toBeVisible();

  const [envoi] = backend.patchs.filter((p) => p.segment === "cles");
  const lignes = (envoi?.corps as { lignes: LigneCleEnvoyee[] }).lignes;
  expect(lignes).toHaveLength(7);
  const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  expect(lignes.every((l) => UUID_V7.test(l.id ?? ""))).toBe(true);
  expect(new Set(lignes.map((l) => l.id)).size).toBe(7);
});

test("brouillon : sans compte identifiable, rien n'est gardé sur le téléphone", async ({ page }) => {
  await simulerBackend(page);
  await page.goto("/test-harness/remise.html");
  await boutonEtat(page, "TB").click();
  await expect(boutonEtat(page, "TB")).toHaveClass(SELECTIONNE);
  await page.reload();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect(boutonEtat(page, "TB")).not.toHaveClass(SELECTIONNE);
  expect(await brouillonsEnregistres(page)).toEqual([]);
});
