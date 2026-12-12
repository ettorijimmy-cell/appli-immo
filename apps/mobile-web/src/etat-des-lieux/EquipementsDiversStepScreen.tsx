import {
  CHAMPS_IDENTITE_EQUIPEMENTS_DIVERS,
  champModifiable,
  CLASSIFICATION_EQUIPEMENTS_DIVERS,
  LONGUEUR_MAX_OBSERVATION_SORTIE,
  observationSortieASoumettre
} from "core";
import { forwardRef, useImperativeHandle } from "react";
import { uuidv7 } from "uuidv7";
import type { EtatInventaire, LigneEquipementDivers, LigneEquipementDiversInput } from "../api/etats-des-lieux";
import { useEtatPersistant, type PersistanceEtape } from "../brouillon/use-etat-persistant";
import type { EtapeHandle } from "./etape-handle";
import { BoutonsEtatInventaire, ChampReplie, ReferenceLectureSeule } from "./ui";

interface LigneEditable {
  // Toujours présent (UUID v7 créé par le téléphone pour une ligne neuve) :
  // même règle que ClesStepScreen, renvoyer la même saisie ne double rien.
  id: string;
  // Ligne déjà enregistrée sur le serveur (verrous de signature).
  surServeur: boolean;
  libelle: string;
  nombre: string;
  etat: string;
  nombreReference: number | null;
  etatReference: EtatInventaire | null;
  commentaire: string;
  commentaireSortie: string;
  commentaireSortieEnregistre: string | null;
}

function initialiser(lignes: LigneEquipementDivers[], mode: "entree" | "sortie"): LigneEditable[] {
  return lignes
    .filter((l) => l.archivedAt === null)
    .map((l) => ({
      id: l.id,
      surServeur: true,
      libelle: l.libelle,
      nombre: String((mode === "entree" ? l.nombreEntree : l.nombreSortie) ?? ""),
      etat: (mode === "entree" ? l.etatEntree : l.etatSortie) ?? "",
      nombreReference: mode === "sortie" ? (l.nombreEntree ?? null) : null,
      etatReference: mode === "sortie" ? l.etatEntree : null,
      commentaire: l.commentaire ?? "",
      commentaireSortie: l.commentaireSortie ?? "",
      commentaireSortieEnregistre: l.commentaireSortie
    }));
}

const LABEL_ETAT: Record<EtatInventaire, string> = { bon: "Bon", dusage: "D'usage", mauvais: "Mauvais" };

// Liste extensible, libellé libre — même principe que ClesStepScreen
// (soumission de toute la liste en un "Suivant", upsert par id).
//
// entreeSignee/sortieSignee : même règle que ClesStepScreen — ligne
// existante (déjà sur le serveur) gelée sur libelle/commentaire dès l'entrée signée,
// ligne neuve limitée à libelle (identité) + sortie, tout verrouillé une
// fois la sortie signée (CLASSIFICATION_EQUIPEMENTS_DIVERS/
// CHAMPS_IDENTITE_EQUIPEMENTS_DIVERS, "core", champModifiable — même
// source que EquipementsDiversSection.tsx côté desktop).
export const EquipementsDiversStepScreen = forwardRef<
  EtapeHandle,
  {
    lignes: LigneEquipementDivers[];
    mode: "entree" | "sortie";
    entreeSignee: boolean;
    sortieSignee: boolean;
    onSubmit: (lignes: LigneEquipementDiversInput[]) => Promise<void>;
    persistance?: PersistanceEtape | undefined;
  }
>(function EquipementsDiversStepScreen({ lignes, mode, entreeSignee, sortieSignee, onSubmit, persistance }, ref) {
  const [etat, setEtat] = useEtatPersistant<LigneEditable[]>(() => initialiser(lignes, mode), persistance);

  useImperativeHandle(ref, () => ({
    submit: async () => {
      const payload: LigneEquipementDiversInput[] = etat
        .filter((l) => l.libelle.trim())
        .map((l) => {
          const commentaireSortie =
            mode === "sortie" ? observationSortieASoumettre(l.commentaireSortie, l.commentaireSortieEnregistre) : undefined;
          return {
            id: l.id,
            libelle: l.libelle.trim(),
            ...(l.nombre !== "" && { [mode === "entree" ? "nombreEntree" : "nombreSortie"]: Number(l.nombre) }),
            ...(l.etat && { [mode === "entree" ? "etatEntree" : "etatSortie"]: l.etat }),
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

  return (
    <div className="space-y-5">
      {etat.length === 0 && <p className="text-sm text-slate-500">Aucun équipement pour le moment.</p>}

      {etat.map((ligne, index) => {
        const existante = ligne.surServeur;
        const champParams = {
          classification: CLASSIFICATION_EQUIPEMENTS_DIVERS,
          champsIdentite: CHAMPS_IDENTITE_EQUIPEMENTS_DIVERS,
          ligneExistante: existante,
          entreeSignee,
          sortieSignee
        };
        const libelleEditable = champModifiable({ ...champParams, nomChamp: "libelle" });
        const champsSortieEditables = champModifiable({
          ...champParams,
          nomChamp: mode === "entree" ? "nombreEntree" : "nombreSortie"
        });
        const commentaireEditable = champModifiable({ ...champParams, nomChamp: "commentaire" });
        const commentaireSortieEditable = champModifiable({ ...champParams, nomChamp: "commentaireSortie" });

        return (
          <div key={ligne.id} className="space-y-2 border-b border-slate-100 pb-4 last:border-0">
            <input
              value={ligne.libelle}
              onChange={(e) => setLigne(index, { libelle: e.target.value })}
              placeholder="Équipement (ex. Store banne)"
              readOnly={!libelleEditable}
              className={`w-full rounded-md border px-3 py-2 text-base font-semibold ${
                libelleEditable ? "border-slate-300" : "border-slate-200 bg-slate-50 text-slate-500"
              }`}
            />

            {mode === "sortie" && (ligne.nombreReference !== null || ligne.etatReference) && (
              <ReferenceLectureSeule>
                Entrée : {ligne.nombreReference ?? "—"}
                {ligne.etatReference ? ` — ${LABEL_ETAT[ligne.etatReference]}` : ""}
              </ReferenceLectureSeule>
            )}

            <BoutonsEtatInventaire
              value={ligne.etat}
              onChange={(v) => setLigne(index, { etat: v })}
              disabled={!champsSortieEditables}
            />

            <div className="flex items-center gap-2">
              <label className="text-sm text-slate-600">Nombre</label>
              <input
                type="number"
                min={0}
                value={ligne.nombre}
                onChange={(e) => setLigne(index, { nombre: e.target.value })}
                readOnly={!champsSortieEditables}
                className={`w-20 rounded-md border px-2 py-2 text-base ${
                  champsSortieEditables ? "border-slate-300" : "border-slate-200 bg-slate-50 text-slate-500"
                }`}
              />
            </div>

            {/* commentaire : champ commun, jamais éditable sur une ligne
                neuve — rien à montrer non plus dans ce cas. */}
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

      {!sortieSignee && (
        <button
          type="button"
          onClick={() =>
            setEtat((v) => [
              ...v,
              {
                id: uuidv7(),
                surServeur: false,
                libelle: "",
                nombre: "",
                etat: "",
                nombreReference: null,
                etatReference: null,
                commentaire: "",
                commentaireSortie: "",
                commentaireSortieEnregistre: null
              }
            ])
          }
          className="text-sm text-indigo-700 underline underline-offset-2"
        >
          + Ajouter un équipement
        </button>
      )}
    </div>
  );
});
