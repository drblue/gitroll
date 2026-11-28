export type FolderEntry = {
	id: number;
	givenNames: string | null;
	familyNames: string | null;
	folderOverride: string | null;
};

export function normalizeName(text: string) {
	return text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
		.replaceAll('ø', 'o').replaceAll('æ', 'ae').replaceAll('ß', 'ss')
		.replaceAll('ł', 'l').replaceAll('đ', 'd').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function safeFolder(value: string) {
	return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 200
		&& !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(value);
}

function frequencies(values: string[]) {
	const counts = new Map<string, number>();
	for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
	return counts;
}

export function folderNames(entries: readonly FolderEntry[]): Map<number, string | null> {
	const rows = entries.map((entry) => ({
		entry, given: normalizeName(entry.givenNames ?? ''), family: normalizeName(entry.familyNames ?? ''),
	}));
	const firsts = frequencies(rows.map(({ given }) => given));
	const fullNames = frequencies(rows.map(({ given, family }) => JSON.stringify([given, family])));
	const initials = frequencies(rows.map(({ given, family }) => given + '-' + family.charAt(0)));
	const proposed = rows.map(({ entry, given, family }) => {
		if (entry.folderOverride) return entry.folderOverride;
		if (!given || !family || fullNames.get(JSON.stringify([given, family]))! > 1) return '';
		if (firsts.get(given) === 1) return given;
		const short = given + '-' + family.charAt(0);
		return initials.get(short) === 1 ? short : given + '-' + family;
	});
	const counts = frequencies(proposed);
	return new Map(entries.map(({ id }, i) => [id, safeFolder(proposed[i]) && counts.get(proposed[i]) === 1 ? proposed[i] : null]));
}
