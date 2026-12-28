import ExportedImage from "next-image-export-optimizer";
import { basePath, mitBasePath } from "@/lib/base-path";
import type { CSSProperties } from "react";
import type { ArtikelBild } from "@/lib/blog";

// Blogbild über dieselbe Pipeline wie das Cover (next-image-export-optimizer):
// basePath-fest, placeholder="empty" (keine Blur-Bilder), lazy, responsive.
// Hochformat wird auf max. 620 px Höhe begrenzt (object-fit: cover).
// Ohne `sizes` gibt es nur 1x/2x-Kandidaten zur Breite `bild.width` (kurzes
// srcset, z. B. für die kleinen Polaroids im Startseiten-Entwurf).
// wichtig: für das LCP-Bild — Next 16 `preload` (ersetzt das veraltete
// priority: nicht lazy + <link rel="preload" as="image"> mit imagesrcset/
// imagesizes im <head>) und fetchpriority="high". Ohne den Preload entdeckte
// der Browser das Bild mobil erst spät (Lighthouse „Load Delay“ ~1,6 s).
export function BlogBildRoh({ bild, sizes, className = "", priority = false, wichtig = false, style }: { bild: ArtikelBild; sizes?: string; className?: string; priority?: boolean; wichtig?: boolean; style?: CSSProperties }) {
  return (
    <ExportedImage
      // Ohne führenden Schrägstrich: die Bibliothek setzt den basePath davor
      // (Vorschau /website_dlizkfi/images/…, live /images/…). Mit "/" stünde
      // in den RSC-Daten ein Pfad ohne basePath.
      src={bild.src.replace(/^\//, "")}
      alt={bild.alt}
      width={bild.width}
      height={bild.height}
      sizes={sizes}
      priority={priority}
      {...(wichtig ? { preload: true, fetchPriority: "high" as const } : {})}
      basePath={basePath || undefined}
      placeholder="empty"
      className={className}
      style={style}
    />
  );
}

// Bilder schmaler als die Lesespalte (584 px) werden nicht hochskaliert:
// höchstens Originalbreite, zentriert.
const SPALTE = 584;

// Grafiken mit Text (Dateiname beginnt mit „vergleich-“) werden nie
// beschnitten: keine 620-px-Höhengrenze, ganzes Bild. Weil der Text mobil
// klein wird, ist die Grafik ein Link auf die Originaldatei (volle Größe).
export function ganzesBild(src: string) {
  return /(^|\/)vergleich-[^/]*$/.test(src);
}

// position: optionaler Ausschnitt (object-position) aus dem Frontmatter
// `bild-positionen` — nur wirksam, wenn das Bild beschnitten wird.
export default function BlogBild({ bild, position }: { bild: ArtikelBild; position?: string }) {
  const schmal = bild.width < SPALTE;
  const ganz = ganzesBild(bild.src);
  const sizes = schmal ? `(min-width: 768px) ${bild.width}px, min(calc(100vw - 2rem), ${bild.width}px)` : `(min-width: 768px) ${SPALTE}px, calc(100vw - 2rem)`;
  const bildElement = (
    <BlogBildRoh bild={bild} sizes={sizes} className={`mx-auto h-auto w-full rounded-2xl shadow-sm ${ganz ? "" : "max-h-[620px] object-cover"}`} style={schmal || (position && !ganz) ? { ...(schmal ? { maxWidth: bild.width } : {}), ...(position && !ganz ? { objectPosition: position } : {}) } : undefined} />
  );
  return (
    <figure className="my-10">
      {ganz ? (
        <a href={mitBasePath(bild.src)} className="block rounded-2xl" aria-label={`${bild.alt} – Grafik in voller Größe öffnen`}>
          {bildElement}
        </a>
      ) : (
        bildElement
      )}
      <figcaption className="mt-3 text-center text-sm text-muted">{bild.alt}</figcaption>
    </figure>
  );
}
