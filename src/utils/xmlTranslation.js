/**
 * XML-based translation utilities.
 * Provides simple and reliable XML format for AI translation requests.
 *
 * @since 1.0.0
 */

import { getLanguageName } from './languageMapping.js';
import { createEmptyValidationStats } from './validationStats.js';
import { findForeignScripts } from './scriptCheck.js';

/**
 * A PHP sprintf placeholder up to its type letter: %[position$][flags][width][.precision].
 *
 * A space flag is not read, and a "-" flag only with a width, because in text such as
 * "100% stacked", "100%-os" or "%-endring" the percent sign is not a placeholder.
 *
 * @since TBD
 */
const PLACEHOLDER_PREFIX = String.raw`%(?:\d+\$)?(?:[+0'#]*-[-+0'#]*(?:\*|\d+)|[+0'#]*(?:\*|\d+)?)(?:\.(?:\*|\d+))?`;
const PLACEHOLDER_REGEX = new RegExp(`${PLACEHOLDER_PREFIX}[bcdeEfFgGosuxX]`, 'g');
const NUMERIC_PLACEHOLDER_REGEX = new RegExp(`^${PLACEHOLDER_PREFIX}[dfueEfFgGuxX]$`);

/**
 * Builds XML prompt for translation batch with optional dictionary examples.
 *
 * @since 1.0.0
 *
 * @param {Array}  batch            - Array of translation entries.
 * @param {string} targetLang       - Target language code.
 * @param {number} pluralCount      - Number of plural forms for target language.
 * @param {Array}  dictionaryMatches - Optional dictionary examples to include.
 *
 * @return {Object} Object containing xmlPrompt (dictionary and batch together), dictionaryPrompt (dictionary only, empty without one), batchPrompt (batch only), dictionaryCount and metadata.
 */
export function buildXmlPrompt(batch, targetLang, pluralCount, dictionaryMatches = []) {
	const languageName = getLanguageName(targetLang);
	const header = `Translate to ${languageName}:\n\n`;
	const dictionarySources = dictionaryMatches
		.map((match, index) => {
			const ph = extractPlaceholders(match.source);
			const phAttr = ph ? `placeholders="${escapeXmlAttribute(ph)}"` : 'placeholders="none"';

			return `<source i="${index + 1}" ${phAttr}>${escapeXmlAttribute(match.source)}</source>\n`;
		})
		.join('');

	// Batch indices continue after the dictionary's, so a reply that repeats a dictionary entry is never read as a batch string.
	const startIndex = dictionaryMatches.length + 1;
	let prompt = '';

	const hasPlurals = batch.some((entry) => entry.msgid_plural);

	const xmlTags = batch
		.map((entry, index) => {
			const actualIndex = startIndex + index;
			const attrs = [`i="${actualIndex}"`];

			if (entry.extractedComments) {
				attrs.push(`c="${escapeXmlAttribute(entry.extractedComments)}"`);
			}

			// Include expected placeholders so the LLM can verify its output.
			const ph = extractPlaceholders(entry.msgid);

			if (ph) {
				attrs.push(`placeholders="${escapeXmlAttribute(ph)}"`);
			} else {
				attrs.push('placeholders="none"');
			}

			// For plural forms, use separate <singular> and <plural> tags.
			if (entry.msgid_plural) {
				return `<source ${attrs.join(' ')}>
  <singular>${escapeXmlAttribute(entry.msgid)}</singular>
  <plural>${escapeXmlAttribute(entry.msgid_plural)}</plural>
</source>`;
			}

			// For singular forms, use simple format.
			return `<source ${attrs.join(' ')}>${escapeXmlAttribute(entry.msgid)}</source>`;
		})
		.join('\n');

	prompt += xmlTags + '\n\nRespond:\n';

	if (hasPlurals) {
		const formTags = Array.from({ length: pluralCount }, (_, i) => `<f${i}>translation for form ${i}</f${i}>`).join('');

		prompt += `For entries with <singular> and <plural> tags, provide ${pluralCount} plural forms:\n`;
		prompt += `Format: <t i="N">${formTags}</t>\n\n`;
		prompt += `For all other entries (no <singular>/<plural>), provide a single translation:\n`;
		prompt += `Format: <t i="N">translation</t>\n`;
	} else {
		prompt += `Format: <t i="N">translation</t>\n`;
	}

	const dictionaryBlock = dictionarySources ? `<!-- Dictionary Examples for Consistency -->\n${dictionarySources}<!-- End Dictionary Examples -->\n\n` : '';

	return {
		xmlPrompt: header + dictionaryBlock + prompt,
		dictionaryPrompt: dictionarySources ? `${header}${dictionarySources}\nRespond:\nFormat: <t i="N">translation</t>\n` : '',
		batchPrompt: header + prompt,
		dictionaryCount: dictionaryMatches.length,
		metadata: {
			hasDictionary: dictionaryMatches.length > 0,
			dictionaryEntries: dictionaryMatches.length,
			batchStartIndex: startIndex,
		},
	};
}

/**
 * Builds the chat messages for a batch. With dictionary matches, the dictionary goes first as
 * a finished exchange and the last user message holds the batch, so the model always ends on
 * the strings it has to translate.
 *
 * @since 1.4.0
 *
 * @param {string} systemPrompt      - System prompt.
 * @param {Array}  batch             - Array of translation entries.
 * @param {string} targetLang        - Target language code.
 * @param {number} pluralCount       - Number of plural forms for target language.
 * @param {Array}  dictionaryMatches - Optional dictionary examples to include.
 *
 * @return {Object} Object containing messages, dictionaryCount and the buildXmlPrompt() result as promptResult.
 */
export function buildTranslationMessages(systemPrompt, batch, targetLang, pluralCount, dictionaryMatches = []) {
	const promptResult = buildXmlPrompt(batch, targetLang, pluralCount, dictionaryMatches);
	const messages = [{ role: 'system', content: systemPrompt }];

	if (dictionaryMatches.length === 0) {
		messages.push({ role: 'user', content: promptResult.batchPrompt });

		return { messages, dictionaryCount: 0, promptResult };
	}

	const exampleTerms = dictionaryMatches
		.slice(0, 2)
		.map((match) => `"${match.source}" MUST be translated as "${match.target}"`)
		.join(' and ');

	messages.push(
		{ role: 'user', content: promptResult.dictionaryPrompt },
		{ role: 'assistant', content: buildDictionaryResponse(dictionaryMatches) },
		{
			role: 'user',
			content: `IMPORTANT: When translating the following strings, you MUST use the exact dictionary translations shown above for any terms that appear in the dictionary. For example, ${exampleTerms}. Use these exact translations, not alternatives.\n\n${promptResult.batchPrompt}`,
		}
	);

	return { messages, dictionaryCount: promptResult.dictionaryCount, promptResult };
}

/**
 * Creates dictionary response content for AI context.
 * Builds the expected AI response for dictionary examples.
 *
 * @since 1.0.0
 *
 * @param {Array} dictionaryMatches - Dictionary examples.
 *
 * @return {string} Dictionary response XML content.
 */
export function buildDictionaryResponse(dictionaryMatches) {
	return dictionaryMatches.map((match, index) => `<t i="${index + 1}">${escapeXmlAttribute(match.target)}</t>`).join('\n');
}

/**
 * Validates plural form translations.
 * Ensures correct form count and warns about incomplete translations.
 *
 * @since 1.1.0
 *
 * @param {Array<string>} forms - Array of translated forms.
 * @param {string} originalMsgid - Original msgid for logging context.
 * @param {number} expectedCount - Expected number of plural forms.
 * @param {number} itemId - Item ID for logging.
 * @param {Object} logger - Logger instance.
 * @param {number} verbosityLevel - Logger verbosity level (0-3). Warnings shown at level 2+.
 *
 * @return {Object} Object with correctedForms array and hasIssues boolean.
 */
function validatePluralForms(forms, originalMsgid, expectedCount, itemId, logger, verbosityLevel = 1) {
	let correctedForms = [...forms];
	let hasIssues = false;
	const issues = [];

	// Find first non-empty form to use as fallback.
	const fallbackForm = correctedForms.find((f) => f && f.trim() !== '') || '';

	// Ensure we have exactly the right number of forms.
	if (correctedForms.length < expectedCount) {
		hasIssues = true;

		issues.push(`insufficient forms (expected ${expectedCount}, got ${correctedForms.length})`);

		if (verbosityLevel >= 2) {
			logger.warn(`Insufficient plural forms at index ${itemId} for "${originalMsgid.substring(0, 50)}...": ` + `Expected ${expectedCount}, got ${correctedForms.length}. Padding with first form as fallback.`);
		}

		while (correctedForms.length < expectedCount) {
			correctedForms.push(fallbackForm);
		}
	} else if (correctedForms.length > expectedCount) {
		hasIssues = true;

		issues.push(`excess forms (expected ${expectedCount}, got ${correctedForms.length})`);

		if (verbosityLevel >= 2) {
			logger.warn(`Too many plural forms at index ${itemId} for "${originalMsgid.substring(0, 50)}...": ` + `Expected ${expectedCount}, got ${correctedForms.length}. Truncating.`);
		}

		correctedForms = correctedForms.slice(0, expectedCount);
	}

	// Warn about empty forms (except when all are empty - likely not translated yet).
	const nonEmptyCount = correctedForms.filter((f) => f && f.trim() !== '').length;

	if (nonEmptyCount > 0 && nonEmptyCount < expectedCount) {
		hasIssues = true;

		const emptyIndices = correctedForms.map((f, i) => (f && f.trim() !== '' ? null : i)).filter((i) => i !== null);

		issues.push(`incomplete forms (empty at indices [${emptyIndices.join(', ')}])`);

		if (verbosityLevel >= 2) {
			logger.warn(`Incomplete plural forms at index ${itemId} for "${originalMsgid.substring(0, 50)}...": ` + `Forms at indices [${emptyIndices.join(', ')}] are empty. Filling with first form as fallback.`);
		}

		// Fill empty forms with the first non-empty form as fallback.
		correctedForms = correctedForms.map((f) => (f && f.trim() !== '' ? f : fallbackForm));
	}

	if (hasIssues && verbosityLevel >= 3) {
		logger.debug(`Plural issues at index ${itemId}: ${issues.join(', ')}`);
		logger.debug(`Corrected forms:`, correctedForms);
	}

	return { correctedForms, hasIssues };
}

/**
 * Parses XML response and extracts translations, accounting for dictionary indices.
 *
 * @since 1.0.0
 *
 * @param {string} xmlResponse    - XML response from AI provider.
 * @param {Array}  batch          - Original batch for fallback.
 * @param {number} pluralCount    - Expected number of plural forms.
 * @param {Object} logger         - Logger instance.
 * @param {number} dictionaryCount - Number of dictionary entries to skip.
 * @param {number} verbosityLevel - Logger verbosity level (0-3). Warnings shown at level 2+.
 * @param {string} targetLang     - Target locale, used to find words in the wrong alphabet.
 *
 * @return {Object} Object with translations array, validationStats and missingIndexes (batch indexes
 *                  with no usable answer: left out of the reply, or written partly in another alphabet).
 */
export function parseXmlResponse(xmlResponse, batch, pluralCount, logger, dictionaryCount = 0, verbosityLevel = 1, targetLang = '') {
	const result = batch.map((entry) => ({
		msgid: entry.msgid,
		msgstr: Array(entry.msgid_plural ? pluralCount : 1).fill(''),
	}));

	const validationStats = createEmptyValidationStats();
	const answered = new Set();
	const listMissing = () => batch.map((_, index) => index).filter((index) => !answered.has(index));

	if (!xmlResponse || xmlResponse.trim() === '') {
		if (verbosityLevel >= 2) {
			logger.warn('Empty XML response received');
		}

		return { translations: result, validationStats, missingIndexes: listMissing() };
	}

	try {
		// The lookahead stops a wrapper such as `<translations>` from opening the first block.
		const translationBlocks = xmlResponse.match(/<t(?=[\s>])[^>]*>[\s\S]*?<\/t>/g);

		if (!translationBlocks) {
			if (verbosityLevel >= 2) {
				logger.warn('No translation blocks found in XML response');
			}

			return { translations: result, validationStats, missingIndexes: listMissing() };
		}

		translationBlocks.forEach((block) => {
			const indexMatch = block.match(/i="(\d+)"/);

			if (!indexMatch) {
				logger.warn('No index found in translation block');
				return;
			}

			const responseIndex = parseInt(indexMatch[1], 10);

			// Skip dictionary indices - only process translation indices.
			if (responseIndex <= dictionaryCount) {
				return;
			}

			// Convert to 0-based batch index.
			const batchIndex = responseIndex - dictionaryCount - 1;

			if (batchIndex < 0 || batchIndex >= batch.length) {
				logger.warn(`Invalid batch index ${batchIndex} (response index ${responseIndex}) in translation block`);

				return;
			}

			answered.add(batchIndex);

			// Tolerate stray characters inside the tag (models occasionally emit `<f0">`);
			// a strict match drops the whole entry to the singular branch and blanks every form.
			const hasFormTags = /<f0(?=[\s">])[^>]*>/.test(block);
			const isSingularEntry = !batch[batchIndex].msgid_plural;

			if (hasFormTags && !isSingularEntry) {
				const forms = [];

				for (let i = 0; i < pluralCount; i++) {
					const formRegex = new RegExp(`<f${i}(?=[\\s">])[^>]*>(.*?)</f${i}(?=[\\s">])[^>]*>`, 's');
					const formMatch = block.match(formRegex);

					if (formMatch) {
						const source = i === 0 ? batch[batchIndex].msgid : batch[batchIndex].msgid_plural || batch[batchIndex].msgid;
						const translation = normalizeNbsp(decodeXmlEntities(formMatch[1]), source);

						forms[i] = translation;
					} else {
						if (verbosityLevel >= 2) {
							logger.warn(`Missing f${i} form in translation block for index ${responseIndex}`);
						}
						forms[i] = '';
					}
				}

				// Validate and auto-correct plural forms.
				const { correctedForms, hasIssues } = validatePluralForms(forms, batch[batchIndex].msgid, pluralCount, responseIndex, logger, verbosityLevel);

				if (hasIssues) {
					validationStats.stringsWithPluralIssues++;
				}

				result[batchIndex].msgstr = correctedForms;
			} else if (hasFormTags && isSingularEntry) {
				// AI incorrectly returned plural forms for a singular entry.
				// Extract only form 0 and discard the rest.
				const formRegex = /<f0(?=[\s">])[^>]*>(.*?)<\/f0(?=[\s">])[^>]*>/s;
				const formMatch = block.match(formRegex);

				if (formMatch) {
					const translation = normalizeNbsp(decodeXmlEntities(formMatch[1]), batch[batchIndex].msgid);

					result[batchIndex].msgstr = [translation];
				}
			} else {
				const contentMatch = block.match(/<t(?=[\s>])[^>]*>(.*?)<\/t>/s);

				if (contentMatch) {
					const translation = normalizeNbsp(decodeXmlEntities(contentMatch[1]), batch[batchIndex].msgid);

					// If this entry expects plural forms, validate the result
					if (batch[batchIndex].msgid_plural) {
						if (verbosityLevel >= 2) {
							logger.warn(`Missing plural forms at index ${responseIndex} for "${batch[batchIndex].msgid.substring(0, 50)}...": ` + `Expected ${pluralCount} forms but received singular translation. Using single translation for form 0 only.`);
						}
						const { correctedForms, hasIssues } = validatePluralForms([translation], batch[batchIndex].msgid, pluralCount, responseIndex, logger, verbosityLevel);

						if (hasIssues) {
							validationStats.stringsWithPluralIssues++;
						}

						result[batchIndex].msgstr = correctedForms;
					} else {
						result[batchIndex].msgstr = [translation];
					}
				} else {
					if (verbosityLevel >= 2) {
						logger.warn(`Could not extract translation from block for index ${responseIndex}`);
					}
				}
			}
		});

		// Post-process: reject translations that still contain our batch markup. A malformed
		// reply (e.g. a repeated `<t i="15">`) otherwise ships the tag to users.
		for (let idx = 0; idx < result.length; idx++) {
			const entry = batch[idx];
			const leakedTags = result[idx].msgstr.flatMap((translation) => findLeakedMarkup(translation, entry));

			if (leakedTags.length === 0) {
				continue;
			}

			if (verbosityLevel >= 1) {
				logger.warn(`Leftover batch markup in translation of "${entry.msgid.substring(0, 50)}..." — ` + `found ${leakedTags.join(' ')}. Blanking translation.`);
			}

			result[idx].msgstr = result[idx].msgstr.map(() => '');
			validationStats.stringsWithLeakedMarkup++;
			validationStats.blankedStrings.push({
				msgid: entry.msgid.substring(0, 100),
				reason: 'markup',
				found: leakedTags.join(' '),
			});
		}

		// Post-process: reject translations with words in an alphabet the language does not use,
		// such as "No tienes अनुमति para editar". A second request usually gets them right.
		for (let idx = 0; idx < result.length; idx++) {
			const entry = batch[idx];
			const foreign = [...new Set(result[idx].msgstr.flatMap((translation) => findForeignScripts(translation, entry, targetLang)))];

			if (foreign.length === 0) {
				continue;
			}

			if (verbosityLevel >= 1) {
				logger.warn(`Words in another alphabet (${foreign.join(', ')}) in translation of "${entry.msgid.substring(0, 50)}...". Blanking translation.`);
			}

			result[idx].msgstr = result[idx].msgstr.map(() => '');
			answered.delete(idx);
			validationStats.stringsWithForeignScript++;
			validationStats.blankedStrings.push({
				msgid: entry.msgid.substring(0, 100),
				reason: 'script',
				found: foreign.join(', '),
			});
		}

		// Post-process: reject translations where placeholders don't match the source.
		for (let idx = 0; idx < result.length; idx++) {
			const entry = batch[idx];
			const singularPh = extractPlaceholders(entry.msgid);
			const pluralPh = entry.msgid_plural ? extractPlaceholders(entry.msgid_plural) : singularPh;
			let hasBlankedForm = false;

			for (let fi = 0; fi < result[idx].msgstr.length; fi++) {
				const translation = result[idx].msgstr[fi];

				if (!translation) {
					continue;
				}

				// Form 0 validates against singular, forms 1+ against plural.
				// For plural strings, form 0 (singular) may legitimately drop %d/%d
				// when the language uses a word like "one" instead of the number.
				// A language with one plural form (Japanese, Chinese, Korean) uses form 0 for
				// every count, so it validates against the plural.
				const expectedPh = fi === 0 && pluralCount !== 1 ? singularPh : pluralPh;
				const transPlaceholders = extractPlaceholders(translation);

				let isValid = expectedPh === transPlaceholders;

				// Form 0 often covers more than one count: 0 and 1 in French, 1, 21, 31 and so on
				// in Russian. For "One file" / "%d files" it then needs the number from the plural.
				if (!isValid && fi === 0 && entry.msgid_plural) {
					isValid = pluralPh === transPlaceholders;
				}

				if (!isValid && entry.msgid_plural && pluralCount > 1) {
					// Plural forms that represent specific small counts may
					// legitimately drop %d and use words instead:
					// - Form 0 (zero/singular): "no items" or "one item"
					// - Form 1 (one/singular in 6-form languages): "مراجعة واحدة"
					// - Form 2 (two/dual in 6-form languages): "مراجعتان"
					// Not allowed when pluralCount === 1 (Japanese, Chinese, Korean)
					// because form 0 is the ONLY form and must retain all placeholders.
					const isSmallCountForm = fi === 0 || (pluralCount === 6 && fi <= 2);

					if (isSmallCountForm) {
						// Allow dropping only numeric placeholders (%d, %f, %u and
						// positional variants). String placeholders (%s, %1$s) must
						// always be retained — they carry non-count data.
						// NOTE: pluralCount === 6 only matches Arabic in our current
						// locale map. If a non-Arabic 6-form language is added, revisit.
						// Uses frequency maps (not Sets) to preserve duplicate placeholder counts.
						const expectedArr = (expectedPh || '').split(',').filter(Boolean);
						const transArr = (transPlaceholders || '').split(',').filter(Boolean);

						const buildFreqMap = (arr) => {
							const freq = {};

							for (const p of arr) {
								freq[p] = (freq[p] || 0) + 1;
							}

							return freq;
						};

						const expectedFreq = buildFreqMap(expectedArr);
						const transFreq = buildFreqMap(transArr);

						// Find dropped placeholders (count-aware).
						// A numeric placeholder can only be dropped entirely (all
						// instances), not partially. "%d of %d" → dropping one %d
						// but keeping the other breaks sprintf.
						let allDropsValid = true;
						let hasExtra = false;

						for (const [ph, count] of Object.entries(expectedFreq)) {
							const transCount = transFreq[ph] || 0;

							if (transCount < count) {
								const isNumeric = NUMERIC_PLACEHOLDER_REGEX.test(ph);

								if (!isNumeric || transCount !== 0) {
									// Non-numeric dropped, or numeric partially dropped.
									allDropsValid = false;
								}
							}
						}

						for (const [ph, count] of Object.entries(transFreq)) {
							if (count > (expectedFreq[ph] || 0)) {
								hasExtra = true;
							}
						}

						isValid = allDropsValid && !hasExtra;
					}
				}

				if (!isValid) {
					if (verbosityLevel >= 1) {
						logger.warn(`Placeholder mismatch for "${entry.msgid.substring(0, 50)}..." [form ${fi}] — ` + `expected [${expectedPh}], got [${transPlaceholders}]. Blanking translation.`);
					}

					result[idx].msgstr[fi] = '';
					hasBlankedForm = true;
					validationStats.stringsWithPluralIssues++;
					validationStats.blankedStrings.push({
						msgid: entry.msgid.substring(0, 100),
						reason: 'placeholders',
						form: fi,
						expected: expectedPh || 'none',
						got: transPlaceholders || 'none',
					});
				}
			}

			// WordPress shows a plural entry with one empty form in the wrong form for some counts,
			// and never in English, so one bad form fails the whole entry.
			if (hasBlankedForm) {
				result[idx].msgstr = result[idx].msgstr.map(() => '');
			}
		}

		return { translations: result, validationStats, missingIndexes: listMissing() };
	} catch (error) {
		if (verbosityLevel >= 2) {
			logger.warn(`Failed to parse XML response: ${error.message}`);
		}

		return { translations: result, validationStats, missingIndexes: listMissing() };
	}
}

/**
 * Extracts sorted printf-style placeholders from a string.
 *
 * @since 1.2.0
 *
 * @param {string} text - Text to extract from.
 *
 * @return {string} Comma-separated sorted placeholders.
 */
function extractPlaceholders(text) {
	if (!text) {
		return '';
	}

	// Replace %% with a sentinel first so an escaped percent sign is never matched.
	const cleaned = text.replace(/%%/g, '\x00\x00');

	return (cleaned.match(PLACEHOLDER_REGEX) || []).sort().join(',');
}

/**
 * Batch markup tags Potomatic uses in prompts and replies (`<t>`, `<fN>`, `<source>`,
 * `<singular>`, `<plural>`), wrappers models add around them (`<target>`, `<translation>`,
 * `<translations>`), and a `<t i="N"` opening tag that never closes. Case-insensitive. The
 * lookahead keeps HTML such as `<table>` or `<footer>` out.
 *
 * @since 1.4.0
 */
const BATCH_MARKUP_REGEX = /<\/?(?:t|f\d+|source|singular|plural|target|translations?)(?=[\s>/"])[^>]*>|<t\s+i="?\d+"?/gi;

/**
 * Finds batch markup left in a translation that the source strings do not contain.
 *
 * @since 1.4.0
 *
 * @param {string} translation - Decoded translation text.
 * @param {Object} entry       - Batch entry with msgid and optional msgid_plural.
 *
 * @return {Array<string>} Leftover tags, empty when the translation is clean.
 */
export function findLeakedMarkup(translation, entry) {
	if (!translation) {
		return [];
	}

	const sources = `${entry.msgid || ''}\n${entry.msgid_plural || ''}`;

	return (translation.match(BATCH_MARKUP_REGEX) || []).filter((tag) => !sources.includes(tag));
}

/**
 * Decodes XML entities.
 *
 * @since 1.0.0
 *
 * @param {string} text - Text to decode.
 *
 * @return {string} Decoded text.
 */
function decodeXmlEntities(text) {
	if (!text) {
		return '';
	}

	return text
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, '&');
}

/**
 * Normalizes non-breaking spaces (U+00A0) in a translation to match the
 * source string's whitespace. LLMs sometimes produce nbsp where the source
 * has regular spaces, which triggers GlotPress "missing spaces" warnings.
 *
 * Only normalizes leading/trailing whitespace — interior nbsp is preserved
 * as it may be intentional (e.g., French punctuation spacing).
 *
 * @since 1.2.0
 *
 * @param {string} translation - Translated text.
 * @param {string} source      - Source text to match whitespace against.
 *
 * @return {string} Translation with leading/trailing nbsp normalized.
 */
function normalizeNbsp(translation, source) {
	if (!translation || !translation.includes('\u00A0')) {
		return translation;
	}

	let result = translation;

	const origLeading = source.match(/^(\s*)/)[1];
	const origTrailing = source.match(/(\s*)$/)[1];
	const transLeading = result.match(/^(\s*)/)[1];
	const transTrailing = result.match(/(\s*)$/)[1];

	if (origLeading && transLeading.includes('\u00A0')) {
		result = transLeading.replace(/\u00A0/g, ' ') + result.slice(transLeading.length);
	}

	if (origTrailing && transTrailing.includes('\u00A0')) {
		result = result.slice(0, -transTrailing.length) + transTrailing.replace(/\u00A0/g, ' ');
	}

	return result;
}

/**
 * Escapes XML attribute values.
 *
 * @since 1.0.0
 *
 * @param {string} text - Text to escape.
 *
 * @return {string} Escaped text.
 */
function escapeXmlAttribute(text) {
	if (!text) {
		return '';
	}

	return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&apos;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
