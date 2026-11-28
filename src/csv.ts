import { safeFolder } from './folder-names.ts';
import type { RosterName } from './roster.ts';
import { HttpError } from './http.ts';

export function rosterName(name: string, displayName: string): RosterName {
	name = name.trim();
	displayName = displayName.trim();
	if (!name || name.length > 120 || displayName.length > 120) {
		throw new HttpError(400, 'Names must be 1–120 characters long.');
	}
	return { name, displayName: displayName || undefined };
}

export function structuredName(given: string, family: string, displayName = '', override = ''): RosterName {
	const givenNames = given.trim();
	const familyNames = family.trim();
	const folderOverride = override.trim();
	if (!givenNames || !familyNames) throw new HttpError(400, 'Enter both given names and family names.');
	if (folderOverride && !safeFolder(folderOverride)) throw new HttpError(400, 'Use lowercase letters, numbers and hyphens for the folder name.');
	return { ...rosterName(givenNames + ' ' + familyNames, displayName), givenNames, familyNames, folderOverride };
}

export function rosterCsv(source: string): RosterName[] {
	const csv = source.replace(/^\uFEFF/, '');
	const invalid = () => new HttpError(400, 'Each row in the CSV file must contain a name and can include one display name.');
	const separator = csv.match(/^(?:"(?:[^"]|"")*"|[^",;\t\r\n])*([,;\t])/)?.[1] ?? ',';
	const field = new RegExp(`(?:"((?:[^"]|"")*)"|([^"${separator}\\r\\n]*))(${separator}|\\r\\n|\\r|\\n|$)`, 'y');
	const names: RosterName[] = [];
	let row: string[] = [];
	let firstRow = true;
	let structured = false;
	while (field.lastIndex < csv.length) {
		const value = field.exec(csv);
		if (!value) throw invalid();
		row.push((value[1]?.replaceAll('""', '"') ?? value[2]).trim());
		if (value[3] === separator) {
			if (field.lastIndex === csv.length) row.push('');
			else continue;
		}
		if (row.length > 2) throw invalid();
		if (row.some(Boolean)) {
			if (firstRow) structured = /^(given names|förnamn)$/i.test(row[0]) && /^(family names|efternamn)$/i.test(row[1] ?? '');
			const header = firstRow && /^(name|namn)$/i.test(row[0])
				&& (!row[1] || /^(display name|visningsnamn)$/i.test(row[1]));
			if (!(firstRow && structured) && !header) {
				names.push(structured ? structuredName(row[0], row[1] ?? '') : rosterName(row[0], row[1] ?? ''));
			}
			firstRow = false;
		}
		row = [];
	}
	if (!names.length) throw new HttpError(400, 'The CSV file contains no names.');
	return names;
}
