import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { contact, type Database } from "db";
import { eq } from "drizzle-orm";
import { RequestContextService } from "../common/request-context";
import { CandidatsService } from "../candidats/candidats.service";
import { DATABASE_CONNECTION } from "../database/database.module";
import { GarantsService } from "../garants/garants.service";
import { LocatairesService } from "../locataires/locataires.service";
import { UsersService } from "../users/users.service";
import type { CreateContactDto } from "./dto/create-contact.dto";
import type { UpdateContactDto } from "./dto/update-contact.dto";
import { archiverFiche, exigerNonArchiveePourArchiver, exigerNonArchiveePourModifier, modifierFiche } from "../common/fiche-archivee";
import { desarchiverFiche, exigerArchiveePourDesarchiver, tracerDesarchivage } from "../common/desarchivage";

type ContactRow = typeof contact.$inferSelect;

export interface ContactUnifie {
  // "locataire"/"garant"/"candidat" pour les entités déjà gérées ailleurs
  // (lecture seule ici), sinon le rôle du contact professionnel — pas de
  // valeur "contact" générique, le type EST l'information utile à
  // l'affichage.
  type: "locataire" | "garant" | "candidat" | ContactRow["role"];
  id: string;
  nom: string;
  telephone: string | null;
  email: string | null;
  // Renseigné uniquement pour type === "garant" : un garant n'a pas de
  // fiche autonome, la navigation se fait vers l'onglet Bail de
  // l'appartement (résolution bailId -> appartementId côté frontend,
  // même deep-link que le Module 8).
  bailId?: string;
}

@Injectable()
export class ContactsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly requestContext: RequestContextService,
    private readonly usersService: UsersService,
    private readonly locatairesService: LocatairesService,
    private readonly garantsService: GarantsService,
    private readonly candidatsService: CandidatsService
  ) {}

  async create(userId: string, dto: CreateContactDto) {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new NotFoundException("Utilisateur introuvable");
    }

    const [ligne] = await this.db
      .insert(contact)
      .values({
        updatedBy: this.requestContext.getUtilisateurId(),
        nom: dto.nom,
        typeEntite: dto.typeEntite,
        role: dto.role,
        telephone: dto.telephone,
        email: dto.email,
        notes: dto.notes,
        organisationId: user.organisationId
      })
      .returning();
    if (!ligne) {
      throw new Error("Échec de la création du contact");
    }
    return this.versDto(ligne);
  }

  async findAll() {
    // Mécanisme centralisé (Commit 2, docs/data-dictionary.md) : lu
    // directement depuis le JWT décodé, jamais un lookup UsersService.
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const lignes = await this.db.select().from(contact).where(eq(contact.organisationId, organisationId));
      return lignes.map((ligne) => this.versDto(ligne));
    }
    const lignes = await this.db.select().from(contact);
    return lignes.map((ligne) => this.versDto(ligne));
  }

  // Contrôle d'appartenance (Sous-commit 5a, chantier scoping
  // multi-organisation, 2026-09-18) : même message que "n'existe pas",
  // aucune différence observable — même principe que B1-B6. Skip si
  // organisationId absent (hors contexte HTTP). Réutilise désormais
  // resoudreContactAvecAppartenance() (Priorité 3a, 2026-09-19), partagée
  // avec update()/archive() ci-dessous.
  async findById(id: string) {
    const ligne = await this.resoudreContactAvecAppartenance(id);
    return this.versDto(ligne);
  }

  async update(id: string, dto: UpdateContactDto) {
    // Contrôle d'appartenance AVANT toute écriture (Priorité 3a, Catégorie C,
    // chantier scoping multi-organisation, 2026-09-19).
    exigerNonArchiveePourModifier(await this.resoudreContactAvecAppartenance(id));

    const ligne = await modifierFiche(
      this.db,
      contact,
      id,
      { ...dto },
      this.requestContext.getUtilisateurId(),
      "Contact introuvable"
    );
    return this.versDto(ligne as ContactRow);
  }

  // Désarchivage (commit 10 des petites suites, décisions de Jimmy du
  // 2026-11-29) : 404 d'appartenance → 409 « Cette fiche n'est pas
  // archivée. » → 409 parent archivé (relu en FOR KEY SHARE) → UPDATE
  // conditionnel ; jamais de cascade ; trace dans journal_audit. Voir
  // common/desarchivage.ts.
  async desarchiver(id: string) {
    const ligne = await this.resoudreContactAvecAppartenance(id);
    exigerArchiveePourDesarchiver(ligne);
    const utilisateurId = this.requestContext.getUtilisateurId();
    const desarchive = await this.db.transaction(async (tx) => {
      const resultat = await desarchiverFiche(tx, contact, id, {}, utilisateurId, "Contact introuvable");
      await tracerDesarchivage(tx, "contact", id, utilisateurId, ligne);
      return resultat;
    });
    return this.versDto(desarchive as ContactRow);
  }

  async archive(id: string) {
    // Contrôle d'appartenance AVANT toute écriture (Priorité 3a, Catégorie C,
    // chantier scoping multi-organisation, 2026-09-19).
    exigerNonArchiveePourArchiver(await this.resoudreContactAvecAppartenance(id));

    const ligne = await archiverFiche(
      this.db,
      contact,
      id,
      {},
      this.requestContext.getUtilisateurId(),
      "Contact introuvable"
    );
    return this.versDto(ligne as ContactRow);
  }

  // Écran "Carnet de contacts" : agrège locataires + garants (lecture
  // seule, aucune modification possible depuis cet écran — ils gardent
  // leurs propres écrans de gestion existants) + contacts professionnels.
  // Chaque service source applique déjà son propre scoping par
  // organisation (LocatairesService/GarantsService/ContactsService
  // .findAll()) ; cette méthode ne fait qu'assembler leurs résultats,
  // jamais une deuxième logique de scoping.
  async findAllUnifie(): Promise<ContactUnifie[]> {
    const [locatairesActifs, garantsActifs, contactsActifs, candidatsActifs] = await Promise.all([
      this.locatairesService.findAll(),
      this.garantsService.findAll(),
      this.findAll(),
      this.candidatsService.findAll()
    ]);

    const resultat: ContactUnifie[] = [];
    for (const l of locatairesActifs) {
      if (l.archivedAt !== null) {
        continue;
      }
      resultat.push({
        type: "locataire",
        id: l.id,
        nom: `${l.prenom} ${l.nom}`,
        telephone: l.telephone,
        email: l.email
      });
    }
    for (const g of garantsActifs) {
      if (g.archivedAt !== null) {
        continue;
      }
      resultat.push({
        type: "garant",
        id: g.id,
        // Garantie Visale : prénom null (chantier garants, 2026-11-08),
        // le nom seul est affiché.
        nom: g.prenom ? `${g.prenom} ${g.nom}` : g.nom,
        telephone: g.telephone,
        email: g.email,
        bailId: g.bailId
      });
    }
    for (const c of contactsActifs) {
      if (c.archivedAt !== null) {
        continue;
      }
      resultat.push({
        type: c.role,
        id: c.id,
        nom: c.nom,
        telephone: c.telephone,
        email: c.email
      });
    }
    // Exclut les candidats "converti" : ce candidat existe déjà comme
    // locataire dans la liste ci-dessus une fois converti — l'y retrouver
    // deux fois sous deux types différents serait trompeur pour un
    // sélecteur de destinataire (Module Messagerie, 2026-09-16).
    for (const c of candidatsActifs) {
      if (c.archivedAt !== null || c.statut === "converti") {
        continue;
      }
      resultat.push({
        type: "candidat",
        id: c.id,
        nom: `${c.prenom} ${c.nom}`,
        telephone: c.telephone,
        email: c.email
      });
    }
    return resultat;
  }

  // Contrôle d'appartenance partagé (Sous-commit 5a pour findById(), étendu
  // en Priorité 3a/Catégorie C à update()/archive() — 2026-09-19) : même
  // message que "n'existe pas", aucune différence observable. Skip si
  // organisationId absent (hors contexte HTTP).
  private async resoudreContactAvecAppartenance(id: string): Promise<ContactRow> {
    const [ligne] = await this.db.select().from(contact).where(eq(contact.id, id)).limit(1);
    const organisationId = this.requestContext.getOrganisationId();
    if (!ligne || (organisationId && ligne.organisationId !== organisationId)) {
      throw new NotFoundException("Contact introuvable");
    }
    return ligne;
  }

  private versDto(ligne: ContactRow) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      nom: ligne.nom,
      typeEntite: ligne.typeEntite,
      role: ligne.role,
      telephone: ligne.telephone,
      email: ligne.email,
      notes: ligne.notes,
      organisationId: ligne.organisationId
    };
  }
}
