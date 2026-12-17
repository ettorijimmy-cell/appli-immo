// Décision 11 de Jimmy (2026-12-14, défaut C2 de l'audit) : la position GPS
// des photos d'origine est effacée à l'envoi ; la date de prise de vue est
// conservée (valeur de preuve de la photo).
//
// Sans ré-encodage ni nouvelle dépendance : les pixels et la taille du
// fichier restent identiques, seules les métadonnées de position sont
// effacées (remplacées par des zéros). Ré-encoder (sharp) changerait la
// photo conservée comme preuve. Appliqué à chaque envoi de document
// (DocumentsService : création et remplacement, desktop et téléphone) et
// à la pièce justificative d'un remboursement ; les photos déjà stockées
// ne sont pas touchées.
//
// Ce qui est effacé, dans une photo JPEG :
// - EXIF : l'entrée GPSInfo (0x8825) est retirée du répertoire IFD0 et tout
//   le répertoire GPS (entrées et valeurs) est mis à zéro. Les autres
//   répertoires, dont la date de prise de vue (DateTimeOriginal, sous-IFD
//   Exif), ne bougent pas ;
// - XMP : un paquet XMP qui mentionne une position (« GPS ») est neutralisé
//   en entier (segment changé en commentaire JPEG vide de contenu). La date
//   reste dans l'EXIF.
// Un EXIF illisible (structure hors limites) est neutralisé en entier de la
// même façon : jamais une position laissée faute d'avoir su la lire.
//
// Autres formats (PNG, PDF, HEIC…) : rendus tels quels. Les photos des
// états des lieux reçues jusqu'ici sont en JPEG (base de dev) ; ce qu'envoie
// un iPhone reste à vérifier (docs/backlog.md, défaut C2).

const MARQUEUR_COM = 0xfe;
const MARQUEUR_APP1 = 0xe1;
const MARQUEUR_SOS = 0xda;
const MARQUEUR_EOI = 0xd9;
const ENTETE_EXIF = Buffer.from("Exif\0\0", "latin1");
const ENTETE_XMP = Buffer.from("http://ns.adobe.com/xap/1.0/\0", "latin1");
const ENTETE_XMP_ETENDU = Buffer.from("http://ns.adobe.com/xmp/extension/\0", "latin1");
const TAG_GPS_INFO = 0x8825;
// Taille en octets d'une valeur, par type TIFF (1 à 12).
const TAILLE_TYPE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

export function estJpeg(contenu: Buffer): boolean {
  return contenu.length >= 3 && contenu[0] === 0xff && contenu[1] === 0xd8 && contenu[2] === 0xff;
}

/**
 * Copie de `contenu` sans position GPS (JPEG), ou `contenu` lui-même pour
 * tout autre format. Jamais de modification du tampon reçu.
 */
export function retirerPositionGps(contenu: Buffer): Buffer {
  if (!estJpeg(contenu)) {
    return contenu;
  }
  const copie = Buffer.from(contenu);
  let position = 2;
  while (position + 4 <= copie.length) {
    if (copie[position] !== 0xff) {
      break;
    }
    const marqueur = copie[position + 1] as number;
    if (marqueur === 0xff) {
      position += 1;
      continue;
    }
    if (marqueur === MARQUEUR_SOS || marqueur === MARQUEUR_EOI) {
      break;
    }
    if ((marqueur >= 0xd0 && marqueur <= 0xd7) || marqueur === 0x01) {
      position += 2;
      continue;
    }
    const longueur = copie.readUInt16BE(position + 2);
    const debut = position + 4;
    const fin = position + 2 + longueur;
    if (longueur < 2 || fin > copie.length) {
      break;
    }
    if (marqueur === MARQUEUR_APP1) {
      const contenuSegment = copie.subarray(debut, fin);
      if (commencePar(contenuSegment, ENTETE_EXIF)) {
        if (!retirerGpsExif(copie, debut + ENTETE_EXIF.length, fin)) {
          neutraliserSegment(copie, position, debut, fin);
        }
      } else if (
        (commencePar(contenuSegment, ENTETE_XMP) || commencePar(contenuSegment, ENTETE_XMP_ETENDU)) &&
        contenuSegment.includes("GPS", 0, "latin1")
      ) {
        neutraliserSegment(copie, position, debut, fin);
      }
    }
    position = fin;
  }
  return copie;
}

function commencePar(tampon: Buffer, entete: Buffer): boolean {
  return tampon.length >= entete.length && tampon.subarray(0, entete.length).equals(entete);
}

// Segment changé en commentaire JPEG (COM) rempli de zéros : même longueur,
// ignoré par tout lecteur.
function neutraliserSegment(copie: Buffer, position: number, debut: number, fin: number): void {
  copie[position + 1] = MARQUEUR_COM;
  copie.fill(0, debut, fin);
}

// Retire la position de l'EXIF commençant (en-tête TIFF) à `tiff`, borné par
// `fin`. Faux si la structure est illisible (l'appelant neutralise alors le
// segment entier).
function retirerGpsExif(copie: Buffer, tiff: number, fin: number): boolean {
  const lecteur = creerLecteur(copie, tiff, fin);
  if (lecteur === null) {
    return false;
  }
  const ifd0 = lecteur.u32(4);
  if (ifd0 === null) {
    return false;
  }
  const nombre = lecteur.u16(ifd0);
  if (nombre === null || !lecteur.dansLimites(ifd0 + 2, nombre * 12 + 4)) {
    return false;
  }
  for (let index = 0; index < nombre; index += 1) {
    const entree = ifd0 + 2 + index * 12;
    if (lecteur.u16(entree) !== TAG_GPS_INFO) {
      continue;
    }
    const ifdGps = lecteur.u32(entree + 8);
    if (ifdGps === null || !effacerIfd(lecteur, ifdGps)) {
      return false;
    }
    // Entrée retirée d'IFD0 : les suivantes et le pointeur vers l'IFD
    // suivant remontent de 12 octets, les 12 derniers sont mis à zéro.
    const finEntrees = ifd0 + 2 + nombre * 12 + 4;
    copie.copyWithin(tiff + entree, tiff + entree + 12, tiff + finEntrees);
    copie.fill(0, tiff + finEntrees - 12, tiff + finEntrees);
    lecteur.ecrireU16(ifd0, nombre - 1);
    return true;
  }
  return true;
}

// Met à zéro un répertoire (entrées, valeurs hors entrée, pointeur suivant).
function effacerIfd(lecteur: Lecteur, ifd: number): boolean {
  const nombre = lecteur.u16(ifd);
  if (nombre === null || !lecteur.dansLimites(ifd + 2, nombre * 12 + 4)) {
    return false;
  }
  for (let index = 0; index < nombre; index += 1) {
    const entree = ifd + 2 + index * 12;
    const type = lecteur.u16(entree + 2);
    const compte = lecteur.u32(entree + 4);
    if (type === null || compte === null) {
      return false;
    }
    const taille = (TAILLE_TYPE[type] ?? 0) * compte;
    if (taille > 4) {
      const decalage = lecteur.u32(entree + 8);
      if (decalage === null || !lecteur.dansLimites(decalage, taille)) {
        return false;
      }
      lecteur.zero(decalage, taille);
    }
  }
  lecteur.zero(ifd, 2 + nombre * 12 + 4);
  return true;
}

interface Lecteur {
  u16(decalage: number): number | null;
  u32(decalage: number): number | null;
  ecrireU16(decalage: number, valeur: number): void;
  dansLimites(decalage: number, taille: number): boolean;
  zero(decalage: number, taille: number): void;
}

// Décalages relatifs à l'en-tête TIFF, ordre des octets de l'EXIF (II ou MM).
function creerLecteur(copie: Buffer, tiff: number, fin: number): Lecteur | null {
  if (tiff + 8 > fin) {
    return null;
  }
  const ordre = copie.toString("latin1", tiff, tiff + 2);
  if (ordre !== "II" && ordre !== "MM") {
    return null;
  }
  const petitBoutiste = ordre === "II";
  const dansLimites = (decalage: number, taille: number): boolean =>
    decalage >= 0 && taille >= 0 && tiff + decalage + taille <= fin;
  const lecteur: Lecteur = {
    dansLimites,
    u16: (decalage) =>
      dansLimites(decalage, 2) ? (petitBoutiste ? copie.readUInt16LE(tiff + decalage) : copie.readUInt16BE(tiff + decalage)) : null,
    u32: (decalage) =>
      dansLimites(decalage, 4) ? (petitBoutiste ? copie.readUInt32LE(tiff + decalage) : copie.readUInt32BE(tiff + decalage)) : null,
    ecrireU16: (decalage, valeur) => {
      if (petitBoutiste) {
        copie.writeUInt16LE(valeur, tiff + decalage);
      } else {
        copie.writeUInt16BE(valeur, tiff + decalage);
      }
    },
    zero: (decalage, taille) => {
      copie.fill(0, tiff + decalage, tiff + decalage + taille);
    }
  };
  return lecteur.u16(2) === 42 ? lecteur : null;
}
