import { describe, expect, it } from "vitest";
import { utilisateurDepuisJeton } from "./jeton";

function encoderBase64Url(texte: string): string {
  return Buffer.from(texte, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function jeton(charge: unknown): string {
  return `${encoderBase64Url(JSON.stringify({ alg: "HS256" }))}.${encoderBase64Url(JSON.stringify(charge))}.signature`;
}

describe("utilisateurDepuisJeton", () => {
  it("lit l'identifiant de l'utilisateur (sub) dans la charge du jeton", () => {
    expect(utilisateurDepuisJeton(jeton({ sub: "0190-utilisateur", email: "x@y.fr" }))).toBe("0190-utilisateur");
  });

  it("décode le base64url (caractères - et _, sans remplissage)", () => {
    // « ÿÿ? » encode en base64 avec + et /, donc en base64url avec - et _.
    const sub = "ÿÿ?ÿ>";
    expect(utilisateurDepuisJeton(jeton({ sub }))).toBe(sub);
  });

  it("null sans jeton", () => {
    expect(utilisateurDepuisJeton(null)).toBeNull();
  });

  it("null si le jeton n'a pas trois parties", () => {
    expect(utilisateurDepuisJeton("abc")).toBeNull();
  });

  it("null si la charge n'est pas du JSON", () => {
    expect(utilisateurDepuisJeton(`a.${encoderBase64Url("pas du json")}.c`)).toBeNull();
  });

  it("null si sub est absent, vide ou n'est pas une chaîne", () => {
    expect(utilisateurDepuisJeton(jeton({ email: "x@y.fr" }))).toBeNull();
    expect(utilisateurDepuisJeton(jeton({ sub: "" }))).toBeNull();
    expect(utilisateurDepuisJeton(jeton({ sub: 42 }))).toBeNull();
    expect(utilisateurDepuisJeton(jeton(null))).toBeNull();
  });
});
