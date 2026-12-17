import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, Min, MinLength } from "class-validator";
import { DateValide, messageDateInvalide } from "../../common/date-valide.decorator";
import { MontantSaisi, PLAFOND_VALEUR_ACQUISITION_CENTIMES } from "../../common/montant-saisi.decorator";

const BIEN_TYPES = [
  "immeuble",
  "maison",
  "appartement_isole",
  "parking",
  "bureau",
  "local_commercial"
] as const;
const PROPRIETAIRE_TYPES = ["sci", "personne_physique"] as const;
const TYPES_HABITAT = ["collectif", "individuel"] as const;
const REGIMES_JURIDIQUES = ["mono_propriete", "copropriete"] as const;

export class CreateBienDto {
  @IsIn(BIEN_TYPES)
  type!: (typeof BIEN_TYPES)[number];

  @IsIn(PROPRIETAIRE_TYPES)
  proprietaireType!: (typeof PROPRIETAIRE_TYPES)[number];

  // Cohérence avec proprietaireType (requis si 'sci', doit être absent si
  // 'personne_physique') vérifiée dans BienService.create, pas ici — même
  // contrainte que bien_sci_id_coherent en base, message d'erreur clair
  // avant d'atteindre la contrainte SQL.
  @IsOptional()
  @IsUUID()
  sciId?: string;

  // Symétrique de sciId pour proprietaireType='personne_physique' (C6) :
  // fiche du propriétaire, requise dans ce cas, absente si 'sci'. Vérifié
  // dans BienService.create.
  @IsOptional()
  @IsUUID()
  proprietaireId?: string;

  // Anciennes versions du desktop (avant la fiche propriétaire) : le nom
  // seul, à la place de proprietaireId. BienService.create retrouve ou crée
  // la fiche. À retirer avec la colonne bien.nom_proprietaire.
  @IsOptional()
  @IsString()
  @MinLength(1)
  nomProprietaire?: string;

  @IsString()
  @MinLength(1)
  adresse!: string;

  @IsString()
  @MinLength(1)
  codePostal!: string;

  @IsString()
  @MinLength(1)
  ville!: string;

  // Requis uniquement si type='immeuble' (vérifié dans BienService.create —
  // même contrainte que bien_nom_requis_si_immeuble en base). Repli
  // d'affichage bien.nom ?? bien.adresse partout ailleurs dans l'app.
  @IsOptional()
  @IsString()
  @MinLength(1)
  nom?: string;

  @IsOptional()
  @IsInt()
  @Min(1800)
  @Max(2100)
  anneeConstruction?: number;

  @IsOptional()
  @DateValide(messageDateInvalide("date d'acquisition"))
  dateAcquisition?: string;

  // Bornes des montants (petites suites, décision 3) : >= 0. Plafond de
  // la colonne decimal(12,2), plus large que les autres montants.
  @IsOptional()
  @MontantSaisi("valeur d'acquisition", "positif_ou_nul", { plafondCentimes: PLAFOND_VALEUR_ACQUISITION_CENTIMES })
  valeurAcquisition?: string;

  // bien_immeuble_detail — typeHabitat/regimeJuridique requis uniquement si
  // type='immeuble' (vérifié dans BienService.create, même mentions
  // contrat-type que CreateImmeubleDto historiquement). syndic/nbLots/
  // chargesCoproAnnuelles restent facultatifs (pas de mention contrat-type
  // associée).
  @IsOptional()
  @IsIn(TYPES_HABITAT)
  typeHabitat?: (typeof TYPES_HABITAT)[number];

  @IsOptional()
  @IsIn(REGIMES_JURIDIQUES)
  regimeJuridique?: (typeof REGIMES_JURIDIQUES)[number];

  @IsOptional()
  @IsString()
  syndic?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  nbLots?: number;

  @IsOptional()
  @MontantSaisi("charges de copropriété annuelles", "positif_ou_nul")
  chargesCoproAnnuelles?: string;
}
