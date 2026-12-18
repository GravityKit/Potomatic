import OpenAI from 'openai';
import { Provider } from '../base/Provider.js';
import { DEFAULT_MODEL, FALLBACK_PRICING, KNOWN_MODELS, REASONING_HEADROOM_TOKENS, TRUNCATED_ERROR_CODE, buildRequestParams, getCatalogModelName, getEncodingForModel, supportsLegacyMaxTokens } from './modelCapabilities.js';
import { buildTranslationMessages, parseXmlResponse } from '../../utils/xmlTranslation.js';
import { loadDictionary, findDictionaryMatches } from '../../utils/dictionaryUtils.js';
import { accumulateValidationStats, createEmptyValidationStats } from '../../utils/validationStats.js';

const COST_FIELDS = ['promptTokens', 'completionTokens', 'totalTokens', 'promptCost', 'completionCost', 'totalCost'];
const USAGE_FIELDS = ['prompt_tokens', 'completion_tokens', 'total_tokens'];

/**
 * Adds up two cost results from calculateCost(), such as a batch and its follow-up request.
 *
 * @since TBD
 *
 * @param {Object} first  - Cost of the first request.
 * @param {Object} second - Cost of the second request.
 * @param {string} model  - Model name, used when neither cost has one.
 *
 * @return {Object} Combined cost.
 */
function addCosts(first = {}, second = {}, model = '') {
	// A request that failed before any tokens were billed used no model worth naming.
	const secondName = second.model || ((second.totalTokens || 0) > 0 ? model : '');
	const names = [...new Set([first.model || model, secondName].flatMap((name) => (name ? name.split(', ') : [])))];
	const combined = { ...second, ...first, model: names.join(', ') };

	for (const field of COST_FIELDS) {
		combined[field] = (first[field] || 0) + (second[field] || 0);
	}

	delete combined.error;

	return combined;
}

/**
 * Adds up the token counts of two API usage objects.
 *
 * @since TBD
 *
 * @param {Object} first  - Usage of the first request.
 * @param {Object} second - Usage of the second request.
 *
 * @return {Object} Combined usage.
 */
function addUsage(first = {}, second = {}) {
	const combined = { ...first };

	for (const field of USAGE_FIELDS) {
		combined[field] = (first[field] || 0) + (second[field] || 0);
	}

	return combined;
}

/**
 * Combines the validation stats of two requests without changing either.
 *
 * @since TBD
 *
 * @param {Object} first  - Stats of the first request.
 * @param {Object} second - Stats of the second request.
 *
 * @return {Object} Combined stats.
 */
function mergeValidationStats(first, second) {
	const combined = createEmptyValidationStats();

	accumulateValidationStats(combined, first);
	accumulateValidationStats(combined, second);

	return combined;
}

/**
 * OpenAI Provider Implementation.
 *
 * Handles translation using OpenAI's language models (GPT-5, GPT-5.4, etc.).
 * Implements the Provider interface with OpenAI-specific functionality.
 *
 * @since 1.0.0
 */
export class OpenAIProvider extends Provider {
	/**
	 * Creates a new OpenAI Provider instance.
	 *
	 * @since 1.0.0
	 *
	 * @param {Object} config - OpenAI provider configuration.
	 * @param {Object} logger - Logger instance.
	 */
	constructor(config, logger) {
		super(config, logger);

		this.client = null;
	}

	/**
	 * Initializes the OpenAI provider.
	 * Sets up authentication and loads pricing information.
	 *
	 * @since 1.0.0
	 *
	 * @throws {Error} If API key is missing or initialization fails.
	 *
	 * @return {Promise<void>} Resolves when initialization is complete.
	 */
	async initialize() {
		if (!this.config.apiKey && !this.config.dryRun) {
			throw new Error('API key is required for non-dry-run mode');
		}

		if (!this.config.dryRun && this.config.apiKey) {
			this.client = new OpenAI({
				apiKey: this.config.apiKey,
				timeout: this.config.timeout * 1000,
			});
		}

		await this._loadProviderPricing('openai');
		this._warnAboutModel(this.config.model);
		this._warnAboutModel(this.config.fallbackModel);

		this.logger.debug(`OpenAI provider initialized with model: ${this.config.model}`);
	}

	/**
	 * Warns when the configured model is scheduled for shutdown or missing from the price list.
	 *
	 * @since 1.4.0
	 *
	 * @param {string} model - Configured model.
	 */
	_warnAboutModel(model) {
		const catalog = this.providerPricing?.models;

		if (!model || !catalog) {
			return;
		}

		const entry = catalog[getCatalogModelName(model, catalog)];

		// Without --allow-unknown-model the run stops at validation with its own message.
		if (!entry && !this.config.allowUnknownModel) {
			return;
		}

		if (!entry) {
			this.logger.warn(`${model} is not in Potomatic's price list, so costs and --max-cost use the highest listed rate as an upper estimate.`);

			return;
		}

		if (entry.shutdown) {
			this.logger.warn(`OpenAI shuts down ${model} on ${entry.shutdown}. Switch to ${entry.replacement} before then.`);
		}
	}

	/**
	 * Validates OpenAI provider configuration.
	 *
	 * @since 1.0.0
	 *
	 * @param {Object} config - Configuration to validate.
	 *
	 * @return {Object} Validation result.
	 */
	validateConfig(config) {
		const errors = [];

		if (!config.dryRun && !config.apiKey) {
			errors.push('API key is required (set OPENAI_API_KEY, POTOMATIC_API_KEY, or use --dry-run)');
		}

		const supportedModels = this.getSupportedModels();

		for (const [option, model] of [
			['--model', config.model],
			['--fallback-model', config.fallbackModel],
		]) {
			const catalogModel = getCatalogModelName(model, this.providerPricing?.models);

			if (model && !supportedModels.includes(catalogModel) && !config.allowUnknownModel) {
				errors.push(`Unsupported model for ${option}: ${model}. Supported: ${supportedModels.join(', ')}. Pass --allow-unknown-model to use it anyway.`);
			}
		}

		if (config.temperature !== undefined && (config.temperature < 0 || config.temperature > 2)) {
			errors.push('Temperature must be between 0.0 and 2.0');
		}

		return {
			isValid: errors.length === 0,
			errors,
		};
	}

	/**
	 * Translates a batch of strings using OpenAI's API.
	 *
	 * @since 1.0.0
	 *
	 * @param {Array}    batch                - Array of translation items.
	 * @param {string}   targetLang           - Target language code.
	 * @param {string}   model                - OpenAI model to use.
	 * @param {string}   systemPrompt         - System prompt for translation.
	 * @param {number}   maxRetries           - Maximum retry attempts.
	 * @param {number}   retryDelayMs         - Delay between retries.
	 * @param {number}   timeout              - Request timeout.
	 * @param {boolean}  isDryRun             - Whether this is a dry run.
	 * @param {Function} retryProgressCallback - Optional callback for retry progress updates.
	 * @param {Object}   debugConfig          - Optional debug configuration object.
	 * @param {number}   pluralCount          - Number of plural forms for target language.
	 *
	 * @return {Promise<Object>} Translation result.
	 */
	async translateBatch(batch, targetLang, model, systemPrompt, maxRetries, retryDelayMs, timeout, isDryRun, retryProgressCallback = null, debugConfig = null, pluralCount = 1) {
		const request = (items, requestModel = model) => this._requestBatch(items, targetLang, requestModel, systemPrompt, maxRetries, retryDelayMs, timeout, isDryRun, retryProgressCallback, debugConfig, pluralCount);
		const result = await request(batch);
		const missing = result.success && !result.isDryRun ? result.missingIndexes || [] : [];
		const rejected = result.validationStats?.stringsWithForeignScript || 0;

		// A reply that stopped partway, or had answers that were rejected, is asked again. An
		// empty reply fails as before.
		if (missing.length === 0 || (missing.length === batch.length && rejected === 0)) {
			return result;
		}

		// The reply usually stops on the string it was writing, and the same string can stop it
		// again. So that string is asked for on its own and the rest together, and one string
		// that trips the model fails alone instead of taking the rest with it.
		this.logger.warn(`The reply for ${targetLang} left out or got wrong ${missing.length} of ${batch.length} strings. Asking again for those.`);

		const [stoppedAt, ...rest] = missing;
		const combined = { ...result, translations: [...result.translations], missingIndexes: [] };

		for (const group of [[stoppedAt], rest]) {
			await this._askAgain(batch, group, combined, request, model, targetLang);
		}

		const fallbackModel = this.config.fallbackModel;

		// Some strings trip the main model every time, such as a Hindi word it keeps putting in a
		// Spanish sentence. A stronger model gets most of them right.
		if (fallbackModel && fallbackModel !== model && combined.missingIndexes.length > 0) {
			const group = combined.missingIndexes;

			this.logger.warn(`${model} still got ${group.length} string(s) in ${targetLang} wrong. Asking ${fallbackModel}.`);
			combined.missingIndexes = [];
			await this._askAgain(batch, group, combined, (items) => request(items, fallbackModel), fallbackModel, targetLang);
		}

		combined.missingIndexes.sort((a, b) => a - b);

		// An answer rejected for its alphabet and then fixed by asking again was not blanked in the
		// end, and one rejected on every try was blanked once.
		const stillBlank = new Set(combined.missingIndexes.map((index) => batch[index].msgid.substring(0, 100)));
		const listed = new Set();

		combined.validationStats = {
			...combined.validationStats,
			blankedStrings: (combined.validationStats?.blankedStrings || []).filter((blanked) => {
				if (blanked.reason !== 'script') {
					return true;
				}

				if (!stillBlank.has(blanked.msgid) || listed.has(blanked.msgid)) {
					return false;
				}

				listed.add(blanked.msgid);

				return true;
			}),
		};

		return combined;
	}

	/**
	 * Asks again for some strings of a batch and merges the answers into the combined result.
	 *
	 * @since TBD
	 *
	 * @param {Array}    batch      - The whole batch.
	 * @param {Array}    group      - Indexes in the batch to ask for.
	 * @param {Object}   combined   - Result being built; its translations, cost, usage, stats and missingIndexes are updated.
	 * @param {Function} request    - Sends a list of items and returns a parsed result.
	 * @param {string}   model      - Model the request uses, for the cost record.
	 * @param {string}   targetLang - Target language code, for the log.
	 *
	 * @return {Promise<void>}
	 */
	async _askAgain(batch, group, combined, request, model, targetLang) {
		if (group.length === 0) {
			return;
		}

		const retry = await request(group.map((index) => batch[index]));

		combined.cost = addCosts(combined.cost, retry.cost, model);

		if (!retry.success) {
			this.logger.warn(`Asking again for ${group.length} string(s) in ${targetLang} failed: ${retry.error}`);
			combined.missingIndexes.push(...group);

			return;
		}

		group.forEach((batchIndex, retryIndex) => {
			combined.translations[batchIndex] = retry.translations[retryIndex];
		});

		combined.usage = addUsage(combined.usage, retry.usage);
		combined.validationStats = mergeValidationStats(combined.validationStats, retry.validationStats);
		combined.missingIndexes.push(...(retry.missingIndexes || []).map((retryIndex) => group[retryIndex]));
	}

	/**
	 * Sends one batch to the API, retrying failed calls, and parses the reply.
	 *
	 * @since TBD
	 *
	 * @see translateBatch() for the parameters.
	 *
	 * @return {Promise<Object>} Translation result, with missingIndexes for strings the reply left out.
	 */
	async _requestBatch(batch, targetLang, model, systemPrompt, maxRetries, retryDelayMs, timeout, isDryRun, retryProgressCallback = null, debugConfig = null, pluralCount = 1) {
		let dictionaryMatches = [];

		if (this.config.useDictionary) {
			const dictionary = loadDictionary(this.config.dictionaryPath, targetLang, this.logger);

			dictionaryMatches = findDictionaryMatches(batch, dictionary);

			if (dictionaryMatches.length > 0) {
				this.logger.info(`Using dictionary: Found ${dictionaryMatches.length} matching terms for ${targetLang}: ${dictionaryMatches.map((m) => m.source).join(', ')}`);
			} else {
				this.logger.debug(`No dictionary matches found for ${targetLang} in this batch`);
			}
		}

		const { messages, dictionaryCount } = buildTranslationMessages(systemPrompt, batch, targetLang, pluralCount, dictionaryMatches);

		if (isDryRun) {
			return this._handleDryRun(messages, model, batch, pluralCount, dictionaryCount);
		}

		return await this._makeApiCallWithRetries(messages, model, batch, maxRetries, retryDelayMs, retryProgressCallback, debugConfig, pluralCount, dictionaryCount, targetLang);
	}

	/**
	 * Calculates cost based on OpenAI token usage.
	 *
	 * @since 1.0.0
	 *
	 * @param {Object} usage - Token usage from OpenAI API response.
	 * @param {string} model - Model used.
	 *
	 * @return {Object} Cost breakdown.
	 */
	calculateCost(usage, model) {
		if (!usage || typeof usage !== 'object') {
			return {
				promptCost: 0,
				completionCost: 0,
				totalCost: 0,
				model,
				error: 'Invalid usage data',
			};
		}

		const { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: totalTokens } = usage;

		if (!promptTokens && !completionTokens) {
			return {
				promptCost: 0,
				completionCost: 0,
				totalCost: 0,
				model,
				error: 'No token usage data',
			};
		}

		const pricingUsed = this.getModelPricing(model);
		const promptCost = (promptTokens / 1000) * pricingUsed.prompt;
		const completionCost = (completionTokens / 1000) * pricingUsed.completion;
		const totalCost = promptCost + completionCost;

		return {
			model,
			promptTokens,
			completionTokens,
			totalTokens,
			promptCost,
			completionCost,
			totalCost,
			pricingUsed,
		};
	}

	/**
	 * Gets token count using OpenAI's tiktoken library.
	 *
	 * @since 1.0.0
	 *
	 * @param {string} text  - Text to count tokens for.
	 * @param {string} model - Model to use for tokenization.
	 *
	 * @return {number} Token count.
	 */
	getTokenCount(text, model = DEFAULT_MODEL) {
		if (!text || typeof text !== 'string') {
			return 0;
		}

		const encoding = getEncodingForModel(model);

		if (!encoding) {
			return Math.ceil(text.length / 4);
		}

		try {
			return encoding.encode(text).length;
		} catch (error) {
			this.logger.warn(`Failed to get exact token count: ${error.message}`);

			return Math.ceil(text.length / 4);
		}
	}

	/**
	 * Gets supported OpenAI models.
	 * Returns all models from the pricing configuration.
	 *
	 * @since 1.0.0
	 *
	 * @return {Array<string>} Supported model identifiers.
	 */
	getSupportedModels() {
		if (this.providerPricing && this.providerPricing.models) {
			return Object.keys(this.providerPricing.models).sort();
		}

		return [...KNOWN_MODELS].sort();
	}

	/**
	 * Gets OpenAI model pricing.
	 *
	 * @since 1.0.0
	 *
	 * @param {string} model - Model to get pricing for.
	 *
	 * @return {Object} Pricing information.
	 */
	getModelPricing(model) {
		if (!this.providerPricing) {
			return FALLBACK_PRICING.fallback;
		}

		return this.providerPricing.models[getCatalogModelName(model, this.providerPricing.models)] || this.providerPricing.fallback;
	}

	/**
	 * Gets the provider name.
	 *
	 * @since 1.0.0
	 *
	 * @return {string} Provider name.
	 */
	getProviderName() {
		return 'openai';
	}

	/**
	 * Estimates output tokens based on input tokens.
	 * Uses a conservative multiplier for OpenAI models.
	 *
	 * @since 1.0.0
	 *
	 * @param {number} inputTokens - Number of input tokens.
	 * @param {string} targetLang - Target language (unused in base implementation).
	 *
	 * @return {number} Estimated output tokens.
	 */
	estimateOutputTokens(inputTokens, targetLang) {
		// Use conservative.1.4x multiplier for OpenAI.
		return Math.round(inputTokens * 1.4);
	}

	/**
	 * Gets OpenAI-specific fallback pricing when pricing file cannot be loaded.
	 *
	 * @since 1.0.0
	 *
	 * @return {Object} OpenAI fallback pricing structure.
	 *
	 * @protected
	 */
	_getFallbackPricing() {
		return FALLBACK_PRICING;
	}

	/**
	 * Handles dry-run mode by estimating costs without API calls.
	 *
	 * @since 1.0.0
	 *
	 * @param {Array} messages - Chat messages for the API.
	 * @param {string} model - Model to use.
	 * @param {Array} batch - Translation batch.
	 * @param {number} pluralCount - Number of plural forms for target language.
	 *
	 * @return {Object} Dry-run result with estimated costs.
	 *
	 * @private
	 */
	_handleDryRun(messages, model, batch, pluralCount, dictionaryCount) {
		// Calculate input tokens.
		const fullPrompt = messages.map((m) => m.content).join('\n');
		const inputTokens = this.getTokenCount(fullPrompt, model);

		// Estimate output tokens.
		const userMessageTokens = this.getTokenCount(messages[1].content, model);
		const estimatedOutputTokens = this.estimateOutputTokens(userMessageTokens);

		// Calculate estimated costs.
		const pricing = this.getModelPricing(model);
		const inputCost = (inputTokens / 1000) * pricing.prompt;
		const outputCost = (estimatedOutputTokens / 1000) * pricing.completion;
		const totalCost = inputCost + outputCost;

		// Generate dry run translations with proper plural forms.
		const translations = batch.map((item) => {
			const msgstr = Array(pluralCount).fill(`[DRY RUN] ${item.msgid}`);

			return { msgid: item.msgid, msgstr };
		});

		return {
			success: true,
			translations,
			usage: {
				prompt_tokens: inputTokens,
				completion_tokens: estimatedOutputTokens,
				total_tokens: inputTokens + estimatedOutputTokens,
			},
			cost: {
				model,
				promptTokens: inputTokens,
				completionTokens: estimatedOutputTokens,
				totalTokens: inputTokens + estimatedOutputTokens,
				promptCost: inputCost,
				completionCost: outputCost,
				totalCost,
				pricingUsed: pricing,
				isDryRun: true,
				dictionaryCount,
			},
			isDryRun: true,
			debugData: {
				messages,
				batchSize: batch.length,
			},
			validationStats: {
				missingPluralForms: 0,
				insufficientForms: 0,
				excessForms: 0,
				incompleteForms: 0,
			},
		};
	}

	/**
	 * Makes API call with retry logic.
	 *
	 * @since 1.0.0
	 *
	 * @param {Array} messages - Chat messages.
	 * @param {string} model - Model to use.
	 * @param {Array} batch - Translation batch.
	 * @param {number} maxRetries - Maximum retries.
	 * @param {number} retryDelayMs - Retry delay.
	 * @param {Function} retryProgressCallback - Optional callback for retry progress updates.
	 * @param {Object} debugConfig - Optional debug configuration object.
	 * @param {number} pluralCount - Number of plural forms for target language.
	 * @param {number} dictionaryCount - Number of dictionary entries before the batch.
	 * @param {string} targetLang - Target locale, used to find words in the wrong alphabet.
	 *
	 * @return {Promise<Object>} API call result.
	 *
	 * @private
	 */
	async _makeApiCallWithRetries(messages, model, batch, maxRetries, retryDelayMs, retryProgressCallback = null, debugConfig = null, pluralCount = 1, dictionaryCount = 0, targetLang = '') {
		let lastError = null;
		let attemptsMade = 0;
		let failedUsage = null;

		// Debug: Log complete conversation at verbose level.3.
		this.logger.debug('=== FULL CONVERSATION WITH AI ===');

		messages.forEach((message, index) => {
			this.logger.debug(`Message ${index + 1} (${message.role}):`);
			this.logger.debug(message.content);
			if (index < messages.length - 1) {
				this.logger.debug('---');
			}
		});

		this.logger.debug('=== END CONVERSATION ===');

		for (let attempt = 0; attempt <= maxRetries; attempt++) {
			try {
				// Notify progress callback about retry status.
				this._notifyRetryProgress(retryProgressCallback, attempt, maxRetries);

				if (attempt > 0) {
					this.logger.info(`Retry attempt ${attempt}/${maxRetries} after ${retryDelayMs}ms delay`);

					await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
				}

				// Handle test mode failure simulation.
				this._handleTestModeFailures(attempt, maxRetries);

				const response = await this.client.chat.completions.create(buildRequestParams(model, messages, this._calculateMaxTokens(model, batch.length), this.config.temperature ?? 0.1));

				// Debug: Log raw AI response at verbose level.3.
				this.logger.debug('=== RAW AI RESPONSE ===');
				this.logger.debug(response.choices[0].message.content);
				this.logger.debug('=== END RAW RESPONSE ===');

				// Save debug files if enabled.
				if (debugConfig && debugConfig.saveDebugInfo) {
					await this._saveDebugFiles(messages, response, debugConfig, batch.length);
				}

				// A truncated response still yields whatever complete blocks arrived before the
				// cut, so accepting it would write the rest out as blank msgstrs under a success
				// status. Discard the partial batch instead. Reasoning models hit this easily,
				// since their hidden reasoning is charged against the same completion budget.
				if (response.choices[0].finish_reason === 'length') {
					const reasoningTokens = response.usage?.completion_tokens_details?.reasoning_tokens || 0;
					const reasoningNote = reasoningTokens > 0 ? ` (${reasoningTokens} of them spent on reasoning)` : '';

					const truncationError = new Error(`Response truncated after ${response.usage?.completion_tokens || 0} completion tokens${reasoningNote}. Raise --max-tokens, lower --batch-size, or choose a different model.`);

					truncationError.code = TRUNCATED_ERROR_CODE;
					truncationError.usage = response.usage;

					throw truncationError;
				}

				// Parse response.
				const { translations, validationStats, missingIndexes } = this._parseApiResponse(response.choices[0].message.content, batch, pluralCount, dictionaryCount, targetLang);

				// Debug: Log parsed translations at verbose level.3.
				this.logger.debug('=== PARSED TRANSLATIONS ===');

				translations.forEach((translation, index) => {
					this.logger.debug(`${index + 1}. "${translation.msgid}" → ${JSON.stringify(translation.msgstr)}`);
				});

				this.logger.debug('=== END PARSED TRANSLATIONS ===');

				const cost = this.calculateCost(response.usage, model);

				// Notify progress callback that we're no longer retrying.
				this._notifyRetryProgress(retryProgressCallback, attempt, maxRetries, false);

				return {
					success: true,
					translations,
					usage: response.usage,
					cost,
					isDryRun: false,
					debugData: {
						messages,
						response: response.choices[0].message.content,
					},
					dictionaryCount,
					validationStats,
					missingIndexes,
				};
			} catch (error) {
				lastError = error;
				attemptsMade = attempt + 1;

				if (error.usage) {
					failedUsage = error.usage;
				}

				this.logger.warn(`API call attempt ${attempt + 1} failed: ${error.message}`);

				// Don't retry on certain errors.
				if (this._shouldStopRetrying(error)) {
					break;
				}
			}
		}

		// Final progress callback update to clear retry status.
		this._notifyRetryProgress(retryProgressCallback, maxRetries, maxRetries, false);

		return {
			success: false,
			error: `Failed after ${attemptsMade} attempt${attemptsMade === 1 ? '' : 's'}. Last error: ${lastError.message}`,
			translations: [],
			cost: failedUsage ? this.calculateCost(failedUsage, model) : { totalCost: 0 },
			dictionaryCount,
		};
	}

	/**
	 * Notifies retry progress callback if provided.
	 *
	 * @private
	 * @since 1.0.0
	 * @param {Function} callback - Progress callback function.
	 * @param {number} attempt - Current attempt number.
	 * @param {number} maxRetries - Maximum retry attempts.
	 * @param {boolean} isRetrying - Whether currently retrying.
	 */
	_notifyRetryProgress(callback, attempt, maxRetries, isRetrying = true) {
		if (!callback) {
			return;
		}

		callback({
			isRetrying: isRetrying && attempt > 0,
			attempt,
			maxRetries,
		});
	}

	/**
	 * Determines if retrying should stop based on error type.
	 *
	 * @private
	 * @since 1.0.0
	 * @param {Error} error - The error that occurred.
	 * @return {boolean} True if retrying should stop.
	 */
	_shouldStopRetrying(error) {
		// Truncation is deterministic: an identical retry costs money and fails the same way.
		return error.status === 401 || error.status === 403 || error.code === TRUNCATED_ERROR_CODE;
	}

	/**
	 * Handles test mode failure simulation for retry logic testing.
	 *
	 * @private
	 * @since 1.0.0
	 * @param {number} attempt - Current attempt number.
	 * @param {number} maxRetries - Maximum retry attempts.
	 * @throws {Error} Simulated API error for testing.
	 */
	_handleTestModeFailures(attempt, maxRetries) {
		if (!this.config.testRetryFailureRate || this.config.testRetryFailureRate <= 0) {
			return;
		}

		const shouldFail = Math.random() < this.config.testRetryFailureRate;

		if (!shouldFail) {
			return;
		}

		// Check if we should fail this attempt.
		const isFinalAttempt = attempt === maxRetries;
		const shouldProtectFinalAttempt = !this.config.testAllowCompleteFailure;

		if (isFinalAttempt && shouldProtectFinalAttempt) {
			this.logger.info(`🧪 TEST MODE: Would simulate failure but allowing final attempt to succeed (final attempt protection enabled)`);
			return;
		}

		this.logger.warn(`🧪 TEST MODE: Simulating API failure (attempt ${attempt + 1}/${maxRetries + 1}) - failure rate: ${(this.config.testRetryFailureRate * 100).toFixed(1)}%`);

		const errorType = this._getRandomTestError();

		this.logger.warn(`🧪 TEST MODE: Simulating ${errorType.status ? `HTTP ${errorType.status}` : 'network'} error: ${errorType.message}`);

		const testError = new Error(errorType.message);

		if (errorType.status) {
			testError.status = errorType.status;
		}

		// For rate limiting, add some extra properties that OpenAI API might include.
		if (errorType.status === 429) {
			testError.response = {
				headers: {
					'retry-after': '60',
					'x-ratelimit-remaining': '0',
				},
			};
		}

		throw testError;
	}

	/**
	 * Gets a random test error for failure simulation.
	 *
	 * @private
	 *
	 * @since 1.0.0
	 *
	 * @return {Object} Random error configuration.
	 */
	_getRandomTestError() {
		const errorTypes = [
			{ status: 429, message: 'Rate limit exceeded. Please retry after 60 seconds.' },
			{ status: 500, message: 'Internal server error' },
			{ status: 502, message: 'Bad gateway' },
			{ status: 503, message: 'Service temporarily unavailable' },
			{ status: 504, message: 'Gateway timeout' },
			{ status: null, message: 'Network connection failed' }, // Simulate network error.
		];

		return errorTypes[Math.floor(Math.random() * errorTypes.length)];
	}

	/**
	 * Parses API response and extracts translations.
	 *
	 * @since 1.0.0
	 *
	 * @param {string} responseContent - API response content.
	 * @param {Array} batch - Original batch for fallback.
	 * @param {number} pluralCount - Number of plural forms for target language.
	 * @param {number} dictionaryCount - Number of dictionary entries to skip.
	 *
	 * @return {Object} Object with translations array, validationStats and missingIndexes.
	 *
	 * @private
	 */
	_parseApiResponse(responseContent, batch, pluralCount, dictionaryCount = 0, targetLang = '') {
		try {
			const verbosityLevel = this.config.verboseLevel || 1;

			return parseXmlResponse(responseContent, batch, pluralCount, this.logger, dictionaryCount, verbosityLevel, targetLang);
		} catch (error) {
			if ((this.config.verboseLevel || 1) >= 2) {
				this.logger.warn(`Failed to parse API response: ${error.message}`);
			}

			// Return empty translations as fallback.
			return {
				translations: batch.map((item) => ({
					msgid: item.msgid,
					msgstr: Array(pluralCount).fill(''),
				})),
				validationStats: {
					missingPluralForms: 0,
					insufficientForms: 0,
					excessForms: 0,
					incompleteForms: 0,
				},
				missingIndexes: batch.map((_, index) => index),
			};
		}
	}

	/**
	 * Saves API request and response data to debug files when debug mode is enabled.
	 * Creates timestamped files with detailed information for troubleshooting.
	 *
	 * @private
	 *
	 * @since 1.0.0
	 *
	 * @param {Array} messages - The API request messages sent to OpenAI.
	 * @param {Object} response - The full API response from OpenAI.
	 * @param {Object} debugConfig - Debug configuration object.
	 * @param {number} batchSize - Size of the batch for max_tokens calculation.
	 *
	 * @return {Promise<void>} Resolves when debug files are saved successfully.
	 */
	async _saveDebugFiles(messages, response, debugConfig, batchSize) {
		try {
			const fs = await import('fs');
			const path = await import('path');

			// Create debug directory if it doesn't exist.
			const debugDir = path.join(debugConfig.outputDir || '.', 'debug');

			if (!fs.existsSync(debugDir)) {
				fs.mkdirSync(debugDir, { recursive: true });
			}

			// Create timestamp for unique file naming.
			const now = new Date();
			const dateStr = now.toISOString().slice(0, 10).replace(/-/g, ''); // YYYYMMDD.
			const timeStr = now.toISOString().slice(11, 16).replace(':', ''); // HHMM.
			const batchStr = `${debugConfig.batchNum}-of-${debugConfig.totalBatches}`;
			const filePrefix = `${dateStr}--${timeStr}--${debugConfig.targetLang}--${batchStr}`;

			// Prepare debug data with metadata and complete request parameters.
			const { totalBatches } = debugConfig;
			const { model } = response;
			const debugData = {
				metadata: {
					timestamp: new Date().toISOString(),
					targetLanguage: debugConfig.targetLang,
					batchNumber: debugConfig.batchNum,
					totalBatches,
					model,
				},
				request: {
					...buildRequestParams(model, messages, this._calculateMaxTokens(model, batchSize), this.config.temperature ?? 0.1),
					systemPromptLength: messages[0].content.length,
					userMessageLength: messages[1].content.length,
				},
				response: {
					id: response.id,
					object: response.object,
					created: response.created,
					model: response.model,
					choices: response.choices,
					usage: response.usage,
					systemFingerprint: response.system_fingerprint,
				},
			};

			// Save debug file.
			const debugFilePath = path.join(debugDir, `${filePrefix}.json`);

			fs.writeFileSync(debugFilePath, JSON.stringify(debugData, null, 2), 'utf8');

			this.logger.debug(`Debug file saved: ${debugFilePath}`);
		} catch (error) {
			this.logger.warn(`Failed to save debug files: ${error.message}`);
		}
	}

	/**
	 * Calculates max_tokens value with smart auto-calculation.
	 * When not configured, estimates based on batch size and expected output.
	 *
	 * @private
	 * @since 1.0.0
	 * @param {string} model - OpenAI model (for token estimation).
	 * @param {number} batchSize - Number of items in the batch.
	 * @return {number} Max tokens value.
	 */
	_calculateMaxTokens(model, batchSize) {
		// Use configured value if provided.
		if (this.config.maxTokens) {
			this.logger.debug(`Using configured max_tokens: ${this.config.maxTokens} for batch of ${batchSize} string${batchSize === 1 ? '' : 's'}`);

			return this.config.maxTokens;
		}

		// Auto-calculate based on batch size and expected output.
		const estimatedTokensPerString = this._estimateTokensPerString();
		const estimatedOutputTokens = batchSize * estimatedTokensPerString;

		// Add safety buffer (30%) to account for:
		// - Longer translations in some languages.
		// - XML formatting overhead.
		// - Some strings being longer than average.
		const safetyBuffer = 1.3;
		const calculatedMaxTokens = Math.round(estimatedOutputTokens * safetyBuffer);

		// Models on the `max_completion_tokens` path spend hidden reasoning tokens out of this
		// same budget before emitting any text, and that cost is largely fixed rather than
		// proportional to the batch. Sizing from visible output alone starves small batches.
		// Raising the ceiling is free: billing follows the tokens actually generated.
		const reasoningHeadroom = supportsLegacyMaxTokens(model) ? 0 : REASONING_HEADROOM_TOKENS;

		// Apply reasonable bounds.
		const minTokens = 100; // Minimum for any response.
		const maxTokens = 32768; // Potomatic cost/safety ceiling; keep aligned with config validation.
		const finalMaxTokens = Math.max(minTokens, Math.min(maxTokens, calculatedMaxTokens + reasoningHeadroom));

		this.logger.debug(`Auto-calculated max_tokens: ${finalMaxTokens} for batch of ${batchSize} string${batchSize === 1 ? '' : 's'} (estimated: ${estimatedOutputTokens}, with 30% buffer: ${calculatedMaxTokens}, reasoning headroom: ${reasoningHeadroom})`);

		return finalMaxTokens;
	}

	/**
	 * Estimates average tokens needed per string translation.
	 * Based on typical translation patterns and XML formatting overhead.
	 *
	 * @private
	 * @since 1.0.0
	 * @return {number} Estimated tokens per translated string.
	 */
	_estimateTokensPerString() {
		// Conservative estimate based on.:
		// - Average translation length (50-80 tokens.)
		// - XML formatting overhead (<translation id="1".>...</translation>)
		// - Plural forms (may double the output.)
		// - Some strings being longer than average.
		return 120;
	}
}
