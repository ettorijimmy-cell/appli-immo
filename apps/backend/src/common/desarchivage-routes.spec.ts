import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { describe, expect, it } from "vitest";
import { AppartementsController } from "../appartements/appartements.controller";
import { BauxController } from "../baux/baux.controller";
import { PreavisController } from "../baux/preavis.controller";
import { BienController } from "../bien/bien.controller";
import { CandidatsController } from "../candidats/candidats.controller";
import { ContactsController } from "../contacts/contacts.controller";
import { DocumentsController } from "../documents/documents.controller";
import { EquipementsController } from "../equipements/equipements.controller";
import { EtatsDesLieuxController } from "../etats-des-lieux/etats-des-lieux.controller";
import { EvenementsCalendrierController } from "../evenements-calendrier/evenements-calendrier.controller";
import { LocatairesController } from "../locataires/locataires.controller";
import { PaiementsController } from "../paiements/paiements.controller";
import { ProprietairesController } from "../proprietaires/proprietaires.controller";
import { RemboursementsController } from "../remboursements/remboursements.controller";
import { ScisController } from "../scis/scis.controller";
import { SinistresController } from "../sinistres/sinistres.controller";
import { VersementsController } from "../versements/versements.controller";

// Commit 10 des petites suites (décisions de Jimmy du 2026-11-29) : les 9
// fiches désarchivables (10 avec le propriétaire, C6) ont une route POST
// :id/desarchiver ; bail, paiement, versement, remboursement, document,
// état des lieux et préavis n'en ont AUCUNE (aucun désarchivage, décisions du 2026-11-22).

type Controleur = abstract new (...args: never[]) => object;

function routes(controleur: Controleur): { chemin: string; methode: RequestMethod }[] {
  const prototype = controleur.prototype as Record<string, unknown>;
  return Object.getOwnPropertyNames(prototype)
    .filter((nom) => nom !== "constructor" && typeof prototype[nom] === "function")
    .map((nom) => prototype[nom] as object)
    .filter((methode) => Reflect.getMetadata(PATH_METADATA, methode) !== undefined)
    .map((methode) => ({
      chemin: String(Reflect.getMetadata(PATH_METADATA, methode)),
      methode: Reflect.getMetadata(METHOD_METADATA, methode) as RequestMethod
    }));
}

const DESARCHIVABLES: [string, Controleur][] = [
  ["SCI", ScisController],
  ["bien", BienController],
  ["propriétaire", ProprietairesController],
  ["appartement", AppartementsController],
  ["équipement", EquipementsController],
  ["candidat", CandidatsController],
  ["sinistre", SinistresController],
  ["événement", EvenementsCalendrierController],
  ["locataire", LocatairesController],
  ["contact", ContactsController]
];

const JAMAIS_DESARCHIVES: [string, Controleur][] = [
  ["bail", BauxController],
  ["préavis", PreavisController],
  ["paiement", PaiementsController],
  ["versement", VersementsController],
  ["remboursement", RemboursementsController],
  ["document", DocumentsController],
  ["état des lieux", EtatsDesLieuxController]
];

describe("routes de désarchivage", () => {
  it.each(DESARCHIVABLES)("%s : POST :id/desarchiver", (_nom, controleur) => {
    expect(routes(controleur)).toContainEqual({ chemin: ":id/desarchiver", methode: RequestMethod.POST });
  });

  it.each(JAMAIS_DESARCHIVES)("%s : aucune route de désarchivage", (_nom, controleur) => {
    const chemins = routes(controleur).map((r) => r.chemin);
    expect(chemins.length).toBeGreaterThan(0);
    expect(chemins.filter((chemin) => /desarchiv/i.test(chemin))).toEqual([]);
  });
});
