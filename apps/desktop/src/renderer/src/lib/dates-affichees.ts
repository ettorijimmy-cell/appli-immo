import { formaterDateCourteFr } from "core";

// Date facultative dans un tableau ou une fiche : JJ/MM/AAAA, ou « — ».
export function dateOuTiret(date: string | null): string {
  return date ? formaterDateCourteFr(date) : "—";
}

// Sauvegarde locale (« 2026-12-17T09:26:01 », heure du nom de fichier) :
// « 17/12/2026 09:26:01 », sans passer par `Date` (aucun décalage).
export function dateHeureSauvegarde(dateIso: string): string {
  const [date, heure] = dateIso.split("T") as [string, string | undefined];
  return heure ? `${formaterDateCourteFr(date)} ${heure}` : formaterDateCourteFr(date);
}

// Message d'alerte : écrit par le backend à la création de l'alerte et gardé
// en base avec ses dates AAAA-MM-JJ. Converti à l'affichage, donc aussi pour
// les alertes déjà enregistrées. Le texte entre guillemets (nom d'un
// fichier) n'est jamais touché.
export function messageAlerteAffiche(message: string): string {
  return message.replace(/"[^"]*"|\b\d{4}-\d{2}-\d{2}\b/g, (morceau) =>
    morceau.startsWith('"') ? morceau : formaterDateCourteFr(morceau)
  );
}
