import type { DatabaseSync } from 'node:sqlite';
import type { Class, TeamClass, classStore } from './database.ts';
import type { Account, GitHub } from './github.ts';
import { HttpError } from './http.ts';
import type { invitationStore } from './invitations.ts';
import type { rosterStore } from './roster.ts';

export type RevocationOutcome = 'unverified' | 'manual' | 'verified';
type Revocation = Account & { outcome: RevocationOutcome };

export function classAccessStore(db: DatabaseSync) {
	db.exec(`
		CREATE TABLE IF NOT EXISTS class_access_revocations (
			class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
			account_id INTEGER NOT NULL,
			username TEXT NOT NULL,
			outcome TEXT NOT NULL CHECK (outcome IN ('verified', 'manual', 'unverified')),
			PRIMARY KEY (class_id, account_id)
		) STRICT;
	`);
	const select = 'SELECT account_id AS id, username, outcome FROM class_access_revocations WHERE class_id = ?';

	return {
		find(classId: number, accountId: number) {
			return db.prepare(select + ' AND account_id = ?').get(classId, accountId) as Revocation | undefined;
		},
		list(classId: number) {
			return db.prepare(select + ' ORDER BY username COLLATE NOCASE, account_id').all(classId) as Revocation[];
		},
		save(classId: number, account: Account, outcome: RevocationOutcome) {
			db.prepare(`
				INSERT INTO class_access_revocations (class_id, account_id, username, outcome) VALUES (?, ?, ?, ?)
				ON CONFLICT (class_id, account_id) DO UPDATE SET username = excluded.username, outcome = excluded.outcome
			`).run(classId, account.id, account.username, outcome);
		},
		restore(classId: number, accountId: number) {
			db.prepare('DELETE FROM class_access_revocations WHERE class_id = ? AND account_id = ?').run(classId, accountId);
		},
	};
}

export function assertClassAccess(access: ReturnType<typeof classAccessStore>, classId: number, accountId: number) {
	if (access.find(classId, accountId)) throw new HttpError(403, 'Your access to this class has been revoked. Contact your teacher.');
}

export function createClassAccess(
	github: GitHub, classes: ReturnType<typeof classStore>, roster: ReturnType<typeof rosterStore>,
	invitations: ReturnType<typeof invitationStore>, access: ReturnType<typeof classAccessStore>,
) {
	async function removeTeamAccess(current: TeamClass, account: Account) {
		const membership = await github.teamMembership(current.teamId, account);
		if (membership !== 'active') return membership === 'none';
		// A failed response can mean the deletion happened. Verify the resulting membership.
		await github.removeTeamMember(current.teamId, account).catch(() => {});
		return await github.teamMembership(current.teamId, account) === 'none';
	}

	async function removeGitHubAccess(current: TeamClass, account: Account): Promise<RevocationOutcome> {
		const pending = () => github.pendingOrganizationInvitation(account);
		// An invitation can be accepted between list, team lookup and cancellation.
		for (let attempt = 0; attempt < 3; attempt++) {
			const invite = await pending().catch(() => null);
			if (invite === null) {
				await removeTeamAccess(current, account);
				return 'unverified';
			}
			if (!invite) {
				const removed = await removeTeamAccess(current, account);
				const organization = await github.organizationMembership(account);
				return removed && organization !== 'pending' ? 'verified' : 'unverified';
			}

			const teamIds = await github.invitationTeams(invite.id).catch(() => undefined);
			const latest = await pending();
			if (latest?.id !== invite.id) continue;
			if (!teamIds) return 'unverified';

			const attached = teamIds.includes(current.teamId);
			const otherwiseUsed = teamIds.some((id) => id !== current.teamId) || classes.list().some((other) => {
				if (other.id === current.id || access.find(other.id, account.id)) return false;
				const saved = invitations.find(other.id, account.id);
				return roster.linkedEntry(other.id, account.id) || (saved && (saved.invitationId === invite.id || saved.invitationId === null));
			});
			const exclusive = attached && !otherwiseUsed && invitations.owns(invite.id, current.id, account.id);
			if (exclusive) await github.cancelOrganizationInvitation(invite.id).catch(() => {});

			const removed = await removeTeamAccess(current, account).catch(() => false);
			if ((await pending())?.id !== invite.id) continue;
			if (attached && !exclusive) return 'manual';
			return removed && !exclusive ? 'verified' : 'unverified';
		}
		return 'unverified';
	}

	return {
		...access,
		async pendingWithoutRoster(current: Class, activeAccounts: ReadonlySet<number> | undefined) {
			const candidates = invitations.list(current.id).filter(({ id }) =>
				!activeAccounts?.has(id) && !roster.linkedEntry(current.id, id) && !access.find(current.id, id),
			);
			const results = await Promise.all(candidates.map(async (account) => {
				try {
					const invitation = await github.pendingOrganizationInvitation(account);
					const pending = invitation
						? account.invitationId === null || account.invitationId === invitation.id
						: await github.organizationMembership(account) === 'pending' ? undefined : false;
					return { account, pending };
				} catch {
					return { account, pending: undefined };
				}
			}));
			return results.filter(({ account, pending }) => pending !== false
				&& !roster.linkedEntry(current.id, account.id) && !access.find(current.id, account.id));
		},
		async revoke(current: Class, accountId: number) {
			const previous = access.find(current.id, accountId);
			const account = roster.linkedEntry(current.id, accountId)?.account ?? previous
				?? invitations.find(current.id, accountId)
				?? (current.teamId === null ? undefined : (await github.listTeamMembers(current.teamId)).find((member) => member.id === accountId));
			if (classes.find(current.id)?.teamId !== current.teamId) throw new HttpError(409, 'The student team has changed. Reload the page.');
			if (!account) throw new HttpError(404, 'This account was not found on the class roster or in the student team.');
			access.save(current.id, account, 'unverified');
			const outcome = current.teamId === null ? 'verified' : await removeGitHubAccess({ ...current, teamId: current.teamId }, account).catch(() => 'unverified' as const);
			access.save(current.id, account, outcome);
			if (outcome === 'verified') invitations.forget(current.id, accountId);
		},
		restoreEligibility(current: Class, accountId: number) {
			if (classes.find(current.id)?.teamId !== current.teamId) throw new HttpError(409, 'The student team has changed. Reload the page.');
			if (!access.find(current.id, accountId)) throw new HttpError(409, 'Access has already been restored.');
			const linked = roster.linkedEntry(current.id, accountId);
			if (linked?.account) roster.setStatus(current.id, linked.id, linked.account, 'claimed');
			access.restore(current.id, accountId);
		},
	};
}
