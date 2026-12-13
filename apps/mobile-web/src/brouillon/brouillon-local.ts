import {
  brouillonDuFormat,
  brouillonUtilisable,
  cleBrouillon,
  envoisDansLOrdre,
  indexDeReprise,
  nouveauBrouillon,
  photoUtilisable,
  sansCle,
  seulementSiUtile,
  type Attente,
  type BrouillonEtatDesLieux,
  type Conflit,
  type EnvoiEnAttente,
  type IdentiteBrouillon,
  type ModeSaisie,
  type NouvellePhoto,
  type PhotoEnAttente,
  type RefusEnvoi
} from "./brouillon";

export interface StockageBrouillons {
  lire(cle: string): Promise<unknown>;
  lireTous(): Promise<unknown[]>;
  ecrire(brouillon: BrouillonEtatDesLieux): Promise<void>;
  effacer(cle: string): Promise<void>;
  ajouterPhoto(photo: PhotoEnAttente): Promise<void>;
  photosDe(cle: string): Promise<unknown[]>;
  retirerPhoto(identifiantClient: string): Promise<void>;
  compterPhotos(): Promise<number>;
  // Photos d'un brouillon, comptées sans relire les fichiers.
  compterPhotosDe(cle: string): Promise<number>;
}

export type NouvelEnvoi = Pick<EnvoiEnAttente, "cleEtape" | "titre" | "ordre" | "chemin" | "corps"> & {
  base?: string | null;
};

// Début d'une lecture des données du serveur, à passer ensuite à
// rapprocher. Une acceptation est toujours datée STRICTEMENT après le
// dernier début de lecture (instantAcceptation) : à la milliseconde près,
// l'ordre réel (lecture puis acceptation, ou l'inverse) est respecté.
// Réciproquement, un début de lecture n'est jamais daté avant la dernière
// acceptation (une saisie est périmée pour une lecture si son acceptation
// est STRICTEMENT postérieure au début de celle-ci).
let dernierDebutLectureMs = 0;
let derniereAcceptationMs = 0;

export function debutDeLecture(): Date {
  dernierDebutLectureMs = Math.max(Date.now(), derniereAcceptationMs);
  return new Date(dernierDebutLectureMs);
}

function instantAcceptation(maintenant: Date): string {
  derniereAcceptationMs = Math.max(maintenant.getTime(), dernierDebutLectureMs + 1);
  return new Date(derniereAcceptationMs).toISOString();
}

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

  private photos: PhotoEnAttente[];

  private constructor(
    private readonly stockage: StockageBrouillons,
    private readonly identite: IdentiteBrouillon,
    private readonly maintenant: () => Date,
    initial: BrouillonEtatDesLieux | null,
    photos: PhotoEnAttente[]
  ) {
    this.courant = initial;
    this.indexCourant = initial?.indexEtape ?? 0;
    this.photos = photos;
  }

  static async ouvrir(
    stockage: StockageBrouillons,
    identite: IdentiteBrouillon,
    maintenant: () => Date = () => new Date()
  ): Promise<BrouillonLocal> {
    const cle = cleBrouillon(identite.utilisateurId, identite.etatDesLieuxId);
    const lu = await stockage.lire(cle);
    const photos = (await stockage.photosDe(cle))
      .filter((p): p is PhotoEnAttente => photoUtilisable(p, cle))
      .sort((a, b) => a.priseLe.localeCompare(b.priseLe));
    return new BrouillonLocal(stockage, identite, maintenant, brouillonUtilisable(lu, identite) ? lu : null, photos);
  }

  // Étapes et photos en attente sur ce téléphone, tous comptes confondus
  // (avertissement à l'écran de connexion : le compte n'est pas encore
  // connu).
  static async compterEnvoisEnAttente(stockage: StockageBrouillons): Promise<Attente> {
    const tous = await stockage.lireTous();
    return {
      etapes: tous.filter(brouillonDuFormat).reduce((total, b) => total + Object.keys(b.envois).length, 0),
      photos: await stockage.compterPhotos()
    };
  }

  // Vrai si la dernière écriture dans le téléphone a échoué (stockage plein,
  // navigation privée…) : la saisie n'est alors gardée qu'en mémoire.
  get ecritureEnEchec(): boolean {
    return this.enEchec;
  }

  get nombreEnAttente(): number {
    const { etapes, photos } = this.attente;
    return etapes + photos;
  }

  get attente(): Attente {
    return { etapes: this.courant ? Object.keys(this.courant.envois).length : 0, photos: this.photos.length };
  }

  // Photo prise sur le téléphone : écrite dans le téléphone AVANT tout
  // envoi. Une écriture impossible (espace plein) est rendue à l'appelant,
  // qui tente alors l'envoi direct.
  async garderPhoto(nouvelle: NouvellePhoto): Promise<PhotoEnAttente> {
    const photo: PhotoEnAttente = {
      ...nouvelle,
      cle: cleBrouillon(this.identite.utilisateurId, this.identite.etatDesLieuxId),
      etatDesLieuxId: this.identite.etatDesLieuxId,
      priseLe: this.horodatage()
    };
    await this.stockage.ajouterPhoto(photo);
    this.photos = [...this.photos, photo];
    this.prevenir();
    return photo;
  }

  photosEnAttente(): PhotoEnAttente[] {
    return this.photos;
  }

  // Le serveur a la photo : elle quitte le téléphone. Un effacement local
  // manqué n'a pas de conséquence : renvoyée à la prochaine ouverture, le
  // serveur rend le même document (identifiant client).
  async photoAcceptee(photo: PhotoEnAttente): Promise<void> {
    await this.abandonnerPhoto(photo);
  }

  // Photo refusée par le serveur à l'envoi direct : l'utilisateur en est
  // averti à l'écran (comme avant le brouillon), elle n'est pas gardée.
  async abandonnerPhoto(photo: PhotoEnAttente): Promise<void> {
    this.photos = this.photos.filter((p) => p.identifiantClient !== photo.identifiantClient);
    this.prevenir();
    try {
      await this.stockage.retirerPhoto(photo.identifiantClient);
    } catch {
      // voir ci-dessus
    }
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

  // baseServeur : empreinte des données du serveur affichées quand la
  // saisie commence. Une saisie existante garde la base de sa création ;
  // reprise après un envoi accepté (données pas encore relues), elle
  // prendra celle du prochain rapprochement.
  enregistrerSaisie(cleEtape: string, mode: ModeSaisie, etat: unknown, baseServeur: string | null = null): void {
    const fiche = this.fiche();
    const existante = fiche.saisies[cleEtape];
    const base = existante ? (existante.acceptee ? null : existante.base) : baseServeur;
    this.remplacer({
      ...fiche,
      indexEtape: this.indexCourant,
      saisies: {
        ...fiche.saisies,
        [cleEtape]: {
          mode,
          etat,
          enregistreeLe: this.horodatage(),
          revision: fiche.prochaineRevision,
          acceptee: false,
          base,
          ...(existante?.accepteeLe !== undefined ? { accepteeLe: existante.accepteeLe } : {})
        }
      },
      prochaineRevision: fiche.prochaineRevision + 1
    });
  }

  get conflits(): Conflit[] {
    return Object.values(this.courant?.conflits ?? {});
  }

  enConflit(cleEtape: string): boolean {
    return this.courant?.conflits[cleEtape] !== undefined;
  }

  // Les données du serveur viennent d'être relues (ouverture, rechargement
  // après un envoi, avant un vidage de la file). Pour chaque étape du
  // parcours :
  // - une saisie acceptée est oubliée (le serveur l'a) ;
  // - une base inconnue prend l'empreinte actuelle ;
  // - une base différente de l'empreinte actuelle : l'étape a été modifiée
  //   ailleurs depuis, conflit (décision 13, jamais d'écrasement
  //   silencieux).
  // modeActuel (phase lue sur le serveur) : une saisie d'une autre phase,
  // jamais mise en file, ne peut plus partir ; elle est signalée, jamais
  // effacée sans le choix de l'utilisateur.
  //
  // lectureCommenceeLe : heure où la lecture de ces données a commencé.
  // Une étape dont un envoi a été accepté depuis n'est pas jugée sur ces
  // données, qui ne l'ont pas (voir SaisieEtape.accepteeLe). Absente :
  // données tenues pour postérieures à tout envoi accepté.
  rapprocher(
    serveurLu: ReadonlyMap<string, { empreinte: string; titre: string }>,
    modeActuel?: ModeSaisie,
    lectureCommenceeLe?: Date
  ): void {
    if (!this.courant) {
      return;
    }
    const perimeePour = (cle: string): boolean => {
      const accepteeLe = this.courant?.saisies[cle]?.accepteeLe;
      return (
        lectureCommenceeLe !== undefined &&
        accepteeLe !== undefined &&
        new Date(accepteeLe).getTime() > lectureCommenceeLe.getTime()
      );
    };
    const serveur = new Map([...serveurLu].filter(([cle]) => !perimeePour(cle)));
    const saisies = Object.fromEntries(
      Object.entries(this.courant.saisies)
        .filter(([cle, s]) => !s.acceptee || perimeePour(cle))
        .map(([cle, s]) => [cle, s.base === null && serveur.has(cle) ? { ...s, base: serveur.get(cle)!.empreinte } : s])
    );
    const envois = Object.fromEntries(
      Object.entries(this.courant.envois).map(([cle, e]) => [
        cle,
        e.base === null && serveur.has(cle) ? { ...e, base: saisies[cle]?.base ?? serveur.get(cle)!.empreinte } : e
      ])
    );
    const conflits: Record<string, Conflit> = { ...this.courant.conflits };
    for (const [cle, actuel] of serveur) {
      const base = saisies[cle]?.base ?? envois[cle]?.base ?? null;
      if (conflits[cle] !== undefined) {
        continue;
      }
      const saisie = saisies[cle];
      if (modeActuel !== undefined && saisie && saisie.mode !== modeActuel && envois[cle] === undefined) {
        conflits[cle] = { cleEtape: cle, titre: actuel.titre, empreinteServeur: actuel.empreinte, phaseDepassee: saisie.mode };
      } else if (base !== null && base !== actuel.empreinte) {
        conflits[cle] = { cleEtape: cle, titre: actuel.titre, empreinteServeur: actuel.empreinte };
      }
    }
    this.remplacer(seulementSiUtile({ ...this.courant, saisies, envois, conflits }));
  }

  // Avant d'envoyer une étape, contre les dernières données connues du
  // serveur (sans réseau) : la saisie (ou, sans saisie, l'écran affiché,
  // baseEcran) part-elle de la version actuelle ? Sinon conflit, rien ne
  // doit partir. Une saisie déjà acceptée n'est pas vérifiée : le serveur
  // a notre version, les données relues peuvent ne pas l'avoir encore.
  verifierAvantEnvoi(cleEtape: string, titre: string, baseEcran: string, empreinteActuelle: string): boolean {
    if (this.courant?.conflits[cleEtape]) {
      return true;
    }
    const saisie = this.courant?.saisies[cleEtape];
    if (saisie?.acceptee) {
      return false;
    }
    const base = saisie ? saisie.base : (this.courant?.envois[cleEtape]?.base ?? baseEcran);
    if (base === null || base === empreinteActuelle) {
      return false;
    }
    const fiche = this.fiche();
    this.remplacer({
      ...fiche,
      conflits: { ...fiche.conflits, [cleEtape]: { cleEtape, titre, empreinteServeur: empreinteActuelle } }
    });
    return true;
  }

  // Choix « Garder ma saisie » : elle repart de la version actuelle du
  // serveur et sera envoyée (elle remplacera celle-ci).
  garderMaSaisie(cleEtape: string): void {
    const conflit = this.courant?.conflits[cleEtape];
    if (!this.courant || !conflit) {
      return;
    }
    const saisie = this.courant.saisies[cleEtape];
    const envoi = this.courant.envois[cleEtape];
    this.remplacer({
      ...this.courant,
      saisies: saisie ? { ...this.courant.saisies, [cleEtape]: { ...saisie, base: conflit.empreinteServeur } } : this.courant.saisies,
      envois: envoi ? { ...this.courant.envois, [cleEtape]: { ...envoi, base: conflit.empreinteServeur } } : this.courant.envois,
      conflits: sansCle(this.courant.conflits, cleEtape)
    });
  }

  // Choix « Reprendre la version enregistrée » : la saisie du téléphone
  // pour cette étape est abandonnée (choix explicite de l'utilisateur).
  reprendreVersionServeur(cleEtape: string): void {
    if (!this.courant?.conflits[cleEtape]) {
      return;
    }
    this.remplacer(
      seulementSiUtile({
        ...this.courant,
        saisies: sansCle(this.courant.saisies, cleEtape),
        envois: sansCle(this.courant.envois, cleEtape),
        conflits: sansCle(this.courant.conflits, cleEtape),
        refus: this.courant.refus?.cleEtape === cleEtape ? null : this.courant.refus
      })
    );
  }

  // Abandon, par l'utilisateur, de l'élément refusé par le serveur (étape
  // ou photo) : il quitte le téléphone et la file repart.
  async abandonnerElementRefuse(): Promise<void> {
    const refus = this.courant?.refus;
    if (!this.courant || !refus) {
      return;
    }
    const photo = this.photos.find((p) => `photo:${p.identifiantClient}` === refus.cleEtape);
    if (photo) {
      await this.abandonnerPhoto(photo);
    }
    if (!this.courant) {
      return;
    }
    this.remplacer(
      seulementSiUtile({
        ...this.courant,
        saisies: sansCle(this.courant.saisies, refus.cleEtape),
        envois: sansCle(this.courant.envois, refus.cleEtape),
        refus: null
      })
    );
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
        saisies: saisie
          ? {
              ...this.courant.saisies,
              [cleEtape]: { ...saisie, acceptee: true, accepteeLe: instantAcceptation(this.maintenant()) }
            }
          : this.courant.saisies,
        envois: sansCle(this.courant.envois, cleEtape)
      })
    );
  }

  // Étape gardée pour un envoi différé. Une même étape remise en file
  // remplace la précédente : seule la dernière version part. Sa base est
  // celle de la saisie s'il y en a une (sinon celle donnée ici).
  mettreEnFile(envoi: NouvelEnvoi): void {
    const fiche = this.fiche();
    const saisie = fiche.saisies[envoi.cleEtape];
    this.remplacer({
      ...fiche,
      indexEtape: this.indexCourant,
      envois: {
        ...fiche.envois,
        [envoi.cleEtape]: {
          cleEtape: envoi.cleEtape,
          titre: envoi.titre,
          ordre: envoi.ordre,
          chemin: envoi.chemin,
          corps: envoi.corps,
          revisionSaisie: saisie?.revision ?? null,
          misEnFileLe: this.horodatage(),
          // Saisie déjà acceptée : le serveur a cette version, sa base
          // d'origine n'est plus la bonne ; relevée au prochain
          // rapprochement.
          base: saisie ? (saisie.acceptee ? null : saisie.base) : (envoi.base ?? null)
        }
      },
      refus: fiche.refus?.cleEtape === envoi.cleEtape ? null : fiche.refus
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
          ? {
              ...this.courant.saisies,
              [envoi.cleEtape]: { ...saisie, acceptee: true, accepteeLe: instantAcceptation(this.maintenant()) }
            }
          : this.courant.saisies
      })
    );
  }

  // Une photo refusée peut l'être sans aucune saisie en cours : la fiche
  // est alors créée pour garder le refus.
  marquerRefus(envoi: Pick<EnvoiEnAttente, "cleEtape" | "titre">, message: string): void {
    this.remplacer({ ...this.fiche(), refus: { cleEtape: envoi.cleEtape, titre: envoi.titre, message } });
  }

  leverRefus(): void {
    if (this.courant?.refus) {
      this.remplacer(seulementSiUtile({ ...this.courant, refus: null }));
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

  private fiche(): BrouillonEtatDesLieux {
    return this.courant ?? nouveauBrouillon(this.identite, this.indexCourant, this.horodatage());
  }

  private horodatage(): string {
    return this.maintenant().toISOString();
  }

  private remplacer(suivant: BrouillonEtatDesLieux | null): void {
    this.courant = suivant ? { ...suivant, misAJourLe: this.horodatage() } : null;
    this.persister();
    this.prevenir();
  }

  private prevenir(): void {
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
