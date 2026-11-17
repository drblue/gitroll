import type { classStore, Class } from './database.ts';
import { GitHubError } from './github.ts';
import type { Account, GitHub } from './github.ts';
import type { invitationStore } from './invitations.ts';
import type { EnrollmentStatus, rosterStore } from './roster.ts';

export function createEnrollment(
	github: GitHub, classes: ReturnType<typeof classStore>, roster: ReturnType<typeof rosterStore>,
	invitations: ReturnType<typeof invitationStore>,
) {
	const inProgress = new Map<string, Promise<void>>();
	const accountQueue = new Map<number, Promise<void>>();

	async function invite(current: Class, account: Account) {
		const invitation = await github.createOrganizationInvitation(current.teamId, account).catch(async (error: unknown) => {
			if (error instanceof GitHubError && error.status === 422 && await github.pendingOrganizationInvitation(account)) return;
			throw error;
		});
		if (invitation) invitations.record({ ...invitation, classId: current.id, teamId: current.teamId, accountId: account.id });
	}

	async function attempt(current: Class, account: Account) {
		const linked = roster.linkedEntry(current.id, account.id);
		if (!linked) return;

		const stillLinked = () => classes.find(current.id)?.teamId === current.teamId
			&& roster.linkedEntry(current.id, account.id)?.id === linked.id;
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
		enroll(current: Class, account: Account): Promise<void> {
			const key = `${current.id}:${account.id}`;
			const pending = inProgress.get(key);
			if (pending) return pending;

			const previous = accountQueue.get(account.id) ?? Promise.resolve();
			const operation = previous.catch(() => {}).then(() => attempt(current, account)).finally(() => {
				inProgress.delete(key);
				if (accountQueue.get(account.id) === operation) accountQueue.delete(account.id);
			});
			inProgress.set(key, operation);
			accountQueue.set(account.id, operation);
			return operation;
		},
		isPending(classId: number, accountId: number) {
			return inProgress.has(`${classId}:${accountId}`);
		},
	};
}
