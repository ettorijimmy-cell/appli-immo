import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { retirerPositionGps } from "./retirer-position-gps";

// Décision 11 de Jimmy (défaut C2 de l'audit du 2026-12-14) : position GPS
// effacée des photos d'origine à l'envoi, date de prise de vue conservée.

const DATE_PRISE_DE_VUE = "2026:12:17 10:45:00";

// Vraie photo JPEG dont l'EXIF (IFD0, sous-IFD Exif avec la date de prise
// de vue, IFD GPS) est écrit par libvips, comme celui d'un appareil photo.
async function photoAvecGps(): Promise<Buffer> {
  return sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 100, b: 50 } } })
    .jpeg()
    .withExif({
      IFD0: { Make: "Essai", Model: "Telephone" },
      IFD2: { DateTimeOriginal: DATE_PRISE_DE_VUE },
      IFD3: {
        GPSLatitudeRef: "N",
        GPSLatitude: "45/1 9/1 3021/100",
        GPSLongitudeRef: "E",
        GPSLongitude: "1/1 31/1 4597/100"
      }
    })
    .toBuffer();
}

// Lecture indépendante de l'EXIF rendu par sharp (« Exif\0\0 » + TIFF) :
// étiquettes de l'IFD0 et contenu brut.
function etiquettesIfd0(exif: Buffer): number[] {
  const tiff = 6;
  const petitBoutiste = exif.toString("latin1", tiff, tiff + 2) === "II";
  const u16 = (o: number): number => (petitBoutiste ? exif.readUInt16LE(tiff + o) : exif.readUInt16BE(tiff + o));
  const u32 = (o: number): number => (petitBoutiste ? exif.readUInt32LE(tiff + o) : exif.readUInt32BE(tiff + o));
  const ifd0 = u32(4);
  return Array.from({ length: u16(ifd0) }, (_, i) => u16(ifd0 + 2 + i * 12));
}

// Rationnels de la latitude 45° 9′ 30,21″ tels qu'écrits dans l'IFD GPS
// (petit-boutiste) : leur présence trahit la position.
function contientLatitude(tampon: Buffer): boolean {
  const secondes = Buffer.alloc(8);
  secondes.writeUInt32LE(3021, 0);
  secondes.writeUInt32LE(100, 4);
  return tampon.includes(secondes);
}

const TAG_GPS_INFO = 0x8825;
const TAG_EXIF = 0x8769;

// Segment APP1 EXIF minimal en gros-boutiste (MM), construit octet par
// octet : IFD0 = [Make, GPSInfo] ; IFD GPS = [GPSLatitudeRef « N »,
// GPSLatitude (3 rationnels hors entrée)].
function jpegExifGrosBoutiste(): Buffer {
  const tiff = Buffer.alloc(120);
  tiff.write("MM", 0, "latin1");
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  // IFD0 en 8 : 2 entrées.
  tiff.writeUInt16BE(2, 8);
  // Make (ASCII, 4 octets « Abc\0 », dans l'entrée).
  tiff.writeUInt16BE(0x010f, 10);
  tiff.writeUInt16BE(2, 12);
  tiff.writeUInt32BE(4, 14);
  tiff.write("Abc\0", 18, "latin1");
  // GPSInfo → IFD GPS en 40.
  tiff.writeUInt16BE(TAG_GPS_INFO, 22);
  tiff.writeUInt16BE(4, 24);
  tiff.writeUInt32BE(1, 26);
  tiff.writeUInt32BE(40, 30);
  tiff.writeUInt32BE(0, 34);
  // IFD GPS en 40 : 2 entrées, valeurs de la latitude en 70.
  tiff.writeUInt16BE(2, 40);
  tiff.writeUInt16BE(0x0001, 42);
  tiff.writeUInt16BE(2, 44);
  tiff.writeUInt32BE(2, 46);
  tiff.write("N\0", 50, "latin1");
  tiff.writeUInt16BE(0x0002, 54);
  tiff.writeUInt16BE(5, 56);
  tiff.writeUInt32BE(3, 58);
  tiff.writeUInt32BE(70, 62);
  tiff.writeUInt32BE(0, 66);
  [45, 1, 9, 1, 3021, 100].forEach((v, i) => tiff.writeUInt32BE(v, 70 + i * 4));
  const contenu = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const entete = Buffer.from([0xff, 0xe1, 0, 0]);
  entete.writeUInt16BE(contenu.length + 2, 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), entete, contenu, Buffer.from([0xff, 0xd9])]);
}

describe("retirerPositionGps", () => {
  it("vraie photo JPEG : position retirée, date de prise de vue et autres données conservées, pixels et taille identiques", async () => {
    const avant = await photoAvecGps();
    const exifAvant = (await sharp(avant).metadata()).exif as Buffer;
    expect(etiquettesIfd0(exifAvant)).toContain(TAG_GPS_INFO);
    expect(contientLatitude(avant)).toBe(true);

    const apres = retirerPositionGps(avant);

    const exifApres = (await sharp(apres).metadata()).exif as Buffer;
    const etiquettes = etiquettesIfd0(exifApres);
    expect(etiquettes).not.toContain(TAG_GPS_INFO);
    expect(etiquettes).toContain(TAG_EXIF);
    expect(contientLatitude(apres)).toBe(false);
    expect(exifApres.toString("latin1")).toContain(DATE_PRISE_DE_VUE);
    expect(exifApres.toString("latin1")).toContain("Essai");
    expect(apres.length).toBe(avant.length);
    const [pixelsAvant, pixelsApres] = await Promise.all([sharp(avant).raw().toBuffer(), sharp(apres).raw().toBuffer()]);
    expect(pixelsApres.equals(pixelsAvant)).toBe(true);
  });

  it("ne modifie jamais le tampon reçu", async () => {
    const avant = await photoAvecGps();
    const copie = Buffer.from(avant);
    retirerPositionGps(avant);
    expect(avant.equals(copie)).toBe(true);
  });

  it("deux passages donnent le même résultat (envoi rejoué)", async () => {
    const une = retirerPositionGps(await photoAvecGps());
    expect(retirerPositionGps(une).equals(une)).toBe(true);
  });

  it("photo sans position : rendue identique", async () => {
    const sansGps = await sharp({ create: { width: 8, height: 8, channels: 3, background: "white" } })
      .jpeg()
      .withExif({ IFD2: { DateTimeOriginal: DATE_PRISE_DE_VUE } })
      .toBuffer();
    expect(retirerPositionGps(sansGps).equals(sansGps)).toBe(true);
  });

  it("EXIF gros-boutiste (MM) : position retirée, autre entrée gardée", () => {
    const avant = jpegExifGrosBoutiste();
    const apres = retirerPositionGps(avant);
    const exif = apres.subarray(6, apres.length - 2);
    expect(etiquettesIfd0(exif)).toEqual([0x010f]);
    expect(exif.toString("latin1")).toContain("Abc");
    expect(exif.toString("latin1")).not.toContain("N\0");
    const rationnel = Buffer.alloc(8);
    rationnel.writeUInt32BE(3021, 0);
    rationnel.writeUInt32BE(100, 4);
    expect(apres.includes(rationnel)).toBe(false);
    expect(apres.length).toBe(avant.length);
  });

  it("EXIF illisible (pointeur GPS hors limites) : segment EXIF neutralisé en entier, jamais la position laissée", () => {
    const avant = jpegExifGrosBoutiste();
    // Pointeur de l'IFD GPS (TIFF 30, soit 6 + 4 + 6 + 30 dans le fichier)
    // envoyé hors du segment.
    avant.writeUInt32BE(5000, 2 + 4 + 6 + 30);
    const apres = retirerPositionGps(avant);
    expect(apres[3]).toBe(0xfe);
    expect(apres.subarray(6, apres.length - 2).every((octet) => octet === 0)).toBe(true);
    expect(apres.length).toBe(avant.length);
  });

  it("paquet XMP mentionnant une position : neutralisé ; XMP sans position : gardé", () => {
    const segmentXmp = (texte: string): Buffer => {
      const contenu = Buffer.from(`http://ns.adobe.com/xap/1.0/\0${texte}`, "latin1");
      const entete = Buffer.from([0xff, 0xe1, 0, 0]);
      entete.writeUInt16BE(contenu.length + 2, 2);
      return Buffer.concat([entete, contenu]);
    };
    const jpeg = (segment: Buffer): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8]), segment, Buffer.from([0xff, 0xd9])]);

    const avecPosition = jpeg(segmentXmp('<x:xmpmeta exif:GPSLatitude="45,9.5N"/>'));
    const apres = retirerPositionGps(avecPosition);
    expect(apres.toString("latin1")).not.toContain("GPSLatitude");
    expect(apres[3]).toBe(0xfe);

    const sansPosition = jpeg(segmentXmp('<x:xmpmeta xmp:CreateDate="2026-12-17"/>'));
    expect(retirerPositionGps(sansPosition).equals(sansPosition)).toBe(true);
  });

  it("autres formats (PDF, PNG) : rendus tels quels", () => {
    const pdf = Buffer.from("%PDF-1.7\nGPS", "latin1");
    expect(retirerPositionGps(pdf)).toBe(pdf);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(retirerPositionGps(png)).toBe(png);
  });
});
