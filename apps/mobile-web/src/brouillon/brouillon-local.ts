import {
  avecSaisie,
  brouillonUtilisable,
  cleBrouillon,
  indexDeReprise,
  sansSaisie,
  type BrouillonEtatDesLieux,
  type IdentiteBrouillon,
  type ModeSaisie
} from "./brouillon";

export interface StockageBrouillons {
  lire(cle: string): Promise<unknown>;
  ecrire(brouillon: BrouillonEtatDesLieux): Promise<void>;
  effacer(cle: string): Promise<void>;
}

// Jeton opaque d'une saisie à un instant donné : la confirmation par le
// serveur ne retire la saisie que si elle n'a pas changé depuis l'envoi.
export type InstantaneSaisie = unknown;

// Brouillon d'un état des lieux pour un compte, tenu en mémoire et recopié
// dans le téléphone à chaque changement. Les écritures partent l'une après
// l'autre, dans l'ordre des changements : la dernière saisie gagne
// toujours.
export class BrouillonLocal {
  private courant: BrouillonEtatDesLieux | null;
  private indexCourant: number;
  private ecritures: Promise<void> = Promise.resolve();
  private enEchec = false;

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

  // Vrai si la dernière écriture dans le téléphone a échoué (stockage plein,
  // navigation privée…) : la saisie n'est alors gardée qu'en mémoire.
  get ecritureEnEchec(): boolean {
    return this.enEchec;
  }

  indexDeReprise(nombreEtapes: number): number {
    return indexDeReprise(this.courant, nombreEtapes);
  }

  saisie(cleEtape: string, mode: ModeSaisie): unknown {
    const saisie = this.courant?.saisies[cleEtape];
    return saisie && saisie.mode === mode ? saisie.etat : undefined;
  }

  instantane(cleEtape: string): InstantaneSaisie {
    return this.courant?.saisies[cleEtape];
  }

  enregistrerSaisie(cleEtape: string, mode: ModeSaisie, etat: unknown): void {
    this.courant = avecSaisie(this.courant, this.identite, this.indexCourant, cleEtape, {
      mode,
      etat,
      enregistreeLe: this.maintenant().toISOString()
    });
    this.persister();
  }

  // Appelé quand le serveur a accepté l'étape. Ne retire la saisie que si
  // c'est bien celle qui a été envoyée (pas une frappe arrivée entre-temps).
  confirmerEtape(cleEtape: string, envoyee: InstantaneSaisie): void {
    if (!this.courant || envoyee === undefined || this.courant.saisies[cleEtape] !== envoyee) {
      return;
    }
    this.courant = sansSaisie(this.courant, cleEtape);
    this.persister();
  }

  allerA(index: number): void {
    this.indexCourant = index;
    if (this.courant && this.courant.indexEtape !== index) {
      this.courant = { ...this.courant, indexEtape: index };
      this.persister();
    }
  }

  attendreEcritures(): Promise<void> {
    return this.ecritures;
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
