import { EventEmitter } from "events";
import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { journaliserArretProcessus, messageArret } from "./journal-arret";

function exceptionPostgres(): Error {
  const erreur = new TypeError("Cannot read properties of null (reading 'write')");
  erreur.stack = `TypeError: Cannot read properties of null (reading 'write')
    at Immediate.nextWrite (/app/node_modules/.pnpm/postgres@3.4.9/node_modules/postgres/cjs/src/connection.js:255:22)
    at process.processImmediate (node:internal/timers:491:21)`;
  return erreur;
}

describe("journal de l'arrêt du processus (décision 31)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("exception née dans postgres : la coupure de la base est nommée", () => {
    const message = messageArret(exceptionPostgres());
    expect(message).toContain("la connexion à la base a été coupée");
    expect(message).toContain("TypeError : Cannot read properties of null (reading 'write')");
  });

  it("autre exception : message général, sans accuser la base", () => {
    expect(messageArret(new Error("autre"))).toBe(
      "Arrêt du processus : exception non rattrapée (Error : autre). Le conteneur doit être relancé."
    );
    expect(messageArret("texte")).toContain("(texte)");
  });

  it("observe seulement : aucun gestionnaire uncaughtException, qui empêcherait l'arrêt", () => {
    const erreur = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const processus = new EventEmitter();
    journaliserArretProcessus(processus as unknown as NodeJS.Process);
    expect(processus.eventNames()).toEqual(["uncaughtExceptionMonitor"]);
    processus.emit("uncaughtExceptionMonitor", exceptionPostgres(), "uncaughtException");
    expect(erreur).toHaveBeenCalledTimes(1);
  });
});
