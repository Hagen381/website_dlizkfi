import type { Metadata } from "next";
import FolgenRegister from "./FolgenRegister";
import { siteConfig } from "@/lib/site-config";

// Folgenübersicht /episodes/ — Inhalt in ./FolgenRegister.tsx (Beschreibung
// dort), hier nur die Metadaten.

// Titel „Alle Folgen — <Podcastname>“ (Muster wie die anderen Seiten; „Podcast“
// stünde sonst doppelt). og:/twitter:title gleich; openGraph/twitter ersetzen
// die Angaben aus layout.tsx ganz, deshalb vollständig.
const titel = "Alle Folgen";
const beschreibung = "Alle Folgen des Podcasts „Das Leben ist zu kurz für irgendwann“: Auswandern nach Thailand, Familie, Mut und das Leben auf Koh Samui.";
export const metadata: Metadata = {
  title: titel,
  description: beschreibung,
  alternates: { canonical: "/episodes/" },
  openGraph: {
    type: "website",
    locale: "de_DE",
    siteName: siteConfig.name,
    url: "/episodes/",
    title: `${titel} — ${siteConfig.name}`,
    description: beschreibung,
    images: [{ url: "/images/og-cover.jpg", width: 1200, height: 1200, alt: siteConfig.name }],
  },
  twitter: { card: "summary", title: `${titel} — ${siteConfig.name}`, description: beschreibung, images: ["/images/og-cover.jpg"] },
};

export default function Folgen() {
  return <FolgenRegister />;
}
