import { useCallback, useEffect, useState } from "react";
import { nomCompletProprietaire } from "core";
import { ARCHIVED_ROW_CLASSNAME, ArchiveBadge, ArchiveToggle, MentionFicheArchivee } from "../components/ArchiveFilter";
import { BoutonDesarchiver } from "../components/BoutonDesarchiver";
import { useBreadcrumbSegments } from "../layout/breadcrumb-context";
import { messageErreurApi } from "../lib/message-erreur-api";
import { texteDesarchivageProprietaire } from "../lib/textes-confirmation";
import { libelleBien, listBiens, BIEN_TYPE_LABELS, type Bien } from "../patrimoine/api";
import { desarchiverProprietaire, getProprietaire, type Proprietaire } from "./api";
import { ProprietaireForm } from "./ProprietaireForm";

// Fiche d'un propriétaire en nom propre : coordonnées et biens rattachés.
// L'archivage se fait depuis la liste du patrimoine, comme pour une SCI.
export function ProprietaireDetailView({
  proprietaireId,
  onBack,
  onSelectBien
}: {
  proprietaireId: string;
  onBack: () => void;
  onSelectBien: (bienId: string) => void;
}): React.JSX.Element {
  const [proprietaire, setProprietaire] = useState<Proprietaire | null>(null);
  const [biens, setBiens] = useState<Bien[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [showArchivedBiens, setShowArchivedBiens] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [fiche, tousBiens] = await Promise.all([getProprietaire(proprietaireId), listBiens()]);
      setProprietaire(fiche);
      setBiens(tousBiens.filter((bien) => bien.proprietaireId === proprietaireId));
      setError(null);
    } catch (erreur) {
      setError(messageErreurApi(erreur, "Impossible de charger la fiche du propriétaire"));
    }
  }, [proprietaireId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useBreadcrumbSegments(proprietaire ? [nomCompletProprietaire(proprietaire)] : []);

  if (error) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {error}
      </p>
    );
  }

  if (!proprietaire) {
    return <p className="text-sm text-slate-500">Chargement…</p>;
  }

  const champs: [string, string | null][] = [
    ["Prénom", proprietaire.prenom],
    ["Nom", proprietaire.nom],
    ["Adresse", proprietaire.adresse],
    ["Code postal", proprietaire.codePostal],
    ["Ville", proprietaire.ville],
    ["Téléphone", proprietaire.telephone],
    ["E-mail", proprietaire.email],
    ["Statut", proprietaire.statut]
  ];
  const visibleBiens = showArchivedBiens ? biens : biens.filter((bien) => bien.statut !== "archive");

  return (
    <div className="space-y-8">
      <button type="button" onClick={onBack} className="text-sm text-slate-500 hover:text-slate-700">
        ← Patrimoine
      </button>

      <div>
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-semibold">{nomCompletProprietaire(proprietaire)}</h1>
          {proprietaire.statut === "archive" ? (
            <span className="flex items-center gap-3">
              <MentionFicheArchivee />
              <BoutonDesarchiver
                texte={texteDesarchivageProprietaire(proprietaire)}
                action={() => desarchiverProprietaire(proprietaire.id)}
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
          )}
        </div>

        {isEditing ? (
          <ProprietaireForm
            proprietaire={proprietaire}
            libelleValider="Enregistrer"
            onEnregistre={() => {
              setIsEditing(false);
              void refresh();
            }}
          />
        ) : (
          <dl className="mt-2 grid grid-cols-2 gap-x-8 text-sm">
            {champs.map(([libelle, valeur]) => (
              <div key={libelle} className="flex justify-between border-b border-slate-100 py-1">
                <dt className="text-slate-500">{libelle}</dt>
                <dd>{valeur ?? "—"}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>

      <div>
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-700">Biens rattachés</h2>
          <ArchiveToggle show={showArchivedBiens} onToggle={() => setShowArchivedBiens((value) => !value)} />
        </div>
        {visibleBiens.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">Aucun bien pour le moment.</p>
        ) : (
          <table className="mt-2 w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 font-medium">Nom</th>
                <th className="py-2 font-medium">Type</th>
                <th className="py-2 font-medium">Adresse</th>
                <th className="py-2 font-medium">Statut</th>
              </tr>
            </thead>
            <tbody>
              {visibleBiens.map((bien) => (
                <tr
                  key={bien.id}
                  className={`border-b border-slate-100 ${bien.statut === "archive" ? ARCHIVED_ROW_CLASSNAME : ""}`}
                >
                  <td className="py-2">
                    <button
                      type="button"
                      onClick={() => onSelectBien(bien.id)}
                      className="text-indigo-700 hover:underline"
                    >
                      {libelleBien(bien)}
                    </button>
                    {bien.statut === "archive" && <ArchiveBadge />}
                  </td>
                  <td className="py-2">{BIEN_TYPE_LABELS[bien.type]}</td>
                  <td className="py-2">
                    {bien.adresse}, {bien.ville}
                  </td>
                  <td className="py-2">{bien.statut}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
