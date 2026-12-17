import { formaterDateCourteFr } from "core";
import { useCallback, useEffect, useState } from "react";
import { getPaiement, type Paiement } from "../finances/api";
import { CompleterDetailLoyerModal } from "../finances/CompleterDetailLoyerModal";
import { detailACompleter } from "../finances/detail-loyer";
import { ApiError } from "../lib/authenticated-fetch";
import { messageErreurAvecChampsManquants } from "../lib/message-erreur-api";
import { obtenirStatutBoiteMailDediee } from "../messagerie/api";
import {
  envoyerNotificationTache,
  genererDocumentQuittance,
  lireMetadataNotification,
  lireMetadataRevisionLoyer,
  lireMotifNotificationIndisponible,
  listTaches,
  marquerTacheAnnulee,
  marquerTacheFait,
  type Tache,
  type TacheStatut,
  type TacheType
} from "./api";
import { CarteRevisionLoyer } from "./CarteRevisionLoyer";
import { creerCacheLibellesTaches, resoudreLibelleTache } from "./libelle-tache";

const TYPE_LABELS: Record<TacheType, string> = {
  impaye: "Impayé",
  entretien_equipement: "Entretien d'équipement",
  document_expire: "Document expiré",
  quittance_mensuelle: "Quittance mensuelle",
  revision_loyer: "Révision de loyer",
  sinistre_stagnation: "Relance sinistre",
  // Module Régularisation des charges, Sous-commit C (2026-10-01) — oubliée
  // à l'introduction du type côté backend : TacheType (ci-dessus) ne
  // l'incluait pas non plus, donc TYPE_LABELS[tache.type] rendait undefined
  // (aucun badge, pas d'erreur) pour ce type précis — repéré par Jimmy en
  // testant l'écran Charges (Sous-commit F). Corrigé ici en même temps que
  // TacheType, pas une 2ème cause distincte.
  regularisation_charges: "Régularisation de charges",
  autre: "Autre"
};

const STATUT_OPTIONS: { value: TacheStatut | ""; label: string }[] = [
  { value: "a_faire", label: "À faire" },
  { value: "en_cours", label: "En cours" },
  { value: "fait", label: "Fait" },
  { value: "annulee", label: "Annulée" },
  { value: "", label: "Tous les statuts" }
];

// Vue minimale pour l'Étape 1 du Module Tâches (docs/backlog.md) : les
// tâches de cette étape sont toutes générées par TachesJobService, aucun
// formulaire de création manuelle ici (pas de create() exposé côté
// backend). Montée sur le Tableau de bord, juste après AlertesListView —
// même emplacement logique (l'action qui découle du constat), et
// docs/app-spec.md section 3bis interdit d'ajouter une 7e entrée à la
// navigation principale sans fusionner deux entrées existantes.
export function TachesListView(): React.JSX.Element {
  const [taches, setTaches] = useState<Tache[]>([]);
  const [libelles, setLibelles] = useState<Map<string, string>>(new Map());
  const [statut, setStatut] = useState<TacheStatut | "">("a_faire");
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Compteur toujours visible, indépendant du filtre sélectionné : le
  // filtre par défaut ("À faire") masque les tâches en_cours — une
  // révision appliquée (appliquerRevision) mais dont la notification n'a
  // pas encore été envoyée (boîte mail dédiée) ne doit jamais se perdre
  // silencieusement hors de vue en attendant.
  const [nombreEnCours, setNombreEnCours] = useState(0);
  // Chargé une seule fois à l'ouverture de l'écran (pas de polling, même
  // principe que ConnexionGmailView auparavant) — sert uniquement à
  // désactiver le bouton "Envoyer" avec une infobulle explicite si la
  // boîte mail dédiée n'est pas configurée (unification Module Messagerie,
  // 2026-09-16, remplace la vérification de connexion Gmail OAuth) ; null
  // tant que non résolu (traité comme non configurée).
  const [boiteMailConfiguree, setBoiteMailConfiguree] = useState<boolean | null>(null);

  useEffect(() => {
    obtenirStatutBoiteMailDediee()
      .then((statut) => setBoiteMailConfiguree(statut.configuree))
      .catch(() => setBoiteMailConfiguree(false));
  }, []);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    try {
      const filtres = statut ? { statut } : {};
      const [lignes, enCours] = await Promise.all([listTaches(filtres), listTaches({ statut: "en_cours" })]);
      setTaches(lignes);
      setNombreEnCours(enCours.length);
      setError(null);

      const cache = creerCacheLibellesTaches();
      const entrees = await Promise.all(
        lignes.map(async (tache) => [tache.id, await resoudreLibelleTache(tache, cache)] as const)
      );
      setLibelles(new Map(entrees));
    } catch {
      setError("Impossible de charger les tâches");
    } finally {
      setIsLoading(false);
    }
  }, [statut]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-700">Tâches</h2>
        <select
          value={statut}
          onChange={(e) => setStatut(e.target.value as TacheStatut | "")}
          className="rounded-md border border-slate-300 px-2 py-1 text-sm"
        >
          {STATUT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      {nombreEnCours > 0 && statut !== "en_cours" && (
        <button
          type="button"
          onClick={() => setStatut("en_cours")}
          className="w-full rounded-md border border-amber-200 bg-amber-50 px-3 py-1.5 text-left text-xs text-amber-800 hover:bg-amber-100"
        >
          {nombreEnCours} tâche{nombreEnCours > 1 ? "s" : ""} en cours — appliquée{nombreEnCours > 1 ? "s" : ""}{" "}
          financièrement, notification par email pas encore envoyée. Voir.
        </button>
      )}
      {isLoading ? (
        <p className="text-sm text-slate-500">Chargement…</p>
      ) : error ? (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      ) : taches.length === 0 ? (
        <p className="text-sm text-slate-500">Aucune tâche.</p>
      ) : (
        <ul className="divide-y divide-slate-100 text-sm">
          {taches.map((tache) => (
            <TacheItem
              key={tache.id}
              tache={tache}
              libelle={libelles.get(tache.id) ?? "…"}
              onChanged={refresh}
              boiteMailConfiguree={boiteMailConfiguree ?? false}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function TacheItem({
  tache,
  libelle,
  onChanged,
  boiteMailConfiguree
}: {
  tache: Tache;
  libelle: string;
  onChanged: () => Promise<void>;
  boiteMailConfiguree: boolean;
}): React.JSX.Element {
  const metadataRevision = tache.type === "revision_loyer" ? lireMetadataRevisionLoyer(tache.metadata) : null;
  const metadataNotification = lireMetadataNotification(tache.metadata);
  const motifNotificationIndisponible = lireMotifNotificationIndisponible(tache.metadata);
  const [isGeneratingDocument, setIsGeneratingDocument] = useState(false);
  const [documentError, setDocumentError] = useState<string | null>(null);
  const [isSendingNotification, setIsSendingNotification] = useState(false);
  const [notificationError, setNotificationError] = useState<string | null>(null);
  // Quittance refusée faute du détail loyer / charges : échéance à
  // compléter sur place (décision 41 du 2026-12-17).
  const [echeanceACompleter, setEcheanceACompleter] = useState<Paiement | null>(null);
  const [completerOuvert, setCompleterOuvert] = useState(false);

  async function proposerComplement(): Promise<void> {
    if (tache.type !== "quittance_mensuelle" || !tache.paiementId) return;
    try {
      const paiement = await getPaiement(tache.paiementId);
      setEcheanceACompleter(detailACompleter(paiement) ? paiement : null);
    } catch {
      // Le refus reste affiché ; l'échéance se complète aussi dans Finances.
      setEcheanceACompleter(null);
    }
  }

  async function handleMarquerFait(): Promise<void> {
    await marquerTacheFait(tache.id);
    await onChanged();
  }

  // Envoie la notification déjà résolue en metadata via la boîte mail
  // dédiée (SMTP) et marque la tâche fait (voir TachesService.
  // envoyerNotification) — jamais fait sur un échec d'envoi, l'exception
  // (boîte mail non configurée, erreur SMTP…) reste affichée sans changer
  // le statut.
  async function handleEnvoyerNotification(): Promise<void> {
    setIsSendingNotification(true);
    setNotificationError(null);
    try {
      await envoyerNotificationTache(tache.id);
      await onChanged();
    } catch (err) {
      // La quittance jointe est générée à l'envoi : mêmes champs manquants
      // que « Générer la quittance ».
      setNotificationError(messageErreurAvecChampsManquants(err, "Impossible d'envoyer la notification"));
      setIsSendingNotification(false);
      await proposerComplement();
    }
  }

  async function handleMarquerAnnulee(): Promise<void> {
    await marquerTacheAnnulee(tache.id);
    await onChanged();
  }

  // Téléchargement seul, aucun changement de statut (contrairement à
  // appliquerRevision) : la génération du document n'est pas une action
  // métier au sens de TachesService, "Marquer fait" reste le geste manuel
  // qui clôt la tâche une fois la quittance effectivement transmise (envoi
  // hors périmètre de cette étape, docs/backlog.md).
  async function handleGenererQuittance(): Promise<void> {
    if (!tache.paiementId) return;
    setIsGeneratingDocument(true);
    setDocumentError(null);
    try {
      await genererDocumentQuittance(tache.paiementId);
    } catch (err) {
      // Une Error qui n'est pas une ApiError garde son message : échec du
      // canal IPC documents:ouvrirTemporaire (ex. aucune application
      // associée à .docx) — même raison que BailTabs.handleGenererDocument.
      setDocumentError(
        err instanceof Error && !(err instanceof ApiError)
          ? err.message
          : messageErreurAvecChampsManquants(err, "Impossible de générer la quittance")
      );
      await proposerComplement();
    } finally {
      setIsGeneratingDocument(false);
    }
  }

  return (
    <li className="flex items-center justify-between py-2">
      <div>
        <span className="mr-2 rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-medium text-indigo-700">
          {TYPE_LABELS[tache.type]}
        </span>
        {libelle}
        {tache.dateEcheance && (
          <span className="ml-2 text-xs text-slate-400">échéance {formaterDateCourteFr(tache.dateEcheance)}</span>
        )}
      </div>

      {tache.type === "revision_loyer" && tache.statut === "a_faire" && metadataRevision ? (
        <CarteRevisionLoyer tache={tache} metadata={metadataRevision} onChanged={onChanged} />
      ) : (
        (tache.statut === "a_faire" || tache.statut === "en_cours") && (
          <div className="flex items-center gap-3">
            {tache.type === "quittance_mensuelle" && tache.paiementId && (
              <button
                type="button"
                onClick={() => {
                  void handleGenererQuittance();
                }}
                disabled={isGeneratingDocument}
                className="text-sm text-indigo-700 hover:text-indigo-800 disabled:opacity-50"
              >
                {isGeneratingDocument ? "Génération…" : "Générer la quittance"}
              </button>
            )}
            {documentError && (
              <span role="alert" className="text-xs text-red-600">
                {documentError}
              </span>
            )}
            {metadataNotification ? (
              // Notification déjà résolue (objet/corps) : l'envoi via la
              // boîte mail dédiée remplace "Marquer fait", qui n'est plus atteignable ici —
              // c'est envoyerNotification() qui pose le statut fait, jamais
              // un clic manuel sans envoi réel. "Marquer annulée" reste
              // disponible en secours.
              <button
                type="button"
                onClick={() => {
                  void handleEnvoyerNotification();
                }}
                disabled={isSendingNotification || !boiteMailConfiguree}
                title={
                  boiteMailConfiguree
                    ? undefined
                    : "Configurez la boîte mail dédiée dans Paramètres pour envoyer cette notification"
                }
                className="text-sm text-indigo-700 hover:text-indigo-800 disabled:opacity-50"
              >
                {isSendingNotification ? "Envoi…" : "Envoyer"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  void handleMarquerFait();
                }}
                className="text-sm text-indigo-700 hover:text-indigo-800"
              >
                Marquer fait
              </button>
            )}
            {notificationError && (
              <span role="alert" className="text-xs text-red-600">
                {notificationError}
              </span>
            )}
            {echeanceACompleter && (
              <button
                type="button"
                onClick={() => setCompleterOuvert(true)}
                className="text-sm text-amber-700 hover:text-amber-800"
              >
                Compléter loyer / charges
              </button>
            )}
            {echeanceACompleter && completerOuvert && (
              <CompleterDetailLoyerModal
                paiement={echeanceACompleter}
                onTermine={() => {
                  setCompleterOuvert(false);
                  setEcheanceACompleter(null);
                  setDocumentError(null);
                  setNotificationError(null);
                }}
                onAnnuler={() => setCompleterOuvert(false)}
              />
            )}
            {!metadataNotification && motifNotificationIndisponible && (
              <span className="text-xs text-amber-600">Notification indisponible : {motifNotificationIndisponible}</span>
            )}
            <button
              type="button"
              onClick={() => {
                void handleMarquerAnnulee();
              }}
              className="text-sm text-slate-500 hover:text-slate-700"
            >
              Marquer annulée
            </button>
          </div>
        )
      )}
    </li>
  );
}
