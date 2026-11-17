import { DatabaseSync } from 'node:sqlite';
import { HttpError } from './http.ts';

export type Class = { id: number; name: string; teamId: number };
export type Assignment = { id: number; title: string; url: string };

export function openDatabase(path: string) {
	const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
	db.exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA busy_timeout = 5000;
		CREATE TABLE IF NOT EXISTS classes (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			team_id INTEGER NOT NULL UNIQUE
		) STRICT;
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
	const classColumns = 'id, name, team_id AS teamId';
	return {
		list(): Class[] {
			return db.prepare(`SELECT ${classColumns} FROM classes ORDER BY name COLLATE NOCASE, id`).all() as Class[];
		},
		find(id: number): Class | undefined {
			return db.prepare(`SELECT ${classColumns} FROM classes WHERE id = ?`).get(id) as Class | undefined;
		},
		save(name: string, teamId: number, id?: number): number {
			const owner = db.prepare('SELECT id FROM classes WHERE team_id = ?').get(teamId);
			if (owner && owner.id !== id) throw new HttpError(409, 'Another class already uses this team.');
			if (id !== undefined) {
				const updated = db.prepare(`
					UPDATE classes SET name = ?, team_id = ? WHERE id = ? AND (
						team_id = ? OR (
							NOT EXISTS (SELECT 1 FROM class_registration WHERE class_id = ? AND team_locked = 1)
							AND NOT EXISTS (SELECT 1 FROM roster_entries WHERE class_id = ? AND account_id IS NOT NULL)
							AND NOT EXISTS (SELECT 1 FROM class_access_revocations WHERE class_id = ?)
						)
					)
				`).run(name, teamId, id, teamId, id, id, id);
				if (!updated.changes) throw new HttpError(409, 'You cannot change the student team after registration has started.');
				return id;
			}
			return Number(db.prepare('INSERT INTO classes (name, team_id) VALUES (?, ?)').run(name, teamId).lastInsertRowid);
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
