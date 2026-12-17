import { describe, expect, it } from "vitest";
import {
  attendrePublication,
  controlerAdresse,
  extraireAdresseTunnel,
  lireEnvEffectif,
  refusBaseDeDonnees,
  refusBuild,
  refusMigrations,
  refusVerrou,
  resolutionFixe,
  type ReponsesObservees
} from "./essai-mobile-tunnel";

describe("lireEnvEffectif (même résolution que @nestjs/config)", () => {
  it("prend la valeur du processus, même vide, avant celle du .env", () => {
    const env = lireEnvEffectif({ DATABASE_URL: "" }, "DATABASE_URL=postgres://a@b:1/c\nAUTRE=x");
    expect(env["DATABASE_URL"]).toBe("");
    expect(env["AUTRE"]).toBe("x");
  });

  it("lit le .env quand la variable est absente du processus", () => {
    const env = lireEnvEffectif({}, "# commentaire\nMOBILE_WEB_BASIC_AUTH_USER=jimmy\n");
    expect(env["MOBILE_WEB_BASIC_AUTH_USER"]).toBe("jimmy");
  });

  it("accepte l'absence de fichier .env", () => {
    expect(lireEnvEffectif({ PORT: "3000" }, undefined)["PORT"]).toBe("3000");
  });
});

describe("refusBaseDeDonnees", () => {
  it("accepte l'absence de DATABASE_URL (repli du backend sur la base de dev)", () => {
    expect(refusBaseDeDonnees(undefined)).toBeNull();
  });

  it("accepte la base de dev, sur localhost ou 127.0.0.1", () => {
    expect(refusBaseDeDonnees("postgres://postgres:postgres@localhost:5433/appli_immo_dev")).toBeNull();
    expect(refusBaseDeDonnees("postgresql://u:p@127.0.0.1:5433/appli_immo_dev")).toBeNull();
  });

  it.each([
    ["vide", ""],
    ["illisible", "pas une url"],
    ["autre hôte (production)", "postgres://u:p@51.159.0.1:5432/appli_immo"],
    ["autre port", "postgres://u:p@localhost:5434/appli_immo_dev"],
    ["port par défaut", "postgres://u:p@localhost/appli_immo_dev"],
    ["autre base", "postgres://u:p@localhost:5433/appli_immo_e2e"],
    ["autre protocole", "mysql://u:p@localhost:5433/appli_immo_dev"]
  ])("refuse une DATABASE_URL %s", (_cas, url) => {
    expect(refusBaseDeDonnees(url)).toMatch(/^Refus/);
  });

  it("n'affiche jamais le mot de passe de la chaîne refusée", () => {
    expect(refusBaseDeDonnees("postgres://u:secret-tres-long@prod.example:5432/x")).not.toContain("secret-tres-long");
  });
});

describe("refusVerrou", () => {
  const complet = {
    MOBILE_WEB_BASIC_AUTH_USER: "jimmy",
    MOBILE_WEB_BASIC_AUTH_PASSWORD: "un-mot-de-passe-long"
  };

  it("accepte un verrou actif, avec identifiant et mot de passe d'au moins 12 caractères", () => {
    expect(refusVerrou(complet)).toBeNull();
  });

  it("refuse un verrou désactivé", () => {
    expect(refusVerrou({ ...complet, MOBILE_WEB_BASIC_AUTH_ENABLED: "false" })).toMatch(/^Refus.*désactivé/);
  });

  it("refuse un identifiant ou un mot de passe absent ou vide", () => {
    expect(refusVerrou({ MOBILE_WEB_BASIC_AUTH_PASSWORD: "un-mot-de-passe-long" })).toMatch(/^Refus/);
    expect(refusVerrou({ MOBILE_WEB_BASIC_AUTH_USER: "jimmy" })).toMatch(/^Refus/);
    expect(refusVerrou({ ...complet, MOBILE_WEB_BASIC_AUTH_PASSWORD: "" })).toMatch(/^Refus/);
  });

  it("refuse un mot de passe trop court, sans jamais l'afficher", () => {
    const refus = refusVerrou({ ...complet, MOBILE_WEB_BASIC_AUTH_PASSWORD: "court-11car" });
    expect(refus).toMatch(/^Refus.*12/);
    expect(refus).not.toContain("court-11car");
  });
});

const INDEX_PROD =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; style-src \'self\'; img-src \'self\'; connect-src \'self\'" />' +
  '<link rel="manifest" href="/mobile/manifest.webmanifest" crossorigin="use-credentials" />' +
  '<script type="module" crossorigin src="/mobile/assets/index-AbC123.js"></script>';

describe("refusBuild", () => {
  const fichiers = ["index.html", "sw.js", "manifest.webmanifest", "assets/index-AbC123.js"];

  it("accepte un build de production (base /mobile/, API relative)", () => {
    expect(refusBuild(INDEX_PROD, fichiers)).toEqual([]);
  });

  it("refuse une API absolue dans la CSP (VITE_API_URL définie)", () => {
    const html = INDEX_PROD.replace("connect-src 'self'", "connect-src 'self' http://192.168.1.10:3000");
    expect(refusBuild(html, fichiers).join(" ")).toMatch(/connect-src/);
  });

  it("refuse une CSP de dev (styles inline)", () => {
    const html = INDEX_PROD.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'");
    expect(refusBuild(html, fichiers).join(" ")).toMatch(/unsafe-inline/);
  });

  it("refuse une base autre que /mobile/", () => {
    const html = INDEX_PROD.replaceAll("/mobile/", "/");
    expect(refusBuild(html, fichiers).join(" ")).toMatch(/\/mobile\//);
  });

  it("refuse un build sans service worker ni manifeste", () => {
    const problemes = refusBuild(INDEX_PROD, ["index.html", "assets/index-AbC123.js"]).join(" ");
    expect(problemes).toMatch(/sw\.js/);
    expect(problemes).toMatch(/manifest\.webmanifest/);
  });

  it("refuse un index sans CSP", () => {
    expect(refusBuild("<html></html>", fichiers).join(" ")).toMatch(/CSP/);
  });
});

describe("extraireAdresseTunnel", () => {
  it("trouve l'adresse du tunnel rapide dans le journal de cloudflared", () => {
    const journal = [
      "2026-12-13T20:00:00Z INF Requesting new quick Tunnel on trycloudflare.com...",
      "2026-12-13T20:00:01Z INF +--------------------------------------------------------------------------------------------+",
      "2026-12-13T20:00:01Z INF |  https://seasonal-deck-organisms-sf.trycloudflare.com                                      |",
      "2026-12-13T20:00:01Z INF +--------------------------------------------------------------------------------------------+"
    ].join("\n");
    expect(extraireAdresseTunnel(journal)).toBe("https://seasonal-deck-organisms-sf.trycloudflare.com");
  });

  it("ignore l'adresse de l'API de Cloudflare et les autres liens", () => {
    const journal =
      'ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp\n' +
      "INF see https://www.cloudflare.com/website-terms/";
    expect(extraireAdresseTunnel(journal)).toBeNull();
  });

  it("rend null tant que l'adresse n'est pas encore écrite", () => {
    expect(extraireAdresseTunnel("")).toBeNull();
  });
});

describe("attendrePublication (Cloudflare publie le nom tardivement, 2026-12-17)", () => {
  const NOM = "seasonal-deck-organisms-sf.trycloudflare.com";

  // Horloge simulée : le temps n'avance que par les pauses.
  function horloge() {
    let temps = 0;
    const annonces: string[] = [];
    return {
      annonces,
      temps: () => temps,
      maintenant: () => temps,
      pause: (ms: number) => {
        temps += ms;
        return Promise.resolve();
      },
      annoncer: (message: string) => {
        annonces.push(message);
      }
    };
  }

  it("rend l'adresse dès que le nom est publié, en annonçant l'attente", async () => {
    const h = horloge();
    const resoudre = () => Promise.resolve(h.temps() >= 66_000 ? "104.16.230.132" : null);
    expect(await attendrePublication(NOM, 90_000, resoudre, h)).toEqual({ ip: "104.16.230.132" });
    expect(h.temps()).toBe(66_000);
    expect(h.annonces).toHaveLength(2);
  });

  it("nom jamais publié : s'arrête au délai, met Cloudflare en cause et propose --attente", async () => {
    const h = horloge();
    const resultat = await attendrePublication(NOM, 90_000, () => Promise.resolve(null), h);
    expect(h.temps()).toBe(90_000);
    expect(resultat).toEqual({ refus: expect.stringMatching(/Cloudflare n'a pas publié.*90 s.*--attente 30/) as unknown });
  });

  it("résolution impossible : le dit, sans accuser la publication", async () => {
    const h = horloge();
    const resultat = await attendrePublication(NOM, 9_000, () => Promise.reject(new Error("réseau coupé")), h);
    expect(resultat).toEqual({ refus: expect.stringMatching(/injoignables.*réseau coupé/) as unknown });
  });

  it("une coupure passagère n'arrête pas l'attente", async () => {
    const h = horloge();
    const resoudre = () => (h.temps() < 6_000 ? Promise.reject(new Error("coupure")) : Promise.resolve("104.16.230.132"));
    expect(await attendrePublication(NOM, 90_000, resoudre, h)).toEqual({ ip: "104.16.230.132" });
  });
});

describe("resolutionFixe", () => {
  it("rend l'adresse imposée, sous les deux formes demandées par Node", () => {
    const recues: unknown[][] = [];
    const rappel = (...args: unknown[]): void => {
      recues.push(args);
    };
    resolutionFixe("104.16.230.132")("x.trycloudflare.com", { all: true }, rappel);
    resolutionFixe("104.16.230.132")("x.trycloudflare.com", {}, rappel);
    expect(recues).toEqual([
      [null, [{ address: "104.16.230.132", family: 4 }]],
      [null, "104.16.230.132", 4]
    ]);
  });
});

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'";

function reponsesConformes(): ReponsesObservees {
  return {
    sansIdentifiants: { statut: 401, entetes: { "www-authenticate": 'Basic realm="appli-immo-mobile"' } },
    page: {
      statut: 200,
      entetes: {
        "content-type": "text/html; charset=UTF-8",
        "cache-control": "no-cache",
        "content-security-policy": CSP,
        "x-content-type-options": "nosniff"
      },
      corps: INDEX_PROD
    },
    serviceWorker: {
      statut: 200,
      entetes: { "content-type": "application/javascript; charset=UTF-8", "cache-control": "no-cache" }
    },
    manifeste: {
      statut: 200,
      entetes: { "cache-control": "no-cache" },
      // Comme apps/mobile-web/public/manifest.webmanifest : relatif au manifeste.
      corps: JSON.stringify({ start_url: "./", scope: "./" })
    },
    fichierEmpreinte: { statut: 200, entetes: { "cache-control": "public, max-age=31536000, immutable" } },
    api: { statut: 401, entetes: { "content-type": "application/json; charset=utf-8" } }
  };
}

describe("controlerAdresse", () => {
  const ADRESSE = "https://seasonal-deck-organisms-sf.trycloudflare.com";

  it("ne signale rien pour des réponses conformes en https", () => {
    expect(controlerAdresse(ADRESSE, reponsesConformes())).toEqual([]);
  });

  it("exige https (service worker et installation)", () => {
    expect(controlerAdresse("http://localhost:3000", reponsesConformes()).join(" ")).toMatch(/https/);
  });

  it("signale un verrou Basic absent devant /mobile/", () => {
    const r = reponsesConformes();
    r.sansIdentifiants = { statut: 200, entetes: {} };
    expect(controlerAdresse(ADRESSE, r).join(" ")).toMatch(/verrou/i);
  });

  it("signale des identifiants refusés", () => {
    const r = reponsesConformes();
    r.page = { statut: 401, entetes: {} };
    expect(controlerAdresse(ADRESSE, r).join(" ")).toMatch(/identifiants/i);
  });

  it("signale une CSP absente ou qui ouvre l'API à une autre origine", () => {
    const sansCsp = reponsesConformes();
    delete sansCsp.page.entetes["content-security-policy"];
    expect(controlerAdresse(ADRESSE, sansCsp).join(" ")).toMatch(/CSP/);
    const autreOrigine = reponsesConformes();
    autreOrigine.page.entetes["content-security-policy"] = CSP.replace("connect-src 'self'", "connect-src 'self' http://localhost:3000");
    expect(controlerAdresse(ADRESSE, autreOrigine).join(" ")).toMatch(/connect-src/);
  });

  it.each(["page", "serviceWorker", "manifeste"] as const)("signale %s sans no-cache", (cle) => {
    const r = reponsesConformes();
    r[cle].entetes["cache-control"] = "public, max-age=31536000, immutable";
    expect(controlerAdresse(ADRESSE, r).join(" ")).toMatch(/no-cache/);
  });

  it("signale un service worker absent ou servi avec un mauvais type", () => {
    const absent = reponsesConformes();
    absent.serviceWorker = { statut: 404, entetes: {} };
    expect(controlerAdresse(ADRESSE, absent).join(" ")).toMatch(/sw\.js/);
    const mauvaisType = reponsesConformes();
    mauvaisType.serviceWorker.entetes["content-type"] = "text/html";
    expect(controlerAdresse(ADRESSE, mauvaisType).join(" ")).toMatch(/javascript/);
  });

  it("signale un manifeste illisible ou hors de /mobile/", () => {
    const illisible = reponsesConformes();
    illisible.manifeste.corps = "<html>";
    expect(controlerAdresse(ADRESSE, illisible).join(" ")).toMatch(/manifeste/i);
    const horsPortee = reponsesConformes();
    horsPortee.manifeste.corps = JSON.stringify({ start_url: "/", scope: "/" });
    expect(controlerAdresse(ADRESSE, horsPortee).join(" ")).toMatch(/\/mobile\//);
    const sansPortee = reponsesConformes();
    sansPortee.manifeste.corps = JSON.stringify({ name: "x" });
    expect(controlerAdresse(ADRESSE, sansPortee).join(" ")).toMatch(/\/mobile\//);
  });

  it("accepte un manifeste écrit en chemins absolus sous /mobile/", () => {
    const r = reponsesConformes();
    r.manifeste.corps = JSON.stringify({ start_url: "/mobile/", scope: "/mobile/" });
    expect(controlerAdresse(ADRESSE, r)).toEqual([]);
  });

  it("signale un fichier à empreinte sans cache long", () => {
    const r = reponsesConformes();
    r.fichierEmpreinte.entetes["cache-control"] = "no-cache";
    expect(controlerAdresse(ADRESSE, r).join(" ")).toMatch(/immutable/);
  });

  it("signale une API injoignable à la même origine, ou qui déclencherait la fenêtre Basic", () => {
    const injoignable = reponsesConformes();
    injoignable.api = { statut: 502, entetes: {} };
    expect(controlerAdresse(ADRESSE, injoignable).join(" ")).toMatch(/API/);
    const fenetreBasic = reponsesConformes();
    fenetreBasic.api.entetes["www-authenticate"] = "Basic";
    expect(controlerAdresse(ADRESSE, fenetreBasic).join(" ")).toMatch(/API/);
  });
});

describe("refusMigrations (base de dev au niveau du dépôt, essai du 2026-12-13)", () => {
  const JOURNAL = {
    entries: [
      { idx: 0, tag: "0000_a", when: 1000 },
      { idx: 1, tag: "0001_b", when: 2000 },
      { idx: 2, tag: "0002_c", when: 3000 }
    ]
  };
  const MESSAGE = "Base de dev en retard : lancez pnpm --filter db db:migrate (DATABASE_URL non défini)";

  it("accepte une base qui a toutes les migrations du dépôt", () => {
    expect(refusMigrations(JOURNAL, { nombre: 3, derniere: 3000 })).toBeNull();
  });

  it("refuse une base à qui il manque une migration, avec le message à suivre et les nombres", () => {
    const refus = refusMigrations(JOURNAL, { nombre: 2, derniere: 2000 });
    expect(refus).toContain(MESSAGE);
    expect(refus).toMatch(/\b2\b.*\b3\b/);
  });

  it("refuse une base dont la dernière migration est plus ancienne que celle du dépôt (même nombre)", () => {
    expect(refusMigrations(JOURNAL, { nombre: 3, derniere: 2000 })).toContain(MESSAGE);
  });

  it("refuse une base sans table des migrations", () => {
    expect(refusMigrations(JOURNAL, null)).toContain(MESSAGE);
  });

  it("refuse un journal du dépôt illisible plutôt que de laisser passer", () => {
    expect(refusMigrations({ entries: "x" }, { nombre: 3, derniere: 3000 })).toMatch(/journal/i);
    expect(refusMigrations(null, { nombre: 3, derniere: 3000 })).toMatch(/journal/i);
  });
});
