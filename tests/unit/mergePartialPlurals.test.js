import { describe, it, expect } from 'vitest';
import { mergePoData } from '../../src/utils/poFileUtils.js';

/**
 * WordPress shows a plural entry with an empty form in the wrong form for some counts and never
 * falls back to English, so a saved entry with any empty form must not be kept.
 */
describe('mergePoData partly empty plural entries', () => {
	const pot = {
		headers: {},
		translations: {
			'': {
				'': { msgid: '', msgstr: [''] },
				'One file': { msgid: 'One file', msgid_plural: '%d files', msgstr: ['', ''] },
				'One user': { msgid: 'One user', msgid_plural: '%d users', msgstr: ['', ''] },
			},
		},
	};

	function existing(fileForms, userForms) {
		return {
			headers: {},
			translations: {
				'': {
					'One file': { msgid: 'One file', msgid_plural: '%d files', msgstr: fileForms },
					'One user': { msgid: 'One user', msgid_plural: '%d users', msgstr: userForms },
				},
			},
		};
	}

	function spyLogger() {
		const warnings = [];

		return { warnings, logger: { warn: (m) => warnings.push(m), debug: () => {}, info: () => {} } };
	}

	it('drops an entry with an empty form and keeps a complete one', () => {
		const { logger, warnings } = spyLogger();
		const { outputPoData, mergedStringsCount } = mergePoData(pot, existing(['Un file', ''], ['Un utente', '%d utenti']), logger, 'it_IT');
		const merged = outputPoData.translations[''];

		expect(merged['One file'].msgstr).toEqual(['', '']);
		expect(merged['One user'].msgstr).toEqual(['Un utente', '%d utenti']);
		expect(mergedStringsCount).toBe(1);
		expect(warnings).toEqual(['Not keeping 1 saved plural translation(s) with empty forms. They will be translated again in full.']);
	});

	it('drops an entry with fewer forms than the locale needs', () => {
		const { logger } = spyLogger();
		const { outputPoData } = mergePoData(pot, existing(['%d файл', '%d файла'], ['%d пользователь', '%d пользователя']), logger, 'ru_RU');

		expect(outputPoData.translations['']['One file'].msgstr.every((form) => form === '')).toBe(true);
	});

	it('warns about nothing when every saved entry is complete', () => {
		const { logger, warnings } = spyLogger();

		mergePoData(pot, existing(['Un file', '%d file'], ['Un utente', '%d utenti']), logger, 'it_IT');

		expect(warnings).toEqual([]);
	});
});
