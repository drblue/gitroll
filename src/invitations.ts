import type { DatabaseSync } from 'node:sqlite';

type OwnedInvitation = { id: number; classId: number; teamId: number; accountId: number };

export function invitationStore(db: DatabaseSync) {
	db.exec(`
		CREATE TABLE IF NOT EXISTS owned_invitations (
			id INTEGER PRIMARY KEY,
			class_id INTEGER NOT NULL REFERENCES classes(id),
			team_id INTEGER NOT NULL,
			account_id INTEGER NOT NULL
		) STRICT;
	`);

	return {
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
