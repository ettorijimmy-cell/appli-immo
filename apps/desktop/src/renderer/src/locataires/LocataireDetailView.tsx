import { formaterDateCourteFr, libelleStatutBail } from "core";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { CollapsibleSection } from "../components/CollapsibleSection";
import { ArchiveBadge, MentionFicheArchivee } from "../components/ArchiveFilter";
import { BoutonDesarchiver } from "../components/BoutonDesarchiver";
import { ConfirmationActionModal } from "../components/ConfirmationActionModal";
import { DocumentsForEntite } from "../documents/DocumentsForEntite";
import { useBreadcrumbSegments } from "../layout/breadcrumb-context";
import { ApiError } from "../lib/authenticated-fetch";
import { aujourdHuiParis } from "../lib/date-paris";
import { dateOuTiret } from "../lib/dates-affichees";
import { texteArchivageLocataire, texteDesarchivageLocataire, texteRetraitGarant } from "../lib/textes-confirmation";
import { valeurOuNull } from "../lib/valeur-ou-null";
import { getAppartement, type Appartement } from "../patrimoine/api";
import {
  archiveGarant,
  archiveLocataire,
  chargerSuivisCautions,
  getBail,
  getLocataire,
  listBailLocataires,
  listGarants,
  updateDateEffetConge,
  updateLocataire,
  type Bail,
  type BailLocataire,
  type Garant,
  type Locataire,
  type LocataireStatutModifiable,
  type SuiviCaution,
  desarchiverLocataire
} from "./api";
import { ChampStatutEtudes } from "./ChampStatutEtudes";
import { BoutonActeCautionnement, EditGarantForm, LibelleTypeGarant, MentionCautionDe, NewGarantForm } from "./GarantForms";
import { mentionCautionDe, nomAfficheGarant } from "./garant-formulaire";
import { LIBELLES_STATUT_ETUDES } from "./statut-etudes";
import { lienRetireDuGaranti } from "./suivi-caution";
import { BlocSuiviCaution } from "./SuiviCaution";

const LOCATAIRE_STATUTS_MODIFIABLES: LocataireStatutModifiable[] = ["actif", "ancien"];

interface BailAvecContexte {
  bail: Bail;
  appartement: Appartement | null;
  colocataires: Array<{ lien: BailLocataire; locataire: Locataire | null }>;
  garants: Garant[];
  // Noms de tous les locataires passés par ce bail, liens archivés compris :
  // un garant peut rester rattaché à un locataire retiré du bail
  // (« caution de X (n'est plus au bail) »).
  nomsLocataires: Map<string, string>;
  // Remise du bail et fin d'engagement des cautions personne physique.
  suivisCautions: Map<string, SuiviCaution>;
  // Liens du bail, retirés compris (congé d'un colocataire garanti retiré).
  tousLesLiens: BailLocataire[];
}

export function LocataireDetailView({
  locataireId,
  onBack
}: {
  locataireId: string;
  onBack: () => void;
}): React.JSX.Element {
  const [locataire, setLocataire] = useState<Locataire | null>(null);
  const [bauxEnCours, setBauxEnCours] = useState<BailAvecContexte[]>([]);
  const [bauxHistorique, setBauxHistorique] = useState<BailAvecContexte[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [archivageAConfirmer, setArchivageAConfirmer] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [locataireData, liens] = await Promise.all([
        getLocataire(locataireId),
        listBailLocataires({ locataireId })
      ]);
      setLocataire(locataireData);

      const liensActifs = liens.filter((lien) => lien.archivedAt === null);
      const contextes = await Promise.all(
        liensActifs.map(async (lien): Promise<BailAvecContexte> => {
          const bail = await getBail(lien.bailId);
          const [appartement, colocatairesLiens, garants] = await Promise.all([
            getAppartement(bail.appartementId).catch(() => null),
            listBailLocataires({ bailId: bail.id }),
            listGarants(bail.id)
          ]);
          const tousLesLiens = await Promise.all(
            colocatairesLiens.map(async (colocLien) => ({
              lien: colocLien,
              locataire: await getLocataire(colocLien.locataireId).catch(() => null)
            }))
          );
          const colocataires = tousLesLiens.filter(({ lien: colocLien }) => colocLien.archivedAt === null);
          const nomsLocataires = new Map(
            tousLesLiens.flatMap(({ locataire: l }) => (l ? [[l.id, `${l.prenom} ${l.nom}`] as const] : []))
          );
          const suivisCautions = await chargerSuivisCautions(garants);
          return {
            bail,
            appartement,
            colocataires,
            garants,
            nomsLocataires,
            suivisCautions,
            tousLesLiens: colocatairesLiens
          };
        })
      );

      setBauxEnCours(contextes.filter((c) => c.bail.statut === "actif" || c.bail.statut === "preavis"));
      setBauxHistorique(contextes.filter((c) => c.bail.statut !== "actif" && c.bail.statut !== "preavis"));
      setError(null);
    } catch {
      setError("Impossible de charger la fiche locataire");
    }
  }, [locataireId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useBreadcrumbSegments(locataire ? [`${locataire.prenom} ${locataire.nom}`] : []);

  if (error) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {error}
      </p>
    );
  }

  if (!locataire) {
    return <p className="text-sm text-slate-500">Chargement…</p>;
  }

  return (
    <div className="space-y-6">
      <button type="button" onClick={onBack} className="text-sm text-slate-500 hover:text-slate-700">
        ← Tous les locataires
      </button>

      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">
          {locataire.prenom} {locataire.nom}
          {locataire.statut === "archive" && <ArchiveBadge />}
        </h1>
        {locataire.statut !== "archive" && (
          <button
            type="button"
            onClick={() => setArchivageAConfirmer(true)}
            className="text-sm text-slate-500 hover:text-red-600"
          >
            Archiver
          </button>
        )}
      </div>
      {archivageAConfirmer && (
        <ConfirmationActionModal
          {...texteArchivageLocataire(locataire)}
          action={() => archiveLocataire(locataireId)}
          onTermine={() => {
            setArchivageAConfirmer(false);
            void refresh();
          }}
          onAnnuler={() => setArchivageAConfirmer(false)}
        />
      )}

      <div className="space-y-4">
        <CollapsibleSection title="Coordonnées">
          {isEditing ? (
            <EditLocataireForm
              locataire={locataire}
              onSaved={() => {
                setIsEditing(false);
                void refresh();
              }}
            />
          ) : (
            <div className="space-y-3">
              <dl className="grid grid-cols-2 gap-x-8 text-sm">
                <div className="flex justify-between border-b border-slate-100 py-1">
                  <dt className="text-slate-500">Email</dt>
                  <dd>{locataire.email ?? "—"}</dd>
                </div>
                <div className="flex justify-between border-b border-slate-100 py-1">
                  <dt className="text-slate-500">Téléphone</dt>
                  <dd>{locataire.telephone ?? "—"}</dd>
                </div>
                <div className="flex justify-between border-b border-slate-100 py-1">
                  <dt className="text-slate-500">Adresse</dt>
                  <dd>{locataire.adresse ?? "—"}</dd>
                </div>
                <div className="flex justify-between border-b border-slate-100 py-1">
                  <dt className="text-slate-500">Code postal</dt>
                  <dd>{locataire.codePostal ?? "—"}</dd>
                </div>
                <div className="flex justify-between border-b border-slate-100 py-1">
                  <dt className="text-slate-500">Ville</dt>
                  <dd>{locataire.ville ?? "—"}</dd>
                </div>
                <div className="flex justify-between border-b border-slate-100 py-1">
                  <dt className="text-slate-500">Date de naissance</dt>
                  <dd>{dateOuTiret(locataire.dateNaissance)}</dd>
                </div>
                <div className="flex justify-between border-b border-slate-100 py-1">
                  <dt className="text-slate-500">Lieu de naissance</dt>
                  <dd>{locataire.lieuNaissance ?? "—"}</dd>
                </div>
                <div className="flex justify-between border-b border-slate-100 py-1">
                  <dt className="text-slate-500">Statut</dt>
                  <dd>{locataire.statut}</dd>
                </div>
                <div className="flex justify-between border-b border-slate-100 py-1">
                  <dt className="text-slate-500">Statut d'études</dt>
                  <dd>{LIBELLES_STATUT_ETUDES[locataire.statutEtudes]}</dd>
                </div>
              </dl>
              {locataire.statut === "archive" ? (
                <span className="flex items-center gap-3">
                  <MentionFicheArchivee />
                  <BoutonDesarchiver
                    texte={texteDesarchivageLocataire(locataire)}
                    action={() => desarchiverLocataire(locataire.id)}
                    onDesarchive={() => void refresh()}
                  />
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setIsEditing(true)}
                  className="text-sm text-slate-500 hover:text-slate-700"
                >
                  Modifier
                </button>
              )}
            </div>
          )}
        </CollapsibleSection>

        <CollapsibleSection title={`Bail en cours (${bauxEnCours.length})`}>
          {bauxEnCours.length === 0 ? (
            <p className="text-sm text-slate-500">Aucun bail en cours.</p>
          ) : (
            <div className="space-y-6">
              {bauxEnCours.map((contexte) => (
                <BailDetail key={contexte.bail.id} contexte={contexte} locataireId={locataireId} onChanged={refresh} />
              ))}
            </div>
          )}
        </CollapsibleSection>

        <CollapsibleSection title={`Historique des baux (${bauxHistorique.length})`} defaultOpen={false}>
          {bauxHistorique.length === 0 ? (
            <p className="text-sm text-slate-500">Aucun bail antérieur.</p>
          ) : (
            <div className="space-y-4">
              {bauxHistorique.map((contexte) => (
                <BailDetail
                  key={contexte.bail.id}
                  contexte={contexte}
                  locataireId={locataireId}
                  onChanged={refresh}
                  readOnly
                />
              ))}
            </div>
          )}
        </CollapsibleSection>

        <CollapsibleSection title="Documents">
          <DocumentsForEntite entiteType="locataire" entiteId={locataireId} />
        </CollapsibleSection>
      </div>
    </div>
  );
}

function BailDetail({
  contexte,
  locataireId,
  onChanged,
  readOnly = false
}: {
  contexte: BailAvecContexte;
  // Locataire de la fiche : « Caution de » prérempli avec lui à l'ajout.
  locataireId: string;
  onChanged: () => void;
  readOnly?: boolean;
}): React.JSX.Element {
  const { bail, appartement, colocataires, garants, nomsLocataires, suivisCautions, tousLesLiens } = contexte;
  const locatairesDuBail = colocataires.flatMap(({ locataire: l }) => (l ? [l] : []));
  const locataireIdsAuBail = colocataires.map(({ lien }) => lien.locataireId);
  const [showGarantForm, setShowGarantForm] = useState(false);
  const [editingGarantId, setEditingGarantId] = useState<string | null>(null);
  const [garantARetirer, setGarantARetirer] = useState<Garant | null>(null);

  return (
    <div className="rounded-md border border-slate-100 p-3">
      <dl className="grid grid-cols-2 gap-x-8 text-sm">
        <div className="flex justify-between border-b border-slate-100 py-1">
          <dt className="text-slate-500">Appartement</dt>
          <dd>{appartement ? `n°${appartement.numero}` : "—"}</dd>
        </div>
        <div className="flex justify-between border-b border-slate-100 py-1">
          <dt className="text-slate-500">Statut</dt>
          <dd>{libelleStatutBail(bail.statut)}</dd>
        </div>
        <div className="flex justify-between border-b border-slate-100 py-1">
          <dt className="text-slate-500">Type</dt>
          <dd>{bail.typeBail}</dd>
        </div>
        <div className="flex justify-between border-b border-slate-100 py-1">
          <dt className="text-slate-500">Loyer</dt>
          <dd>{bail.loyerMensuel ? `${bail.loyerMensuel} €` : "—"}</dd>
        </div>
        <div className="flex justify-between border-b border-slate-100 py-1">
          <dt className="text-slate-500">Début</dt>
          <dd>{formaterDateCourteFr(bail.dateDebut)}</dd>
        </div>
        <div className="flex justify-between border-b border-slate-100 py-1">
          <dt className="text-slate-500">Fin</dt>
          <dd>{dateOuTiret(bail.dateFin)}</dd>
        </div>
      </dl>

      <div className="mt-3">
        <h3 className="text-xs font-semibold uppercase text-slate-500">Colocataires</h3>
        <ul className="mt-1 text-sm">
          {colocataires.map(({ lien, locataire }) => (
            <li key={lien.id}>
              {locataire ? `${locataire.prenom} ${locataire.nom}` : "—"}{" "}
              <span className="text-slate-400">({lien.role})</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase text-slate-500">Garants</h3>
          {!readOnly && (
            <button
              type="button"
              onClick={() => setShowGarantForm((value) => !value)}
              className="text-sm text-slate-500 hover:text-slate-700"
            >
              {showGarantForm ? "Annuler" : "Ajouter un garant"}
            </button>
          )}
        </div>

        {showGarantForm && (
          <NewGarantForm
            bailId={bail.id}
            locatairesDuBail={locatairesDuBail}
            locataireIdParDefaut={locataireId}
            onCreated={() => {
              setShowGarantForm(false);
              onChanged();
            }}
          />
        )}

        {garants.filter((g) => g.archivedAt === null).length === 0 ? (
          <p className="mt-1 text-sm text-slate-500">Aucun garant.</p>
        ) : (
          <ul className="mt-1 space-y-1 text-sm">
            {garants
              .filter((g) => g.archivedAt === null)
              .map((garant) =>
                editingGarantId === garant.id ? (
                  <li key={garant.id} className="py-0.5">
                    <EditGarantForm
                      garant={garant}
                      locatairesDuBail={locatairesDuBail}
                      nomsLocataires={nomsLocataires}
                      onSaved={() => {
                        setEditingGarantId(null);
                        onChanged();
                      }}
                      onCancel={() => setEditingGarantId(null)}
                    />
                  </li>
                ) : (
                  <li key={garant.id} className="py-0.5">
                    <div className="flex items-start justify-between">
                      <span>
                        {nomAfficheGarant(garant)} <LibelleTypeGarant garant={garant} />
                        <MentionCautionDe texte={mentionCautionDe(garant.locataireId, locataireIdsAuBail, nomsLocataires)} />
                      </span>
                      {!readOnly && (
                        <span className="flex items-start gap-2">
                          <BoutonActeCautionnement garant={garant} />
                          <button
                            type="button"
                            onClick={() => setEditingGarantId(garant.id)}
                            className="text-xs text-slate-500 hover:text-slate-700"
                          >
                            Modifier
                          </button>
                          <button
                            type="button"
                            onClick={() => setGarantARetirer(garant)}
                            className="text-xs text-slate-500 hover:text-red-600"
                          >
                            Retirer
                          </button>
                        </span>
                      )}
                    </div>
                    <BlocSuiviCaution
                      garant={garant}
                      suivi={suivisCautions.get(garant.id)}
                      readOnly={readOnly}
                      lienColocataireRetire={lienRetireDuGaranti(garant, tousLesLiens)}
                      onEnregistrerConge={async (lienId, valeur) => {
                        await updateDateEffetConge(lienId, valeur);
                        onChanged();
                      }}
                      onChanged={onChanged}
                    />
                  </li>
                )
              )}
          </ul>
        )}
      </div>
      {/* Engagement de la caution (fin, colocation) : celui déjà lu avec la fiche (GET
          /garants/:id/engagement, chargerSuivisCautions) — jamais un appel
          qui retarderait l'ouverture ; absente si la lecture a échoué. */}
      {garantARetirer && (
        <ConfirmationActionModal
          {...texteRetraitGarant(
            garantARetirer,
            suivisCautions.get(garantARetirer.id)?.engagement ?? null
          )}
          action={() => archiveGarant(garantARetirer.id)}
          onTermine={() => {
            setGarantARetirer(null);
            onChanged();
          }}
          onAnnuler={() => setGarantARetirer(null)}
        />
      )}
    </div>
  );
}

function EditLocataireForm({
  locataire,
  onSaved
}: {
  locataire: Locataire;
  onSaved: () => void;
}): React.JSX.Element {
  const [nom, setNom] = useState(locataire.nom);
  const [prenom, setPrenom] = useState(locataire.prenom);
  const [email, setEmail] = useState(locataire.email ?? "");
  const [telephone, setTelephone] = useState(locataire.telephone ?? "");
  const [adresse, setAdresse] = useState(locataire.adresse ?? "");
  const [codePostal, setCodePostal] = useState(locataire.codePostal ?? "");
  const [ville, setVille] = useState(locataire.ville ?? "");
  const [dateNaissance, setDateNaissance] = useState(locataire.dateNaissance ?? "");
  const [lieuNaissance, setLieuNaissance] = useState(locataire.lieuNaissance ?? "");
  const [statut, setStatut] = useState<LocataireStatutModifiable>(
    locataire.statut === "archive" ? "actif" : locataire.statut
  );
  const [statutEtudes, setStatutEtudes] = useState(locataire.statutEtudes);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      await updateLocataire(locataire.id, {
        nom,
        prenom,
        statut,
        statutEtudes,
        email: valeurOuNull(email),
        telephone: valeurOuNull(telephone),
        adresse: valeurOuNull(adresse),
        codePostal: valeurOuNull(codePostal),
        ville: valeurOuNull(ville),
        dateNaissance: valeurOuNull(dateNaissance),
        lieuNaissance: valeurOuNull(lieuNaissance)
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
      className="space-y-4"
    >
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1">
          <label htmlFor="locataire-edit-nom" className="text-sm font-medium text-slate-700">
            Nom
          </label>
          <input
            id="locataire-edit-nom"
            required
            value={nom}
            onChange={(event) => setNom(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="locataire-edit-prenom" className="text-sm font-medium text-slate-700">
            Prénom
          </label>
          <input
            id="locataire-edit-prenom"
            required
            value={prenom}
            onChange={(event) => setPrenom(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="locataire-edit-email" className="text-sm font-medium text-slate-700">
            Email
          </label>
          <input
            id="locataire-edit-email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="locataire-edit-telephone" className="text-sm font-medium text-slate-700">
            Téléphone
          </label>
          <input
            id="locataire-edit-telephone"
            value={telephone}
            onChange={(event) => setTelephone(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="locataire-edit-adresse" className="text-sm font-medium text-slate-700">
            Adresse
          </label>
          <input
            id="locataire-edit-adresse"
            value={adresse}
            onChange={(event) => setAdresse(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="locataire-edit-code-postal" className="text-sm font-medium text-slate-700">
            Code postal
          </label>
          <input
            id="locataire-edit-code-postal"
            value={codePostal}
            onChange={(event) => setCodePostal(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="locataire-edit-ville" className="text-sm font-medium text-slate-700">
            Ville
          </label>
          <input
            id="locataire-edit-ville"
            value={ville}
            onChange={(event) => setVille(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="locataire-edit-date-naissance" className="text-sm font-medium text-slate-700">
            Date de naissance
          </label>
          <input
            id="locataire-edit-date-naissance"
            type="date"
            max={aujourdHuiParis()}
            value={dateNaissance}
            onChange={(event) => setDateNaissance(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="locataire-edit-lieu-naissance" className="text-sm font-medium text-slate-700">
            Lieu de naissance
          </label>
          <input
            id="locataire-edit-lieu-naissance"
            value={lieuNaissance}
            onChange={(event) => setLieuNaissance(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="locataire-edit-statut" className="text-sm font-medium text-slate-700">
            Statut
          </label>
          <select
            id="locataire-edit-statut"
            value={statut}
            onChange={(event) => setStatut(event.target.value as LocataireStatutModifiable)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          >
            {LOCATAIRE_STATUTS_MODIFIABLES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>
        <ChampStatutEtudes id="locataire-edit-statut-etudes" valeur={statutEtudes} onChange={setStatutEtudes} />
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
