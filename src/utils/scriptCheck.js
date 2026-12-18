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

/** ISO 15924 script subtags a locale can name, such as "uz_Cyrl" or "zh-Hant". */
const SCRIPT_SUBTAGS = {
	arab: ['Arabic'],
	armn: ['Armenian'],
	beng: ['Bengali'],
	cyrl: ['Cyrillic'],
	deva: ['Devanagari'],
	ethi: ['Ethiopic'],
	geor: ['Georgian'],
	grek: ['Greek'],
	gujr: ['Gujarati'],
	guru: ['Gurmukhi'],
	hang: ['Hangul'],
	hani: ['Han'],
	hans: ['Han'],
	hant: ['Han'],
	hebr: ['Hebrew'],
	hira: ['Hiragana'],
	jpan: ['Han', 'Hiragana', 'Katakana'],
	kana: ['Katakana'],
	khmr: ['Khmer'],
	knda: ['Kannada'],
	kore: ['Hangul', 'Han'],
	laoo: ['Lao'],
	mlym: ['Malayalam'],
	mymr: ['Myanmar'],
	sinh: ['Sinhala'],
	taml: ['Tamil'],
	telu: ['Telugu'],
	thai: ['Thai'],
	tibt: ['Tibetan'],
};

/** A Greek letter with no Greek letter next to it, such as π, Δ or the μ in "10 μm". */
const LONE_GREEK_LETTER = /(?<!\p{Script=Greek})\p{Script=Greek}(?!\p{Script=Greek})/gu;

/**
 * Lists the alphabets a text uses. A lone Greek letter counts as a symbol, not as Greek.
 *
 * @since TBD
 *
 * @param {string} text - Text to look at.
 *
 * @return {Set<string>} Unicode script names.
 */
function scriptsIn(text) {
	const cleaned = text.replace(LONE_GREEK_LETTER, '');

	return new Set(SCRIPT_PATTERNS.filter(([, pattern]) => pattern.test(cleaned)).map(([script]) => script));
}

/**
 * Turns a source string into the characters it shows: numeric HTML entities, even ones written
 * as "&amp;#3609;", become their characters, and compatibility forms such as the micro sign "µ"
 * become the letters they stand for.
 *
 * @since TBD
 *
 * @param {string} text - Source text.
 *
 * @return {string} Decoded text.
 */
function decodeSource(text) {
	return text
		.replace(/&(?:amp;)*#(x[0-9a-f]+|\d+);/gi, (match, code) => {
			const point = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : parseInt(code, 10);

			return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
		})
		.normalize('NFKC');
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

	const [language, ...subtags] = targetLang.toLowerCase().split(/[_-]/);

	if (!LATIN_LANGUAGES.includes(language) && !OTHER_SCRIPTS[language]) {
		return [];
	}

	// A locale such as "uz_Cyrl" names its alphabet.
	const named = subtags.flatMap((subtag) => SCRIPT_SUBTAGS[subtag] || []);
	const allowed = new Set(['Latin', ...(OTHER_SCRIPTS[language] || []), ...named, ...scriptsIn(decodeSource(`${entry.msgid || ''} ${entry.msgid_plural || ''}`))]);

	return [...scriptsIn(translation)].filter((script) => !allowed.has(script));
}
