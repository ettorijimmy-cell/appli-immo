import { Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { boiteMailDediee, mettreAJourAvecAudit, type Database } from "db";
import { and, eq, isNull } from "drizzle-orm";
import { AuditService } from "../audit/audit.service";
import { RequestContextService } from "../common/request-context";
import { EncryptionService } from "../crypto/encryption.service";
import { DATABASE_CONNECTION } from "../database/database.module";
import { UsersService } from "../users/users.service";
import { BoiteMailIllisibleException } from "./boite-mail-illisible.exception";
import { BoiteMailNonConfigureeException } from "./boite-mail-non-configuree.exception";
import type { ConfigurerBoiteMailDedieeDto } from "./dto/configurer-boite-mail-dediee.dto";

export interface StatutBoiteMailDediee {
  configuree: boolean;
  email: string | null;
}

type BoiteMailDedieeRow = typeof boiteMailDediee.$inferSelect;

/**
 * Module Messagerie (2026-09-16). Une seule ligne active par organisation
 * (index unique partiel, voir packages/db/src/schema/boite-mail-dediee.ts)
 * — configurer() archive l'ancienne avant d'insérer la nouvelle, jamais
 * modifiée en place (historique conservé, même principe que
 * connexion_gmail/GoogleOAuthService.traiterCallback).
 */
@Injectable()
export class BoiteMailDedieeService {
  private readonly logger = new Logger(BoiteMailDedieeService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly encryptionService: EncryptionService,
    private readonly auditService: AuditService,
    private readonly requestContext: RequestContextService,
    private readonly usersService: UsersService
  ) {}

  async configurer(userId: string, dto: ConfigurerBoiteMailDedieeDto): Promise<StatutBoiteMailDediee> {
    const organisationId = await this.resoudreOrganisationId(userId);

    await this.db.transaction(async (tx) => {
      await tx
        .update(boiteMailDediee)
        .set({ archivedAt: new Date() })
        .where(and(eq(boiteMailDediee.organisationId, organisationId), isNull(boiteMailDediee.archivedAt)));

      await tx.insert(boiteMailDediee).values({
        updatedBy: this.requestContext.getUtilisateurId(),
        organisationId,
        email: dto.email,
        motDePasseAppChiffre: this.encryptionService.encrypt(dto.motDePasseApp)
      });
    });

    return { configuree: true, email: dto.email };
  }

  async obtenirStatut(userId: string): Promise<StatutBoiteMailDediee> {
    const organisationId = await this.resoudreOrganisationId(userId);
    const boite = await this.trouverActive(organisationId);
    return boite ? { configuree: true, email: boite.email } : { configuree: false, email: null };
  }

  /**
   * Identifiants en clair pour une connexion IMAP/SMTP réelle — jamais
   * renvoyés au frontend (CLAUDE.md), utilisés uniquement côté serveur au
   * moment de la connexion. Journalise l'accès dans journal_audit
   * uniquement si un utilisateur humain est en contexte (requête HTTP) —
   * un job planifié (ImapSyncJobService) qui déchiffre pour se connecter
   * lui-même n'est pas un accès humain à tracer, même principe que
   * mettreAJourAvecAudit avec un utilisateurId null pour updatedBy.
   *
   * `executeur` : la transaction de l'appelant, s'il en a une (décision
   * 32), pour la lecture seulement. La trace d'audit reste écrite à part :
   * elle doit rester même si cette transaction est annulée.
   */
  async obtenirIdentifiants(
    organisationId: string,
    executeur: Pick<Database, "select"> = this.db
  ): Promise<{ email: string; motDePasseApp: string }> {
    const boite = await this.trouverActive(organisationId, executeur);
    if (!boite) {
      throw new BoiteMailNonConfigureeException(
        "Aucune boîte mail dédiée configurée pour cette organisation — configurez-la depuis Paramètres."
      );
    }
    const utilisateurId = this.requestContext.getUtilisateurId();
    if (utilisateurId) {
      await this.auditService.logAccesDonneeSensible({
        entiteType: "boite_mail_dediee",
        entiteId: boite.id,
        utilisateurId
      });
    }
    return { email: boite.email, motDePasseApp: this.dechiffrerMotDePasse(boite) };
  }

  // La cause technique reste dans les journaux, où elle sert au diagnostic
  // (une clé de chiffrement différente, voir docs/data-dictionary.md,
  // décision ENCRYPTION_KEY dev/prod). Elle ne contient aucun secret.
  private dechiffrerMotDePasse(boite: BoiteMailDedieeRow): string {
    try {
      return this.encryptionService.decrypt(boite.motDePasseAppChiffre);
    } catch (erreur) {
      this.logger.error(
        `Mot de passe de la boîte ${boite.id} indéchiffrable : ${erreur instanceof Error ? erreur.message : String(erreur)}`
      );
      throw new BoiteMailIllisibleException();
    }
  }

  async trouverActive(
    organisationId: string,
    executeur: Pick<Database, "select"> = this.db
  ): Promise<BoiteMailDedieeRow | null> {
    const [boite] = await executeur
      .select()
      .from(boiteMailDediee)
      .where(and(eq(boiteMailDediee.organisationId, organisationId), isNull(boiteMailDediee.archivedAt)))
      .limit(1);
    return boite ?? null;
  }

  // Appelé exclusivement par ImapSyncJobService après un lot importé avec
  // succès — jamais par une requête HTTP, d'où utilisateurId=null explicite
  // (aucun utilisateur n'a "modifié" la config, c'est une progression
  // technique interne).
  async mettreAJourDernierUidSynchronise(boiteId: string, uid: number): Promise<void> {
    await mettreAJourAvecAudit(this.db, boiteMailDediee, boiteId, { dernierUidSynchronise: uid }, null);
  }

  private async resoudreOrganisationId(userId: string): Promise<string> {
    const utilisateur = await this.usersService.findById(userId);
    if (!utilisateur) {
      throw new NotFoundException("Utilisateur introuvable");
    }
    return utilisateur.organisationId;
  }
}
