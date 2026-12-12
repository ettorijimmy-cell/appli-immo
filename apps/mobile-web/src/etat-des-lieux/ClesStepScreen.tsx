import {
  CHAMPS_IDENTITE_CLES,
  champModifiable,
  CLASSIFICATION_CLES,
  LONGUEUR_MAX_OBSERVATION_SORTIE,
  observationSortieASoumettre
} from "core";
import { forwardRef, useImperativeHandle } from "react";
import { uuidv7 } from "uuidv7";
import type { LigneCle, LigneCleInput, TypeCle } from "../api/etats-des-lieux";
import { useEtatPersistant, type PersistanceEtape } from "../brouillon/use-etat-persistant";
import type { EtapeHandle } from "./etape-handle";
import { ChampReplie, ReferenceLectureSeule } from "./ui";

const TYPES_CLE_FIXES: { valeur: TypeCle; label: string }[] = [
  { valeur: "immeuble", label: "Clés d'immeuble" },
  { valeur: "porte_entree", label: "Clés porte d'entrée" },
  { valeur: "boite_lettres", label: "Boîte aux lettres" },
  { valeur: "cave", label: "Clés cave" },
  { valeur: "badge_portail", label: "Badge ou clé portail" },
  { valeur: "parking", label: "Parking" }
];

interface LigneEditable {
  // Toujours présent : une ligne neuve reçoit dès sa création un UUID v7
  // créé par le téléphone (option A, 2026-12-12), si bien que renvoyer
  // la même saisie met à jour la même ligne côté serveur, sans doublon.
  id: string;
  // Ligne déjà enregistrée sur le serveur (verrous de signature) — n'est
  // plus déduit de la présence de l'id.
  surServeur: boolean;
  typeCle: TypeCle;
  label: string;
  libelleAutre: string;
  nombre: string;
  nombreReference: number | null;
  commentaire: string;
  commentaireSortie: string;
  commentaireSortieEnregistre: string | null;
}

function initialiser(lignes: LigneCle[], mode: "entree" | "sortie"): LigneEditable[] {
  const actives = lignes.filter((l) => l.archivedAt === null);
  const fixes = TYPES_CLE_FIXES.map(({ valeur, label }) => {
    const existante = actives.find((l) => l.typeCle === valeur) ?? null;
    return {
      id: existante?.id ?? uuidv7(),
      surServeur: existante !== null,
      typeCle: valeur,
      label,
      libelleAutre: "",
      nombre: String((mode === "entree" ? existante?.nombreEntree : existante?.nombreSortie) ?? ""),
      nombreReference: mode === "sortie" ? (existante?.nombreEntree ?? null) : null,
      commentaire: existante?.commentaire ?? "",
      commentaireSortie: existante?.commentaireSortie ?? "",
      commentaireSortieEnregistre: existante?.commentaireSortie ?? null
    };
  });
  const autres = actives
    .filter((l) => l.typeCle === "autre")
    .map((l) => ({
      id: l.id,
      surServeur: true,
      typeCle: "autre" as TypeCle,
      label: l.libelleAutre || "Autre",
      libelleAutre: l.libelleAutre ?? "",
      nombre: String((mode === "entree" ? l.nombreEntree : l.nombreSortie) ?? ""),
      nombreReference: mode === "sortie" ? (l.nombreEntree ?? null) : null,
      commentaire: l.commentaire ?? "",
      commentaireSortie: l.commentaireSortie ?? "",
      commentaireSortieEnregistre: l.commentaireSortie
    }));
  return [...fixes, ...autres];
}

// Clés : soumission de toute la liste en un seul "Suivant" (upsert par id
// côté backend, jamais un remplacement en bloc) — colonne unique active
// selon `mode`, référence lecture seule de l'entrée à la sortie.
//
// entreeSignee/sortieSignee (chantier Signatures, revue du 2026-10-26) :
// une ligne EXISTANTE (déjà sur le serveur) a typeCle/libelleAutre/commentaire gelés
// dès l'entrée signée ; une ligne NEUVE (pas encore sur le serveur — "+ Ajouter une
// autre clé") n'a que libelleAutre (son identité) et nombre (sortie)
// éditables, jamais commentaire. Une fois la sortie signée, tout est
// lecture seule — même classification que le verrou backend et que
// ClesSection.tsx côté desktop (CLASSIFICATION_CLES/CHAMPS_IDENTITE_CLES,
// "core", champModifiable), plus réimplémentée à la main ici.
export const ClesStepScreen = forwardRef<
  EtapeHandle,
  {
    lignes: LigneCle[];
    mode: "entree" | "sortie";
    entreeSignee: boolean;
    sortieSignee: boolean;
    onSubmit: (lignes: LigneCleInput[]) => Promise<void>;
    persistance?: PersistanceEtape | undefined;
  }
>(function ClesStepScreen({ lignes, mode, entreeSignee, sortieSignee, onSubmit, persistance }, ref) {
  const [etat, setEtat] = useEtatPersistant<LigneEditable[]>(() => initialiser(lignes, mode), persistance);

  useImperativeHandle(ref, () => ({
    submit: async () => {
      const payload: LigneCleInput[] = etat
        .filter((l) => l.typeCle !== "autre" || l.libelleAutre.trim())
        .map((l) => {
          const commentaireSortie =
            mode === "sortie" ? observationSortieASoumettre(l.commentaireSortie, l.commentaireSortieEnregistre) : undefined;
          return {
            id: l.id,
            typeCle: l.typeCle,
            ...(l.typeCle === "autre" && { libelleAutre: l.libelleAutre.trim() }),
            ...(l.nombre !== "" && { [mode === "entree" ? "nombreEntree" : "nombreSortie"]: Number(l.nombre) }),
            ...(l.commentaire && { commentaire: l.commentaire }),
            ...(commentaireSortie !== undefined && { commentaireSortie })
          };
        });
      await onSubmit(payload);
    }
  }));

  function setLigne(index: number, patch: Partial<LigneEditable>): void {
    setEtat((v) => v.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  }

  const nombreAutres = etat.filter((l) => l.typeCle === "autre").length;

  return (
    <div className="space-y-5">
      {etat.map((ligne, index) => {
        const existante = ligne.surServeur;
        const champParams = {
          classification: CLASSIFICATION_CLES,
          champsIdentite: CHAMPS_IDENTITE_CLES,
          ligneExistante: existante,
          entreeSignee,
          sortieSignee
        };
        const libelleEditable = champModifiable({ ...champParams, nomChamp: "libelleAutre" });
        const nombreEditable = champModifiable({
          ...champParams,
          nomChamp: mode === "entree" ? "nombreEntree" : "nombreSortie"
        });
        const commentaireEditable = champModifiable({ ...champParams, nomChamp: "commentaire" });
        const commentaireSortieEditable = champModifiable({ ...champParams, nomChamp: "commentaireSortie" });

        return (
          <div
            key={ligne.id}
            className="space-y-2 border-b border-slate-100 pb-4 last:border-0"
          >
            {ligne.typeCle === "autre" ? (
              <input
                value={ligne.libelleAutre}
                onChange={(e) => setLigne(index, { libelleAutre: e.target.value })}
                placeholder="Autre clé (libellé)"
                readOnly={!libelleEditable}
                className={`w-full rounded-md border px-3 py-2 text-base font-semibold ${
                  libelleEditable ? "border-slate-300" : "border-slate-200 bg-slate-50 text-slate-500"
                }`}
              />
            ) : (
              <h3 className="text-base font-semibold text-slate-800">{ligne.label}</h3>
            )}

            {mode === "sortie" && ligne.nombreReference !== null && (
              <ReferenceLectureSeule>Entrée : {ligne.nombreReference}</ReferenceLectureSeule>
            )}

            <div className="flex items-center gap-2">
              <label className="text-sm text-slate-600">Nombre</label>
              <input
                type="number"
                min={0}
                value={ligne.nombre}
                onChange={(e) => setLigne(index, { nombre: e.target.value })}
                readOnly={!nombreEditable}
                className={`w-20 rounded-md border px-2 py-2 text-base ${
                  nombreEditable ? "border-slate-300" : "border-slate-200 bg-slate-50 text-slate-500"
                }`}
              />
            </div>

            {/* commentaire : champ commun, jamais éditable sur une ligne
                neuve — et rien à montrer non plus dans ce cas (aucune
                valeur n'a jamais pu être saisie). */}
            {(commentaireEditable || (existante && ligne.commentaire)) && (
              <ChampReplie
                label="+ Commentaire"
                value={ligne.commentaire}
                onChange={(v) => setLigne(index, { commentaire: v })}
                readOnly={!commentaireEditable}
              />
            )}

            {mode === "sortie" && (commentaireSortieEditable || ligne.commentaireSortie) && (
              <ChampReplie
                label="+ Commentaire de sortie"
                value={ligne.commentaireSortie}
                onChange={(v) => setLigne(index, { commentaireSortie: v })}
                readOnly={!commentaireSortieEditable}
                multiligne
                maxLength={LONGUEUR_MAX_OBSERVATION_SORTIE}
              />
            )}
          </div>
        );
      })}

      {nombreAutres < 2 && !sortieSignee && (
        <button
          type="button"
          onClick={() =>
            setEtat((v) => [
              ...v,
              {
                id: uuidv7(),
                surServeur: false,
                typeCle: "autre",
                label: "Autre",
                libelleAutre: "",
                nombre: "",
                nombreReference: null,
                commentaire: "",
                commentaireSortie: "",
                commentaireSortieEnregistre: null
              }
            ])
          }
          className="text-sm text-indigo-700 underline underline-offset-2"
        >
          + Ajouter une autre clé
        </button>
      )}
    </div>
  );
});
