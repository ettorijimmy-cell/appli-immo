import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authEvents, TOKEN_STORAGE_KEY, UNAUTHORIZED_EVENT } from "../auth/auth-events";
import { ApiError, authenticatedFetch } from "./authenticated-fetch";

function createLocalStorageStub(initial: Record<string, string> = {}): Storage {
  const store: Record<string, string> = { ...initial };
  return {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, value: string) => {
      store[key] = value;
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      for (const key of Object.keys(store)) {
        delete store[key];
      }
    },
    key: () => null,
    length: Object.keys(store).length
  } as Storage;
}

describe("authenticatedFetch", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("localStorage", createLocalStorageStub());
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("ajoute le token Bearer depuis localStorage quand présent", async () => {
    localStorage.setItem(TOKEN_STORAGE_KEY, "un-token");
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    await authenticatedFetch("/scis");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Headers;
    expect(headers.get("Authorization")).toBe("Bearer un-token");
  });

  it("n'ajoute pas d'en-tête Authorization sans token", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));

    await authenticatedFetch("/scis");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Headers;
    expect(headers.has("Authorization")).toBe(false);
  });

  it("lève une ApiError sur une réponse non-ok", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }));

    await expect(authenticatedFetch("/scis")).rejects.toBeInstanceOf(ApiError);
  });

  it("reprend le message d'erreur NestJS ({message: ...}) dans l'ApiError", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ statusCode: 409, message: "l'appartement n'est pas vacant" }), {
        status: 409
      })
    );

    await expect(authenticatedFetch("/baux/1/activer")).rejects.toMatchObject({
      status: 409,
      message: "l'appartement n'est pas vacant"
    });
  });

  it("joint un message ValidationPipe (tableau de chaînes) avec ' ; '", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          statusCode: 400,
          message: ["loyerMensuel doit être positif", "dateDebut doit être une date valide"],
          error: "Bad Request"
        }),
        { status: 400 }
      )
    );

    await expect(authenticatedFetch("/baux")).rejects.toMatchObject({
      status: 400,
      message: "loyerMensuel doit être positif ; dateDebut doit être une date valide"
    });
  });

  it("retombe sur le message générique quand le tableau de message est vide", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ statusCode: 400, message: [], error: "Bad Request" }), { status: 400 })
    );

    await expect(authenticatedFetch("/baux")).rejects.toMatchObject({
      status: 400,
      message: "Requête échouée (400)"
    });
  });

  it("ignore les éléments non-chaîne d'un tableau de message mixte", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ statusCode: 400, message: ["loyerMensuel doit être positif", 42, null, { foo: "bar" }] }),
        { status: 400 }
      )
    );

    await expect(authenticatedFetch("/baux")).rejects.toMatchObject({
      status: 400,
      message: "loyerMensuel doit être positif"
    });
  });

  it("reprend champsManquants dans l'ApiError quand le corps de la réponse le porte (génération de bail)", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          statusCode: 400,
          message: "Génération impossible : champs obligatoires manquants",
          champsManquants: ["Téléphone de la SCI", "Garant — date de naissance"]
        }),
        { status: 400 }
      )
    );

    await expect(authenticatedFetch("/baux/1/generer-document")).rejects.toMatchObject({
      status: 400,
      message: "Génération impossible : champs obligatoires manquants",
      champsManquants: ["Téléphone de la SCI", "Garant — date de naissance"]
    });
  });

  it("champsManquants reste undefined quand le corps de la réponse ne le porte pas", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ statusCode: 409, message: "l'appartement n'est pas vacant" }), { status: 409 })
    );

    await expect(authenticatedFetch("/baux/1/activer")).rejects.toMatchObject({
      status: 409,
      champsManquants: undefined
    });
  });

  it("ignore champsManquants si ce n'est pas un tableau de chaînes", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ message: "erreur", champsManquants: "pas un tableau" }), { status: 400 })
    );

    await expect(authenticatedFetch("/baux/1/generer-document")).rejects.toMatchObject({
      champsManquants: undefined
    });
  });

  it("retombe sur un message générique si le corps de la réponse n'est pas du JSON exploitable", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }));

    await expect(authenticatedFetch("/scis")).rejects.toMatchObject({
      status: 500,
      message: "Requête échouée (500)"
    });
  });

  it("retourne le JSON parsé sur succès", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: "1" }), { status: 200 }));

    await expect(authenticatedFetch("/scis/1")).resolves.toEqual({ id: "1" });
  });

  // NestJS répond 200 avec un corps VIDE quand un contrôleur renvoie null
  // (ex. GET /etats-des-lieux?bailId= d'un bail sans état des lieux,
  // GET /calendrier-abonnement avant toute génération du jeton) :
  // response.json() levait alors une SyntaxError, prise pour une erreur
  // de chargement par l'écran appelant.
  it("retourne null sur un 200 au corps vide (contrôleur NestJS qui renvoie null)", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 200 }));

    await expect(authenticatedFetch("/etats-des-lieux?bailId=1")).resolves.toBeNull();
  });

  it("retourne undefined sur un 204, comme avant", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await expect(authenticatedFetch("/scis/1")).resolves.toBeUndefined();
  });

  it("lève toujours une erreur sur un corps non vide qui n'est pas du JSON", async () => {
    fetchMock.mockResolvedValue(new Response("<html>", { status: 200 }));

    await expect(authenticatedFetch("/scis/1")).rejects.toBeInstanceOf(SyntaxError);
  });

  it("sur 401 : purge le token stocké et émet l'évènement de déconnexion", async () => {
    localStorage.setItem(TOKEN_STORAGE_KEY, "token-mort");
    fetchMock.mockResolvedValue(new Response(null, { status: 401 }));
    const listener = vi.fn();
    authEvents.addEventListener(UNAUTHORIZED_EVENT, listener);

    await expect(authenticatedFetch("/scis")).rejects.toBeInstanceOf(ApiError);

    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);

    authEvents.removeEventListener(UNAUTHORIZED_EVENT, listener);
  });
});
