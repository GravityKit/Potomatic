import { describe, it, expect, beforeEach } from 'vitest';
import { OpenAIProvider } from '../../src/providers/openai/OpenAIProvider.js';

const silentLogger = { debug: () => {}, warn: () => {}, info: () => {}, error: () => {}, success: () => {} };

const reply = (content, completionTokens = 50) => ({
	id: 'chatcmpl-test',
	choices: [{ finish_reason: 'stop', message: { content } }],
	usage: { prompt_tokens: 100, completion_tokens: completionTokens, total_tokens: 100 + completionTokens },
});

const batch = [{ msgid: 'One' }, { msgid: 'Two' }, { msgid: 'Three' }];

describe('a reply that stops partway', () => {
	let provider;
	let requests;
	let models;

	beforeEach(async () => {
		provider = new OpenAIProvider({ apiKey: 'test-key', model: 'gpt-5.4-mini', temperature: 0.1, timeout: 60 }, silentLogger);
		await provider.initialize();

		requests = [];
		models = [];
	});

	const run = async (...responses) => runBatch(batch, ...responses);

	const runBatch = async (items, ...responses) => {
		provider.client = {
			chat: {
				completions: {
					create: async (params) => {
						requests.push(params.messages[params.messages.length - 1].content);
						models.push(params.model);

						const next = responses.shift();

						if (next instanceof Error) {
							throw next;
						}

						return next;
					},
				},
			},
		};

		return provider.translateBatch(items, 'fr_FR', 'gpt-5.4-mini', 'Translate.', 0, 1, 60, false);
	};

	it('asks again for the string it stopped on alone and the rest together', async () => {
		const result = await run(reply('<t i="1">Un</t>\n<t i="2">Deux est सूची?'), reply('<t i="1">Deux</t>'), reply('<t i="1">Trois</t>'));

		expect(result.success).toBe(true);
		expect(result.translations.map((t) => t.msgstr[0])).toEqual(['Un', 'Deux', 'Trois']);
		expect(result.missingIndexes).toEqual([]);
		expect(requests).toHaveLength(3);
		expect(requests[1]).toContain('>Two<');
		expect(requests[1]).not.toContain('>Three<');
		expect(requests[2]).toContain('>Three<');
		expect(requests[2]).not.toContain('>One<');
	});

	it('keeps the rest when the string it stopped on trips the model again', async () => {
		const result = await run(reply('<t i="1">Un</t>\n<t i="2">Deux est सूची?'), reply('<t i="1">Deux est सूची?'), reply('<t i="1">Trois</t>'));

		expect(result.translations.map((t) => t.msgstr[0])).toEqual(['Un', '', 'Trois']);
		expect(result.missingIndexes).toEqual([1]);
	});

	it('asks again for a translation with a word in another alphabet', async () => {
		const result = await run(reply('<t i="1">Un</t><t i="2">Deux अनुमति</t><t i="3">Trois</t>'), reply('<t i="1">Deux</t>'));

		expect(result.translations.map((t) => t.msgstr[0])).toEqual(['Un', 'Deux', 'Trois']);
		expect(result.validationStats.stringsWithForeignScript).toBe(1);
		expect(requests).toHaveLength(2);
		expect(requests[1]).toContain('>Two<');
	});

	it('asks again when every answer in the reply had a word in another alphabet', async () => {
		const result = await runBatch([batch[0]], reply('<t i="1">Un अनुमति</t>'), reply('<t i="1">Un</t>'));

		expect(result.translations[0].msgstr[0]).toBe('Un');
		expect(result.missingIndexes).toEqual([]);
		expect(requests).toHaveLength(2);
	});

	it('asks the fallback model for strings the main model still gets wrong', async () => {
		provider.config.fallbackModel = 'gpt-5.4';

		const result = await run(reply('<t i="1">Un</t><t i="2">Deux अनुमति</t><t i="3">Trois</t>'), reply('<t i="1">Deux अनुमति</t>'), reply('<t i="1">Deux</t>'));

		expect(result.translations.map((t) => t.msgstr[0])).toEqual(['Un', 'Deux', 'Trois']);
		expect(result.missingIndexes).toEqual([]);
		expect(models).toEqual(['gpt-5.4-mini', 'gpt-5.4-mini', 'gpt-5.4']);
		expect(requests[2]).toContain('>Two<');
		expect(requests[2]).not.toContain('>One<');
		expect(result.cost.totalCost).toBeGreaterThan(provider.calculateCost(reply('').usage, 'gpt-5.4').totalCost);
		expect(result.cost.model).toBe('gpt-5.4-mini, gpt-5.4');
	});

	it('lists a string as blanked only when it is still blank at the end, and once', async () => {
		const fixed = await run(reply('<t i="1">Un</t><t i="2">Deux अनुमति</t><t i="3">Trois</t>'), reply('<t i="1">Deux</t>'));

		expect(fixed.validationStats.blankedStrings).toEqual([]);

		requests = [];

		const stuck = await run(reply('<t i="1">Un</t><t i="2">Deux अनुमति</t><t i="3">Trois</t>'), reply('<t i="1">Deux अनुमति</t>'));

		expect(stuck.validationStats.blankedStrings.map((b) => b.msgid)).toEqual(['Two']);
		expect(stuck.validationStats.stringsWithForeignScript).toBe(2);
	});

	it('does not name a fallback model that billed nothing', async () => {
		provider.config.fallbackModel = 'gpt-5.4';

		const result = await run(reply('<t i="1">Un</t><t i="2">Deux अनुमति</t><t i="3">Trois</t>'), reply('<t i="1">Deux अनुमति</t>'), new Error('Network down'));

		expect(models).toEqual(['gpt-5.4-mini', 'gpt-5.4-mini', 'gpt-5.4']);
		expect(result.missingIndexes).toEqual([1]);
		expect(result.cost.model).toBe('gpt-5.4-mini');
	});

	it('does not ask a fallback model when none is set', async () => {
		const result = await run(reply('<t i="1">Un</t><t i="2">Deux अनुमति</t><t i="3">Trois</t>'), reply('<t i="1">Deux अनुमति</t>'));

		expect(result.missingIndexes).toEqual([1]);
		expect(models).toEqual(['gpt-5.4-mini', 'gpt-5.4-mini']);
	});

	it('charges every request', async () => {
		const result = await run(reply('<t i="1">Un</t>', 40), reply('<t i="1">Deux</t>', 30), reply('<t i="1">Trois</t>', 30));

		expect(result.cost.completionTokens).toBe(100);
		expect(result.cost.promptTokens).toBe(300);
		expect(result.usage.completion_tokens).toBe(100);
	});

	it('keeps the first answers when asking again fails', async () => {
		const result = await run(reply('<t i="1">Un</t>'), new Error('Network down'), new Error('Network down'));

		expect(result.success).toBe(true);
		expect(result.translations.map((t) => t.msgstr[0])).toEqual(['Un', '', '']);
		expect(result.missingIndexes).toEqual([1, 2]);
		expect(result.cost.completionTokens).toBe(50);
	});

	it('does not ask again when every string came back', async () => {
		await run(reply('<t i="1">Un</t><t i="2">Deux</t><t i="3">Trois</t>'));

		expect(requests).toHaveLength(1);
	});

	it('does not ask again when the reply has no translations at all', async () => {
		const result = await run(reply(''));

		expect(requests).toHaveLength(1);
		expect(result.translations.map((t) => t.msgstr[0])).toEqual(['', '', '']);
	});
});
