// Arabic-aware search normalization + collation (T3).
//
// Goal: a user typing an Arabic query finds stock whether or not they
// type diacritics (tashkeel), tatweel/kashida (ـ), the "wrong" alef
// hamza form, teh marbuta vs heh, or alef maksura vs yeh. Latin text
// is only lower-cased, so existing French/SKU search is unaffected.
//
// Documented equivalence choices (search recall over precision):
// - Diacritics U+064B–U+0652 and U+0670 are stripped, as is tatweel
//   U+0640 — vowel marks never distinguish the intended item here.
// - Alef variants أ إ آ ٱ all fold to plain ا (U+0627); hamza carriers
//   ؤ fold to و and ئ to ي (common keyboard substitutions).
// - ة (teh marbuta) folds to ه (heh): ة/ه are freely interchanged in
//   informal typing (مدرسة ≈ مدرسه). This can over-match distinct
//   words; accepted trade-off for a search box, never for identifiers.
// - ى (alef maksura) folds to ي (yeh): مستوى ≈ مستوي.
// Sorting is NOT done on normalized text: labels keep their original
// spelling and are ordered with Intl.Collator (see createTextCollator),
// which already ranks alef forms and diacritics sanely.

const DIACRITICS = /[ً-ْٰ]/g;
const TATWEEL = /ـ/g;
const ALEF_VARIANTS = /[أإآٱ]/g;
const HAMZA_CARRIERS: Record<string, string> = { ؤ: 'و', ئ: 'ي' };

/** Normalize a query or haystack for Arabic-tolerant substring search. */
export function normalizeArabicSearch(value: string): string {
  return value
    .normalize('NFC')
    .replace(TATWEEL, '')
    .replace(DIACRITICS, '')
    .replace(ALEF_VARIANTS, 'ا')
    .replace(/[ؤئ]/g, (ch) => HAMZA_CARRIERS[ch] ?? ch)
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when `query` matches `haystack` under Arabic normalization. */
export function matchesArabicSearch(haystack: string, query: string): boolean {
  const needle = normalizeArabicSearch(query);
  if (!needle) return true;
  return normalizeArabicSearch(haystack).includes(needle);
}

/**
 * Locale collator for sorting display labels (item names).
 * `sensitivity: 'base'` ignores case/diacritic differences so the
 * order stays stable regardless of how labels were typed.
 */
export function createTextCollator(locale: string): Intl.Collator {
  return new Intl.Collator(locale, { sensitivity: 'base' });
}

/** Arabic collator singleton (ledger item lists, ar UI). */
export const arabicCollator: Intl.Collator = createTextCollator('ar');

/** Compare two labels with the Arabic collator. */
export function compareArabicText(a: string, b: string): number {
  return arabicCollator.compare(a, b);
}
