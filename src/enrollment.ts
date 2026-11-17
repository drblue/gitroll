import type { classStore, Class } from './database.ts';
import type { Account, GitHub } from './github.ts';
import type { EnrollmentStatus, rosterStore } from './roster.ts';

export function createEnrollment(
	github: GitHub, classes: ReturnType<typeof classStore>, roster: ReturnType<typeof rosterStore>,
) {
	const inProgress = new Map<string, Promise<void>>();

	async function attempt(current: Class, account: Account) {
		const linked = roster.linkedEntry(current.id, account.id);
		if (!linked) return;

		let status: EnrollmentStatus = 'claimed';
		try {
			if (await github.teamMembership(current.teamId, account) === 'active') {
				status = 'active';
			} else if (await github.organizationMembership(account) === 'active') {
				const latest = classes.find(current.id);
				if (latest?.teamId !== current.teamId || roster.linkedEntry(current.id, account.id)?.id !== linked.id) return;
				await github.addTeamMember(current.teamId, account);
				status = await github.teamMembership(current.teamId, account) === 'active' ? 'active' : 'failed';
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

			const operation = attempt(current, account).finally(() => inProgress.delete(key));
			inProgress.set(key, operation);
			return operation;
		},
		isPending(classId: number, accountId: number) {
			return inProgress.has(`${classId}:${accountId}`);
		},
	};
}
