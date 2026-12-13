import { libelleStatutBail } from "core";
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { chargerContexteBail, listBaux, type Bail, type ContexteBail } from "../api/patrimoine";
import { TOKEN_STORAGE_KEY } from "../auth/auth-events";
import { utilisateurDepuisJeton } from "../auth/jeton";
import type { Attente } from "../brouillon/brouillon";
import { etatsDesLieuxGardes, type EtatDesLieuxGarde } from "../brouillon/etats-des-lieux-gardes";
import { classerEchec } from "../brouillon/file-envoi";
import { contextesIndexedDb, stockageIndexedDb } from "../brouillon/stockage-indexeddb";
import { libelleAttente } from "../etat-des-lieux/BandeauEnvoi";

interface BailAffichable {
  bail: Bail;
  contexte: ContexteBail;
}

// États des lieux gardés sur ce téléphone pour le compte connecté ; liste
// vide sans compte identifiable ou si le stockage du téléphone est
// illisible (la liste des baux n'en dépend jamais).
async function lireGardes(): Promise<EtatDesLieuxGarde[]> {
  const utilisateurId = utilisateurDepuisJeton(localStorage.getItem(TOKEN_STORAGE_KEY));
  if (!utilisateurId) {
    return [];
  }
  try {
    return await etatsDesLieuxGardes(contextesIndexedDb, stockageIndexedDb, utilisateurId);
  } catch {
    return [];
  }
}

function enAttente(attente: Attente): boolean {
  return attente.etapes + attente.photos > 0;
}

function libellePhase(garde: EtatDesLieuxGarde): string {
  if (garde.phase === "entree") {
    return "Entrée";
  }
  return garde.phase === "sortie" ? "Sortie" : "État des lieux";
}

// Sans réseau (défaut 1 de l'essai réel du 2026-12-13) : les états des
// lieux gardés sur ce téléphone, rouverts depuis la copie locale.
function EtatsDesLieuxGardes({ gardes }: { gardes: EtatDesLieuxGarde[] }): React.JSX.Element {
  const navigate = useNavigate();
  return (
    <section data-testid="etats-des-lieux-gardes" className="mt-4">
      <h2 className="mb-2 text-base font-semibold text-slate-900">Gardés sur ce téléphone</h2>
      {gardes.length === 0 ? (
        <p className="text-sm text-slate-500">
          Aucun état des lieux gardé sur ce téléphone pour ce compte. Un état des lieux ouvert une fois avec du réseau
          reste ensuite disponible ici sans réseau.
        </p>
      ) : (
        <ul className="space-y-2">
          {gardes.map((garde) => {
            const attente = enAttente(garde.attente) ? (
              <p className="text-sm text-amber-800">{libelleAttente(garde.attente)} en attente d'envoi</p>
            ) : null;
            if (!garde.ouvrable) {
              return (
                <li key={garde.etatDesLieuxId} className="rounded-md border border-slate-200 px-4 py-3">
                  <p className="text-base font-medium text-slate-800">État des lieux non disponible sans réseau</p>
                  {attente}
                  <p className="text-sm text-slate-500">La saisie est gardée ; il s'ouvrira avec du réseau.</p>
                </li>
              );
            }
            return (
              <li key={garde.etatDesLieuxId}>
                <button
                  type="button"
                  onClick={() => navigate(`/bail/${garde.bailId}`)}
                  className="w-full rounded-md border border-slate-200 px-4 py-3 text-left"
                >
                  <p className="text-base font-medium text-slate-800">
                    {garde.bienLibelle ? `${garde.bienLibelle} / ` : "Logement "}n°{garde.appartementNumero}
                  </p>
                  <p className="text-sm text-slate-500">
                    {libellePhase(garde)}
                    {garde.luLe
                      ? ` · lu le ${new Date(garde.luLe).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}`
                      : ""}
                  </p>
                  {attente}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// Écran d'accueil du parcours mobile : sélection du bail à traiter.
// Liste plate + recherche texte (pas de navigation hiérarchique SCI →
// immeuble → appartement) — le parc reste petit (~20 logements, voir
// CLAUDE.md), une recherche directe est plus rapide en visite.
export function BauxPage(): React.JSX.Element {
  const navigate = useNavigate();
  const [items, setItems] = useState<BailAffichable[]>([]);
  const [recherche, setRecherche] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Liste du serveur injoignable faute de réseau : la section des états
  // des lieux gardés sur le téléphone la remplace.
  const [sansReseau, setSansReseau] = useState(false);
  const [gardes, setGardes] = useState<EtatDesLieuxGarde[]>([]);

  const charger = useCallback(async () => {
    const lectureGardes = lireGardes();
    try {
      const baux = await listBaux();
      const nonArchives = baux.filter((b) => b.archivedAt === null);
      const enrichis = await Promise.all(
        nonArchives.map(async (bail) => ({ bail, contexte: await chargerContexteBail(bail) }))
      );
      setItems(enrichis);
      setError(null);
      setSansReseau(false);
    } catch (err) {
      const reseau = classerEchec(err) === "reseau";
      setSansReseau(reseau);
      setError(reseau ? null : "Impossible de charger les baux");
    } finally {
      setGardes(await lectureGardes);
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void charger();
  }, [charger]);

  // Retour du réseau : la liste du serveur est relue.
  useEffect(() => {
    if (!sansReseau) {
      return;
    }
    const relire = (): void => {
      void charger();
    };
    window.addEventListener("online", relire);
    return () => window.removeEventListener("online", relire);
  }, [sansReseau, charger]);

  // Avec du réseau : ce qui attend d'être envoyé, par bail.
  const attenteParBail = new Map(gardes.filter((g) => enAttente(g.attente)).map((g) => [g.bailId, g.attente]));

  const filtres = items.filter(({ contexte }) => {
    const texte = `${contexte.sciNom ?? ""} ${contexte.bienNom} ${contexte.appartementNumero} ${contexte.locatairesNoms}`.toLowerCase();
    return texte.includes(recherche.toLowerCase());
  });

  return (
    <div className="mx-auto min-h-screen max-w-md px-4 py-4">
      <h1 className="mb-4 text-lg font-semibold text-slate-900">État des lieux — choisir un bail</h1>

      <input
        value={recherche}
        onChange={(e) => setRecherche(e.target.value)}
        placeholder="Rechercher (locataire, adresse…)"
        className="mb-4 w-full rounded-md border border-slate-300 px-3 py-3 text-base"
      />

      {isLoading && <p className="text-sm text-slate-500">Chargement…</p>}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}

      {sansReseau ? (
        <>
          <p
            data-testid="liste-sans-reseau"
            role="status"
            className="rounded-md border border-slate-200 bg-slate-50 px-4 py-2 text-sm text-slate-700"
          >
            Sans réseau : la liste des baux s'affichera au retour du réseau.
          </p>
          <EtatsDesLieuxGardes gardes={gardes} />
        </>
      ) : (
        <ul className="space-y-2">
          {filtres.map(({ bail, contexte }) => {
            const attente = attenteParBail.get(bail.id);
            return (
              <li key={bail.id}>
                <button
                  type="button"
                  onClick={() => navigate(`/bail/${bail.id}`)}
                  className="w-full rounded-md border border-slate-200 px-4 py-3 text-left"
                >
                  <p className="text-base font-medium text-slate-800">
                    {contexte.sciNom ? `${contexte.sciNom} / ` : ""}
                    {contexte.bienNom} / n°{contexte.appartementNumero}
                  </p>
                  <p className="text-sm text-slate-500">
                    {contexte.locatairesNoms || "—"} · {libelleStatutBail(bail.statut)}
                  </p>
                  {attente && (
                    <p className="text-sm text-amber-800">
                      {libelleAttente(attente)} en attente d'envoi sur ce téléphone
                    </p>
                  )}
                </button>
              </li>
            );
          })}
          {!isLoading && filtres.length === 0 && (
            <p className="text-sm text-slate-500">Aucun bail ne correspond.</p>
          )}
        </ul>
      )}
    </div>
  );
}
