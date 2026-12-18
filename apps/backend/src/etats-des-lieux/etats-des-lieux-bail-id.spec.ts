import { randomUUID } from "crypto";
import { type INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EtatsDesLieuxController } from "./etats-des-lieux.controller";
import { EtatsDesLieuxService } from "./etats-des-lieux.service";

// Défaut X1 de l'audit du 2026-12-14 : GET /etats-des-lieux?bailId= avec un
// identifiant qui n'est pas un UUID atteignait Postgres (500). Requêtes HTTP
// réelles sur l'application Nest démarrée (contrôleur réel, service
// simulé : aucune base).
describe("GET /etats-des-lieux?bailId= : identifiant contrôlé (défaut X1)", () => {
  const findByBailId = vi.fn();
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [EtatsDesLieuxController],
      providers: [{ provide: EtatsDesLieuxService, useValue: { findByBailId } }]
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    await app.listen(0);
    const adresse = app.getHttpServer().address();
    if (typeof adresse !== "object" || !adresse) {
      throw new Error("Port d'écoute introuvable");
    }
    baseUrl = `http://127.0.0.1:${adresse.port}`;
  });

  beforeEach(() => {
    findByBailId.mockReset();
    findByBailId.mockResolvedValue({ id: "edl" });
  });

  afterAll(async () => {
    await app?.close();
  });

  it.each(["pas-un-uuid", "1", ""])("bailId « %s » : 400, le service n'est jamais appelé", async (bailId) => {
    const reponse = await fetch(`${baseUrl}/etats-des-lieux?bailId=${encodeURIComponent(bailId)}`);
    expect(reponse.status).toBe(400);
    expect(findByBailId).not.toHaveBeenCalled();
  });

  it("bailId absent : 400", async () => {
    const reponse = await fetch(`${baseUrl}/etats-des-lieux`);
    expect(reponse.status).toBe(400);
    expect(findByBailId).not.toHaveBeenCalled();
  });

  it("UUID valable : transmis au service, avec avecArchives", async () => {
    const bailId = randomUUID();
    const reponse = await fetch(`${baseUrl}/etats-des-lieux?bailId=${bailId}&avecArchives=true`);
    expect(reponse.status).toBe(200);
    expect(findByBailId).toHaveBeenCalledWith(bailId, true);
  });
});
