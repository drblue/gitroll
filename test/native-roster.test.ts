import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { classStore, openDatabase } from '../src/database.ts';
import { rosterStore } from '../src/roster.ts';
import { folderNames } from '../src/folder-names.ts';
import { parseDeadline } from '../src/deadlines.ts';

test('class migration retains stable links and names, supports native classes, and can run twice', async (t) => {
	const dir = await mkdtemp(join(tmpdir(), 'class-migration-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const path = join(dir, 'legacy.sqlite');
	const old = new DatabaseSync(path);
	old.exec(`
		CREATE TABLE classes(id INTEGER PRIMARY KEY, name TEXT NOT NULL, team_id INTEGER UNIQUE NOT NULL) STRICT;
		CREATE TABLE assignments(id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE, title TEXT NOT NULL, url TEXT NOT NULL) STRICT;
		CREATE TABLE roster_entries(id INTEGER PRIMARY KEY AUTOINCREMENT, class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE, name TEXT NOT NULL, display_name TEXT NOT NULL, account_id INTEGER, username TEXT, status TEXT, UNIQUE(class_id,account_id)) STRICT;
		INSERT INTO classes VALUES(3,'Övning',20), (8,'Ovning',30);
		INSERT INTO assignments VALUES(12,3,'Legacy','https://classroom50.org/example');
		INSERT INTO roster_entries VALUES(18,3,'Eva Maria von Sydow','Eva',99,'evam','active');
	`);
	old.close();
	for (let attempt = 0; attempt < 2; attempt++) {
		const db = openDatabase(path);
		try {
			const classes = classStore(db), roster = rosterStore(db);
			assert.equal(classes.find(3)?.slug, 'ovning');
			assert.equal(classes.find(8)?.slug, 'ovning-2');
			assert.equal(classes.assignments(3)[0].id, 12);
			assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
			const entry = roster.linkedEntry(3, 99)!;
			assert.equal(entry.id, 18);
			assert.equal(entry.displayName, 'Eva');
			if (!attempt) {
				assert.equal(entry.givenNames, null);
				roster.saveEntry(3, { name: entry.name, displayName: entry.displayName, givenNames: 'Eva Maria', familyNames: 'von Sydow' }, entry.id);
				classes.save('Native', null);
			} else {
				assert.equal(entry.givenNames, 'Eva Maria');
				assert.equal(classes.list().find(c => c.name === 'Native')?.teamId, null);
			}
		} finally { db.close(); }
	}
});

test('folder proposals use the full normalized roster, initials, full families and explicit overrides', () => {
	const names = [
		['Frida', 'Öberg'], ['Martin', 'Olsson'], ['Märtin', 'Wallin'], ['Martin', 'Öström'],
		['Lars Erik', 'von Sydow'], ['Lars-Erik', 'von Essen'], ['Anna', 'Lind'], ['Anna', 'Lind'],
	];
	const rows = names.map(([givenNames, familyNames], id) => ({ id, givenNames, familyNames, folderOverride: null as string | null }));
	assert.deepEqual([...folderNames(rows).values()], ['frida', 'martin-olsson', 'martin-w', 'martin-ostrom', 'lars-erik-von-sydow', 'lars-erik-von-essen', null, null]);
	rows[6].folderOverride = 'anna-a';
	rows[7].folderOverride = 'anna-b';
	assert.deepEqual([...folderNames(rows).values()].slice(-2), ['anna-a', 'anna-b']);
	rows[7].folderOverride = 'frida';
	assert.equal(folderNames(rows).get(7), null);
});

test('Stockholm cutoff rejects missing hours and distinguishes both occurrences of the autumn hour', () => {
	assert.throws(() => parseDeadline('2026-03-29T02:30'));
	assert.throws(() => parseDeadline('2026-10-25T02:30'));
	assert.equal(parseDeadline('2026-10-25T02:30','+02:00'), '2026-10-25T00:30:00.000Z');
	assert.equal(parseDeadline('2026-10-25T02:30','+01:00'), '2026-10-25T01:30:00.000Z');
});
