import { useState, type FormEvent } from "react";
import { aujourdHuiParis } from "../lib/date-paris";
import { messageErreurApi } from "../lib/message-erreur-api";
import { corrigerLoyer, enregistrerRevisionHorsBriky, type Bail } from "../locataires/api";

// Lot B4 (décisions de Jimmy du 2026-12-11 16 h 04). Hors brouillon, le
// loyer ne se modifie plus dans « Modifier » : deux actions tracées dans
// l'historique des révisions (revision_loyer).
// - « Corriger le loyer » : erreur de saisie, datée du jour, motif
//   obligatoire. Aucune échéance n'est modifiée : le message du serveur
//   liste celles à revoir.
// - « Révision faite hors Briky » : indexation déjà notifiée au locataire
//   hors de l'application (date d'effet, nouveau loyer, motif). Le serveur
//   refuse un logement classé F ou G et une révision plus récente.
// Les règles et les messages restent côté serveur (packages/core).

type Action = "correction" | "hors_briky" | null;

export function ChangementLoyerSection({ bail, onChanged }: { bail: Bail; onChanged: () => void }): React.JSX.Element | null {
  const [action, setAction] = useState<Action>(null);
  const [nouveauLoyer, setNouveauLoyer] = useState("");
  const [dateEffet, setDateEffet] = useState("");
  const [motif, setMotif] = useState("");
  const [erreur, setErreur] = useState<string | null>(null);
  const [envoiEnCours, setEnvoiEnCours] = useState(false);
  const [messageEcheances, setMessageEcheances] = useState<string | null>(null);
  const [messageCourrier, setMessageCourrier] = useState<string | null>(null);
  const [avertissementCourrier, setAvertissementCourrier] = useState<string | null>(null);
  const [messageTacheAnnulee, setMessageTacheAnnulee] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);

  if (bail.statut === "brouillon" || bail.statut === "archive" || bail.loyerMensuel === null) {
    return null;
  }

  function ouvrir(choix: Exclude<Action, null>): void {
    setAction(choix);
    setNouveauLoyer("");
    setDateEffet("");
    setMotif("");
    setErreur(null);
    setMessageEcheances(null);
    setMessageCourrier(null);
    setAvertissementCourrier(null);
    setMessageTacheAnnulee(null);
    setConfirmation(null);
  }

  async function envoyer(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setErreur(null);
    setEnvoiEnCours(true);
    try {
      if (action === "correction") {
        const resultat = await corrigerLoyer(bail.id, { nouveauLoyer, motif });
        setConfirmation(`Loyer corrigé : ${resultat.bail.loyerMensuel ?? ""} €.`);
        setMessageEcheances(resultat.messageEcheances);
        // Décisions de 17 h 40 : courrier de révision en attente mis à
        // jour, ou avertissement s'il est déjà envoyé.
        setMessageCourrier(resultat.messageCourrier ?? null);
        // Décision 5 du 2026-12-14 (R1) : avertissement non bloquant.
        setAvertissementCourrier(resultat.avertissementCourrier ?? null);
      } else if (action === "hors_briky") {
        const resultat = await enregistrerRevisionHorsBriky(bail.id, { dateEffet, nouveauLoyer, motif });
        setConfirmation(`Révision faite hors Briky enregistrée : ${resultat.bail.loyerMensuel ?? ""} €.`);
        setMessageEcheances(resultat.messageEcheances);
        // Défaut R3 : tâche de révision de la même période annulée.
        setMessageTacheAnnulee(resultat.messageTacheAnnulee ?? null);
      }
      setAction(null);
      onChanged();
    } catch (err) {
      setErreur(messageErreurApi(err, "Impossible d'enregistrer le changement de loyer"));
    } finally {
      setEnvoiEnCours(false);
    }
  }

  return (
    <section aria-labelledby="changement-loyer-titre" className="space-y-3 rounded-lg border border-slate-200 p-4">
      <div className="flex items-center justify-between">
        <h4 id="changement-loyer-titre" className="text-sm font-semibold text-slate-700">
          Loyer
        </h4>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => ouvrir("correction")}
            className="text-sm text-slate-600 underline hover:text-slate-800"
          >
            Corriger le loyer
          </button>
          <button
            type="button"
            onClick={() => ouvrir("hors_briky")}
            className="text-sm text-slate-600 underline hover:text-slate-800"
          >
            Révision faite hors Briky
          </button>
        </div>
      </div>

      {confirmation && (
        <p role="status" className="text-sm text-emerald-700">
          {confirmation}
        </p>
      )}
      {messageEcheances && (
        <p role="note" aria-label="Échéances à revoir" className="rounded-md bg-amber-50 p-2 text-sm text-amber-800">
          {messageEcheances}
        </p>
      )}
      {messageCourrier && (
        <p role="note" aria-label="Courrier de révision" className="rounded-md bg-amber-50 p-2 text-sm text-amber-800">
          {messageCourrier}
        </p>
      )}
      {avertissementCourrier && (
        <p
          role="note"
          aria-label="Avertissement sur le courrier de révision"
          className="rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900"
        >
          {avertissementCourrier}
        </p>
      )}
      {messageTacheAnnulee && (
        <p role="note" aria-label="Tâche de révision" className="rounded-md bg-slate-50 p-2 text-sm text-slate-700">
          {messageTacheAnnulee}
        </p>
      )}

      {action !== null && (
        <form
          aria-label={action === "correction" ? "Corriger le loyer" : "Révision faite hors Briky"}
          onSubmit={(event) => {
            void envoyer(event);
          }}
          className="space-y-3"
        >
          <p className="text-xs text-slate-500">
            {action === "correction"
              ? `Erreur de saisie du loyer (actuellement ${bail.loyerMensuel} €). La correction est datée d'aujourd'hui et vaut depuis la dernière révision ; aucune échéance déjà émise n'est modifiée.`
              : "Révision déjà demandée au locataire en dehors de Briky. Elle compte comme la révision de sa période (aucune tâche ni alerte pour cette année-là)."}
          </p>
          {action === "hors_briky" && (
            <div className="space-y-1">
              <label htmlFor="changement-loyer-date-effet" className="text-sm font-medium text-slate-700">
                Date d'effet
              </label>
              <input
                id="changement-loyer-date-effet"
                type="date"
                required
                min={bail.dateDebut}
                max={aujourdHuiParis()}
                value={dateEffet}
                onChange={(event) => setDateEffet(event.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          )}
          <div className="space-y-1">
            <label htmlFor="changement-loyer-montant" className="text-sm font-medium text-slate-700">
              {action === "correction" ? "Loyer corrigé" : "Nouveau loyer"}
            </label>
            <input
              id="changement-loyer-montant"
              required
              value={nouveauLoyer}
              onChange={(event) => setNouveauLoyer(event.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="changement-loyer-motif" className="text-sm font-medium text-slate-700">
              Motif (obligatoire)
            </label>
            <textarea
              id="changement-loyer-motif"
              required
              maxLength={500}
              value={motif}
              onChange={(event) => setMotif(event.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          {erreur && (
            <p role="alert" className="text-sm text-red-600">
              {erreur}
            </p>
          )}
          <div className="flex gap-3">
            <button
              type="submit"
              disabled={envoiEnCours}
              className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-50"
            >
              Enregistrer
            </button>
            <button type="button" onClick={() => setAction(null)} className="text-sm text-slate-500 hover:text-slate-700">
              Annuler
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
