import fs from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import FolgenRegister from "@/app/episodes/FolgenRegister";

// ENTWURF /entwurf/folgen/ — NUR VORSCHAU (Route legt scripts/entwuerfe.mjs
// nur im Vorschau-Build an, live 404). Gleiche Seite wie /episodes/, dazu
// rechts neben der Walze die Scrollleiste „Variante B“ (Wunsch Hagen):
// Griff zum Ziehen durch alle Folgen, Blase mit Monat/Jahr und
// „Folge x von y“. Logik in RegisterWalze.tsx (Prop leiste), Stile
// ./leiste.css (inline ohne Kommentare). noindex, eigenes Canonical, nicht
// in sitePages/Navigation.

const leisteCss = fs
  .readFileSync(path.join(process.cwd(), "src/entwuerfe/folgen/leiste.css"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\n\s*\n/g, "\n");

export const metadata: Metadata = {
  title: "Entwurf Alle Folgen",
  description: "Entwurf der Folgenübersicht mit Scrollleiste (nur Vorschau).",
  alternates: { canonical: "/entwurf/folgen/" },
  robots: { index: false, follow: false },
};

export default function EntwurfFolgen() {
  return (
    <>
      <style href="folgen-leiste-entwurf" precedence="default">
        {leisteCss}
      </style>
      {/* Ohne JavaScript: keine Leiste, Liste wie auf /episodes/ */}
      <noscript>
        <style>{".reg-leiste{display:none!important}.reg-spalte.mit-leiste{display:block}"}</style>
      </noscript>
      <p className="entwurf-balken">Entwurf – nicht live</p>
      <FolgenRegister leiste />
    </>
  );
}
