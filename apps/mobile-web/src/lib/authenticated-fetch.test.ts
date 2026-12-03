import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authenticatedFetch } from "./authenticated-fetch";

function createLocalStorageStub(): Storage {
  const store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, value: string) => {
      store[key] = value;
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => undefined,
    key: () => null,
    length: 0
  } as Storage;
}

// NestJS répond 200 avec un corps VIDE quand un contrôleur renvoie null :
// c'est le cas de GET /etats-des-lieux?bailId= pour un bail sans état des
// lieux, premier appel de la page d'état des lieux (EtatDesLieuxPage).
// response.json() levait alors une SyntaxError, affichée « Impossible de
// charger l'état des lieux ».
describe("authenticatedFetch (mobile)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("localStorage", createLocalStorageStub());
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("retourne null sur un 200 au corps vide (contrôleur NestJS qui renvoie null)", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 200 }));

    await expect(authenticatedFetch("/etats-des-lieux?bailId=1")).resolves.toBeNull();
  });

  it("retourne le JSON parsé sur succès", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: "1" }), { status: 200 }));

    await expect(authenticatedFetch("/baux/1")).resolves.toEqual({ id: "1" });
  });

  it("retourne undefined sur un 204, comme avant", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await expect(authenticatedFetch("/baux/1")).resolves.toBeUndefined();
  });

  it("lève toujours une erreur sur un corps non vide qui n'est pas du JSON", async () => {
    fetchMock.mockResolvedValue(new Response("<html>", { status: 200 }));

    await expect(authenticatedFetch("/baux/1")).rejects.toBeInstanceOf(SyntaxError);
  });
});
