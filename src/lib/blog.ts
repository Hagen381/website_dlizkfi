import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { marked, type Token } from "marked";
import { basePath, istVorschau } from "@/lib/base-path";
import { folgeNachSlug } from "@/lib/folgen";

// Blogartikel: content/blog/<slug>.md mit Frontmatter
//   titel:        Überschrift des Artikels
//   folge-slug:   Slug der zugehörigen Folge (wie in content/folgen.json) — Pflicht:
//                 Das Datum des Artikels ist das Erscheinungsdatum dieser Folge
//                 (aus content/folgen.json). Fehlt die Folge, bricht der Build ab.
//                 Ein `datum` im Frontmatter wird ignoriert.
//   beschreibung: Meta-Description / Lead unter dem Titel / Teaser
//   kartenbild:   optional, Dateiname eines Bildes aus bilder/<slug>/, das im
//                 Artikel vorkommt — Bild der Karte auf /blog/ und OG-Bild.
//                 Ohne Feld: das erste Bild im Artikel.
//   kartenbild-position: optional, CSS object-position für den Kartenausschnitt
//                 (z. B. "50% 70%"), Standard "50% 50%".
//   bild-positionen: optional, Ausschnitt einzelner Bilder IM ARTIKEL (Hochformat
//                 wird dort auf 620 px Höhe beschnitten, sonst mittig), z. B.
//                 bild-positionen:
//                   "datei.jpg": "50% 68%"
//                 Dateiname muss im Artikel vorkommen, sonst Build-Abbruch.
// Bilder als eigener Absatz: ![Bildunterschrift](bilder/<slug>/datei.jpg)
//
// Dateien mit "_" am Anfang sind Entwürfe: live NIE sichtbar, nur im
// Vorschau-Build (GitHub Pages, noindex) — mit sichtbarer Entwurf-Markierung.
// README.md wird ignoriert.

export type ArtikelBild = { src: string; alt: string; width: number; height: number };
export type ArtikelBlock = { art: "html"; html: string } | ({ art: "bild"; position?: string } & ArtikelBild);

export type Artikel = {
  slug: string;
  titel: string;
  folgeSlug: string;
  datum: string; // ISO-Zeitpunkt der Folge (content/folgen.json)
  beschreibung: string;
  bloecke: ArtikelBlock[];
  kartenbild: ArtikelBild | null; // Karte auf /blog/ und OG-Bild
  kartenbildPosition: string;
  // 4:3-Ausschnitt des Kartenbilds an kartenbildPosition (scripts/blog-bilder.mjs)
  // — nur für die Kachel auf /blog/ (kleinere Datei, LCP mobil).
  karte: ArtikelBild | null;
  entwurf: boolean;
};

const ordner = path.join(process.cwd(), "content/blog");
const manifestDatei = path.join(process.cwd(), "src/generated/blog-bilder.json");

type Manifest = Record<string, { width: number; height: number; pfad: string }>;

function manifestLesen(): Manifest {
  if (!fs.existsSync(manifestDatei)) {
    throw new Error("src/generated/blog-bilder.json fehlt — vor dem Build läuft scripts/blog-bilder.mjs (npm run build / npm run dev).");
  }
  return JSON.parse(fs.readFileSync(manifestDatei, "utf8"));
}

// Interne Links (/episodes/…) brauchen in der Vorschau den basePath.
function linksMitBasePath(html: string) {
  if (!basePath) return html;
  return html.replace(/href="\/(?!\/)/g, `href="${basePath}/`);
}

// Externe Links im Artikeltext öffnen im neuen Tab (wie Shownotes und
// Plattform-Links): target="_blank" rel="noopener", kein nofollow. Links auf
// die eigene Domain bleiben im selben Tab.
function externeLinks(html: string) {
  return html.replace(/<a href="(https?:\/\/[^"]+)"(?![^>]*\btarget=)/g, (ganz, href: string) =>
    /^https?:\/\/(www\.)?daslebenistzukurzfuerirgendwann\.de(\/|$)/i.test(href) ? ganz : `${ganz} target="_blank" rel="noopener"`,
  );
}

function bloeckeBauen(inhalt: string, datei: string, manifest: Manifest): ArtikelBlock[] {
  const bloecke: ArtikelBlock[] = [];
  let puffer: Token[] = [];
  const pufferLeeren = () => {
    if (!puffer.length) return;
    const html = marked.parser(puffer as Parameters<typeof marked.parser>[0]);
    bloecke.push({ art: "html", html: externeLinks(linksMitBasePath(html)) });
    puffer = [];
  };
  const tokens = marked.lexer(inhalt);
  for (const t of tokens) {
    const kinder = t.type === "paragraph" ? (t.tokens ?? []).filter((k) => !(k.type === "text" && !k.raw.trim())) : [];
    if (t.type === "paragraph" && kinder.length === 1 && kinder[0].type === "image") {
      const bild = kinder[0] as Token & { href: string; text: string };
      const rel = bild.href.replace(/^\.?\//, "");
      const eintrag = manifest[rel];
      if (!eintrag) throw new Error(`content/blog/${datei}: Bild fehlt oder wurde nicht vorbereitet: ${bild.href}`);
      pufferLeeren();
      bloecke.push({ art: "bild", src: eintrag.pfad, alt: bild.text, width: eintrag.width, height: eintrag.height });
    } else {
      if (JSON.stringify(t).includes('"type":"image"')) {
        throw new Error(`content/blog/${datei}: Bilder müssen als eigener Absatz stehen (nicht mitten im Text).`);
      }
      puffer.push(t);
    }
  }
  pufferLeeren();
  return bloecke;
}

function laden(): Artikel[] {
  if (!fs.existsSync(ordner)) return [];
  // Entwürfe ("_…") nur im Vorschau-Build — live werden sie gar nicht erst gelesen.
  const dateien = fs.readdirSync(ordner).filter((d) => d.endsWith(".md") && d.toLowerCase() !== "readme.md" && (istVorschau || !d.startsWith("_")));
  if (!dateien.length) return [];
  const manifest = manifestLesen();
  return dateien
    .map((datei) => {
      const entwurf = datei.startsWith("_");
      const { data, content } = matter(fs.readFileSync(path.join(ordner, datei), "utf8"));
      for (const feld of ["titel", "folge-slug", "beschreibung"]) {
        if (!data[feld]) throw new Error(`content/blog/${datei}: Frontmatter-Feld "${feld}" fehlt.`);
      }
      const folgeSlug = String(data["folge-slug"]);
      const folge = folgeNachSlug(folgeSlug);
      if (!folge) {
        throw new Error(
          `content/blog/${datei}: Die Folge "${folgeSlug}" (folge-slug) steht nicht in content/folgen.json — vermutlich noch nicht im Feed. ` +
            `Das Datum des Artikels kommt aus der Folge; erst Feed abgleichen (Deploy manuell mit „Vorher den RSS-Feed abgleichen“) oder folge-slug prüfen.`,
        );
      }
      const bloecke = bloeckeBauen(content, datei, manifest);
      const bilder = bloecke.filter((b) => b.art === "bild") as ArtikelBild[];
      let kartenbild: ArtikelBild | null = bilder[0] ?? null;
      if (data.kartenbild) {
        const name = String(data.kartenbild).trim();
        kartenbild = bilder.find((b) => b.src.split("/").pop() === name) ?? null;
        if (!kartenbild) {
          throw new Error(`content/blog/${datei}: kartenbild "${name}" kommt im Artikel nicht als Bild vor (erwartet: Dateiname aus bilder/<slug>/, z. B. ${bilder.map((b) => b.src.split("/").pop()).join(", ")}).`);
        }
      }
      const bildPositionen = data["bild-positionen"] ?? {};
      if (typeof bildPositionen !== "object" || Array.isArray(bildPositionen)) {
        throw new Error(`content/blog/${datei}: bild-positionen muss eine Zuordnung "datei.jpg": "50% 70%" sein.`);
      }
      for (const [name, pos] of Object.entries(bildPositionen as Record<string, unknown>)) {
        const block = bloecke.find((b) => b.art === "bild" && b.src.split("/").pop() === name) as ({ position?: string } & ArtikelBild) | undefined;
        if (!block) throw new Error(`content/blog/${datei}: bild-positionen "${name}" kommt im Artikel nicht als Bild vor.`);
        if (!/^\d{1,3}% \d{1,3}%$/.test(String(pos))) throw new Error(`content/blog/${datei}: bild-positionen "${name}": "${pos}" — erwartet z. B. "50% 70%".`);
        block.position = String(pos);
      }
      const kartenbildPosition = data["kartenbild-position"] ? String(data["kartenbild-position"]) : "50% 50%";
      if (!/^\d{1,3}% \d{1,3}%$/.test(kartenbildPosition)) {
        throw new Error(`content/blog/${datei}: kartenbild-position "${kartenbildPosition}" — erwartet z. B. "50% 70%".`);
      }
      const slug = datei.replace(/^_/, "").replace(/\.md$/, "");
      const karte = kartenbild ? manifest[`karten/${slug}`] : undefined;
      return {
        slug,
        titel: String(data.titel),
        folgeSlug,
        datum: folge.datum,
        beschreibung: String(data.beschreibung),
        bloecke,
        kartenbild: kartenbild ? { src: kartenbild.src, alt: kartenbild.alt, width: kartenbild.width, height: kartenbild.height } : null,
        kartenbildPosition,
        karte: karte ? { src: karte.pfad, alt: "", width: karte.width, height: karte.height } : null,
        entwurf,
      };
    })
    // Neueste Folge zuerst
    .sort((a, b) => b.datum.localeCompare(a.datum));
}

export const artikel: Artikel[] = laden();
export const hatBlog = artikel.length > 0;
export const artikelZurFolge = (folgeSlug: string) => artikel.find((a) => a.folgeSlug === folgeSlug) ?? null;

// Gleiches Format wie auf der Startseite/Folgen („9. November 2026“, Europe/Berlin).
export { datumLang as datumLesbar } from "@/lib/folgen";
