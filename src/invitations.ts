import type { DatabaseSync } from 'node:sqlite';
import type { Account } from './github.ts';

type OwnedInvitation = { id: number; classId: number; teamId: number; accountId: number };
type ClassInvitation = Account & { classId: number; invitationId: number | null };

export function invitationStore(db: DatabaseSync) {
	db.exec(`
		CREATE TABLE IF NOT EXISTS owned_invitations (
			id INTEGER PRIMARY KEY,
			class_id INTEGER NOT NULL REFERENCES classes(id),
			team_id INTEGER NOT NULL,
			account_id INTEGER NOT NULL
		) STRICT;
		CREATE TABLE IF NOT EXISTS class_invitations (
			class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
			account_id INTEGER NOT NULL,
			username TEXT NOT NULL,
			invitation_id INTEGER,
			PRIMARY KEY (class_id, account_id)
		) STRICT;
	`);
	const select = 'SELECT class_id AS classId, account_id AS id, username, invitation_id AS invitationId FROM class_invitations';

	return {
		remember(classId: number, account: Account, invitationId: number | null) {
			db.prepare(`
				INSERT INTO class_invitations (class_id, account_id, username, invitation_id) VALUES (?, ?, ?, ?)
				ON CONFLICT (class_id, account_id) DO UPDATE SET username = excluded.username, invitation_id = excluded.invitation_id
			`).run(classId, account.id, account.username, invitationId);
		},
		forget(classId: number, accountId: number) {
			db.prepare('DELETE FROM class_invitations WHERE class_id = ? AND account_id = ?').run(classId, accountId);
		},
		find(classId: number, accountId: number) {
			return db.prepare(select + ' WHERE class_id = ? AND account_id = ?').get(classId, accountId) as ClassInvitation | undefined;
		},
		list(classId: number) {
			return db.prepare(select + ' WHERE class_id = ? ORDER BY username COLLATE NOCASE, account_id').all(classId) as ClassInvitation[];
		},
		record({ id, classId, teamId, accountId }: OwnedInvitation) {
			db.prepare('INSERT INTO owned_invitations (id, class_id, team_id, account_id) VALUES (?, ?, ?, ?)')
				.run(id, classId, teamId, accountId);
		},
		owns(invitationId: number, classId: number, accountId: number) {
			return !!db.prepare('SELECT 1 FROM owned_invitations WHERE id = ? AND class_id = ? AND account_id = ?')
				.get(invitationId, classId, accountId);
		},
	};
}
