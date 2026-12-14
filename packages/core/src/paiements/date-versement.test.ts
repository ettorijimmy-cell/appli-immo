import { describe, expect, it } from "vitest";
import { refusDateVersementFuture } from "./date-versement";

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
