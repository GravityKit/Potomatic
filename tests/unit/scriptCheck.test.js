import { describe, it, expect } from 'vitest';
import { findForeignScripts } from '../../src/utils/scriptCheck.js';

describe('findForeignScripts', () => {
	it.each([
		['es_ES', 'No tienes अनुमति para editar esta View.', ['Devanagari']],
		['es_AR', 'No pudimos الوصول a tu cuenta.', ['Arabic']],
		['de_DE', 'Gespeicherte Werte statt Auswahltекст', ['Cyrillic']],
		['fi', 'Linkit View’hin, რომლის URL päättyy', ['Georgian']],
		['fr_FR', 'Le champ doit être قابل de recherche', ['Arabic']],
	])('finds the wrong alphabet in %s', (locale, translation, expected) => {
		expect(findForeignScripts(translation, { msgid: 'Source' }, locale)).toEqual(expected);
	});

	it.each([
		['ru_RU', 'Изменить View'],
		['ja', 'ビューを編集するView'],
		['zh_CN', '编辑 View'],
		['ko_KR', '보기 편집 (編集)'],
		['ar', 'تحرير View'],
		['bs_BA', 'Uredi приказ'],
		['pt-BR', 'Editar «View» — 100 %'],
		['fr_FR', 'Modifier la View'],
	])('accepts a normal %s translation', (locale, translation) => {
		expect(findForeignScripts(translation, { msgid: 'Edit View' }, locale)).toEqual([]);
	});

	it('accepts an alphabet the source also uses', () => {
		expect(findForeignScripts('Langue : Русский', { msgid: 'Language: Русский' }, 'fr_FR')).toEqual([]);
	});

	it('accepts the alphabet a locale names, such as uz_Cyrl', () => {
		expect(findForeignScripts('Сақлаш', { msgid: 'Save' }, 'uz_Cyrl')).toEqual([]);
		expect(findForeignScripts('Сақлаш', { msgid: 'Save' }, 'uz_UZ')).toEqual(['Cyrillic']);
	});

	it.each([
		['de_DE', '10 μm', '10 µm'],
		['ja', 'β版', 'Beta'],
		['es_ES', 'π ≈ 3.14', 'Pi is about 3.14'],
		['fr_FR', 'Δ changement', 'Delta change'],
		['fr_FR', 'Nan (น่าน)', 'Nan (&amp;#3609;&amp;#3656;&amp;#3634;&amp;#3609;)'],
		['fr_FR', 'Nan (น่าน)', 'Nan (&#x0E19;&#x0E48;&#x0E32;&#x0E19;)'],
	])('accepts a %s symbol or a letter the source shows as an entity: %s', (locale, translation, msgid) => {
		expect(findForeignScripts(translation, { msgid }, locale)).toEqual([]);
	});

	it('still flags a whole Greek word', () => {
		expect(findForeignScripts('Paramètres Ρυθμίσεις', { msgid: 'Settings' }, 'fr_FR')).toEqual(['Greek']);
	});

	it('skips a language it does not know', () => {
		expect(findForeignScripts('Text with अनुमति', { msgid: 'Text' }, 'xx_XX')).toEqual([]);
	});
});
