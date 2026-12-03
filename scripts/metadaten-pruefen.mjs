// Prüft den Export: Kein Bild (JPG/PNG/WEBP/GIF/AVIF) darf EXIF-, XMP- oder
// IPTC-Metadaten enthalten (Kamera, Datum, GPS-Ort …), auch keinen
// C2PA-Herkunftsnachweis (z. B. bei KI-Grafiken: JPEG-APP11/JUMBF, PNG-Chunk
// caBX, WEBP-Chunk C2PA — sharp meldet den nicht, deshalb eigene Suche). Läuft in Vorschau- und
// Live-Workflow nach dem Build; bricht mit Fehler ab, wenn etwas gefunden wird.
//
// Aufruf: node scripts/metadaten-pruefen.mjs [ordner=out]

import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const ordner = path.resolve(process.argv[2] || "out");
const endungen = /\.(jpe?g|png|webp|gif|avif)$/i;

function* bilder(o) {
  for (const e of fs.readdirSync(o, { withFileTypes: true })) {
    const p = path.join(o, e.name);
    if (e.isDirectory()) yield* bilder(p);
    else if (endungen.test(e.name)) yield p;
  }
}

// C2PA/JUMBF in den Kopfdaten finden (nicht im komprimierten Bildinhalt
// suchen, dort könnten die Bytes zufällig vorkommen).
function c2pa(datei) {
  const d = fs.readFileSync(datei);
  if (d[0] === 0xff && d[1] === 0xd8) {
    let i = 2;
    while (i + 4 <= d.length && d[i] === 0xff) {
      const m = d[i + 1];
      if (m === 0xda || m === 0xd9) break;
      const len = d.readUInt16BE(i + 2);
      const inhalt = d.subarray(i + 4, i + 2 + len);
      if (m === 0xeb || inhalt.includes("jumb") || inhalt.includes("c2pa")) return true;
      i += 2 + len;
    }
    return false;
  }
  if (d.subarray(1, 4).toString() === "PNG") {
    for (let i = 8; i + 8 <= d.length; ) {
      const len = d.readUInt32BE(i);
      if (d.subarray(i + 4, i + 8).toString() === "caBX") return true;
      i += 12 + len;
    }
    return false;
  }
  if (d.subarray(0, 4).toString() === "RIFF" && d.subarray(8, 12).toString() === "WEBP") {
    for (let i = 12; i + 8 <= d.length; ) {
      const typ = d.subarray(i, i + 4).toString();
      if (typ === "C2PA") return true;
      i += 8 + d.readUInt32LE(i + 4) + (d.readUInt32LE(i + 4) % 2);
    }
  }
  return false;
}

const funde = [];
let anzahl = 0;
for (const datei of bilder(ordner)) {
  anzahl++;
  const m = await sharp(datei).metadata();
  const arten = [m.exif && "EXIF", m.xmp && "XMP", m.iptc && "IPTC", c2pa(datei) && "C2PA"].filter(Boolean);
  if (arten.length) funde.push(`${path.relative(process.cwd(), datei)}: ${arten.join(", ")}`);
}

if (funde.length) {
  console.error(`Metadaten-Prüfung FEHLGESCHLAGEN: ${funde.length} von ${anzahl} Bildern enthalten Metadaten:\n  ` + funde.join("\n  "));
  process.exit(1);
}
console.log(`Metadaten-Prüfung ok: ${anzahl} Bilder, keines mit EXIF/XMP/IPTC/C2PA.`);
