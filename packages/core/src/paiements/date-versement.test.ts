import { describe, expect, it } from "vitest";
import { refusDateFuture, refusDateVersementFuture } from "./date-versement";

describe("refusDateFuture (décision 18)", () => {
  it("la veille et le jour même : acceptés", () => {
    expect(refusDateFuture("date de naissance", "2026-12-16", "2026-12-17")).toBeNull();
    expect(refusDateFuture("date de naissance", "2026-12-17", "2026-12-17")).toBeNull();
  });

  it("le lendemain : refusé, même style de message que le versement", () => {
    expect(refusDateFuture("date de déclaration", "2026-12-18", "2026-12-17")).toBe(
      "La date de déclaration (18/12/2026) ne peut pas être après aujourd'hui (17/12/2026)."
    );
    expect(refusDateFuture("date du dernier entretien", "2027-01-01", "2026-12-31")).toBe(
      "La date du dernier entretien (01/01/2027) ne peut pas être après aujourd'hui (31/12/2026)."
    );
  });
});

describe("refusDateVersementFuture", () => {
  it("accepte le jour même et toute date passée", () => {
    expect(refusDateVersementFuture("2026-12-14", "2026-12-14")).toBeNull();
    expect(refusDateVersementFuture("2026-12-13", "2026-12-14")).toBeNull();
    expect(refusDateVersementFuture("2025-01-31", "2026-12-14")).toBeNull();
  });

  it("refuse le lendemain, avec les deux dates en clair", () => {
    expect(refusDateVersementFuture("2026-12-15", "2026-12-14")).toBe(
      "La date du versement (15/12/2026) ne peut pas être après aujourd'hui (14/12/2026)."
    );
  });

  it("refuse une date de l'année suivante", () => {
    expect(refusDateVersementFuture("2027-01-01", "2026-12-31")).not.toBeNull();
  });
});
