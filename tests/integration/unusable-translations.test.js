import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import gettextParser from 'gettext-parser';
import { TranslationOrchestrator } from '../../src/orchestrator/index.js';
import { createLogger } from '../../src/logging/index.js';
import { MockOpenAIClient } from '../helpers/mock-openai-client.js';
import { createTempDir, copyTestFile, cleanupTempDir } from '../helpers/temp-files.js';

const SOURCES = ['Hello World', 'Welcome to our application', 'Save', 'Cancel', 'Delete'];
const FRENCH = ['Bonjour le monde', 'Bienvenue dans notre application', 'Enregistrer', 'Annuler', 'Supprimer'];

/**
 * Batch markup from a malformed reply and "[DRY RUN] Would translate" placeholders are never
 * translations: they must not be saved, and when an older run already saved them, the next run
 * must translate those strings again.
 *
 * @see https://github.com/GravityKit/Potomatic/issues/12
 * @see https://github.com/GravityKit/Potomatic/issues/13
 */
describe('Unusable translations are not saved or kept', () => {
	let tempDir;
	let config;
	let mockClient;
	let outputFile;

	beforeEach(async () => {
		tempDir = await createTempDir();
		outputFile = path.join(tempDir, 'test-fr_FR.po');

		config = {
			provider: 'openai',
			apiKey: 'test-api-key',
			model: 'gpt-5.4-mini',
			temperature: 0.1,
			timeout: 60,
			batchSize: 10,
			maxRetries: 0,
			retryDelayMs: 0,
			outputDir: tempDir,
			poFilePrefix: 'test-',
			sourceLanguage: 'en',
			targetLanguages: ['fr_FR'],
			potFilePath: await copyTestFile('simple.pot', tempDir),
			dryRun: false,
			saveDebugInfo: false,
			verboseLevel: 0,
			concurrentJobs: 1,
			outputFormat: 'console',
		};
	});

	afterEach(async () => {
		await cleanupTempDir(tempDir);
	});

	async function writeExistingPo(msgstrs) {
		const header = ['msgid ""', 'msgstr ""', '"Content-Type: text/plain; charset=UTF-8\\n"', '"Language: fr_FR\\n"', ''];
		const entries = SOURCES.flatMap((msgid, i) => [`msgid ${JSON.stringify(msgid)}`, `msgstr ${JSON.stringify(msgstrs[i])}`, '']);

		await fs.writeFile(outputFile, [...header, ...entries].join('\n'));
	}

	async function run(replyBlocks) {
		const orchestrator = new TranslationOrchestrator(config, createLogger(0));

		await orchestrator.initialize();

		mockClient = new MockOpenAIClient();
		mockClient.queueResponse({
			choices: [{ message: { content: replyBlocks.join('\n') }, finish_reason: 'stop' }],
			usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
		});
		orchestrator.provider.client = mockClient;

		return orchestrator.processAllLanguages();
	}

	async function savedMsgstrs() {
		const po = gettextParser.po.parse(await fs.readFile(outputFile));

		return SOURCES.map((msgid) => po.translations[''][msgid].msgstr[0]);
	}

	it('saves no markup from a malformed reply and fails the run', async () => {
		const reply = FRENCH.map((fr, i) => (i === 0 ? `<t i="1"><t i="1">${fr}</t>` : `<t i="${i + 1}">${fr}</t>`));

		const exitCode = await run(reply);

		expect(exitCode).toBe(1);
		expect(await savedMsgstrs()).toEqual(['', ...FRENCH.slice(1)]);
		expect(await fs.readFile(outputFile, 'utf8')).not.toContain('<t i=');
	});

	it('removes dry-run placeholders even for strings the model does not return', async () => {
		await writeExistingPo(SOURCES.map((s) => `[DRY RUN] Would translate: "${s}"`));

		const reply = FRENCH.slice(1).map((fr, i) => `<t i="${i + 2}">${fr}</t>`);
		const exitCode = await run(reply);

		expect(exitCode).toBe(1);
		expect(await savedMsgstrs()).toEqual(['', ...FRENCH.slice(1)]);
		expect(await fs.readFile(outputFile, 'utf8')).not.toContain('[DRY RUN]');
	});

	it('translates again a string an older run saved with batch markup', async () => {
		await writeExistingPo([`<t i="15">${FRENCH[0]}`, ...FRENCH.slice(1)]);

		const exitCode = await run([`<t i="1">${FRENCH[0]}</t>`]);
		const request = mockClient.lastRequest.messages.at(-1).content;

		expect(exitCode).toBe(0);
		expect(request).toContain('Hello World');
		expect(request).not.toContain('Cancel');
		expect(await savedMsgstrs()).toEqual(FRENCH);
	});

	it('translates again a string an older run saved with a word in another alphabet', async () => {
		await writeExistingPo([FRENCH[0], 'Bienvenue dans notre अनुमति', ...FRENCH.slice(2)]);

		const exitCode = await run([`<t i="1">${FRENCH[1]}</t>`]);
		const request = mockClient.lastRequest.messages.at(-1).content;

		expect(exitCode).toBe(0);
		expect(request).toContain('Welcome');
		expect(request).not.toContain('Hello World');
		expect(await savedMsgstrs()).toEqual(FRENCH);
	});

	it('keeps a saved translation whose markup is also in the source', async () => {
		await fs.writeFile(config.potFilePath, ['msgid ""', 'msgstr ""', '"Content-Type: text/plain; charset=UTF-8\\n"', '', 'msgid "Add a <source> element"', 'msgstr ""', ''].join('\n'));
		await fs.writeFile(outputFile, ['msgid ""', 'msgstr ""', '"Content-Type: text/plain; charset=UTF-8\\n"', '', 'msgid "Add a <source> element"', 'msgstr "Ajouter un élément <source>"', ''].join('\n'));

		const orchestrator = new TranslationOrchestrator(config, createLogger(0));

		await orchestrator.initialize();

		mockClient = new MockOpenAIClient();
		orchestrator.provider.client = mockClient;

		await orchestrator.processAllLanguages();

		const po = gettextParser.po.parse(await fs.readFile(outputFile));

		expect(mockClient.getCallCount()).toBe(0);
		expect(po.translations['']['Add a <source> element'].msgstr).toEqual(['Ajouter un élément <source>']);
	});
});
