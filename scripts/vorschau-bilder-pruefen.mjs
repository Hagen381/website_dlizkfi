// Prüft die veröffentlichte Vorschau mit einem Headless-Browser: Auf den
// angegebenen Seiten darf kein einziges Bild (und keine Schrift/CSS/JS-Datei)
// mit einem Fehler antworten. Die Seite wird bis ganz nach unten gescrollt,
// damit auch lazy geladene Bilder angefordert werden.
//
// Läuft im Workflow gh-pages.yml nach dem Deploy (Playwright wird dort
// temporär installiert, das Skript daneben kopiert).
//
// Aufruf: node vorschau-bilder-pruefen.mjs https://hagen381.github.io/website_dlizkfi / /episodes/ …
//
// Vorübergehende Fehler (5xx, 429, Verbindungsabbruch) — GitHub Pages liefert
// direkt nach dem Deploy gelegentlich kurz 503 oder bricht ab — werden bis zu
// 3× mit kurzer Pause (2 s, 4 s, 6 s) direkt neu angefragt und erst dann als
// Fehler gemeldet. Echte 404 (und andere 4xx) zählen sofort.

import { chromium } from "playwright";

const [basis, ...seiten] = process.argv.slice(2);
if (!basis || seiten.length === 0) {
  console.error("Aufruf: vorschau-bilder-pruefen.mjs <basis-url> <pfad> [<pfad> …]");
  process.exit(2);
}

// Im GitHub-Runner das vorinstallierte Google Chrome (PW_KANAL=chrome, siehe
// scripts/playwright-installieren.sh), lokal Playwrights Chromium.
const browser = await chromium.launch(process.env.PW_KANAL ? { channel: process.env.PW_KANAL } : {});
let fehlerGesamt = 0;

const WIEDERHOLUNGEN = 3;
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
// 5xx und 429 gelten als vorübergehend, andere 4xx (404, 403 …) als echt
const voruebergehend = (st) => st >= 500 || st === 429;

// Fragt eine Datei direkt an; bei vorübergehenden Fehlern bis zu 3× erneut.
// schonGescheitert: Der Browser hat die Datei bereits einmal vergeblich
// angefragt — dann ist schon die erste direkte Anfrage Wiederholung Nr. 1.
// Ergebnis: { ok, status, wiederholt } (wiederholt = Anzahl Wiederholungen)
async function nachfragen(anfrage, u, schonGescheitert) {
  let st = "";
  let wiederholt = schonGescheitert ? 1 : 0;
  for (;;) {
    if (wiederholt > 0) await pause(2000 * wiederholt);
    const r = await anfrage.get(u, { timeout: 30000 }).catch((e) => ({ status: () => `keine Antwort (${e.message.split("\n")[0]})` }));
    st = r.status();
    if (typeof st === "number" && st < 400) return { ok: true, status: st, wiederholt };
    if ((typeof st === "number" && !voruebergehend(st)) || wiederholt >= WIEDERHOLUNGEN) return { ok: false, status: st, wiederholt };
    wiederholt++;
  }
}

for (const breite of [390, 1280]) {
  for (const pfad of seiten) {
    const url = basis.replace(/\/$/, "") + pfad;
    const ctx = await browser.newContext({ viewport: { width: breite, height: 900 } });
    const page = await ctx.newPage();
    const bilder = new Map(); // url -> status
    const fehler = [];
    const hinweise = [];
    // Vorübergehende Fehler: url -> Beschreibung (werden unten wiederholt)
    const wiederholen = new Map();

    page.on("response", (r) => {
      const typ = r.request().resourceType();
      if (["image", "font", "stylesheet", "script"].includes(typ)) {
        if (typ === "image") bilder.set(r.url(), r.status());
        if (r.status() >= 400) {
          if (voruebergehend(r.status())) wiederholen.set(r.url(), `${r.status()} ${typ}`);
          else fehler.push(`${r.status()} ${typ} ${r.url()}`);
        }
      }
    });
    // Abgebrochene Anfragen (net::ERR_ABORTED) sind meist der Browser selbst:
    // Er wechselt beim Scrollen/Laden auf eine andere srcset-Größe und bricht
    // die alte Anfrage ab. Die werden unten direkt nachgeholt und nur dann als
    // Fehler gezählt, wenn der Server wirklich einen Fehler liefert.
    const abgebrochen = new Set();
    page.on("requestfailed", (r) => {
      const typ = r.resourceType();
      if (!["image", "font", "stylesheet", "script"].includes(typ)) return;
      const grund = r.failure()?.errorText ?? "";
      if (grund.includes("ERR_ABORTED")) abgebrochen.add(r.url());
      else wiederholen.set(r.url(), `FEHLGESCHLAGEN ${typ} (${grund})`);
    });

    // Die Seite selbst: bei vorübergehendem Fehler bis zu 3× neu laden
    let antwort = null;
    for (let versuch = 0; versuch <= WIEDERHOLUNGEN; versuch++) {
      if (versuch > 0) {
        await pause(2000 * versuch);
        fehler.length = 0;
        wiederholen.clear();
        bilder.clear();
      }
      antwort = await page.goto(url, { waitUntil: "networkidle", timeout: 60000 }).catch(() => null);
      if (antwort && !voruebergehend(antwort.status())) break;
    }
    if (!antwort || antwort.status() >= 400) fehler.push(`Seite selbst: ${antwort?.status() ?? "keine Antwort"} ${url}`);

    // Schrittweise nach unten scrollen, damit lazy-Bilder laden
    await page.evaluate(async () => {
      for (let y = 0; y <= document.body.scrollHeight; y += Math.round(window.innerHeight * 0.6)) {
        window.scrollTo(0, y);
        await new Promise((ok) => setTimeout(ok, 150));
      }
      window.scrollTo(0, document.body.scrollHeight);
    });
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(800);

    // Zusätzlich: jedes angezeigte <img> muss geladen und dekodiert sein.
    // Ausgeblendete (display: none, z. B. Collage-Fotos unter 640 px) und
    // lazy-Bilder außerhalb des Sichtbereichs lädt der Browser gewollt nicht —
    // die werden direkt angefragt.
    const { kaputt: kaputtAlle, versteckt } = await page.evaluate(() => {
      const zeigt = (i) => i.getClientRects().length > 0;
      return {
        // kaputt: geladen, aber leer — oder nicht lazy und trotzdem nicht fertig
        kaputt: [...document.images].filter((i) => zeigt(i) && ((i.complete && i.naturalWidth === 0) || (!i.complete && i.loading !== "lazy"))).map((i) => i.currentSrc || i.src),
        // ausgeblendet oder lazy außerhalb des Sichtbereichs (z. B. waagerecht
        // gescrollte Leisten, hintere Karten einer Walze): direkt anfragen
        versteckt: [...document.images].filter((i) => !i.complete && (!zeigt(i) || i.loading === "lazy")).map((i) => i.currentSrc || i.src),
      };
    });
    // Nicht geladene Bilder, deren Anfrage vorübergehend scheiterte, kommen in
    // die Wiederholung; alle anderen (z. B. 200, aber leer/kaputt) sind Fehler.
    for (const k of kaputtAlle) {
      if (wiederholen.has(k)) continue;
      const st = bilder.get(k);
      if (st !== undefined && st >= 400 && !voruebergehend(st)) continue; // schon als 4xx gezählt
      fehler.push(`<img> nicht geladen: ${k}`);
    }
    for (const u of versteckt) abgebrochen.add(u);
    for (const u of abgebrochen) {
      if (wiederholen.has(u)) continue;
      const r = await nachfragen(page.request, u, false);
      if (!r.ok) fehler.push(`${r.status} (nach Abbruch direkt geprüft${r.wiederholt ? `, ${r.wiederholt}× wiederholt` : ""}) ${u}`);
      else if (r.wiederholt) hinweise.push(`${u} erst nach ${r.wiederholt}× Wiederholung ok`);
    }
    for (const [u, was] of wiederholen) {
      const r = await nachfragen(page.request, u, true);
      if (!r.ok) fehler.push(`${was} → ${r.status}${voruebergehend(Number(r.status)) || typeof r.status !== "number" ? ` auch nach ${r.wiederholt}× Wiederholung` : ""}: ${u}`);
      else hinweise.push(`${was} ${u} → nach ${r.wiederholt}× Wiederholung ${r.status}`);
    }
    const anzahlImg = await page.evaluate(() => document.images.length);

    const status = fehler.length ? "FEHLER" : "ok";
    console.log(`${status.padEnd(6)} ${String(breite).padStart(4)}px ${pfad}  — ${anzahlImg} <img>, ${bilder.size} Bildanfragen, ${fehler.length} Fehler${abgebrochen.size ? ` (${abgebrochen.size} vom Browser abgebrochen, direkt nachgeprüft)` : ""}`);
    for (const f of fehler) console.log(`         ${f}`);
    for (const h of hinweise) console.log(`         (vorübergehend) ${h}`);
    fehlerGesamt += fehler.length;
    await ctx.close();
  }
}

// Podcast-Cover statt eigener Fotos (seit 18.11.2026, nur wenn / bzw.
// /episodes/ geprüft wird): Startseite („Neueste Folge“, „Weitere Folgen“),
// Walzen-Karten und Themenreiter auf /episodes/ und Folgen-Suchtreffer
// (/episodes/?q=Schule) zeigen bei 360/390/820/1280/1440 px nur das Cover
// (Dateiname „cover.“), Alt-Text leer, sichtbare geladen, keine Fehler,
// CLS 0, kein Querscrollen, kein Bild aus /images/folgen/. CLS mit warmem
// Schrift-Cache (Seite vorher einmal laden), wie in live-pruefen.mjs.
{
  const istCover = (src) => /\/cover\.[^/]*$/.test(src.split(",")[0].trim().split(" ")[0]);
  const ziele = [
    ["/", "section[aria-labelledby='frisch-titel'] img, section[aria-labelledby='neueste-titel'] img"],
    ["/episodes/", ".reg-walze .reg-foto img, .reg-reiter img"],
    ["/episodes/?q=Schule", "section[aria-live] li:has(a[href*='/episodes/']) img"],
  ].filter(([pfad]) => seiten.includes(pfad.split("?")[0]));
  for (const breite of [360, 390, 820, 1280, 1440]) {
    for (const [pfad, sel] of ziele) {
      const ctx = await browser.newContext({ viewport: { width: breite, height: 900 } });
      const page = await ctx.newPage();
      const kaputt = [];
      page.on("response", (r) => { if (["image", "font", "stylesheet", "script"].includes(r.request().resourceType()) && r.status() >= 400 && !voruebergehend(r.status())) kaputt.push(`${r.status()} ${r.url()}`); });
      await page.goto(basis.replace(/\/$/, "") + pfad.split("?")[0], { waitUntil: "networkidle", timeout: 60000 }).catch(() => null);
      await page.evaluate(() => document.fonts.ready).catch(() => {});
      await page.addInitScript(() => {
        window.__cls = 0;
        new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: "layout-shift", buffered: true });
      });
      await page.goto(basis.replace(/\/$/, "") + pfad, { waitUntil: "networkidle", timeout: 60000 }).catch(() => null);
      if (pfad.includes("?q=")) await page.waitForSelector("section[aria-live] li", { timeout: 15000 }).catch(() => {});
      await page.evaluate(async (s) => {
        for (let y = 0; y <= document.body.scrollHeight; y += 500) { scrollTo(0, y); await new Promise((ok) => setTimeout(ok, 100)); }
        for (const i of document.querySelectorAll(s)) if (i.getClientRects().length && getComputedStyle(i).visibility !== "hidden") { i.scrollIntoView({ block: "center", inline: "nearest" }); await new Promise((ok) => setTimeout(ok, 60)); }
        scrollTo(0, 0);
      }, sel);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(500);
      const z = await page.evaluate((s) => {
        const bilder = [...document.querySelectorAll(s)];
        const sichtbar = bilder.filter((i) => i.getClientRects().length && getComputedStyle(i).visibility !== "hidden");
        return {
          alle: bilder.map((i) => i.getAttribute("srcset") || i.getAttribute("src") || ""),
          sichtbar: sichtbar.length,
          geladen: sichtbar.filter((i) => i.complete && i.naturalWidth > 0).length,
          altLeer: bilder.every((i) => i.getAttribute("alt") === ""),
          folgenBilder: [...document.images].filter((i) => /\/images\/folgen\//.test(i.getAttribute("srcset") || i.getAttribute("src") || "")).length,
          quer: document.documentElement.scrollWidth > innerWidth,
          cls: Math.round((window.__cls ?? 0) * 1000) / 1000,
        };
      }, sel);
      const keinCover = z.alle.filter((x) => !istCover(x));
      const ok = z.alle.length > 0 && keinCover.length === 0 && z.altLeer && z.folgenBilder === 0 && z.geladen === z.sichtbar && kaputt.length === 0 && z.cls === 0 && !z.quer;
      console.log(`${(ok ? "ok" : "FEHLER").padEnd(6)} ${String(breite).padStart(4)}px ${pfad}  — Cover: ${z.alle.length} Bild(er), ${z.geladen}/${z.sichtbar} sichtbare geladen, CLS ${z.cls}${z.quer ? ", QUERSCROLLEN" : ""}${z.altLeer ? "" : ", Alt-Text nicht leer"}${keinCover.length ? `, NICHT Cover: ${keinCover.slice(0, 3).join(" | ")}` : ""}${z.folgenBilder ? `, ${z.folgenBilder} aus /images/folgen/` : ""}${kaputt.length ? `, Fehler: ${kaputt.join(" | ")}` : ""}`);
      if (!ok) fehlerGesamt++;
      await ctx.close();
    }
  }
}

// Blogübersicht als Kachel-Raster (nur wenn /blog/ geprüft wird). In der
// Vorschau stehen Entwürfe („_“) mit drin, mit Marke „Entwurf“.
// Geprüft: alle Artikel als Link im HTML, Reihenfolge = Folgendatum (neueste
// zuerst), Datum je Kachel, Spalten 1/2/3 bei 360/390/820/1280/1440 px, alles
// im Bild, Polaroids nicht über dem Raster, kein Querscrollen, Kartenbilder
// geladen; ab 7 Artikeln Blättern (→, ?seite=2, Fokus, „2 / n“) und ?seite=2
// direkt, sonst keine Steuerung; Themen-Chips in einer Zeile (≥ 44 px) und
// ?thema=<größtes Thema>&seite=2 direkt (nur das Thema, CLS 0).
if (seiten.includes("/blog/")) {
  const fs = await import("node:fs");
  const pfadBasis = new URL(basis).pathname.replace(/\/$/, "");
  const folgenDatum = Object.fromEntries(JSON.parse(fs.readFileSync("content/folgen.json", "utf8")).folgen.map((f) => [f.slug, f.datum]));
  const dateien = fs.readdirSync("content/blog").filter((d) => d.endsWith(".md") && d.toLowerCase() !== "readme.md");
  const soll = dateien
    .map((d) => ({ slug: d.replace(/^_/, "").replace(/\.md$/, ""), entwurf: d.startsWith("_"), datum: folgenDatum[fs.readFileSync(`content/blog/${d}`, "utf8").match(/folge-slug:\s*"?([^"\n]+)"?/)?.[1]] || "" }))
    .sort((x, y) => y.datum.localeCompare(x.datum));
  const slugs = soll.map((a) => a.slug);
  const proSeite = 6;
  const seitenZahl = Math.ceil(soll.length / proSeite);
  const meld = (ok, text) => {
    console.log(`${ok ? "ok    " : "FEHLER"} ${text}`);
    if (!ok) fehlerGesamt++;
  };
  const html = await (await fetch(`${basis}/blog/`)).text();
  const imHtml = slugs.filter((sl) => html.includes(`href="${pfadBasis}/blog/${sl}/"`)).length;
  meld(imHtml === slugs.length, `/blog/ alle ${slugs.length} Artikel (inkl. Entwürfe) als Link im HTML (${imHtml})`);
  const zustand = (page) =>
    page.evaluate(() => {
      const sichtbar = [...document.querySelectorAll(".br-platz")].filter((l) => l.getClientRects().length > 0);
      const rects = sichtbar.map((l) => l.getBoundingClientRect());
      const bereich = document.querySelector(".br-bereich")?.getBoundingClientRect();
      const polas = [...document.querySelectorAll(".br-pola")].filter((p) => p.getClientRects().length > 0).map((p) => p.getBoundingClientRect());
      const bilder = [...document.querySelectorAll(".br-platz img")].filter((i) => i.getClientRects().length > 0);
      return {
        slugs: sichtbar.map((l) => l.querySelector("a").getAttribute("href").replace(/\/$/, "").split("/").pop()),
        alle: [...document.querySelectorAll(".br-platz")].map((l) => ({ slug: l.querySelector("a").getAttribute("href").replace(/\/$/, "").split("/").pop(), datum: l.querySelector("time")?.getAttribute("datetime"), entwurf: !!l.querySelector(".br-marke") })),
        spalten: new Set(rects.map((r) => Math.round(r.left))).size,
        imBild: rects.every((r) => r.left >= 0 && r.right <= innerWidth),
        polaUeberRaster: !!bereich && polas.some((p) => p.right > bereich.left && p.left < bereich.right && p.bottom > bereich.top && p.top < bereich.bottom),
        querScroll: document.documentElement.scrollWidth > innerWidth,
        steuerung: (document.querySelector(".br-steuerung")?.getClientRects().length ?? 0) > 0,
        chips: [...document.querySelectorAll(".br-chip")].map((c) => ({ key: c.dataset.thema, anzahl: Number(c.querySelector(".br-chip-zahl").textContent.replace(/\D/g, "")), oben: c.offsetTop, hoehe: c.getBoundingClientRect().height, an: c.getAttribute("aria-pressed") === "true" })),
        zaehler: document.querySelector(".br-zaehler")?.textContent.replace(/\s+/g, " ").trim() ?? "",
        fokus: document.activeElement?.closest?.(".br-platz")?.querySelector("a")?.getAttribute("href") ?? "",
        suche: location.search,
        geladen: bilder.filter((i) => i.complete && i.naturalWidth > 0).length,
        bilder: bilder.length,
      };
    });
  for (const breite of [360, 390, 820, 1280, 1440]) {
    const ctx = await browser.newContext({ viewport: { width: breite, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${basis}/blog/`, { waitUntil: "networkidle", timeout: 60000 });
    await page.evaluate(async () => {
      for (let y = 0; y <= document.body.scrollHeight; y += 500) {
        scrollTo(0, y);
        await new Promise((ok) => setTimeout(ok, 120));
      }
    });
    await page.waitForLoadState("networkidle");
    let z = await zustand(page);
    if (breite === 360) {
      meld(JSON.stringify(z.alle.map((a) => a.slug)) === JSON.stringify(slugs), `/blog/ Reihenfolge nach Folgendatum: ${z.alle.map((a) => a.slug).join(", ")}`);
      meld(z.alle.every((a, i) => a.datum === soll[i].datum && a.entwurf === soll[i].entwurf), `/blog/ Datum je Kachel = Datum der Folge, Marke „Entwurf“ genau bei Entwürfen (${soll.filter((a) => a.entwurf).length})`);
    }
    const spaltenSoll = Math.min(breite >= 1024 ? 3 : breite >= 640 ? 2 : 1, soll.length);
    meld(z.spalten === spaltenSoll && JSON.stringify(z.slugs) === JSON.stringify(slugs.slice(0, proSeite)) && z.imBild && !z.polaUeberRaster && !z.querScroll, `${breite}px /blog/: ${z.slugs.length} Kacheln auf Seite 1, ${z.spalten} Spalte(n) (erwartet ${spaltenSoll}), alles im Bild, Polaroids nicht über dem Raster, kein Querscrollen`);
    meld(z.geladen === z.bilder, `${breite}px /blog/: ${z.geladen}/${z.bilder} Kartenbilder geladen`);
    if (seitenZahl > 1) {
      await page.locator(".br-pfeil[aria-label='Nächste Seite']").click();
      await page.waitForTimeout(700);
      await page.waitForLoadState("networkidle");
      z = await zustand(page);
      // Bilder erst nach dem Durchscrollen zählen (wie auf Seite 1): Die
      // Kartenbilder sind lazy, mobil (eine Spalte) liegen die hinteren
      // Kacheln von Seite 2 weit unter dem Bildschirm.
      await page.evaluate(async () => {
        for (let y = 0; y <= document.body.scrollHeight; y += 500) {
          scrollTo(0, y);
          await new Promise((ok) => setTimeout(ok, 120));
        }
      });
      await page.waitForLoadState("networkidle");
      const zb = await zustand(page);
      meld(JSON.stringify(z.slugs) === JSON.stringify(slugs.slice(proSeite, 2 * proSeite)) && z.suche === "?seite=2" && z.zaehler.endsWith(`2 / ${seitenZahl}`) && z.fokus.endsWith(`/blog/${slugs[proSeite]}/`) && z.imBild && !z.querScroll && zb.geladen === zb.bilder, `${breite}px /blog/: Blättern → Seite 2 (${z.slugs.join(", ")}), ${z.suche}, „${z.zaehler}“, Fokus auf erster Kachel, ${zb.geladen}/${zb.bilder} Bilder (nach Durchscrollen)`);
      await page.goto(`${basis}/blog/?seite=2`, { waitUntil: "networkidle", timeout: 60000 });
      await page.waitForTimeout(500);
      z = await zustand(page);
      meld(JSON.stringify(z.slugs) === JSON.stringify(slugs.slice(proSeite, 2 * proSeite)) && z.zaehler.endsWith(`2 / ${seitenZahl}`), `${breite}px /blog/?seite=2 lädt Seite 2 direkt`);
    } else {
      meld(!z.steuerung, `${breite}px /blog/: ${soll.length} Artikel → keine Blätter-Steuerung`);
    }
    // Themen-Chips: eine Zeile, ≥ 44 px, „Alle“ + Anzahl aller Artikel;
    // ?thema=<größtes Thema>&seite=2 lädt gefiltert (Seite 2 nur bei > 6),
    // ohne Layoutsprung (CLS 0), Chip aktiv, kein Querscrollen.
    if (z.chips.length) {
      const alle = z.chips[0];
      meld(new Set(z.chips.map((c) => c.oben)).size === 1 && z.chips.every((c) => c.hoehe >= 44) && alle.key === "alle" && alle.anzahl === soll.length, `${breite}px /blog/: ${z.chips.length} Themen-Chips in einer Zeile, ≥ 44 px, „Alle“ ${alle.anzahl}`);
      const t = [...z.chips.slice(1)].sort((x, y) => y.anzahl - x.anzahl)[0];
      await page.addInitScript(() => {
        window.__cls = 0;
        new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: "layout-shift", buffered: true });
      });
      await page.goto(`${basis}/blog/?thema=${t.key}&seite=2`, { waitUntil: "networkidle", timeout: 60000 });
      await page.waitForTimeout(800);
      z = await zustand(page);
      const cls = await page.evaluate(() => window.__cls);
      const sollAnzahl = t.anzahl > proSeite ? Math.min(proSeite, t.anzahl - proSeite) : t.anzahl;
      const nurThema = await page.evaluate((k) => [...document.querySelectorAll(".br-platz")].filter((l) => l.getClientRects().length > 0).every((l) => l.hasAttribute(`data-t-${k}`)), t.key);
      meld(z.slugs.length === sollAnzahl && nurThema && z.chips.find((c) => c.an)?.key === t.key && cls === 0 && !z.querScroll, `${breite}px /blog/?thema=${t.key}&seite=2: ${z.slugs.length} Kachel(n) (erwartet ${sollAnzahl}), nur das Thema, Chip aktiv, CLS ${cls}`);
    }
    await ctx.close();
  }
}

// ENTWURF /entwurf/folgen/ (nur wenn geprüft): Scrollleiste „Variante B“
// neben der Walze. Bei 360/390/820/1280/1440 px: Leiste sichtbar und im
// Rahmen, nicht über Walze/Reitern/Polaroids, kein Querscrollen, Griff-
// Trefferfläche ≥ 44 px, CLS 0 (warmer Schrift-Cache); Ziehen ganz nach unten
// → älteste Folge, Blase mit deren Monat; zurück nach oben → neueste (am
// Handy per Touch, sonst Maus); Nummer chronologisch (älteste = 1, neueste
// = Anzahl, im Thema entsprechend); Klick auf die Spur springt; Mausrad (ab
// 640 px) bzw. Wischen (darunter) bewegt den Griff mit; Tastatur (Ende,
// Pos1, ↓, Bild ab, Blase bei Fokus); ?thema=reisen zählt nur Reise-Folgen;
// Cover der vorderen Karte geladen; reduced-motion ohne Übergang; ohne JS
// keine Leiste. Die Prüfungen von /episodes/ oben bleiben unverändert.
if (seiten.includes("/entwurf/folgen/")) {
  const fs = await import("node:fs");
  const ziel = `${basis}/entwurf/folgen/`;
  const meld = (ok, text) => {
    console.log(`${ok ? "ok    " : "FEHLER"} ${text}`);
    if (!ok) fehlerGesamt++;
  };
  const folgenSort = JSON.parse(fs.readFileSync("content/folgen.json", "utf8")).folgen.sort((a, b) => b.datum.localeCompare(a.datum));
  const themenDaten = JSON.parse(fs.readFileSync("content/themen.json", "utf8"));
  const themenVon = (slug) => { const t = themenDaten.folgen[slug]; return Array.isArray(t) ? t : (t?.themen ?? []); };
  const monat = (iso) => new Intl.DateTimeFormat("de-DE", { month: "long", year: "numeric", timeZone: "Europe/Berlin" }).format(new Date(iso));
  const neueste = folgenSort[0];
  const aelteste = folgenSort[folgenSort.length - 1];
  const reisen = folgenSort.filter((f) => themenVon(f.slug).includes("reisen"));
  const zustand = (pg) =>
    pg.evaluate(() => {
      const r = (s) => document.querySelector(s)?.getBoundingClientRect();
      const g = document.querySelector(".reg-leiste-griff");
      const blase = document.querySelector(".reg-leiste-blase");
      const vorneImg = document.querySelector(".reg-platz.vorne .reg-foto img");
      return {
        leiste: r(".reg-leiste"), walze: r(".reg-walze"), reiter: r(".reg-reiter"), griff: g?.getBoundingClientRect(),
        polas: [...document.querySelectorAll(".reg-pola")].filter((p) => p.getClientRects().length).map((p) => p.getBoundingClientRect()),
        sichtbar: !!g && getComputedStyle(document.querySelector(".reg-leiste")).display !== "none",
        jetzt: Number(g?.getAttribute("aria-valuenow")), max: Number(g?.getAttribute("aria-valuemax")), text: g?.getAttribute("aria-valuetext") ?? "",
        rolle: g?.getAttribute("role"), label: g?.getAttribute("aria-label"),
        blase: blase ? { an: Number(getComputedStyle(blase).opacity) > 0.9, monat: blase.querySelector("strong").textContent, zeile: blase.querySelector("span").textContent.replace(/\s+/g, " ") } : null,
        vorne: document.querySelector(".reg-platz.vorne .reg-titel a")?.getAttribute("href") ?? "",
        cover: !!vorneImg && vorneImg.complete && vorneImg.naturalWidth > 0,
        laufY: new DOMMatrix(getComputedStyle(document.querySelector(".reg-leiste-lauf")).transform).m42,
        quer: document.documentElement.scrollWidth > innerWidth,
        breite: innerWidth,
      };
    });
  const schneidet = (a, b) => a && b && a.right > b.left + 0.5 && a.left < b.right - 0.5 && a.bottom > b.top + 0.5 && a.top < b.bottom - 0.5;
  const warten = (pg, ms = 700) => pg.waitForTimeout(ms);
  for (const breite of [360, 390, 820, 1280, 1440]) {
    const handy = breite < 640;
    const ctx = await browser.newContext({ viewport: { width: breite, height: 900 }, ...(handy ? { hasTouch: true, isMobile: true } : {}) });
    const pg = await ctx.newPage();
    await pg.goto(ziel, { waitUntil: "networkidle", timeout: 60000 });
    await pg.evaluate(() => document.fonts.ready).catch(() => {});
    await pg.addInitScript(() => {
      window.__cls = 0;
      new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: "layout-shift", buffered: true });
    });
    await pg.goto(ziel, { waitUntil: "networkidle", timeout: 60000 });
    await warten(pg, 500);
    const cls = Math.round((await pg.evaluate(() => window.__cls)) * 1000) / 1000;
    const w0 = await pg.locator(".reg-walze").boundingBox();
    await pg.evaluate((y) => scrollTo(0, y - 60), w0.y + (await pg.evaluate(() => scrollY)));
    await warten(pg, 300);
    let z = await zustand(pg);
    const imRahmen = z.leiste.left >= 0 && z.leiste.right <= z.breite && z.griff.left >= 0 && z.griff.right <= z.breite;
    const frei = !schneidet(z.leiste, z.walze) && !schneidet(z.leiste, z.reiter) && !z.polas.some((p) => schneidet(p, z.leiste));
    meld(z.sichtbar && imRahmen && frei && !z.quer && z.griff.width >= 44 && z.griff.height >= 52 && Math.abs(z.leiste.height - z.walze.height) < 1 && cls === 0 && z.rolle === "slider" && z.label === "Folgen nach Datum durchblättern" && z.max === folgenSort.length && z.jetzt === folgenSort.length && z.text === `${monat(neueste.datum)}, Folge ${folgenSort.length} von ${folgenSort.length}`,
      `${breite}px /entwurf/folgen/: Leiste sichtbar, im Rahmen, nicht über Walze/Reitern/Polaroids, kein Querscrollen, Griff ${Math.round(z.griff.width)}×${Math.round(z.griff.height)} px, Höhe = Walze, slider ${z.jetzt}/${z.max}, neueste = „${z.text}“, CLS ${cls}`);

    // Ziehen: Maus ab 640 px, darunter echter Touch (CDP → Pointer Events „touch“)
    const cdp = handy ? await ctx.newCDPSession(pg) : null;
    const ziehen = async (zuY, mittendrin) => {
      const g = (await zustand(pg)).griff;
      const x = g.left + g.width / 2, y = g.top + g.height / 2;
      const schritte = 10;
      if (cdp) await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      else { await pg.mouse.move(x, y); await pg.mouse.down(); }
      for (let i = 1; i <= schritte; i++) {
        const yi = y + ((zuY - y) * i) / schritte;
        if (cdp) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: yi }] });
        else await pg.mouse.move(x, yi);
        await pg.waitForTimeout(16);
      }
      const waehrend = mittendrin ? await zustand(pg) : null;
      if (cdp) await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      else await pg.mouse.up();
      await warten(pg);
      await pg.waitForLoadState("networkidle");
      return waehrend;
    };
    let mitte = await ziehen(z.leiste.bottom + 40, true);
    z = await zustand(pg);
    meld(mitte.blase.an && mitte.blase.monat === monat(aelteste.datum) && mitte.blase.zeile === `Folge 1 von ${folgenSort.length}` && z.vorne.endsWith(`/episodes/${aelteste.slug}/`) && z.jetzt === 1 && !z.blase.an && z.cover,
      `${breite}px /entwurf/folgen/: ${handy ? "Touch" : "Maus"}-Ziehen ganz nach unten → älteste Folge, Blase „${mitte.blase.monat} · ${mitte.blase.zeile}“ (erwartet ${monat(aelteste.datum)}), nach Loslassen ausgeblendet, Cover geladen`);
    mitte = await ziehen(z.leiste.top - 40, true);
    z = await zustand(pg);
    meld(z.vorne.endsWith(`/episodes/${neueste.slug}/`) && z.jetzt === folgenSort.length && mitte.blase.monat === monat(neueste.datum) && mitte.blase.zeile === `Folge ${folgenSort.length} von ${folgenSort.length}`, `${breite}px /entwurf/folgen/: Ziehen zurück nach oben → neueste Folge (${mitte.blase.monat} · ${mitte.blase.zeile})`);

    // Klick/Tippen auf die Spur (unteres Viertel, neben dem Griff)
    const yKlick = z.leiste.top + z.leiste.height * 0.75;
    if (handy) await pg.touchscreen.tap(z.leiste.left + z.leiste.width / 2, yKlick);
    else await pg.mouse.click(z.leiste.left + z.leiste.width / 2, yKlick);
    await warten(pg);
    const nachKlick = await zustand(pg);
    // Nummer chronologisch: älteste = 1, neueste = Anzahl
    const erwartet = folgenSort.length - Math.round(((yKlick - z.leiste.top - z.griff.height / 2) / (z.leiste.height - z.griff.height)) * (folgenSort.length - 1));
    meld(Math.abs(nachKlick.jetzt - erwartet) <= 1 && nachKlick.cover, `${breite}px /entwurf/folgen/: Klick auf die Spur springt zu Folge ${nachKlick.jetzt} (erwartet ≈ ${erwartet}), Cover geladen`);

    // Mausrad bzw. Wischen auf der Walze bewegt den Griff mit
    const vor = await zustand(pg);
    if (handy) {
      const w = vor.walze;
      await pg.evaluate(async ([x, y0, dy]) => {
        const el = document.elementFromPoint(x, y0);
        const t = (y) => new Touch({ identifier: 1, target: el, clientX: x, clientY: y, pageX: x, pageY: y + scrollY });
        const feuer = (typ, y, an) => el.dispatchEvent(new TouchEvent(typ, { bubbles: true, cancelable: true, touches: an ? [t(y)] : [], targetTouches: an ? [t(y)] : [], changedTouches: [t(y)] }));
        feuer("touchstart", y0, true);
        for (let i = 1; i <= 12; i++) { await new Promise((r) => setTimeout(r, 25)); feuer("touchmove", y0 + (dy * i) / 12, true); }
        feuer("touchend", y0 + dy, false);
      }, [w.left + w.width / 2, w.top + 420, -80]);
    } else {
      await pg.mouse.move(vor.walze.left + vor.walze.width / 2, vor.walze.top + 300);
      await pg.mouse.wheel(0, 100);
    }
    await warten(pg);
    const nach = await zustand(pg);
    meld(nach.jetzt === vor.jetzt - 1 && nach.laufY > vor.laufY, `${breite}px /entwurf/folgen/: ${handy ? "Wischen" : "Mausrad"} auf der Walze → Griff wandert mit (${vor.jetzt} → ${nach.jetzt}, ${Math.round(vor.laufY)} → ${Math.round(nach.laufY)} px)`);

    // Tastatur auf dem Griff
    await pg.keyboard.press("Tab"); // Tastatur-Modus für :focus-visible
    await pg.focus(".reg-leiste-griff");
    await pg.keyboard.press("End");
    await warten(pg);
    const ende = await zustand(pg);
    await pg.keyboard.press("Home");
    await pg.keyboard.press("ArrowDown");
    await warten(pg);
    const pfeil = await zustand(pg);
    await pg.keyboard.press("PageDown");
    await warten(pg);
    const bildAb = await zustand(pg);
    const monatNeueste = monat(neueste.datum);
    const idxAnderer = folgenSort.findIndex((f) => monat(f.datum) !== monatNeueste);
    const ersterAnderer = folgenSort.length - idxAnderer;
    const fokus = await pg.evaluate(() => document.activeElement?.matches(".reg-leiste-griff:focus-visible") && getComputedStyle(document.querySelector(".reg-leiste-griff"), "::after").outlineStyle !== "none");
    meld(ende.jetzt === 1 && pfeil.jetzt === folgenSort.length - 1 && bildAb.jetzt === ersterAnderer && bildAb.blase.an && fokus && bildAb.text === `${monat(folgenSort[idxAnderer].datum)}, Folge ${ersterAnderer} von ${folgenSort.length}`,
      `${breite}px /entwurf/folgen/: Tastatur Ende → ${ende.jetzt}, Pos1+↓ → ${pfeil.jetzt}, Bild ab → ${bildAb.jetzt} (erwartet ${ersterAnderer}), Fokusrahmen + Blase, „${bildAb.text}“`);

    // Thema Reisen: Leiste zählt nur Reise-Folgen
    await pg.goto(`${ziel}?thema=reisen`, { waitUntil: "networkidle", timeout: 60000 });
    await warten(pg, 500);
    const th = await zustand(pg);
    await pg.evaluate(() => document.querySelector(".reg-leiste-griff").scrollIntoView({ block: "center" }));
    await ziehen(th.leiste.bottom + 900, false);
    const thUnten = await zustand(pg);
    meld(th.max === reisen.length && th.text.endsWith(`Folge ${reisen.length} von ${reisen.length}`) && thUnten.jetzt === 1 && thUnten.vorne.endsWith(`/episodes/${reisen[reisen.length - 1].slug}/`) && thUnten.griff.height >= 52 && !th.quer,
      `${breite}px /entwurf/folgen/?thema=reisen: Leiste zählt ${th.max} Folgen (erwartet ${reisen.length}), unten = älteste Reise-Folge, Griff ${Math.round(thUnten.griff.height)} px`);
    await ctx.close();
  }
  // reduced-motion: keine Übergänge; ohne JS keine Leiste
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
    const pg = await ctx.newPage();
    await pg.goto(ziel, { waitUntil: "networkidle", timeout: 60000 });
    const t = await pg.evaluate(() => [".reg-leiste-lauf", ".reg-leiste-blase", ".reg-zylinder"].map((s) => getComputedStyle(document.querySelector(s)).transitionDuration));
    meld(t.every((d) => d.split(",").every((x) => parseFloat(x) === 0)), `1280px /entwurf/folgen/ reduced-motion: keine Übergänge (${t.join(" | ")})`);
    await ctx.close();
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 900 }, javaScriptEnabled: false });
    const pg2 = await ctx2.newPage();
    await pg2.goto(ziel, { waitUntil: "load", timeout: 60000 });
    const ohne = await pg2.evaluate(() => ({ leiste: document.querySelector(".reg-leiste")?.getClientRects().length ?? 0, karten: [...document.querySelectorAll(".reg-platz")].filter((l) => l.getClientRects().length).length, quer: document.documentElement.scrollWidth > innerWidth }));
    meld(ohne.leiste === 0 && ohne.karten === folgenSort.length && !ohne.quer, `390px /entwurf/folgen/ ohne JavaScript: keine Leiste, Liste mit ${ohne.karten} Folgen`);
    await ctx2.close();
  }
}

await browser.close();
if (fehlerGesamt) {
  console.log(`\nBildprüfung FEHLGESCHLAGEN: ${fehlerGesamt} Fehler.`);
  process.exit(1);
}
console.log("\nBildprüfung ok: kein Bild, keine Schrift, kein CSS/JS mit Fehler.");
