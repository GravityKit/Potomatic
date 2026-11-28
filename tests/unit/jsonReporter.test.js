import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { JsonReporter } from '../../src/reporters/JsonReporter.js';
import { createTempDir, cleanupTempDir } from '../helpers/temp-files.js';

describe('JsonReporter', () => {
	let tempDir;

	beforeEach(async () => {
		tempDir = await createTempDir();
		vi.spyOn(console, 'log').mockImplementation(() => {});
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await cleanupTempDir(tempDir);
	});

	async function report(options) {
		const outputFile = path.join(tempDir, 'report.json');
		const stats = [{ language: 'de_DE', totalStringsInPot: 3, translatedInRun: 3, failedInRun: 0, executionTimeMs: 1234 }];

		await new JsonReporter({ outputFormat: 'json', outputFile, temperature: 0.7, ...options }).report(stats, 0, 2000, null);

		return JSON.parse(await fs.readFile(outputFile, 'utf8'));
	}

	it('reports how long each language took', async () => {
		const data = await report({ model: 'gpt-5.4-mini' });

		expect(data.jobs[0].duration_ms).toBe(1234);
	});

	it('reports the temperature only for models that are sent one', async () => {
		expect((await report({ model: 'gpt-5.4-mini' })).metadata.configuration.temperature).toBe(0.7);
		expect((await report({ model: 'gpt-6-luna' })).metadata.configuration.temperature).toBeNull();
	});
});
