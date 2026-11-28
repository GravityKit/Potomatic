import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { TranslationOrchestrator } from '../../src/orchestrator/index.js';
import { createLogger } from '../../src/logging/index.js';
import { createTempDir, copyTestFile, cleanupTempDir } from '../helpers/temp-files.js';

/**
 * A dry run must leave the output directory exactly as it found it: no new .po files and no
 * "[DRY RUN] Would translate" placeholders written into existing ones.
 *
 * @see https://github.com/GravityKit/Potomatic/issues/13
 */
describe('Dry run writes no files', () => {
	let tempDir;
	let config;

	beforeEach(async () => {
		tempDir = await createTempDir();

		config = {
			provider: 'openai',
			model: 'gpt-5.4-mini',
			temperature: 0.1,
			timeout: 60,
			batchSize: 2,
			maxRetries: 0,
			retryDelayMs: 0,
			outputDir: tempDir,
			poFilePrefix: 'test-',
			sourceLanguage: 'en',
			potFilePath: await copyTestFile('simple.pot', tempDir),
			dryRun: true,
			saveDebugInfo: false,
			verboseLevel: 0,
			concurrentJobs: 1,
			outputFormat: 'console',
		};
	});

	afterEach(async () => {
		await cleanupTempDir(tempDir);
	});

	async function snapshot() {
		const names = (await fs.readdir(tempDir)).sort();
		const files = {};

		for (const name of names) {
			const filePath = path.join(tempDir, name);
			const [content, stat] = await Promise.all([fs.readFile(filePath, 'utf8'), fs.stat(filePath)]);

			files[name] = { content, mtimeMs: stat.mtimeMs };
		}

		return files;
	}

	async function runDry(targetLanguages) {
		const orchestrator = new TranslationOrchestrator({ ...config, targetLanguages }, createLogger(0));

		await orchestrator.initialize();

		return orchestrator.processAllLanguages();
	}

	it('creates no .po file for a new locale', async () => {
		const before = await snapshot();

		await runDry(['fr_FR', 'de_DE']);

		expect(await snapshot()).toEqual(before);
	});

	it('leaves an existing, partly translated .po file untouched', async () => {
		await copyTestFile('existing-fr_FR.po', tempDir, 'test-fr_FR.po');

		const before = await snapshot();

		await runDry(['fr_FR']);

		const after = await snapshot();

		expect(after).toEqual(before);
		expect(after['test-fr_FR.po'].content).not.toContain('[DRY RUN]');
	});

	it('leaves a fully translated .po file untouched', async () => {
		const full = ['msgid ""', 'msgstr ""', '"Content-Type: text/plain; charset=UTF-8\\n"', '', 'msgid "Hello World"', 'msgstr "Bonjour le monde"', ''].join('\n');

		await fs.writeFile(config.potFilePath, full.replace('Bonjour le monde', ''));
		await fs.writeFile(path.join(tempDir, 'test-fr_FR.po'), full);

		const before = await snapshot();

		await runDry(['fr_FR']);

		expect(await snapshot()).toEqual(before);
	});

	it('creates no .po file when the target matches the source language', async () => {
		const before = await snapshot();

		await runDry(['en_US']);

		expect(await snapshot()).toEqual(before);
	});
});
