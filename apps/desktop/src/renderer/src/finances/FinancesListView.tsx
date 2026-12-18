import { avertissementLoyerPartiel, calculerMontantRecuTotal, formaterDateCourteFr } from "core";
import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArchiveToggle } from "../components/ArchiveFilter";
import { ConfirmationActionModal } from "../components/ConfirmationActionModal";
import { aujourdHuiParis } from "../lib/date-paris";
import { messageErreurApi } from "../lib/message-erreur-api";
import { texteAnnulationVersement, texteArchivagePaiement } from "../lib/textes-confirmation";
import { listBaux, type Bail } from "../locataires/api";
import {
  ajouterVersement,
  annulerVersement,
  archivePaiement,
  createPaiement,
  listPaiements,
  listVersements,
  type Paiement,
  type PaiementMode,
  type PaiementStatut,
  type PaiementType,
  type Versement
} from "./api";
import { ChampDontCharges, useLoyerPrevu, valeurCharges } from "./ChampDontCharges";
import { CompleterDetailLoyerModal } from "./CompleterDetailLoyerModal";
import { chargerContexteBail, creerCachesContexteBail, type ContexteBail } from "./contexte-bail";
import { detailACompleter } from "./detail-loyer";

const PAIEMENT_TYPES: PaiementType[] = ["loyer", "charges", "depot_garantie"];
const PAIEMENT_MODES: PaiementMode[] = ["virement", "cheque", "especes", "caf"];
const STATUTS_FILTRABLES: Array<PaiementStatut | "tous"> = ["tous", "impaye", "partiel", "paye"];

interface PaiementAffichable extends Paiement {
  contexte: ContexteBail;
  montantRecu: string;
  // Versements actifs, archivés avec le paiement (confirmation d'archivage).
  nbVersementsActifs: number;
}

export function FinancesListView({
  bailIdFiltre = null
}: {
  // Deep-link depuis la palette de commandes (Module 8) : ne montre que les
  // paiements du bail choisi. L'utilisateur peut toujours revenir à la
  // liste complète (lien "Voir tous les paiements") — filtre purement côté
  // affichage, ne change rien à ce qui est chargé ni aux totaux ailleurs.
  bailIdFiltre?: string | null;
} = {}): React.JSX.Element {
  const [paiements, setPaiements] = useState<PaiementAffichable[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [filtreStatut, setFiltreStatut] = useState<PaiementStatut | "tous">("tous");
  const [groupement, setGroupement] = useState<"aucun" | "sci" | "echeance">("echeance");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // Décision 12 du 2026-12-14 (défaut D8) : dernier avertissement de saisie
  // d'un versement, affiché sous les versements de son échéance.
  const [avertissementVersement, setAvertissementVersement] = useState<{ paiementId: string; message: string } | null>(
    null
  );
  const [filtreBailActif, setFiltreBailActif] = useState(bailIdFiltre);

  // Un paiement peut désormais recevoir plusieurs versements (docs/data-
  // dictionary.md, section "versements & remboursements") : le montant
  // "reçu" affiché ici est une somme, jamais un champ unique.
  //
  // Numéro de chargement (lot 6, défaut O2) : seul le dernier chargement
  // lancé met l'écran à jour. Un chargement plus ancien qui finit après lui
  // (celui de l'ouverture, rejoué par StrictMode, terminé après celui de la
  // création d'une échéance) est ignoré : il remettait l'ancienne liste.
  const dernierChargement = useRef(0);
  const refresh = useCallback(async () => {
    const numero = ++dernierChargement.current;
    const estPerime = () => numero !== dernierChargement.current;
    setIsLoading(true);
    try {
      const [bruts, tousLesVersements] = await Promise.all([listPaiements(), listVersements()]);
      const versementsActifsParPaiement = new Map<string, Versement[]>();
      for (const versement of tousLesVersements) {
        if (versement.archivedAt !== null) {
          continue;
        }
        const liste = versementsActifsParPaiement.get(versement.paiementId) ?? [];
        liste.push(versement);
        versementsActifsParPaiement.set(versement.paiementId, liste);
      }

      const caches = creerCachesContexteBail();
      const enrichis = await Promise.all(
        bruts.map(async (paiement) => ({
          ...paiement,
          contexte: await chargerContexteBail(paiement.bailId, caches),
          montantRecu: calculerMontantRecuTotal(versementsActifsParPaiement.get(paiement.id) ?? []),
          nbVersementsActifs: (versementsActifsParPaiement.get(paiement.id) ?? []).length
        }))
      );
      if (estPerime()) {
        return;
      }
      setPaiements(enrichis);
      setError(null);
    } catch {
      if (!estPerime()) {
        setError("Impossible de charger les paiements");
      }
    } finally {
      if (!estPerime()) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const [paiementAArchiver, setPaiementAArchiver] = useState<PaiementAffichable | null>(null);
  const [paiementACompleter, setPaiementACompleter] = useState<PaiementAffichable | null>(null);

  const visibles = paiements
    .filter((p) => (showArchived ? true : p.archivedAt === null))
    .filter((p) => (filtreStatut === "tous" ? true : p.statut === filtreStatut))
    .filter((p) => (filtreBailActif ? p.bailId === filtreBailActif : true));

  const groupes = grouperPaiements(visibles, groupement);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Finances</h1>
        <div className="flex items-center gap-4">
          <ArchiveToggle show={showArchived} onToggle={() => setShowArchived((v) => !v)} />
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800"
          >
            {showForm ? "Annuler" : "Nouveau paiement"}
          </button>
        </div>
      </div>

      {filtreBailActif && (
        <div className="flex items-center gap-2 rounded-md bg-indigo-50 px-3 py-2 text-sm text-indigo-700">
          <span>Filtré sur un bail précis.</span>
          <button
            type="button"
            onClick={() => setFiltreBailActif(null)}
            className="font-medium underline hover:no-underline"
          >
            Voir tous les paiements
          </button>
        </div>
      )}

      <div className="flex items-center gap-6 text-sm">
        <label className="flex items-center gap-2">
          Statut
          <select
            id="finances-filtre-statut"
            value={filtreStatut}
            onChange={(e) => setFiltreStatut(e.target.value as PaiementStatut | "tous")}
            className="rounded-md border border-slate-300 px-2 py-1 text-sm"
          >
            {STATUTS_FILTRABLES.map((valeur) => (
              <option key={valeur} value={valeur}>
                {valeur}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          Grouper par
          <select
            id="finances-groupement"
            value={groupement}
            onChange={(e) => setGroupement(e.target.value as "aucun" | "sci" | "echeance")}
            className="rounded-md border border-slate-300 px-2 py-1 text-sm"
          >
            <option value="aucun">Aucun</option>
            <option value="sci">SCI</option>
            <option value="echeance">Échéance</option>
          </select>
        </label>
      </div>

      {showForm && (
        <NewPaiementForm
          onCreated={() => {
            setShowForm(false);
            void refresh();
          }}
        />
      )}

      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}

      {isLoading ? (
        <p className="text-sm text-slate-500">Chargement…</p>
      ) : visibles.length === 0 ? (
        <p className="text-sm text-slate-500">Aucun paiement pour le moment.</p>
      ) : (
        <div className="space-y-6">
          {groupes.map(([titre, lignes]) => (
            <div key={titre}>
              {groupement !== "aucun" && (
                // Groupé par échéance, le titre est la date AAAA-MM-JJ : gardée
                // telle quelle comme clé, les groupes sont triés dessus.
                <h2 className="mb-2 text-sm font-semibold text-slate-700">
                  {groupement === "echeance" ? formaterDateCourteFr(titre) : titre}
                </h2>
              )}
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 font-medium">Échéance</th>
                    <th className="py-2 font-medium">SCI / Bien / Apt</th>
                    <th className="py-2 font-medium">Locataire(s)</th>
                    <th className="py-2 font-medium">Type</th>
                    <th className="py-2 font-medium">Montant</th>
                    <th className="py-2 font-medium">Statut</th>
                    <th className="py-2 font-medium" />
                  </tr>
                </thead>
                <tbody>
                  {lignes.map((paiement) => (
                    // Clé sur le fragment (constaté par la fixture console
                    // des tests d'interface : avertissement React « unique
                    // key prop » à chaque affichage de la liste).
                    <Fragment key={paiement.id}>
                      <tr
                        className={`border-b border-slate-100 ${paiement.archivedAt !== null ? "opacity-60" : ""}`}
                      >
                        <td className="py-2">{formaterDateCourteFr(paiement.dateEcheance)}</td>
                        <td className="py-2">
                          {paiement.contexte.sciNom ? `${paiement.contexte.sciNom} / ` : ""}
                          {paiement.contexte.bienNom} / n°
                          {paiement.contexte.appartementNumero}
                        </td>
                        <td className="py-2">{paiement.contexte.locatairesNoms || "—"}</td>
                        <td className="py-2">{paiement.type}</td>
                        <td className="py-2">
                          {paiement.montant} €
                          {paiement.montantRecu !== "0.00" ? ` (reçu ${paiement.montantRecu} €)` : ""}
                        </td>
                        <td className="py-2">{paiement.statut}</td>
                        <td className="py-2 text-right">
                          {paiement.archivedAt === null && (
                            <>
                              {detailACompleter(paiement) && (
                                <button
                                  type="button"
                                  onClick={() => setPaiementACompleter(paiement)}
                                  title="Le détail loyer / charges manque : sans lui, pas de quittance."
                                  className="mr-3 text-sm text-amber-700 hover:text-amber-800"
                                >
                                  Compléter loyer / charges
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setExpandedId((v) => (v === paiement.id ? null : paiement.id))}
                                className="mr-3 text-sm text-indigo-700 hover:text-indigo-800"
                              >
                                {expandedId === paiement.id ? "Fermer" : "Versements"}
                              </button>
                              <button
                                type="button"
                                onClick={() => setPaiementAArchiver(paiement)}
                                className="text-sm text-slate-500 hover:text-red-600"
                              >
                                Archiver
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                      {expandedId === paiement.id && (
                        <tr className="border-b border-slate-100 bg-slate-50">
                          <td colSpan={7} className="p-3">
                            <VersementsPanel
                              paiement={paiement}
                              onChanged={() => void refresh()}
                              avertissementSaisie={
                                avertissementVersement?.paiementId === paiement.id ? avertissementVersement.message : null
                              }
                              setAvertissementSaisie={(message) =>
                                setAvertissementVersement(message === null ? null : { paiementId: paiement.id, message })
                              }
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}

      {paiementACompleter && (
        <CompleterDetailLoyerModal
          paiement={paiementACompleter}
          onTermine={() => {
            setPaiementACompleter(null);
            void refresh();
          }}
          onAnnuler={() => setPaiementACompleter(null)}
        />
      )}

      {paiementAArchiver && (
        <ConfirmationActionModal
          {...texteArchivagePaiement(paiementAArchiver, paiementAArchiver.nbVersementsActifs)}
          action={() => archivePaiement(paiementAArchiver.id)}
          onTermine={() => {
            setPaiementAArchiver(null);
            void refresh();
          }}
          onAnnuler={() => setPaiementAArchiver(null)}
        />
      )}
    </div>
  );
}

function grouperPaiements(
  paiements: PaiementAffichable[],
  groupement: "aucun" | "sci" | "echeance"
): Array<[string, PaiementAffichable[]]> {
  if (groupement === "aucun") {
    return [["Tous les paiements", paiements]];
  }
  const groupes = new Map<string, PaiementAffichable[]>();
  for (const paiement of paiements) {
    const cle = groupement === "sci" ? (paiement.contexte.sciNom ?? "En nom propre") : paiement.dateEcheance;
    const liste = groupes.get(cle) ?? [];
    liste.push(paiement);
    groupes.set(cle, liste);
  }
  return [...groupes.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function NewPaiementForm({ onCreated }: { onCreated: () => void }): React.JSX.Element {
  const [bauxActifs, setBauxActifs] = useState<
    Array<{ bail: Bail; label: string }>
  >([]);
  const [bailId, setBailId] = useState("");
  const [type, setType] = useState<PaiementType>("loyer");
  const [montant, setMontant] = useState("");
  const [dateEcheance, setDateEcheance] = useState("");
  // null : rien de tapé, le champ montre les provisions du bail.
  const [chargesSaisies, setChargesSaisies] = useState<string | null>(null);
  const loyerPrevu = useLoyerPrevu(bailId, dateEcheance, type === "loyer");
  const avertissement =
    loyerPrevu.statut === "charge" ? avertissementLoyerPartiel(montant, loyerPrevu.prevu?.montant ?? null) : null;
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    // Réponse périmée ignorée (effet rejoué en dev par StrictMode), et le
    // premier bail n'est proposé que si aucun n'est encore choisi : un
    // second chargement ne remplace jamais le bail sélectionné.
    let perime = false;
    void (async () => {
      const tous = await listBaux();
      const actifs = tous.filter((b) => b.statut === "actif" || b.statut === "preavis");
      const caches = creerCachesContexteBail();
      const avecLabel = await Promise.all(
        actifs.map(async (bail) => {
          const contexte = await chargerContexteBail(bail.id, caches);
          return {
            bail,
            label: `${contexte.sciNom ? `${contexte.sciNom} / ` : ""}${contexte.bienNom} / n°${contexte.appartementNumero} — ${contexte.locatairesNoms}`
          };
        })
      );
      if (perime) {
        return;
      }
      setBauxActifs(avecLabel);
      const premier = avecLabel[0];
      if (premier) {
        setBailId((choisi) => choisi || premier.bail.id);
      }
    })();
    return () => {
      perime = true;
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      if (!bailId) {
        throw new Error("Aucun bail actif disponible");
      }
      await createPaiement({
        bailId,
        type,
        montant,
        dateEcheance,
        ...(type === "loyer" && { charges: valeurCharges(chargesSaisies, loyerPrevu) })
      });
      setMontant("");
      setChargesSaisies(null);
      setDateEcheance("");
      onCreated();
    } catch (erreur) {
      setError(messageErreurApi(erreur, "Impossible de créer le paiement"));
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
          <label htmlFor="paiement-bail" className="text-sm font-medium text-slate-700">
            Bail
          </label>
          <select
            id="paiement-bail"
            value={bailId}
            onChange={(event) => {
              setBailId(event.target.value);
              // Charges d'un autre bail : on repart de ses provisions.
              setChargesSaisies(null);
            }}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          >
            {bauxActifs.map(({ bail, label }) => (
              <option key={bail.id} value={bail.id}>
                {label}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="paiement-type" className="text-sm font-medium text-slate-700">
            Type
          </label>
          <select
            id="paiement-type"
            value={type}
            onChange={(event) => setType(event.target.value as PaiementType)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          >
            {PAIEMENT_TYPES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="paiement-montant" className="text-sm font-medium text-slate-700">
            Montant dû
          </label>
          <input
            id="paiement-montant"
            required
            value={montant}
            onChange={(event) => setMontant(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="paiement-echeance" className="text-sm font-medium text-slate-700">
            Échéance
          </label>
          <input
            id="paiement-echeance"
            type="date"
            required
            value={dateEcheance}
            onChange={(event) => setDateEcheance(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        {type === "loyer" && (
          <ChampDontCharges
            id="paiement-charges"
            montant={montant}
            saisie={chargesSaisies}
            etat={loyerPrevu}
            onChange={setChargesSaisies}
          />
        )}
      </div>

      {/* Décision 42 : avertissement seulement, l'enregistrement reste possible. */}
      {avertissement && (
        <p role="status" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {avertissement}
        </p>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={isSubmitting || !bailId}
        className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
      >
        {isSubmitting ? "Création…" : "Créer le paiement"}
      </button>
    </form>
  );
}

// Un paiement peut recevoir plusieurs versements, y compris le même jour
// (confirmé en usage réel, docs/data-dictionary.md) : cette liste montre
// tous les versements actifs, permet d'en ajouter un nouveau (jamais
// n'écrase les précédents) et d'en annuler un précis (jamais une action
// groupée — décision D2).
// avertissementSaisie : gardé par l'écran parent, car le rechargement de la
// liste des paiements (onChanged) démonte puis remonte ce panneau.
function VersementsPanel({
  paiement,
  onChanged,
  avertissementSaisie,
  setAvertissementSaisie
}: {
  paiement: Paiement;
  onChanged: () => void;
  avertissementSaisie: string | null;
  setAvertissementSaisie: (avertissement: string | null) => void;
}): React.JSX.Element {
  const [versements, setVersements] = useState<Versement[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [versementAAnnuler, setVersementAAnnuler] = useState<Versement | null>(null);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    try {
      setVersements(await listVersements({ paiementId: paiement.id }));
    } finally {
      setIsLoading(false);
    }
  }, [paiement.id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);


  const versementsActifs = versements.filter((v) => v.archivedAt === null);
  const versementsArchives = versements.filter((v) => v.archivedAt !== null);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-700">Versements</h3>
        <button
          type="button"
          onClick={() => {
            setAvertissementSaisie(null);
            setShowForm((v) => !v);
          }}
          className="text-sm text-indigo-700 hover:text-indigo-800"
        >
          {showForm ? "Annuler" : "+ Ajouter un versement"}
        </button>
      </div>

      {showForm && (
        <NewVersementForm
          paiement={paiement}
          onCreated={(avertissement) => {
            setShowForm(false);
            setAvertissementSaisie(avertissement);
            void refresh();
            onChanged();
          }}
        />
      )}

      {/* Décision 12 du 2026-12-14 (défaut D8) : jamais un refus, le
          versement est enregistré. */}
      {avertissementSaisie && (
        <p
          role="note"
          aria-label="Avertissement de saisie"
          className="rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900"
        >
          {avertissementSaisie}
        </p>
      )}

      {isLoading ? (
        <p className="text-sm text-slate-500">Chargement…</p>
      ) : versements.length === 0 ? (
        <p className="text-sm text-slate-500">Aucun versement pour le moment.</p>
      ) : (
        <table className="w-full max-w-lg text-left text-sm">
          <tbody>
            {versementsActifs.map((versement) => (
              <tr key={versement.id} className="border-b border-slate-100">
                <td className="py-1">{formaterDateCourteFr(versement.dateVersement)}</td>
                <td className="py-1">{versement.montant} €</td>
                <td className="py-1">{versement.mode}</td>
                <td className="py-1 text-right">
                  <button
                    type="button"
                    onClick={() => setVersementAAnnuler(versement)}
                    className="text-xs text-slate-500 hover:text-red-600"
                  >
                    Annuler
                  </button>
                </td>
              </tr>
            ))}
            {versementsArchives.map((versement) => (
              <tr key={versement.id} className="border-b border-slate-100 opacity-50">
                <td className="py-1">{formaterDateCourteFr(versement.dateVersement)}</td>
                <td className="py-1">{versement.montant} €</td>
                <td className="py-1">{versement.mode}</td>
                <td className="py-1 text-right text-xs text-slate-400">Annulé</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {versementAAnnuler && (
        <ConfirmationActionModal
          {...texteAnnulationVersement(versementAAnnuler, paiement.type)}
          action={() => annulerVersement(versementAAnnuler.id)}
          onTermine={() => {
            setVersementAAnnuler(null);
            void refresh();
            onChanged();
          }}
          onAnnuler={() => setVersementAAnnuler(null)}
        />
      )}
    </div>
  );
}

function NewVersementForm({
  paiement,
  onCreated
}: {
  paiement: Paiement;
  onCreated: (avertissement: string | null) => void;
}): React.JSX.Element {
  const [montant, setMontant] = useState(paiement.montant);
  const [mode, setMode] = useState<PaiementMode>("virement");
  const [dateVersement, setDateVersement] = useState(() => aujourdHuiParis());
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Lot 1b : un identifiant par ouverture du formulaire, jamais par clic. Le
  // formulaire se ferme après l'enregistrement : le versement suivant en
  // reçoit un nouveau. Un second envoi (double clic, nouvel essai après une
  // erreur réseau) rend le versement déjà créé, jamais un second.
  const [identifiantClient] = useState(() => crypto.randomUUID());

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      const ajoute = await ajouterVersement({ paiementId: paiement.id, montant, mode, dateVersement, identifiantClient });
      onCreated(ajoute.avertissement);
    } catch (erreur) {
      setError(messageErreurApi(erreur, "Impossible d'ajouter le versement"));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
      className="flex items-end gap-3 rounded-md border border-slate-200 bg-white p-3"
    >
      <div className="space-y-1">
        <label htmlFor="versement-montant" className="text-xs font-medium text-slate-700">
          Montant
        </label>
        <input
          id="versement-montant"
          value={montant}
          onChange={(e) => setMontant(e.target.value)}
          className="w-28 rounded-md border border-slate-300 px-2 py-1 text-sm"
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="versement-date" className="text-xs font-medium text-slate-700">
          Date
        </label>
        <input
          id="versement-date"
          type="date"
          value={dateVersement}
          // Le serveur refuse un versement daté après aujourd'hui (Paris).
          max={aujourdHuiParis()}
          onChange={(e) => setDateVersement(e.target.value)}
          className="rounded-md border border-slate-300 px-2 py-1 text-sm"
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="versement-mode" className="text-xs font-medium text-slate-700">
          Mode
        </label>
        <select
          id="versement-mode"
          value={mode}
          onChange={(e) => setMode(e.target.value as PaiementMode)}
          className="rounded-md border border-slate-300 px-2 py-1 text-sm"
        >
          {PAIEMENT_MODES.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </div>
      <button
        type="submit"
        disabled={isSubmitting}
        className="rounded-md bg-indigo-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
      >
        {isSubmitting ? "Ajout…" : "Ajouter"}
      </button>
      {error && (
        <p role="alert" className="text-xs text-red-600">
          {error}
        </p>
      )}
    </form>
  );
}
