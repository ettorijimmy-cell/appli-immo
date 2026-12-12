import { LONGUEUR_MAX_OBSERVATION_SORTIE, observationSortieASoumettre } from "core";
import { forwardRef, useImperativeHandle } from "react";
import type { PieceRow } from "../api/etats-des-lieux";
import type { EtatElement } from "../api/etats-des-lieux";
import { useEtatPersistant, type PersistanceEtape } from "../brouillon/use-etat-persistant";
import type { EtapeHandle } from "./etape-handle";
import type { ElementDef } from "./pieces-config";
import { BoutonsEtatPiece, ChampReplie, ReferenceLectureSeule } from "./ui";

interface ChampsElement {
  description: string;
  etat: string;
  nombre: string;
}

interface SaisiePiece {
  valeurs: Record<string, ChampsElement>;
  observationsSortie: string;
}

const LABEL_ETAT: Record<EtatElement, string> = { M: "Mauvais", P: "Passable", B: "Bon", TB: "Très bon" };

function initialiser(elements: ElementDef[], row: PieceRow | null, mode: "entree" | "sortie"): Record<string, ChampsElement> {
  const valeurs: Record<string, ChampsElement> = {};
  for (const el of elements) {
    const cleEtat = mode === "entree" ? `${el.prefix}EtatEntree` : `${el.prefix}EtatSortie`;
    valeurs[el.prefix] = {
      description: (row?.[`${el.prefix}Description`] as string | null | undefined) ?? "",
      etat: (row?.[cleEtat] as string | null | undefined) ?? "",
      nombre: el.avecNombre ? String(row?.[`${el.prefix}Nombre`] ?? "") : ""
    };
  }
  return valeurs;
}

// Une pièce du parcours pas-à-pas : une seule colonne d'état affichée à
// la fois (décision actée) — entrée OU sortie selon `mode`, jamais les
// deux. À la sortie, la valeur d'entrée déjà capturée s'affiche en
// lecture seule à côté du champ de saisie sortie.
export const PieceStepScreen = forwardRef<
  EtapeHandle,
  {
    elements: ElementDef[];
    row: PieceRow | null;
    mode: "entree" | "sortie";
    libelleFixe?: string;
    // Chambres, salles de bain, WC et autres pièces : absentes de l'entrée si
    // la composition de l'appartement a changé depuis.
    ajoutableApresEntree?: boolean;
    onSubmit: (payload: Record<string, unknown>) => Promise<void>;
    persistance?: PersistanceEtape | undefined;
  }
>(function PieceStepScreen(
  { elements, row, mode, libelleFixe, ajoutableApresEntree = false, onSubmit, persistance },
  ref
) {
  // Un seul état pour toute la saisie de la pièce : c'est lui que garde le
  // brouillon local.
  const [saisie, setSaisie] = useEtatPersistant<SaisiePiece>(
    () => ({ valeurs: initialiser(elements, row, mode), observationsSortie: row?.observationsSortie ?? "" }),
    persistance
  );
  const { valeurs, observationsSortie } = saisie;
  const setObservationsSortie = (texte: string): void => setSaisie((s) => ({ ...s, observationsSortie: texte }));

  useImperativeHandle(ref, () => ({
    submit: async () => {
      const payload: Record<string, unknown> = {};
      if (libelleFixe !== undefined) {
        payload.libelle = row?.libelle || libelleFixe;
      }
      for (const el of elements) {
        const champs = valeurs[el.prefix];
        if (!champs) {
          continue;
        }
        // description : champ commun figé dès la signature d'entrée (voir
        // ci-dessous, rendu lecture seule) — jamais renvoyé à la sortie,
        // simplement omis (aplatirElement, backend, ne touche que les
        // clés effectivement fournies).
        const elementPayload: Record<string, unknown> = mode === "entree" ? { description: champs.description } : {};
        if (champs.etat) {
          elementPayload[mode === "entree" ? "etatEntree" : "etatSortie"] = champs.etat;
        }
        // nombre (prisesNombre) : champ commun comme description, figé dès
        // la signature d'entrée — jamais renvoyé à la sortie, même
        // raisonnement que description ci-dessus (omis, pas resoumis à
        // l'identique).
        if (el.avecNombre && mode === "entree" && champs.nombre !== "") {
          elementPayload.nombre = Number(champs.nombre);
        }
        payload[el.prefix] = elementPayload;
      }
      const observations = mode === "sortie" ? observationSortieASoumettre(observationsSortie, row?.observationsSortie) : undefined;
      if (observations !== undefined) {
        payload.observationsSortie = observations;
      }
      await onSubmit(payload);
    }
  }));

  function setChamp(prefix: string, champ: keyof ChampsElement, valeur: string): void {
    setSaisie((s) => ({
      ...s,
      valeurs: { ...s.valeurs, [prefix]: { ...(s.valeurs[prefix] as ChampsElement), [champ]: valeur } }
    }));
  }

  const pieceAjoutee = mode === "sortie" && ajoutableApresEntree && (!row || row.ajouteeApresSignatureEntree === true);

  return (
    <div className="space-y-6">
      {pieceAjoutee && (
        <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">Pièce ajoutée après l'état des lieux d'entrée.</p>
      )}
      {elements.map((el) => {
        const champs = valeurs[el.prefix];
        if (!champs) {
          return null;
        }
        const referenceEntree =
          mode === "sortie"
            ? ((row?.[`${el.prefix}EtatEntree`] as string | null | undefined) ?? null)
            : null;
        const referenceDescription =
          mode === "sortie" ? ((row?.[`${el.prefix}Description`] as string | null | undefined) ?? null) : null;

        return (
          <div key={el.prefix} className="space-y-2 border-b border-slate-100 pb-5 last:border-0">
            <h3 className="text-base font-semibold text-slate-800">{el.label}</h3>

            {mode === "sortie" && (referenceEntree || referenceDescription) && (
              <ReferenceLectureSeule>
                Entrée : {referenceEntree ? LABEL_ETAT[referenceEntree as EtatElement] : "—"}
                {referenceDescription ? ` — ${referenceDescription}` : ""}
              </ReferenceLectureSeule>
            )}

            <BoutonsEtatPiece value={champs.etat} onChange={(v) => setChamp(el.prefix, "etat", v)} />

            {el.avecNombre && (
              <div className="flex items-center gap-2">
                <label className="text-sm text-slate-600">Nombre</label>
                <input
                  type="number"
                  min={0}
                  value={champs.nombre}
                  onChange={(e) => setChamp(el.prefix, "nombre", e.target.value)}
                  readOnly={mode === "sortie"}
                  className={`w-20 rounded-md border px-2 py-2 text-base ${
                    mode === "sortie" ? "border-slate-200 bg-slate-50 text-slate-500" : "border-slate-300"
                  }`}
                />
              </div>
            )}

            {/* description : champ commun (pas de suffixe Entrée/Sortie),
                figé dès la signature d'entrée — jamais réédité à la
                sortie, déjà affiché en lecture seule ci-dessus via la
                ligne "Entrée : …". */}
            {mode === "entree" && (
              <ChampReplie
                label="+ Commentaire"
                value={champs.description}
                onChange={(v) => setChamp(el.prefix, "description", v)}
                placeholder="Description / détails"
              />
            )}
          </div>
        );
      })}

      {mode === "sortie" && (
        <ChampReplie
          label="+ Observations de sortie"
          value={observationsSortie}
          onChange={setObservationsSortie}
          multiligne
          maxLength={LONGUEUR_MAX_OBSERVATION_SORTIE}
        />
      )}
    </div>
  );
});
