import type { Dictionary } from "@blocknote/core";
import * as locales from "@blocknote/core/locales";

// BlockNote ships its own menu/toolbar strings per language. This maps the interface language onto
// the dictionary BlockNote provides for it. Czech and Swedish have no BlockNote dictionary and use
// English, as does any language not listed.
const BY_BASE: Record<string, Dictionary> = {
  pt: locales.pt, es: locales.es, fr: locales.fr, de: locales.de, nl: locales.nl, pl: locales.pl,
  nb: locales.no, no: locales.no, nn: locales.no, zh: locales.zh, ja: locales.ja, ar: locales.ar,
  en: locales.en,
};

export function blockNoteDictionary(language: string): Dictionary {
  const base = language.toLowerCase().split("-")[0];
  return BY_BASE[base] ?? locales.en;
}
