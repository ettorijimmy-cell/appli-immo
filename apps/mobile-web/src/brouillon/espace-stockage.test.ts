import { describe, expect, it } from "vitest";
import { espaceRestantInsuffisant, MARGE_ESPACE_OCTETS } from "./espace-stockage";

const MO = 1024 * 1024;

describe("espaceRestantInsuffisant", () => {
  it("beaucoup de place : rien à signaler", () => {
    expect(espaceRestantInsuffisant({ quota: 2000 * MO, usage: 100 * MO }, 5 * MO)).toBe(false);
  });

  it("sous la marge après la photo : presque plein", () => {
    expect(espaceRestantInsuffisant({ quota: 100 * MO, usage: 60 * MO }, 5 * MO)).toBe(true);
  });

  it("une grosse photo : il faut la place de trois photos de cette taille", () => {
    // 3 × 40 Mo = 120 Mo, au-dessus de la marge de 50 Mo : c'est ce seuil
    // qui compte, une fois la photo elle-même retirée de la place libre.
    const taille = 40 * MO;
    expect(3 * taille).toBeGreaterThan(MARGE_ESPACE_OCTETS);
    expect(espaceRestantInsuffisant({ quota: 4 * taille - 1, usage: 0 }, taille)).toBe(true);
    expect(espaceRestantInsuffisant({ quota: 4 * taille + 1, usage: 0 }, taille)).toBe(false);
  });

  it("navigateur sans estimation : rien à signaler", () => {
    expect(espaceRestantInsuffisant({}, 5 * MO)).toBe(false);
  });
});
