import type { classAccessStore } from './class-access.ts';
import type { classStore, Class } from './database.ts';
import { GitHubError } from './github.ts';
import type { Account, GitHub } from './github.ts';
import type { invitationStore } from './invitations.ts';
import type { EnrollmentStatus, rosterStore } from './roster.ts';

export function createEnrollment(
	github: GitHub, classes: ReturnType<typeof classStore>, roster: ReturnType<typeof rosterStore>,
	invitations: ReturnType<typeof invitationStore>, access: ReturnType<typeof classAccessStore>,
) {
	const inProgress = new Map<string, Promise<void>>();
	const accountQueue = new Map<number, Promise<void>>();

	function runForAccount<T>(accountId: number, work: () => Promise<T> | T): Promise<T> {
		const operation = (accountQueue.get(accountId) ?? Promise.resolve()).then(work);
		const tail = operation.then(() => {}, () => {}).finally(() => {
			if (accountQueue.get(accountId) === tail) accountQueue.delete(accountId);
		});
		accountQueue.set(accountId, tail);
		return operation;
	}

	async function invite(current: Class, account: Account) {
		const invitation = await github.createOrganizationInvitation(current.teamId, account).catch(async (error: unknown) => {
			if (error instanceof GitHubError && error.status === 422 && await github.pendingOrganizationInvitation(account)) return;
			throw error;
		});
		if (invitation) invitations.record({ ...invitation, classId: current.id, teamId: current.teamId, accountId: account.id });
	}

	async function attempt(current: Class, account: Account) {
		const linked = roster.linkedEntry(current.id, account.id);
		if (!linked || access.find(current.id, account.id)) return;

		const stillLinked = () => classes.find(current.id)?.teamId === current.teamId
			&& roster.linkedEntry(current.id, account.id)?.id === linked.id && !access.find(current.id, account.id);
		let status: EnrollmentStatus;
		try {
			if (await github.teamMembership(current.teamId, account) === 'active') {
				status = 'active';
			} else {
				const membership = await github.organizationMembership(account);
				if (membership === 'active') {
					if (!stillLinked()) return;
					await github.addTeamMember(current.teamId, account);
					status = await github.teamMembership(current.teamId, account) === 'active' ? 'active' : 'failed';
				} else if (membership === 'pending' || await github.pendingOrganizationInvitation(account)) {
					status = 'pending';
				} else {
					if (!stillLinked()) return;
					await invite(current, account);
					status = 'pending';
				}
			}
		} catch {
			status = 'failed';
		}
		roster.setStatus(current.id, linked.id, account, status);
	}

	return {
		runForAccount,
		enroll(current: Class, account: Account): Promise<void> {
			const key = `${current.id}:${account.id}`;
			const pending = inProgress.get(key);
			if (pending) return pending;

			const operation = runForAccount(account.id, () => attempt(current, account)).finally(() => {
				inProgress.delete(key);
			});
			inProgress.set(key, operation);
			return operation;
		},
		isPending(classId: number, accountId: number) {
			return inProgress.has(`${classId}:${accountId}`);
		},
	};
}
