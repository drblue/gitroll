import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Account } from './github.ts';
import { folderNames } from './folder-names.ts';
import { HttpError } from './http.ts';

export type RegistrationAction = 'open' | 'close' | 'rotate';
export type Registration = { token: string; open: boolean };

const newRegistrationToken = () => randomBytes(32).toString('base64url');

export type EnrollmentStatus = 'claimed' | 'pending' | 'active' | 'failed';
export type RosterName = { name: string; displayName?: string; givenNames?: string; familyNames?: string; folderOverride?: string };
export type RosterEntry = {
	id: number;
	nameRevision: number;
	name: string;
	displayName: string;
	givenNames: string | null;
	familyNames: string | null;
	folderOverride: string | null;
	account: Account | null;
	status: EnrollmentStatus | null;
};

type RosterRow = Omit<RosterEntry, 'account'> & { accountId: number | null; username: string | null };

function entry({ accountId, username, ...row }: RosterRow): RosterEntry {
	return { ...row, account: accountId === null || username === null ? null : { id: accountId, username } };
}

function writeTransaction(db: DatabaseSync, write: () => void) {
	db.exec('BEGIN IMMEDIATE');
	try {
		write();
		db.exec('COMMIT');
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

export function rosterStore(db: DatabaseSync) {
	db.exec(`
		CREATE TABLE IF NOT EXISTS class_registration (
			class_id INTEGER PRIMARY KEY REFERENCES classes(id) ON DELETE CASCADE,
			token TEXT NOT NULL UNIQUE,
			is_open INTEGER NOT NULL DEFAULT 0 CHECK (is_open IN (0, 1)),
			team_locked INTEGER NOT NULL DEFAULT 0 CHECK (team_locked IN (0, 1))
		) STRICT;
		CREATE TABLE IF NOT EXISTS roster_entries (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
			name TEXT NOT NULL,
			name_revision INTEGER NOT NULL DEFAULT 1,
			display_name TEXT NOT NULL COLLATE NOCASE,
			account_id INTEGER,
			username TEXT,
			status TEXT,
			CHECK ((account_id IS NULL AND username IS NULL AND status IS NULL)
				OR (account_id IS NOT NULL AND username IS NOT NULL AND status IS NOT NULL)),
			UNIQUE(class_id, display_name),
			UNIQUE(class_id, account_id)
		) STRICT;
	`);
	writeTransaction(db, () => {
		if (!db.prepare("SELECT 1 FROM pragma_table_info('roster_entries') WHERE name = 'name_revision'").get()) {
			db.exec('ALTER TABLE roster_entries ADD COLUMN name_revision INTEGER NOT NULL DEFAULT 1');
		}
	});
	writeTransaction(db, () => {
		const existing = new Set(db.prepare('PRAGMA table_info(roster_entries)').all().map((column) => column.name));
		for (const column of ['given_names', 'family_names', 'folder_override']) {
			if (!existing.has(column)) db.exec(`ALTER TABLE roster_entries ADD COLUMN ${column} TEXT`);
		}
	});
	const columns = 'id, name, name_revision AS nameRevision, display_name AS displayName, given_names AS givenNames, family_names AS familyNames, folder_override AS folderOverride, account_id AS accountId, username, status';
	const displayTaken = db.prepare('SELECT 1 FROM roster_entries WHERE class_id = ? AND display_name = ? AND id <> ?');

	function nextDisplayName(classId: number, { name, displayName }: RosterName, id = 0) {
		if (displayName) {
			if (displayTaken.get(classId, displayName, id)) throw new HttpError(409, 'That display name is already in use in this class.');
			return displayName;
		}
		let candidate = name;
		for (let index = 2; displayTaken.get(classId, candidate, id); index++) {
			const suffix = ` (${index})`;
			candidate = name.slice(0, 120 - suffix.length) + suffix;
		}
		return candidate;
	}

	function saveEntry(classId: number, person: RosterName, id?: number) {
		if (person.folderOverride) {
			const current = db.prepare(`SELECT ${columns} FROM roster_entries WHERE class_id = ? AND id <> ?`).all(classId, id ?? -1) as RosterRow[];
			const candidate = { id: id ?? -1, givenNames: person.givenNames ?? null, familyNames: person.familyNames ?? null, folderOverride: person.folderOverride };
			if (!folderNames([...current, candidate]).get(candidate.id)) throw new HttpError(409, 'Choose a unique folder name within this class.');
		}
		const displayName = nextDisplayName(classId, person, id);
		if (id === undefined) {
			db.prepare('INSERT INTO roster_entries (class_id, name, display_name, given_names, family_names, folder_override) VALUES (?, ?, ?, ?, ?, ?)')
				.run(classId, person.name, displayName, person.givenNames ?? null, person.familyNames ?? null, person.folderOverride ?? null);
			return true;
		}
		return db.prepare('UPDATE roster_entries SET name = ?, display_name = ?, given_names = ?, family_names = ?, folder_override = ?, name_revision = name_revision + 1 WHERE class_id = ? AND id = ?')
			.run(person.name, displayName, person.givenNames ?? null, person.familyNames ?? null, person.folderOverride ?? null, classId, id).changes > 0;
	}

	function registration(classId: number): Registration {
		const select = db.prepare('SELECT token, is_open AS isOpen FROM class_registration WHERE class_id = ?');
		let row = select.get(classId);
		if (!row) {
			db.prepare('INSERT OR IGNORE INTO class_registration (class_id, token) VALUES (?, ?)').run(classId, newRegistrationToken());
			row = select.get(classId)!;
		}
		return { token: String(row.token), open: row.isOpen === 1 };
	}

	function unlinkMember(classId: number, entryId: number, accountId: number) {
		const updated = db.prepare(`
			UPDATE roster_entries SET account_id = NULL, username = NULL, status = NULL
			WHERE class_id = ? AND id = ? AND account_id = ?
		`).run(classId, entryId, accountId);
		if (!updated.changes) throw new HttpError(409, 'The account link has changed. Reload the page.');
	}

	return {
		registration,
		updateRegistration(classId: number, action: RegistrationAction) {
			registration(classId);
			if (action === 'rotate') {
				db.prepare('UPDATE class_registration SET token = ? WHERE class_id = ?').run(newRegistrationToken(), classId);
			} else {
				db.prepare('UPDATE class_registration SET is_open = ? WHERE class_id = ?').run(Number(action === 'open'), classId);
			}
		},
		linkedEntry(classId: number, accountId: number): RosterEntry | undefined {
			const row = db.prepare(`SELECT ${columns} FROM roster_entries WHERE class_id = ? AND account_id = ?`)
				.get(classId, accountId) as RosterRow | undefined;
			return row && entry(row);
		},
		entry(classId: number, entryId: number): RosterEntry | undefined {
			const row = db.prepare(`SELECT ${columns} FROM roster_entries WHERE class_id = ? AND id = ?`)
				.get(classId, entryId) as RosterRow | undefined;
			return row && entry(row);
		},
		claim(classId: number, token: string, entryId: number, nameRevision: number, account: Account, expectedTeamId: number | null) {
			writeTransaction(db, () => {
				const current = registration(classId);
				const target = db.prepare('SELECT team_id AS teamId FROM classes WHERE id = ?').get(classId);
				if (target?.teamId !== expectedTeamId) throw new HttpError(409, 'The class has changed. Reload the page.');
				if (!current.open || current.token !== token) throw new HttpError(403, 'Registration is closed or the link has been replaced.');
				const existing = db.prepare('SELECT id FROM roster_entries WHERE class_id = ? AND account_id = ?').get(classId, account.id);
				if (existing) throw new HttpError(409, 'Your GitHub account is already linked to a name in this class.');
				const result = db.prepare(`
					UPDATE roster_entries SET account_id = ?, username = ?, status = 'claimed'
					WHERE class_id = ? AND id = ? AND name_revision = ? AND account_id IS NULL
				`).run(account.id, account.username, classId, entryId, nameRevision);
				if (!result.changes) throw new HttpError(409, 'That name is no longer available. Reload the page.');
				db.prepare('UPDATE class_registration SET team_locked = 1 WHERE class_id = ?').run(classId);
			});
		},
		linkAccount(classId: number, teamId: number | null, entryId: number, account: Account, options: {
			sourceEntryId?: number;
			nameRevision?: number;
			status?: 'active' | 'claimed';
		} = {}) {
			const { sourceEntryId, nameRevision, status = 'active' } = options;
			writeTransaction(db, () => {
				if (sourceEntryId !== undefined) {
					if (entryId === sourceEntryId) throw new HttpError(400, 'Select another name from the class roster.');
					unlinkMember(classId, sourceEntryId, account.id);
				}
				const updated = db.prepare(`
					UPDATE roster_entries SET account_id = ?, username = ?, status = ?
					WHERE class_id = ? AND id = ? AND account_id IS NULL
						AND name_revision = COALESCE(?, name_revision)
						AND EXISTS (SELECT 1 FROM classes WHERE id = ? AND team_id IS ?)
						AND NOT EXISTS (SELECT 1 FROM roster_entries WHERE class_id = ? AND account_id = ?)
				`).run(account.id, account.username, status, classId, entryId, nameRevision ?? null, classId, teamId, classId, account.id);
				if (!updated.changes) throw new HttpError(409, 'The roster has changed. Reload the page.');
			});
		},
		unlinkMember,
		setStatus(classId: number, entryId: number, account: Account, status: EnrollmentStatus) {
			db.prepare('UPDATE roster_entries SET username = ?, status = ? WHERE class_id = ? AND id = ? AND account_id = ?')
				.run(account.username, status, classId, entryId, account.id);
		},
		availableEntries(classId: number): RosterEntry[] {
			const rows = db.prepare(`SELECT ${columns} FROM roster_entries WHERE class_id = ? AND account_id IS NULL ORDER BY display_name, id`)
				.all(classId) as RosterRow[];
			return rows.map(entry);
		},
		entries(classId: number): RosterEntry[] {
			const rows = db.prepare(`SELECT ${columns} FROM roster_entries WHERE class_id = ? ORDER BY display_name, id`)
				.all(classId) as RosterRow[];
			return rows.map(entry);
		},
		saveEntry,
		removeEntry(classId: number, id: number, expectedAccountId: number | null) {
			const updated = db.prepare('DELETE FROM roster_entries WHERE class_id = ? AND id = ? AND account_id IS ?')
				.run(classId, id, expectedAccountId);
			if (updated.changes) return;
			if (!db.prepare('SELECT 1 FROM roster_entries WHERE class_id = ? AND id = ?').get(classId, id)) {
				throw new HttpError(404, 'This name was not found on the class roster.');
			}
			throw new HttpError(409, 'The roster has changed. Reload the page.');
		},
		importEntries(classId: number, names: RosterName[]) {
			writeTransaction(db, () => {
				for (const name of names) saveEntry(classId, name);
			});
		},
	};
}
