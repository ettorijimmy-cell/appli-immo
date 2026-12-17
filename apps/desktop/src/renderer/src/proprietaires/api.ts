import { authenticatedFetch } from "../lib/authenticated-fetch";

// Propriétaire en nom propre (docs/data-dictionary.md, « proprietaire »).
// Son nom et son adresse sont imprimés sur le bail, l'acte de
// cautionnement et la quittance des biens qui lui sont rattachés.
export interface Proprietaire {
  id: string;
  prenom: string | null;
  nom: string;
  adresse: string | null;
  codePostal: string | null;
  ville: string | null;
  email: string | null;
  telephone: string | null;
  statut: "actif" | "archive";
}

// Seul le nom est exigé. `null` explicite = champ vide (effacé à la
// modification, voir lib/valeur-ou-null.ts).
export interface ProprietaireInput {
  prenom: string | null;
  nom: string;
  adresse: string | null;
  codePostal: string | null;
  ville: string | null;
  email: string | null;
  telephone: string | null;
}

export function listProprietaires(): Promise<Proprietaire[]> {
  return authenticatedFetch<Proprietaire[]>("/proprietaires");
}

export function getProprietaire(id: string): Promise<Proprietaire> {
  return authenticatedFetch<Proprietaire>(`/proprietaires/${id}`);
}

export function createProprietaire(input: ProprietaireInput): Promise<Proprietaire> {
  return authenticatedFetch<Proprietaire>("/proprietaires", { method: "POST", body: JSON.stringify(input) });
}

export function updateProprietaire(id: string, input: ProprietaireInput): Promise<Proprietaire> {
  return authenticatedFetch<Proprietaire>(`/proprietaires/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

// 409 tant qu'un bien non archivé est rattaché (message du serveur affiché).
export function archiveProprietaire(id: string): Promise<Proprietaire> {
  return authenticatedFetch<Proprietaire>(`/proprietaires/${id}/archiver`, { method: "PATCH" });
}

export function desarchiverProprietaire(id: string): Promise<Proprietaire> {
  return authenticatedFetch<Proprietaire>(`/proprietaires/${id}/desarchiver`, { method: "POST" });
}
