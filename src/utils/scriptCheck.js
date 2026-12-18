/**
 * Finds words a model wrote in the wrong alphabet, such as "No tienes अनुमति para editar"
 * in Spanish or "Auswahltекст" in German.
 *
 * @since TBD
 */

/** Alphabets checked, by their Unicode script name. Digits and punctuation belong to none. */
const SCRIPTS = ['Latin', 'Cyrillic', 'Greek', 'Armenian', 'Georgian', 'Hebrew', 'Arabic', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Thai', 'Lao', 'Tibetan', 'Myanmar', 'Khmer', 'Ethiopic', 'Hangul', 'Hiragana', 'Katakana', 'Han'];

const SCRIPT_PATTERNS = SCRIPTS.map((script) => [script, new RegExp(`\\p{Script=${script}}`, 'u')]);

const LATIN_LANGUAGES = ['af', 'az', 'ca', 'cs', 'cy', 'da', 'de', 'en', 'eo', 'es', 'et', 'eu', 'fi', 'fr', 'ga', 'gl', 'hr', 'hu', 'id', 'is', 'it', 'lt', 'lv', 'ms', 'mt', 'nb', 'nl', 'nn', 'no', 'pl', 'pt', 'ro', 'sk', 'sl', 'sq', 'sv', 'sw', 'tl', 'tr', 'uz', 'vi'];

/** Alphabets a language writes in besides Latin, which every language may use for names. */
const OTHER_SCRIPTS = {
	am: ['Ethiopic'],
	ar: ['Arabic'],
	be: ['Cyrillic'],
	bg: ['Cyrillic'],
	bn: ['Bengali'],
	bs: ['Cyrillic'],
	ckb: ['Arabic'],
	el: ['Greek'],
	fa: ['Arabic'],
	gu: ['Gujarati'],
	he: ['Hebrew'],
	hi: ['Devanagari'],
	hy: ['Armenian'],
	ja: ['Han', 'Hiragana', 'Katakana'],
	ka: ['Georgian'],
	kk: ['Cyrillic'],
	km: ['Khmer'],
	kn: ['Kannada'],
	ko: ['Hangul', 'Han'],
	ky: ['Cyrillic'],
	lo: ['Lao'],
	mk: ['Cyrillic'],
	ml: ['Malayalam'],
	mn: ['Cyrillic'],
	mr: ['Devanagari'],
	my: ['Myanmar'],
	ne: ['Devanagari'],
	pa: ['Gurmukhi'],
	ps: ['Arabic'],
	ru: ['Cyrillic'],
	si: ['Sinhala'],
	sr: ['Cyrillic'],
	ta: ['Tamil'],
	te: ['Telugu'],
	th: ['Thai'],
	uk: ['Cyrillic'],
	ur: ['Arabic'],
	zh: ['Han'],
};

/**
 * Lists the alphabets a text uses.
 *
 * @since TBD
 *
 * @param {string} text - Text to look at.
 *
 * @return {Set<string>} Unicode script names.
 */
function scriptsIn(text) {
	return new Set(SCRIPT_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([script]) => script));
}

/**
 * Finds alphabets in a translation that the target language does not write in and the source
 * does not contain.
 *
 * @since TBD
 *
 * @param {string} translation - Translation text.
 * @param {Object} entry       - Entry with msgid and optional msgid_plural.
 * @param {string} targetLang  - Target locale, such as "es_ES" or "pt-BR".
 *
 * @return {Array<string>} Unexpected script names, empty when the translation is fine or the
 *                         language is not in the table.
 */
export function findForeignScripts(translation, entry, targetLang) {
	if (!translation || !targetLang) {
		return [];
	}

	const language = targetLang.toLowerCase().split(/[_-]/)[0];

	if (!LATIN_LANGUAGES.includes(language) && !OTHER_SCRIPTS[language]) {
		return [];
	}

	const allowed = new Set(['Latin', ...(OTHER_SCRIPTS[language] || []), ...scriptsIn(`${entry.msgid || ''} ${entry.msgid_plural || ''}`)]);

	return [...scriptsIn(translation)].filter((script) => !allowed.has(script));
}
