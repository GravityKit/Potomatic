import { describe, it, expect } from 'vitest';
import { parseXmlResponse } from '../../src/utils/xmlTranslation.js';

const logger = { warn: () => {}, debug: () => {}, info: () => {}, error: () => {} };

/**
 * A reply such as `<t i="15"><t i="15">%s …</t>` leaves batch markup in the extracted text.
 * That translation must be blanked and counted, never saved as the msgstr.
 *
 * @see https://github.com/GravityKit/Potomatic/issues/12
 */
describe('parseXmlResponse leftover batch markup', () => {
	const batch = [{ msgid: '%s Count' }, { msgid: 'Save changes' }, { msgid: '%s not supported in this browser' }];

	it('blanks a translation with a repeated opening tag and keeps the rest of the batch', () => {
		const xml = ['<t i="1"><t i="1">%s Conteggio</t>', '<t i="2">Salva modifiche</t>', '<t i="3"><t i="3">%s non supportato in questo browser</t>'].join('\n');
		const { translations, validationStats } = parseXmlResponse(xml, batch, 2, logger, 0, 0);

		expect(translations.map((t) => t.msgstr)).toEqual([[''], ['Salva modifiche'], ['']]);
		expect(validationStats.stringsWithLeakedMarkup).toBe(2);
		expect(validationStats.blankedStrings).toEqual([
			{ msgid: '%s Count', reason: 'markup', found: '<t i="1">' },
			{ msgid: '%s not supported in this browser', reason: 'markup', found: '<t i="3">' },
		]);
	});

	it('blanks a translation with an inner <t i="0"> tag', () => {
		const { translations } = parseXmlResponse('<t i="1"><t i="0">%s Contagem</t>', batch.slice(0, 1), 2, logger, 0, 0);

		expect(translations[0].msgstr).toEqual(['']);
	});

	it('accounts for dictionary indices', () => {
		const xml = '<t i="1">dict</t>\n<t i="2"><t i="2">%s Anzahl</t>';
		const { translations, validationStats } = parseXmlResponse(xml, batch.slice(0, 1), 2, logger, 1, 0);

		expect(translations[0].msgstr).toEqual(['']);
		expect(validationStats.stringsWithLeakedMarkup).toBe(1);
	});

	const singularLeaks = {
		'a stray closing form tag': '<t i="1">%s Conteggio</f0></t>',
		'an echoed source tag': '<t i="1"><source i="1">%s Conteggio</source></t>',
		'an echoed singular tag': '<t i="1"><singular>%s Conteggio</singular></t>',
		'an escaped tag the model encoded': '<t i="1">&lt;t i="1"&gt;%s Conteggio</t>',
		'an uppercase repeated tag': '<t i="1"><T i="1">%s Conteggio</t>',
		'an opening tag that never closes': '<t i="1"><t i="1"%s Conteggio</t>',
		'an invented target wrapper': '<t i="1"><target>%s Conteggio</target></t>',
		'an invented translation wrapper': '<t i="1"><translation>%s Conteggio</translation></t>',
	};

	for (const [name, xml] of Object.entries(singularLeaks)) {
		it(`blanks a singular translation with ${name}`, () => {
			const { translations } = parseXmlResponse(xml, batch.slice(0, 1), 2, logger, 0, 0);

			expect(translations[0].msgstr).toEqual(['']);
		});
	}

	it('reads every block of a reply wrapped in <translations>', () => {
		const xml = '<translations>\n<t i="1">%s Conteggio</t>\n<t i="2">Salva modifiche</t>\n</translations>';
		const { translations, validationStats } = parseXmlResponse(xml, batch.slice(0, 2), 2, logger, 0, 0);

		expect(translations.map((t) => t.msgstr)).toEqual([['%s Conteggio'], ['Salva modifiche']]);
		expect(validationStats.stringsWithLeakedMarkup).toBe(0);
	});

	it('blanks every plural form when one form has a stray inner form tag', () => {
		const pluralBatch = [{ msgid: 'One file', msgid_plural: '%d files' }];
		const xml = '<t i="1"><f0><f0>Un file</f0><f1>%d file</f1></t>';
		const { translations, validationStats } = parseXmlResponse(xml, pluralBatch, 2, logger, 0, 0);

		expect(translations[0].msgstr).toEqual(['', '']);
		expect(validationStats.stringsWithLeakedMarkup).toBe(1);
	});

	it('keeps HTML whose tag names only start like batch markup', () => {
		const htmlBatch = [{ msgid: 'Use <table> layout in the <footer> of the <form>' }];
		const xml = '<t i="1">Usa il layout &lt;table&gt; nel &lt;footer&gt; del &lt;form&gt;</t>';
		const { translations, validationStats } = parseXmlResponse(xml, htmlBatch, 2, logger, 0, 0);

		expect(translations[0].msgstr).toEqual(['Usa il layout <table> nel <footer> del <form>']);
		expect(validationStats.stringsWithLeakedMarkup).toBe(0);
	});

	it('keeps a batch-like tag that is also in the source string', () => {
		const htmlBatch = [{ msgid: 'Add a <source> element to the video' }];
		const xml = '<t i="1">Aggiungi un elemento &lt;source&gt; al video</t>';
		const { translations } = parseXmlResponse(xml, htmlBatch, 2, logger, 0, 0);

		expect(translations[0].msgstr).toEqual(['Aggiungi un elemento <source> al video']);
	});
});
