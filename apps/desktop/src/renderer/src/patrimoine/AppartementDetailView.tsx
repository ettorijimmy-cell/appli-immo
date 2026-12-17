import { useCallback, useEffect, useState, type FormEvent } from "react";
import { estTypeResidentiel } from "core";
import { dateOuTiret } from "../lib/dates-affichees";
import {
  archiveEquipement,
  createEquipement,
  getAppartement,
  getBien,
  listEquipements,
  updateAppartement,
  updateEquipement,
  type Appartement,
  type AppartementClasseDpe,
  type AppartementModeProduction,
  type AppartementStatutModifiable,
  type AppartementType,
  type Bien,
  type BienType,
  type Equipement,
  type EquipementType,
  desarchiverAppartement,
  desarchiverEquipement
} from "./api";
import { ARCHIVED_ROW_CLASSNAME, ArchiveBadge, ArchiveToggle, MentionFicheArchivee } from "../components/ArchiveFilter";
import { BoutonDesarchiver } from "../components/BoutonDesarchiver";
import { ConfirmationActionModal } from "../components/ConfirmationActionModal";
import { DocumentsForEntite } from "../documents/DocumentsForEntite";
import { useBreadcrumbSegments } from "../layout/breadcrumb-context";
import { estArchive } from "../lib/archives";
import { ApiError } from "../lib/authenticated-fetch";
import { aujourdHuiParis } from "../lib/date-paris";
import { texteArchivageEquipement, texteDesarchivageAppartement, texteDesarchivageEquipement } from "../lib/textes-confirmation";
import { valeurNumeriqueOuNull, valeurOuNull } from "../lib/valeur-ou-null";
import { BailActuelTab, HistoriqueBauxTab } from "./BailTabs";

const EQUIPEMENT_TYPES: EquipementType[] = ["chaudiere", "ballon_eau_chaude", "autre"];
const APPARTEMENT_TYPES: AppartementType[] = ["T1", "T2", "T3", "T4", "T5", "T6"];
const MODES_PRODUCTION: AppartementModeProduction[] = ["individuel", "collectif"];
// "archive" en est exclu : l'archivage a son propre bouton dédié.
const APPARTEMENT_STATUTS_MODIFIABLES: AppartementStatutModifiable[] = ["vacant", "loue", "travaux"];
const CLASSES_DPE: AppartementClasseDpe[] = ["A", "B", "C", "D", "E", "F", "G"];

export type Tab = "infos" | "equipements" | "bail" | "historique" | "documents";

export function AppartementDetailView({
  appartementId,
  onBack,
  ongletInitial = "infos",
  ouvrirNouveauBailInitial = false,
  bailIdCible = null
}: {
  appartementId: string;
  onBack: () => void;
  // Deep-link depuis la palette de commandes (Module 8) : ouvre directement
  // l'onglet "Bail actuel" avec le formulaire de création prêt, plutôt que
  // l'onglet "Infos" par défaut.
  ongletInitial?: Tab;
  ouvrirNouveauBailInitial?: boolean;
  // Bail ouvert depuis la carte « Préavis à régulariser » (commit 9).
  bailIdCible?: string | null;
}): React.JSX.Element {
  const [appartement, setAppartement] = useState<Appartement | null>(null);
  const [bien, setBien] = useState<Bien | null>(null);
  const [equipements, setEquipements] = useState<Equipement[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(ongletInitial);
  const [showForm, setShowForm] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editingEquipementId, setEditingEquipementId] = useState<string | null>(null);
  const [showArchivedEquipements, setShowArchivedEquipements] = useState(false);
  const [equipementAArchiver, setEquipementAArchiver] = useState<Equipement | null>(null);

  const refresh = useCallback(async () => {
    try {
      const appartementData = await getAppartement(appartementId);
      const [bienData, equipementsData] = await Promise.all([
        getBien(appartementData.bienId),
        listEquipements(appartementId)
      ]);
      setAppartement(appartementData);
      setBien(bienData);
      setEquipements(equipementsData);
      setError(null);
    } catch {
      setError("Impossible de charger la fiche appartement");
    }
  }, [appartementId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useBreadcrumbSegments(appartement ? [`Appartement ${appartement.numero}`] : []);

  if (error) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {error}
      </p>
    );
  }

  if (!appartement || !bien) {
    return <p className="text-sm text-slate-500">Chargement…</p>;
  }

  return (
    <div className="space-y-6">
      <button type="button" onClick={onBack} className="text-sm text-slate-500 hover:text-slate-700">
        ← {"Retour au bien"}
      </button>

      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Appartement {appartement.numero}</h1>
        {tab === "infos" &&
          (estArchive(appartement) ? (
            <span className="flex items-center gap-3">
              <MentionFicheArchivee />
              <BoutonDesarchiver
                texte={texteDesarchivageAppartement(appartement)}
                action={() => desarchiverAppartement(appartement.id)}
                onDesarchive={() => void refresh()}
              />
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setIsEditing((value) => !value)}
              className="text-sm text-slate-500 hover:text-slate-700"
            >
              {isEditing ? "Annuler" : "Modifier"}
            </button>
          ))}
      </div>

      <div className="flex gap-4 border-b border-slate-200">
        <button
          type="button"
          onClick={() => setTab("infos")}
          className={`border-b-2 px-1 pb-2 text-sm font-medium ${
            tab === "infos"
              ? "border-indigo-700 text-indigo-700"
              : "border-transparent text-slate-500 hover:text-slate-700"
          }`}
        >
          Infos
        </button>
        <button
          type="button"
          onClick={() => {
            setIsEditing(false);
            setTab("equipements");
          }}
          className={`border-b-2 px-1 pb-2 text-sm font-medium ${
            tab === "equipements"
              ? "border-indigo-700 text-indigo-700"
              : "border-transparent text-slate-500 hover:text-slate-700"
          }`}
        >
          Équipements
        </button>
        <button
          type="button"
          onClick={() => {
            setIsEditing(false);
            setTab("bail");
          }}
          className={`border-b-2 px-1 pb-2 text-sm font-medium ${
            tab === "bail"
              ? "border-indigo-700 text-indigo-700"
              : "border-transparent text-slate-500 hover:text-slate-700"
          }`}
        >
          Bail actuel
        </button>
        <button
          type="button"
          onClick={() => {
            setIsEditing(false);
            setTab("historique");
          }}
          className={`border-b-2 px-1 pb-2 text-sm font-medium ${
            tab === "historique"
              ? "border-indigo-700 text-indigo-700"
              : "border-transparent text-slate-500 hover:text-slate-700"
          }`}
        >
          Historique des baux
        </button>
        <button
          type="button"
          onClick={() => {
            setIsEditing(false);
            setTab("documents");
          }}
          className={`border-b-2 px-1 pb-2 text-sm font-medium ${
            tab === "documents"
              ? "border-indigo-700 text-indigo-700"
              : "border-transparent text-slate-500 hover:text-slate-700"
          }`}
        >
          Documents
        </button>
      </div>

      {tab === "bail" ? (
        <BailActuelTab
          appartement={appartement}
          ouvrirFormulaireInitial={ouvrirNouveauBailInitial}
          bailIdCible={bailIdCible}
        />
      ) : tab === "historique" ? (
        <HistoriqueBauxTab appartement={appartement} />
      ) : tab === "documents" ? (
        <DocumentsForEntite entiteType="appartement" entiteId={appartement.id} />
      ) : tab === "infos" ? (
        isEditing ? (
          <EditAppartementForm
            appartement={appartement}
            bienType={bien.type}
            onSaved={() => {
              setIsEditing(false);
              void refresh();
            }}
          />
        ) : (
          <dl className="grid grid-cols-2 gap-x-8 text-sm">
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Type</dt>
              <dd>{appartement.type ?? "—"}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Statut</dt>
              <dd>{appartement.statut}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Surface</dt>
              <dd>{appartement.surface ? `${appartement.surface} m²` : "—"}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Tantièmes de copropriété</dt>
              <dd>{appartement.tantieme ?? "—"}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Loyer de référence</dt>
              <dd>{appartement.loyerReference ? `${appartement.loyerReference} €` : "—"}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Équipement de la cuisine</dt>
              <dd>{appartement.equipementCuisine ?? "—"}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Dépendances et annexes</dt>
              <dd>{appartement.dependancesAnnexes ?? "—"}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Nombre de pièces principales</dt>
              <dd>{appartement.nombrePiecesPrincipales ?? "—"}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Chauffage</dt>
              <dd>{appartement.modeChauffage ?? "—"}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Eau chaude</dt>
              <dd>{appartement.modeEauChaude ?? "—"}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Chambres</dt>
              <dd>{appartement.nombreChambres ?? "—"}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Salles de bain</dt>
              <dd>{appartement.nombreSallesDeBain ?? "—"}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">WC</dt>
              <dd>{appartement.nombreWc ?? "—"}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Autre pièce 1</dt>
              <dd>{appartement.autrePiece1 ?? "—"}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Autre pièce 2</dt>
              <dd>{appartement.autrePiece2 ?? "—"}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Classe DPE</dt>
              <dd>{appartement.classeDpe ?? "—"}</dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Dépenses énergétiques annuelles estimées</dt>
              <dd>
                {appartement.depensesEnergieMin && appartement.depensesEnergieMax
                  ? appartement.depensesEnergieMin === appartement.depensesEnergieMax
                    ? `${appartement.depensesEnergieMin} €`
                    : `${appartement.depensesEnergieMin} € – ${appartement.depensesEnergieMax} €`
                  : "—"}
              </dd>
            </div>
            <div className="flex justify-between border-b border-slate-100 py-1">
              <dt className="text-slate-500">Année de référence des prix de l'énergie</dt>
              <dd>{appartement.anneeReferencePrixEnergie ?? "—"}</dd>
            </div>
          </dl>
        )
      ) : (
        <div>
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-700">Équipements</h2>
            <div className="flex items-center gap-4">
              <ArchiveToggle
                show={showArchivedEquipements}
                onToggle={() => setShowArchivedEquipements((value) => !value)}
              />
              <button
                type="button"
                onClick={() => setShowForm((value) => !value)}
                className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800"
              >
                {showForm ? "Annuler" : "Nouvel équipement"}
              </button>
            </div>
          </div>

          {showForm && (
            <NewEquipementForm
              appartementId={appartement.id}
              onCreated={() => {
                setShowForm(false);
                void refresh();
              }}
            />
          )}

          {(() => {
            const visibleEquipements = showArchivedEquipements
              ? equipements
              : equipements.filter((equipement) => equipement.archivedAt === null);
            return visibleEquipements.length === 0 ? (
              <p className="mt-2 text-sm text-slate-500">Aucun équipement pour le moment.</p>
            ) : (
              <table className="mt-2 w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 font-medium">Type</th>
                    <th className="py-2 font-medium">Dernier entretien</th>
                    <th className="py-2 font-medium">Intervalle (mois)</th>
                    <th className="py-2 font-medium" />
                  </tr>
                </thead>
                <tbody>
                  {visibleEquipements.map((equipement) =>
                    editingEquipementId === equipement.id ? (
                      <EditEquipementRow
                        key={equipement.id}
                        equipement={equipement}
                        onSaved={() => {
                          setEditingEquipementId(null);
                          void refresh();
                        }}
                        onCancel={() => setEditingEquipementId(null)}
                      />
                    ) : (
                      <tr
                        key={equipement.id}
                        className={`border-b border-slate-100 ${equipement.archivedAt !== null ? ARCHIVED_ROW_CLASSNAME : ""}`}
                      >
                        <td className="py-2">
                          {equipement.type}
                          {equipement.archivedAt !== null && <ArchiveBadge />}
                        </td>
                        <td className="py-2">{dateOuTiret(equipement.dateDernierEntretien)}</td>
                        <td className="py-2">{equipement.intervalleEntretienMois ?? "—"}</td>
                        <td className="py-2 text-right">
                          {equipement.archivedAt === null ? (
                            <button
                              type="button"
                              onClick={() => setEditingEquipementId(equipement.id)}
                              className="mr-4 text-sm text-slate-500 hover:text-slate-700"
                            >
                              Modifier
                            </button>
                          ) : (
                            <span className="inline-flex items-center gap-3">
                              <MentionFicheArchivee />
                              <BoutonDesarchiver
                                texte={texteDesarchivageEquipement(equipement)}
                                action={() => desarchiverEquipement(equipement.id)}
                                onDesarchive={() => void refresh()}
                              />
                            </span>
                          )}
                          {equipement.archivedAt === null && (
                            <button
                              type="button"
                              onClick={() => setEquipementAArchiver(equipement)}
                              className="text-sm text-slate-500 hover:text-red-600"
                            >
                              Archiver
                            </button>
                          )}
                        </td>
                      </tr>
                    )
                  )}
                </tbody>
              </table>
            );
          })()}
        </div>
      )}

      {equipementAArchiver && (
        <ConfirmationActionModal
          {...texteArchivageEquipement(equipementAArchiver)}
          action={() => archiveEquipement(equipementAArchiver.id)}
          onTermine={() => {
            setEquipementAArchiver(null);
            void refresh();
          }}
          onAnnuler={() => setEquipementAArchiver(null)}
        />
      )}
    </div>
  );
}

function NewEquipementForm({
  appartementId,
  onCreated
}: {
  appartementId: string;
  onCreated: () => void;
}): React.JSX.Element {
  const [type, setType] = useState<EquipementType>("chaudiere");
  const [dateDernierEntretien, setDateDernierEntretien] = useState("");
  const [intervalleEntretienMois, setIntervalleEntretienMois] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      await createEquipement({
        appartementId,
        type,
        ...(dateDernierEntretien && { dateDernierEntretien }),
        ...(intervalleEntretienMois && { intervalleEntretienMois: Number(intervalleEntretienMois) })
      });
      setDateDernierEntretien("");
      setIntervalleEntretienMois("");
      onCreated();
    } catch {
      setError("Impossible de créer l'équipement");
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
        <div className="space-y-1">
          <label htmlFor="equipement-type" className="text-sm font-medium text-slate-700">
            Type
          </label>
          <select
            id="equipement-type"
            value={type}
            onChange={(event) => setType(event.target.value as EquipementType)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          >
            {EQUIPEMENT_TYPES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="equipement-date" className="text-sm font-medium text-slate-700">
            Dernier entretien
          </label>
          <input
            id="equipement-date"
            type="date"
            max={aujourdHuiParis()}
            value={dateDernierEntretien}
            onChange={(event) => setDateDernierEntretien(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="equipement-intervalle" className="text-sm font-medium text-slate-700">
            Intervalle d'entretien (mois)
          </label>
          <input
            id="equipement-intervalle"
            type="number"
            min={1}
            value={intervalleEntretienMois}
            onChange={(event) => setIntervalleEntretienMois(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={isSubmitting}
        className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
      >
        {isSubmitting ? "Création…" : "Ajouter l'équipement"}
      </button>
    </form>
  );
}

function EditAppartementForm({
  appartement,
  bienType,
  onSaved
}: {
  appartement: Appartement;
  bienType: BienType;
  onSaved: () => void;
}): React.JSX.Element {
  // type/nombrePiecesPrincipales/modeChauffage/modeEauChaude n'ont pas de
  // sens pour un bien non résidentiel (parking/bureau/local_commercial) et
  // sont rejetés par AppartementsService s'ils sont fournis (packages/core,
  // estTypeResidentiel) — masqués et jamais soumis dans ce cas.
  const estResidentiel = estTypeResidentiel(bienType);
  const [numero, setNumero] = useState(appartement.numero);
  const [type, setType] = useState<AppartementType | "">(appartement.type ?? "");
  const [surface, setSurface] = useState(appartement.surface ?? "");
  const [tantieme, setTantieme] = useState(appartement.tantieme ?? "");
  const [loyerReference, setLoyerReference] = useState(appartement.loyerReference ?? "");
  const [equipementCuisine, setEquipementCuisine] = useState(appartement.equipementCuisine ?? "");
  const [dependancesAnnexes, setDependancesAnnexes] = useState(appartement.dependancesAnnexes ?? "");
  const [nombrePiecesPrincipales, setNombrePiecesPrincipales] = useState(
    appartement.nombrePiecesPrincipales?.toString() ?? ""
  );
  const [modeChauffage, setModeChauffage] = useState<AppartementModeProduction | "">(
    appartement.modeChauffage ?? ""
  );
  const [modeEauChaude, setModeEauChaude] = useState<AppartementModeProduction | "">(
    appartement.modeEauChaude ?? ""
  );
  const [nombreChambres, setNombreChambres] = useState(appartement.nombreChambres?.toString() ?? "");
  const [nombreSallesDeBain, setNombreSallesDeBain] = useState(
    appartement.nombreSallesDeBain?.toString() ?? ""
  );
  const [nombreWc, setNombreWc] = useState(appartement.nombreWc?.toString() ?? "");
  const [autrePiece1, setAutrePiece1] = useState(appartement.autrePiece1 ?? "");
  const [autrePiece2, setAutrePiece2] = useState(appartement.autrePiece2 ?? "");
  const [classeDpe, setClasseDpe] = useState<AppartementClasseDpe | "">(appartement.classeDpe ?? "");
  const [depensesEnergieMin, setDepensesEnergieMin] = useState(appartement.depensesEnergieMin ?? "");
  const [depensesEnergieMax, setDepensesEnergieMax] = useState(appartement.depensesEnergieMax ?? "");
  const [anneeReferencePrixEnergie, setAnneeReferencePrixEnergie] = useState(
    appartement.anneeReferencePrixEnergie?.toString() ?? ""
  );
  const [statut, setStatut] = useState<AppartementStatutModifiable>(
    appartement.statut === "archive" ? "vacant" : appartement.statut
  );
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      await updateAppartement(appartement.id, {
        numero,
        statut,
        // type/nombrePiecesPrincipales/modeChauffage/modeEauChaude : jamais
        // envoyés comme `null` quand le bien est résidentiel — obligatoires
        // dans ce cas, AppartementsService les rejette explicitement
        // (point 6c, docs/backlog.md). Clé omise si vidés, comme avant.
        ...(estResidentiel && type && { type }),
        surface: valeurOuNull(surface),
        tantieme: valeurOuNull(tantieme),
        loyerReference: valeurOuNull(loyerReference),
        equipementCuisine: valeurOuNull(equipementCuisine),
        dependancesAnnexes: valeurOuNull(dependancesAnnexes),
        ...(estResidentiel && nombrePiecesPrincipales && { nombrePiecesPrincipales: Number(nombrePiecesPrincipales) }),
        ...(estResidentiel && modeChauffage && { modeChauffage }),
        ...(estResidentiel && modeEauChaude && { modeEauChaude }),
        nombreChambres: valeurNumeriqueOuNull(nombreChambres),
        nombreSallesDeBain: valeurNumeriqueOuNull(nombreSallesDeBain),
        nombreWc: valeurNumeriqueOuNull(nombreWc),
        autrePiece1: valeurOuNull(autrePiece1),
        autrePiece2: valeurOuNull(autrePiece2),
        classeDpe: classeDpe === "" ? null : classeDpe,
        depensesEnergieMin: valeurOuNull(depensesEnergieMin),
        depensesEnergieMax: valeurOuNull(depensesEnergieMax),
        anneeReferencePrixEnergie: valeurNumeriqueOuNull(anneeReferencePrixEnergie)
      });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Impossible d'enregistrer les modifications");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
      className="space-y-4 rounded-lg border border-slate-200 p-4"
    >
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1">
          <label htmlFor="appartement-edit-numero" className="text-sm font-medium text-slate-700">
            Numéro
          </label>
          <input
            id="appartement-edit-numero"
            required
            value={numero}
            onChange={(event) => setNumero(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        {estResidentiel && (
          <div className="space-y-1">
            <label htmlFor="appartement-edit-type" className="text-sm font-medium text-slate-700">
              Type
            </label>
            <select
              id="appartement-edit-type"
              value={type}
              onChange={(event) => setType(event.target.value as AppartementType | "")}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Non renseigné</option>
              {APPARTEMENT_TYPES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="space-y-1">
          <label htmlFor="appartement-edit-surface" className="text-sm font-medium text-slate-700">
            Surface (m²)
          </label>
          <input
            id="appartement-edit-surface"
            value={surface}
            onChange={(event) => setSurface(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="appartement-edit-tantieme" className="text-sm font-medium text-slate-700">
            Tantièmes de copropriété (optionnel)
          </label>
          <input
            id="appartement-edit-tantieme"
            value={tantieme}
            onChange={(event) => setTantieme(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="appartement-edit-loyer" className="text-sm font-medium text-slate-700">
            Loyer de référence
          </label>
          <input
            id="appartement-edit-loyer"
            value={loyerReference}
            onChange={(event) => setLoyerReference(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="appartement-edit-equipement-cuisine" className="text-sm font-medium text-slate-700">
            Équipement de la cuisine
          </label>
          <input
            id="appartement-edit-equipement-cuisine"
            value={equipementCuisine}
            onChange={(event) => setEquipementCuisine(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="appartement-edit-dependances" className="text-sm font-medium text-slate-700">
            Dépendances et annexes
          </label>
          <input
            id="appartement-edit-dependances"
            value={dependancesAnnexes}
            onChange={(event) => setDependancesAnnexes(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        {estResidentiel && (
          <>
            <div className="space-y-1">
              <label htmlFor="appartement-edit-nombre-pieces" className="text-sm font-medium text-slate-700">
                Nombre de pièces principales
              </label>
              <input
                id="appartement-edit-nombre-pieces"
                type="number"
                min={1}
                value={nombrePiecesPrincipales}
                onChange={(event) => setNombrePiecesPrincipales(event.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="appartement-edit-chauffage" className="text-sm font-medium text-slate-700">
                Chauffage
              </label>
              <select
                id="appartement-edit-chauffage"
                value={modeChauffage}
                onChange={(event) => setModeChauffage(event.target.value as AppartementModeProduction | "")}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">Non renseigné</option>
                {MODES_PRODUCTION.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="appartement-edit-eau-chaude" className="text-sm font-medium text-slate-700">
                Eau chaude
              </label>
              <select
                id="appartement-edit-eau-chaude"
                value={modeEauChaude}
                onChange={(event) => setModeEauChaude(event.target.value as AppartementModeProduction | "")}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">Non renseigné</option>
                {MODES_PRODUCTION.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}

        <div className="space-y-1">
          <label htmlFor="appartement-edit-nombre-chambres" className="text-sm font-medium text-slate-700">
            Chambres
          </label>
          <input
            id="appartement-edit-nombre-chambres"
            type="number"
            min={0}
            max={3}
            value={nombreChambres}
            onChange={(event) => setNombreChambres(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="appartement-edit-nombre-sdb" className="text-sm font-medium text-slate-700">
            Salles de bain
          </label>
          <input
            id="appartement-edit-nombre-sdb"
            type="number"
            min={0}
            max={2}
            value={nombreSallesDeBain}
            onChange={(event) => setNombreSallesDeBain(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="appartement-edit-nombre-wc" className="text-sm font-medium text-slate-700">
            WC
          </label>
          <input
            id="appartement-edit-nombre-wc"
            type="number"
            min={0}
            max={2}
            value={nombreWc}
            onChange={(event) => setNombreWc(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="appartement-edit-autre-piece-1" className="text-sm font-medium text-slate-700">
            Autre pièce 1 (ex. Bureau)
          </label>
          <input
            id="appartement-edit-autre-piece-1"
            value={autrePiece1}
            onChange={(event) => setAutrePiece1(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="appartement-edit-autre-piece-2" className="text-sm font-medium text-slate-700">
            Autre pièce 2
          </label>
          <input
            id="appartement-edit-autre-piece-2"
            value={autrePiece2}
            onChange={(event) => setAutrePiece2(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="appartement-edit-classe-dpe" className="text-sm font-medium text-slate-700">
            Classe DPE
          </label>
          <select
            id="appartement-edit-classe-dpe"
            value={classeDpe}
            onChange={(event) => setClasseDpe(event.target.value as AppartementClasseDpe | "")}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          >
            <option value="">Non renseignée</option>
            {CLASSES_DPE.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="appartement-edit-depenses-energie-min" className="text-sm font-medium text-slate-700">
            Dépenses énergétiques annuelles estimées — min (€)
          </label>
          <input
            id="appartement-edit-depenses-energie-min"
            value={depensesEnergieMin}
            onChange={(event) => setDepensesEnergieMin(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="appartement-edit-depenses-energie-max" className="text-sm font-medium text-slate-700">
            Dépenses énergétiques annuelles estimées — max (€, identique au min si montant unique)
          </label>
          <input
            id="appartement-edit-depenses-energie-max"
            value={depensesEnergieMax}
            onChange={(event) => setDepensesEnergieMax(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="appartement-edit-annee-reference-energie" className="text-sm font-medium text-slate-700">
            Année de référence des prix de l'énergie
          </label>
          <input
            id="appartement-edit-annee-reference-energie"
            type="number"
            value={anneeReferencePrixEnergie}
            onChange={(event) => setAnneeReferencePrixEnergie(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="appartement-edit-statut" className="text-sm font-medium text-slate-700">
            Statut
          </label>
          <select
            id="appartement-edit-statut"
            value={statut}
            onChange={(event) => setStatut(event.target.value as AppartementStatutModifiable)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          >
            {APPARTEMENT_STATUTS_MODIFIABLES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={isSubmitting}
        className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
      >
        {isSubmitting ? "Enregistrement…" : "Enregistrer"}
      </button>
    </form>
  );
}

function EditEquipementRow({
  equipement,
  onSaved,
  onCancel
}: {
  equipement: Equipement;
  onSaved: () => void;
  onCancel: () => void;
}): React.JSX.Element {
  const [type, setType] = useState<EquipementType>(equipement.type);
  const [dateDernierEntretien, setDateDernierEntretien] = useState(equipement.dateDernierEntretien ?? "");
  const [intervalleEntretienMois, setIntervalleEntretienMois] = useState(
    equipement.intervalleEntretienMois?.toString() ?? ""
  );
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSave(): Promise<void> {
    setError(null);
    setIsSubmitting(true);
    try {
      await updateEquipement(equipement.id, {
        type,
        ...(dateDernierEntretien && { dateDernierEntretien }),
        ...(intervalleEntretienMois && { intervalleEntretienMois: Number(intervalleEntretienMois) })
      });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Impossible d'enregistrer les modifications");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <tr className="border-b border-slate-100">
      <td className="py-2">
        <select
          value={type}
          onChange={(event) => setType(event.target.value as EquipementType)}
          className="w-full rounded-md border border-slate-300 px-2 py-1 text-sm"
        >
          {EQUIPEMENT_TYPES.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </td>
      <td className="py-2">
        <input
          type="date"
          max={aujourdHuiParis()}
          value={dateDernierEntretien}
          onChange={(event) => setDateDernierEntretien(event.target.value)}
          className="w-full rounded-md border border-slate-300 px-2 py-1 text-sm"
        />
        {error && (
          <p role="alert" className="mt-1 text-xs text-red-600">
            {error}
          </p>
        )}
      </td>
      <td className="py-2">
        <input
          type="number"
          min={1}
          value={intervalleEntretienMois}
          onChange={(event) => setIntervalleEntretienMois(event.target.value)}
          className="w-full rounded-md border border-slate-300 px-2 py-1 text-sm"
        />
      </td>
      <td className="py-2 text-right">
        <button
          type="button"
          onClick={() => {
            void handleSave();
          }}
          disabled={isSubmitting}
          className="mr-4 text-sm text-indigo-700 hover:text-indigo-800 disabled:opacity-50"
        >
          {isSubmitting ? "Enregistrement…" : "Enregistrer"}
        </button>
        <button type="button" onClick={onCancel} className="text-sm text-slate-500 hover:text-slate-700">
          Annuler
        </button>
      </td>
    </tr>
  );
}
