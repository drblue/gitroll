import { DatabaseSync } from 'node:sqlite';
import { normalizeName } from './folder-names.ts';
import { HttpError } from './http.ts';

export type Class = { id: number; name: string; slug: string; teamId: number | null };
export type TeamClass = Class & { teamId: number };
export type Assignment = { id: number; title: string; url: string };

export function openDatabase(path: string) {
	const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
	db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE');
	try {
		const columns = db.prepare("PRAGMA table_info(classes)").all();
		const schema = 'id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, team_id INTEGER UNIQUE';
		if (columns.length && !columns.some((column) => column.name === 'slug')) {
			db.exec(`CREATE TABLE migrated_classes (${schema}) STRICT`);
			const insert = db.prepare('INSERT INTO migrated_classes VALUES (?, ?, ?, ?)');
			const rows = db.prepare('SELECT id, name, team_id FROM classes ORDER BY id').all();
			const taken = new Set<string>();
			for (const row of rows) {
				const base = normalizeName(String(row.name)).slice(0, 32).replace(/-$/, '') || 'class';
				let slug = base;
				for (let suffix = 2; taken.has(slug); suffix++) slug = base + '-' + suffix;
				taken.add(slug);
				insert.run(row.id, row.name, slug, row.team_id);
			}
			db.exec('DROP TABLE classes; ALTER TABLE migrated_classes RENAME TO classes');
		} else {
			db.exec(`CREATE TABLE IF NOT EXISTS classes (${schema}) STRICT`);
		}
		if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Class migration failed its foreign key check.');
		db.exec('COMMIT');
	} catch (error) {
		db.exec('ROLLBACK');
		db.close();
		throw error;
	}
	db.exec(`
		PRAGMA foreign_keys = ON;
		CREATE TABLE IF NOT EXISTS assignments (
			id INTEGER PRIMARY KEY,
			class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
			title TEXT NOT NULL,
			url TEXT NOT NULL
		) STRICT;
		CREATE INDEX IF NOT EXISTS assignments_by_class ON assignments(class_id);
	`);
	return db;
}

export function classStore(db: DatabaseSync) {
	const classColumns = 'id, name, slug, team_id AS teamId';
	return {
		list(): Class[] {
			return db.prepare(`SELECT ${classColumns} FROM classes ORDER BY name COLLATE NOCASE, id`).all() as Class[];
		},
		find(id: number): Class | undefined {
			return db.prepare(`SELECT ${classColumns} FROM classes WHERE id = ?`).get(id) as Class | undefined;
		},
		save(name: string, teamId: number | null, id?: number, requestedSlug?: string): number {
			const owner = db.prepare('SELECT id FROM classes WHERE team_id = ?').get(teamId);
			if (owner && owner.id !== id) throw new HttpError(409, 'Another class already uses this team.');
			if (id !== undefined) {
				const updated = db.prepare(`
					UPDATE classes SET name = ?, team_id = ? WHERE id = ? AND (
						team_id IS ? OR (
							NOT EXISTS (SELECT 1 FROM class_registration WHERE class_id = ? AND team_locked = 1)
							AND NOT EXISTS (SELECT 1 FROM roster_entries WHERE class_id = ? AND account_id IS NOT NULL)
							AND NOT EXISTS (SELECT 1 FROM class_access_revocations WHERE class_id = ?)
						)
					)
				`).run(name, teamId, id, teamId, id, id, id);
				if (!updated.changes) throw new HttpError(409, 'You cannot change the student team after registration has started.');
				return id;
			}
			const slug = requestedSlug?.trim() || normalizeName(name);
			if (slug.length > 40 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new HttpError(400, 'Enter a class slug of 1–40 lowercase letters, digits and hyphen-separated words.');
			if (db.prepare('SELECT id FROM classes WHERE slug = ?').get(slug)) throw new HttpError(409, 'This class slug is already in use.');
			return Number(db.prepare('INSERT INTO classes (name, slug, team_id) VALUES (?, ?, ?)').run(name, slug, teamId).lastInsertRowid);
		},
		assignments(classId: number): Assignment[] {
			return db.prepare('SELECT id, title, url FROM assignments WHERE class_id = ? ORDER BY id').all(classId) as Assignment[];
		},
		saveAssignment(classId: number, title: string, url: string, id?: number): boolean {
			if (id === undefined) {
				db.prepare('INSERT INTO assignments (class_id, title, url) VALUES (?, ?, ?)').run(classId, title, url);
				return true;
			}
			return db.prepare('UPDATE assignments SET title = ?, url = ? WHERE id = ? AND class_id = ?')
				.run(title, url, id, classId).changes > 0;
		},
		removeAssignment(classId: number, id: number): boolean {
			return db.prepare('DELETE FROM assignments WHERE id = ? AND class_id = ?').run(id, classId).changes > 0;
		},
	};
}
