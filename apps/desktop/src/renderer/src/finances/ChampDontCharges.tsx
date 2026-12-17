import { estDateIsoValide } from "core";
import { useEffect, useState } from "react";
import { getLoyerPrevu, type LoyerPrevu } from "./api";
import { texteLoyerHorsCharges } from "./detail-loyer";

export type EtatLoyerPrevu =
  | { statut: "attente" }
  | { statut: "charge"; prevu: LoyerPrevu | null }
  | { statut: "echec" };

// Ce que le bail prévoit pour le mois de l'échéance, relu à chaque
// changement de bail ou de date (réponse périmée ignorée).
export function useLoyerPrevu(bailId: string, date: string, actif: boolean): EtatLoyerPrevu {
  const [etat, setEtat] = useState<EtatLoyerPrevu>({ statut: "attente" });

  useEffect(() => {
    setEtat({ statut: "attente" });
    if (!actif || !bailId || !estDateIsoValide(date)) {
      return;
    }
    let perime = false;
    getLoyerPrevu(bailId, date)
      .then((prevu) => {
        if (!perime) setEtat({ statut: "charge", prevu });
      })
      .catch(() => {
        if (!perime) setEtat({ statut: "echec" });
      });
    return () => {
      perime = true;
    };
  }, [bailId, date, actif]);

  return etat;
}

// Champ « dont charges » d'une échéance de loyer (décision 41) : prérempli
// avec les provisions du bail, le loyer hors charges affiché est la
// différence. `saisie` null tant que l'utilisateur n'a rien tapé.
export function ChampDontCharges({
  id,
  montant,
  saisie,
  etat,
  onChange
}: {
  id: string;
  montant: string;
  saisie: string | null;
  etat: EtatLoyerPrevu;
  onChange: (valeur: string) => void;
}): React.JSX.Element {
  const valeur = valeurCharges(saisie, etat);
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium text-slate-700">
        dont charges
      </label>
      <input
        id={id}
        required
        value={valeur}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
      />
      <p className="text-xs text-slate-500">
        {saisie === null && etat.statut === "charge" && etat.prevu && "Prérempli avec les provisions actuelles du bail. "}
        {etat.statut === "charge" && !etat.prevu && "Le bail ne prévoit pas de loyer pour ce mois : saisissez les charges. "}
        {etat.statut === "echec" && "Provisions du bail indisponibles : saisissez les charges. "}
        {texteLoyerHorsCharges(montant, valeur)}
      </p>
    </div>
  );
}

export function valeurCharges(saisie: string | null, etat: EtatLoyerPrevu): string {
  return saisie ?? (etat.statut === "charge" ? (etat.prevu?.charges ?? "") : "");
}
