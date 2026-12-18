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

	it('skips a language it does not know', () => {
		expect(findForeignScripts('Text with अनुमति', { msgid: 'Text' }, 'xx_XX')).toEqual([]);
	});
});
