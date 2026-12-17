import { useState, type FormEvent } from "react";
import { messageErreurApi } from "../lib/message-erreur-api";
import { valeurOuNull } from "../lib/valeur-ou-null";
import { createProprietaire, updateProprietaire, type Proprietaire, type ProprietaireInput } from "./api";

type Champ = keyof ProprietaireInput;

const CHAMPS: { champ: Champ; libelle: string; type?: string }[] = [
  { champ: "prenom", libelle: "Prénom" },
  { champ: "nom", libelle: "Nom" },
  { champ: "adresse", libelle: "Adresse (domicile)" },
  { champ: "codePostal", libelle: "Code postal" },
  { champ: "ville", libelle: "Ville" },
  { champ: "telephone", libelle: "Téléphone" },
  { champ: "email", libelle: "E-mail", type: "email" }
];

// Création (`proprietaire` absent) et modification : même formulaire pour
// la liste du patrimoine, la fiche et l'assistant « Nouveau bien ».
export function ProprietaireForm({
  proprietaire,
  libelleValider,
  onEnregistre,
  onAnnuler
}: {
  proprietaire?: Proprietaire;
  libelleValider: string;
  onEnregistre: (proprietaire: Proprietaire) => void;
  onAnnuler?: () => void;
}): React.JSX.Element {
  const [valeurs, setValeurs] = useState<Record<Champ, string>>({
    prenom: proprietaire?.prenom ?? "",
    nom: proprietaire?.nom ?? "",
    adresse: proprietaire?.adresse ?? "",
    codePostal: proprietaire?.codePostal ?? "",
    ville: proprietaire?.ville ?? "",
    telephone: proprietaire?.telephone ?? "",
    email: proprietaire?.email ?? ""
  });
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    const input: ProprietaireInput = {
      prenom: valeurOuNull(valeurs.prenom.trim()),
      nom: valeurs.nom.trim(),
      adresse: valeurOuNull(valeurs.adresse.trim()),
      codePostal: valeurOuNull(valeurs.codePostal.trim()),
      ville: valeurOuNull(valeurs.ville.trim()),
      telephone: valeurOuNull(valeurs.telephone.trim()),
      email: valeurOuNull(valeurs.email.trim())
    };
    try {
      onEnregistre(proprietaire ? await updateProprietaire(proprietaire.id, input) : await createProprietaire(input));
    } catch (erreur) {
      setError(messageErreurApi(erreur, "Impossible d'enregistrer le propriétaire"));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
      className="mt-2 space-y-4 rounded-lg border border-slate-200 p-4"
    >
      <div className="grid grid-cols-2 gap-4">
        {CHAMPS.map(({ champ, libelle, type }) => (
          <div key={champ} className="space-y-1">
            <label htmlFor={`proprietaire-${champ}`} className="text-sm font-medium text-slate-700">
              {libelle}
            </label>
            <input
              id={`proprietaire-${champ}`}
              type={type ?? "text"}
              required={champ === "nom"}
              value={valeurs[champ]}
              onChange={(event) => setValeurs((actuelles) => ({ ...actuelles, [champ]: event.target.value }))}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        ))}
      </div>
      <p className="text-xs text-slate-500">
        L&apos;adresse, le code postal et la ville sont obligatoires pour générer un bail ou un acte de cautionnement.
      </p>

      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}

      <div className="flex justify-between">
        {onAnnuler ? (
          <button type="button" onClick={onAnnuler} className="text-sm text-slate-500 hover:text-slate-700">
            Annuler
          </button>
        ) : (
          <span />
        )}
        <button
          type="submit"
          disabled={isSubmitting}
          className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
        >
          {isSubmitting ? "Enregistrement…" : libelleValider}
        </button>
      </div>
    </form>
  );
}
