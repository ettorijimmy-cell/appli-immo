import {
  brouillonDuFormat,
  brouillonUtilisable,
  cleBrouillon,
  envoisDansLOrdre,
  indexDeReprise,
  nouveauBrouillon,
  sansCle,
  seulementSiUtile,
  type BrouillonEtatDesLieux,
  type EnvoiEnAttente,
  type IdentiteBrouillon,
  type ModeSaisie,
  type RefusEnvoi
} from "./brouillon";

export interface StockageBrouillons {
  lire(cle: string): Promise<unknown>;
  lireTous(): Promise<unknown[]>;
  ecrire(brouillon: BrouillonEtatDesLieux): Promise<void>;
  effacer(cle: string): Promise<void>;
}

export type NouvelEnvoi = Pick<EnvoiEnAttente, "cleEtape" | "titre" | "ordre" | "chemin" | "corps">;

// Brouillon d'un état des lieux pour un compte, tenu en mémoire et recopié
// dans le téléphone à chaque changement. Les écritures partent l'une après
// l'autre, dans l'ordre des changements : la dernière saisie gagne
// toujours.
export class BrouillonLocal {
  private courant: BrouillonEtatDesLieux | null;
  private indexCourant: number;
  private ecritures: Promise<void> = Promise.resolve();
  private enEchec = false;
  private readonly abonnes = new Set<() => void>();

  private constructor(
    private readonly stockage: StockageBrouillons,
    private readonly identite: IdentiteBrouillon,
    private readonly maintenant: () => Date,
    initial: BrouillonEtatDesLieux | null
  ) {
    this.courant = initial;
    this.indexCourant = initial?.indexEtape ?? 0;
  }

  static async ouvrir(
    stockage: StockageBrouillons,
    identite: IdentiteBrouillon,
    maintenant: () => Date = () => new Date()
  ): Promise<BrouillonLocal> {
    const lu = await stockage.lire(cleBrouillon(identite.utilisateurId, identite.etatDesLieuxId));
    return new BrouillonLocal(stockage, identite, maintenant, brouillonUtilisable(lu, identite) ? lu : null);
  }

  // Envois d'étape en attente sur ce téléphone, tous comptes confondus
  // (avertissement à l'écran de connexion : le compte n'est pas encore
  // connu).
  static async compterEnvoisEnAttente(stockage: StockageBrouillons): Promise<number> {
    const tous = await stockage.lireTous();
    return tous.filter(brouillonDuFormat).reduce((total, b) => total + Object.keys(b.envois).length, 0);
  }

  // Vrai si la dernière écriture dans le téléphone a échoué (stockage plein,
  // navigation privée…) : la saisie n'est alors gardée qu'en mémoire.
  get ecritureEnEchec(): boolean {
    return this.enEchec;
  }

  get nombreEnAttente(): number {
    return this.courant ? Object.keys(this.courant.envois).length : 0;
  }

  get refus(): RefusEnvoi | null {
    return this.courant?.refus ?? null;
  }

  abonner(abonne: () => void): () => void {
    this.abonnes.add(abonne);
    return () => {
      this.abonnes.delete(abonne);
    };
  }

  indexDeReprise(nombreEtapes: number): number {
    return indexDeReprise(this.courant, nombreEtapes);
  }

  saisie(cleEtape: string, mode: ModeSaisie): unknown {
    const saisie = this.courant?.saisies[cleEtape];
    return saisie && saisie.mode === mode ? saisie.etat : undefined;
  }

  enregistrerSaisie(cleEtape: string, mode: ModeSaisie, etat: unknown): void {
    const base = this.base();
    this.remplacer({
      ...base,
      indexEtape: this.indexCourant,
      saisies: {
        ...base.saisies,
        [cleEtape]: { mode, etat, enregistreeLe: this.horodatage(), revision: base.prochaineRevision, acceptee: false }
      },
      prochaineRevision: base.prochaineRevision + 1
    });
  }

  // Appelé quand le serveur a accepté l'étape envoyée directement : sa
  // saisie est marquée acceptée, TOUJOURS, même si elle a changé pendant
  // l'envoi (l'écran est quitté et repart des données du serveur, comme
  // avant le brouillon) ; elle est oubliée au rechargement suivant.
  confirmerEtape(cleEtape: string): void {
    const saisie = this.courant?.saisies[cleEtape];
    if (!this.courant || (!saisie && !this.courant.envois[cleEtape])) {
      return;
    }
    this.remplacer(
      seulementSiUtile({
        ...this.courant,
        saisies: saisie ? { ...this.courant.saisies, [cleEtape]: { ...saisie, acceptee: true } } : this.courant.saisies,
        envois: sansCle(this.courant.envois, cleEtape)
      })
    );
  }

  // Les données du serveur viennent d'être relues : elles contiennent tout
  // ce qu'il a accepté, les saisies acceptées n'ont plus à être gardées.
  oublierSaisiesAcceptees(): void {
    if (!this.courant || !Object.values(this.courant.saisies).some((s) => s.acceptee)) {
      return;
    }
    this.remplacer(
      seulementSiUtile({
        ...this.courant,
        saisies: Object.fromEntries(Object.entries(this.courant.saisies).filter(([, s]) => !s.acceptee))
      })
    );
  }

  // Étape gardée pour un envoi différé. Une même étape remise en file
  // remplace la précédente : seule la dernière version part.
  mettreEnFile(envoi: NouvelEnvoi): void {
    const base = this.base();
    this.remplacer({
      ...base,
      indexEtape: this.indexCourant,
      envois: {
        ...base.envois,
        [envoi.cleEtape]: {
          ...envoi,
          revisionSaisie: base.saisies[envoi.cleEtape]?.revision ?? null,
          misEnFileLe: this.horodatage()
        }
      },
      refus: base.refus?.cleEtape === envoi.cleEtape ? null : base.refus
    });
  }

  envoisEnAttente(): EnvoiEnAttente[] {
    return envoisDansLOrdre(this.courant);
  }

  // Le serveur a accepté un envoi différé. Il ne sort de la file que s'il
  // n'a pas été remplacé entre-temps ; la saisie n'est marquée acceptée
  // que si elle n'a pas changé depuis sa mise en file.
  envoiAccepte(envoi: EnvoiEnAttente): void {
    if (!this.courant || this.courant.envois[envoi.cleEtape] !== envoi) {
      return;
    }
    const saisie = this.courant.saisies[envoi.cleEtape];
    const saisieInchangee = saisie !== undefined && saisie.revision === envoi.revisionSaisie;
    this.remplacer(
      seulementSiUtile({
        ...this.courant,
        envois: sansCle(this.courant.envois, envoi.cleEtape),
        saisies: saisieInchangee
          ? { ...this.courant.saisies, [envoi.cleEtape]: { ...saisie, acceptee: true } }
          : this.courant.saisies
      })
    );
  }

  marquerRefus(envoi: EnvoiEnAttente, message: string): void {
    if (!this.courant) {
      return;
    }
    this.remplacer({ ...this.courant, refus: { cleEtape: envoi.cleEtape, titre: envoi.titre, message } });
  }

  leverRefus(): void {
    if (this.courant?.refus) {
      this.remplacer({ ...this.courant, refus: null });
    }
  }

  allerA(index: number): void {
    this.indexCourant = index;
    if (this.courant && this.courant.indexEtape !== index) {
      this.remplacer({ ...this.courant, indexEtape: index });
    }
  }

  attendreEcritures(): Promise<void> {
    return this.ecritures;
  }

  private base(): BrouillonEtatDesLieux {
    return this.courant ?? nouveauBrouillon(this.identite, this.indexCourant, this.horodatage());
  }

  private horodatage(): string {
    return this.maintenant().toISOString();
  }

  private remplacer(suivant: BrouillonEtatDesLieux | null): void {
    this.courant = suivant ? { ...suivant, misAJourLe: this.horodatage() } : null;
    this.persister();
    for (const abonne of this.abonnes) {
      abonne();
    }
  }

  private persister(): void {
    const instantane = this.courant;
    const cle = cleBrouillon(this.identite.utilisateurId, this.identite.etatDesLieuxId);
    this.ecritures = this.ecritures.then(async () => {
      try {
        if (instantane) {
          await this.stockage.ecrire(instantane);
        } else {
          await this.stockage.effacer(cle);
        }
        this.enEchec = false;
      } catch {
        this.enEchec = true;
      }
    });
  }
}
