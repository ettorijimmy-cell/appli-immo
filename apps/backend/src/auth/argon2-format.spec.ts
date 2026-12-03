import type { JwtService } from "@nestjs/jwt";
import * as argon2 from "argon2";
import { describe, expect, it, vi } from "vitest";
import type { UsersService } from "../users/users.service";
import { AuthService } from "./auth.service";

// argon2 0.45.1 écrivait les paramètres de l'empreinte dans l'ordre
// m,p,t au lieu de m,t,p exigé par le format PHC (corrigé en 0.45.2,
// node-argon2 PR #562). Le sel et le hash ne changent pas : seul l'ordre
// des paramètres dans la chaîne diffère.
//
// Décision du 2026-12-03 (option a) : aucune réécriture des empreintes
// existantes. Toutes celles produites avant la montée de version sont
// au format 0.45.1 et doivent rester acceptées à la connexion.

// Empreinte figée produite par argon2 0.45.1 (paramètres par défaut :
// argon2id, m=65536, t=3, p=4), ordre m,p,t. Mot de passe de TEST
// uniquement, jamais un mot de passe réel.
const MOT_DE_PASSE_DE_TEST = "mot-de-passe-de-test-format-0.45.1";
const EMPREINTE_FORMAT_0_45_1 =
  "$argon2id$v=19$m=65536,p=4,t=3$m62jD7Zii6Lmiwpo3wq8wQ$2njaoAnJbXqqBvo7qzR0gRHJp/0PdXXY5bzM5clSLbA";

function serviceAvecEmpreinte(motDePasseHash: string) {
  const usersService = {
    findByEmail: vi.fn().mockResolvedValue({
      id: "1",
      email: "test@example.com",
      organisationId: "org-1",
      motDePasseHash,
      statut: "actif"
    })
  } as unknown as UsersService;
  const jwtService = { signAsync: vi.fn() } as unknown as JwtService;
  return new AuthService(usersService, jwtService);
}

describe("argon2 : format des empreintes", () => {
  it("une nouvelle empreinte écrit ses paramètres dans l'ordre PHC m,t,p", async () => {
    const empreinte = await argon2.hash(MOT_DE_PASSE_DE_TEST);
    expect(empreinte).toMatch(/^\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$[^$]+\$[^$]+$/);
  });

  it("l'empreinte figée est bien au format 0.45.1 (ordre m,p,t)", () => {
    expect(EMPREINTE_FORMAT_0_45_1).toMatch(/^\$argon2id\$v=19\$m=65536,p=4,t=3\$/);
  });

  it("une empreinte au format 0.45.1 reste acceptée avec le bon mot de passe", async () => {
    await expect(argon2.verify(EMPREINTE_FORMAT_0_45_1, MOT_DE_PASSE_DE_TEST)).resolves.toBe(true);
    await expect(
      serviceAvecEmpreinte(EMPREINTE_FORMAT_0_45_1).validateUser("test@example.com", MOT_DE_PASSE_DE_TEST)
    ).resolves.toEqual({ id: "1", email: "test@example.com", organisationId: "org-1" });
  });

  it("une empreinte au format 0.45.1 refuse un mauvais mot de passe", async () => {
    await expect(argon2.verify(EMPREINTE_FORMAT_0_45_1, "mauvais-mot-de-passe")).resolves.toBe(false);
    await expect(
      serviceAvecEmpreinte(EMPREINTE_FORMAT_0_45_1).validateUser("test@example.com", "mauvais-mot-de-passe")
    ).resolves.toBeNull();
  });
});
