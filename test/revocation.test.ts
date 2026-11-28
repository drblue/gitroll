import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createClass, setup, teacherBrowser } from './helpers.ts';

type Teacher = Awaited<ReturnType<typeof teacherBrowser>>;
type Student = ReturnType<Awaited<ReturnType<typeof setup>>['browser']>;

async function openClass(teacher: Teacher, teamId: number) {
	const teacherPath = await createClass(teacher, 'Webb ' + teamId, String(teamId));
	const csrf = await teacher.csrf(teacherPath);
	assert.equal((await teacher.request(teacherPath + '/roster', { csrf, name: 'Agneta' })).status, 303);
	assert.equal((await teacher.request(teacherPath + '/registration', { csrf, action: 'open' })).status, 303);
	assert.equal((await teacher.request(teacherPath + '/assignments', {
		csrf, title: 'Web project ' + teamId, url: 'https://classroom50.example/projekt/' + teamId,
	})).status, 303);
	const html = await (await teacher.request(teacherPath + '?tab=registration')).text();
	const link = html.match(/href="(\/register\/\d+\/[\w-]+)"/)?.[1];
	assert(link);
	return {
		teacherPath, csrf, link, studentPath: teacherPath.replace('/teacher', ''),
		access: (action: 'revoke' | 'restore') => teacher.request(teacherPath + '/access/21', { csrf, teamId: String(teamId), action }),
	};
}

async function selection(student: Student, link: string) {
	const html = await (await student.request(link)).text();
	const entryId = html.match(/<option value="([^"]+)">Agneta<\/option>/)?.[1];
	assert(entryId);
	return { csrf: await student.csrf(link), entryId };
}

test('revoking one class preserves other classes and blocks name selection across an account-link reset until restoration', async (t) => {
	const teams = new Set([30]);
	let additions = 0;
	const app = await setup(t, {
		listTeamMembers: async (teamId) => teams.has(teamId) ? [{ id: 21, username: 'student-21' }] : [],
		teamMembership: async (teamId) => teams.has(teamId) ? 'active' : 'none',
		organizationMembership: async () => 'active',
		async addTeamMember(teamId) {
			additions++;
			teams.add(teamId);
		},
		async removeTeamMember(teamId, account) {
			assert.equal(account.id, 21);
			assert(teams.delete(teamId));
		},
	});
	const teacher = await teacherBrowser(app);
	const current = await openClass(teacher, 20);
	const other = await openClass(teacher, 30);
	const student = app.browser();
	await student.signIn(21, current.link);
	const claim = await selection(student, current.link);
	assert.equal((await student.request(current.link, claim)).status, 303);
	assert.match(await (await student.request(current.studentPath)).text(), /Web project 20/);

	assert.equal((await current.access('revoke')).status, 303);
	assert.deepEqual([...teams], [30]);
	assert.equal((await student.request(current.studentPath + '/check', { csrf: claim.csrf })).status, 403);
	const teacherPage = await (await teacher.request(current.teacherPath)).text();
	assert.match(teacherPage, /Access revoked/);
	assert.match(teacherPage, /student-21/);
	const reset = teacherPage.match(/action="([^"]*\/roster\/\d+\/unlink)"/)?.[1];
	assert(reset);
	assert.equal((await teacher.request(reset, { csrf: current.csrf, accountId: '21' })).status, 303);
	assert.equal((await student.request(current.link, claim)).status, 403);
	const blocked = await student.request(current.link);
	assert.equal(blocked.status, 403);
	assert.doesNotMatch(await blocked.text(), /Agneta|Web project/);
	assert.match(await (await student.request(other.studentPath)).text(), /Web project 30/);

	assert.equal((await current.access('restore')).status, 303);
	assert.deepEqual([...teams], [30]);
	assert.equal((await student.request(current.link, claim)).status, 303);
	assert.match(await (await student.request(current.studentPath)).text(), /Web project 20/);
	assert.equal(additions, 2);
});

for (const mode of ['exclusive', 'other linked class', 'other attached team', 'external attached', 'external unrelated', 'accepted before revocation', 'accepted during cancellation', 'cannot confirm cancellation'] as const) {
	test(`revocation handles a GitHub invitation: ${mode}`, async (t) => {
		const external = mode.startsWith('external');
		let pending = external;
		let active = false;
		const cancellations: number[] = [];
		const removals: number[] = [];
		const attached = mode === 'other attached team' ? [20, 999] : mode === 'external unrelated' ? [999] : [20];
		const app = await setup(t, {
			teamMembership: async (teamId) => teamId === 20 && active ? 'active' : 'none',
			organizationMembership: async () => active ? 'active' : pending ? 'pending' : 'none',
			pendingOrganizationInvitation: async () => pending ? { id: 80 } : undefined,
			async createOrganizationInvitation(teamId, account) {
				assert.equal(teamId, 20);
				assert.equal(account.id, 21);
				assert(!pending);
				pending = true;
				return { id: 80 };
			},
			async invitationTeams(id) {
				assert.equal(id, 80);
				assert(pending);
				return attached;
			},
			async cancelOrganizationInvitation(id) {
				cancellations.push(id);
				if (mode === 'cannot confirm cancellation') return;
				pending = false;
				if (mode === 'accepted during cancellation') {
					active = true;
					throw new Error('The student accepted the invitation before it could be cancelled');
				}
			},
			async removeTeamMember(teamId, account) {
				assert.equal(account.id, 21);
				assert(active);
				removals.push(teamId);
				active = false;
			},
		});
		const teacher = await teacherBrowser(app);
		const current = await openClass(teacher, 20);
		const student = app.browser();
		await student.signIn(21, current.link);
		const claim = await selection(student, current.link);
		assert.equal((await student.request(current.link, claim)).status, 303);
		const before = await (await teacher.request(current.teacherPath)).text();
		assert.match(before, /access\/21"[^]*?Revoke access/);

		if (mode === 'other linked class') {
			const other = await openClass(teacher, 30);
			assert.equal((await student.request(other.link, await selection(student, other.link))).status, 303);
			assert.match(await (await student.request(other.studentPath)).text(), /Check again/);
		}
		if (mode === 'accepted before revocation') {
			pending = false;
			active = true;
		}

		assert.equal((await current.access('revoke')).status, 303);
		assert.equal((await student.request(current.studentPath)).status, 403);
		const summary = await (await teacher.request(current.teacherPath)).text();
		if (mode === 'other linked class' || mode === 'other attached team' || mode === 'external attached') {
			assert.deepEqual(cancellations, []);
			assert.deepEqual(removals, []);
			assert(pending);
			assert.match(summary, /Remove the class’s student team from the pending invitation on GitHub/);
			assert.doesNotMatch(summary, /Git Rolling verified/);
			// If the student accepts the preserved invitation, Git Rolling still denies access.
			pending = false;
			active = true;
			const blocked = await student.request(current.studentPath);
			assert.equal(blocked.status, 403);
			assert.doesNotMatch(await blocked.text(), /Web project/);
			assert.equal((await current.access('revoke')).status, 303);
			assert.deepEqual(removals, [20]);
		} else if (mode === 'cannot confirm cancellation') {
			assert.deepEqual(cancellations, [80]);
			assert(pending);
			assert.match(summary, /Git Rolling could not verify that access was removed on GitHub/);
			assert.doesNotMatch(summary, /Git Rolling verified/);
		} else {
			assert.equal(pending, mode === 'external unrelated');
			assert.deepEqual(cancellations, mode === 'exclusive' || mode === 'accepted during cancellation' ? [80] : []);
			assert.deepEqual(removals, mode === 'accepted before revocation' || mode === 'accepted during cancellation' ? [20] : []);
			assert(!active);
			assert.match(summary, /Git Rolling verified/);
		}
	});
}

test('a teacher can revoke an unlinked student and can retry a GitHub removal that did not take effect', async (t) => {
	let active = true;
	let canRemove = false;
	const app = await setup(t, {
		listTeamMembers: async () => active ? [{ id: 21, username: 'student-21' }] : [],
		teamMembership: async () => active ? 'active' : 'none',
		organizationMembership: async () => 'active',
		async removeTeamMember() {
			if (canRemove) active = false;
		},
	});
	const teacher = await teacherBrowser(app);
	const current = await openClass(teacher, 20);
	const student = app.browser();
	await student.signIn(21, current.studentPath);
	assert.match(await (await student.request(current.studentPath)).text(), /Web project 20/);
	const before = await (await teacher.request(current.teacherPath)).text();
	assert.match(before, /access\/21"[^]*?Revoke access/);

	assert.equal((await current.access('revoke')).status, 303);
	assert(active);
	assert.equal((await student.request(current.studentPath)).status, 403);
	const unverified = await (await teacher.request(current.teacherPath)).text();
	assert.match(unverified, /Git Rolling could not verify that access was removed on GitHub/);
	assert.doesNotMatch(unverified, /Git Rolling verified/);

	canRemove = true;
	assert.equal((await current.access('revoke')).status, 303);
	assert(!active);
	assert.match(await (await teacher.request(current.teacherPath)).text(), /Git Rolling verified/);
});

test('revocation leaves the account outside the team when enrollment was already writing to GitHub', async (t) => {
	let active = false;
	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const app = await setup(t, {
		teamMembership: async () => active ? 'active' : 'none',
		organizationMembership: async () => 'active',
		async addTeamMember() {
			started.resolve();
			await finish.promise;
			active = true;
		},
		async removeTeamMember() {
			assert(active);
			active = false;
		},
	});
	const teacher = await teacherBrowser(app);
	const current = await openClass(teacher, 20);
	const student = app.browser();
	await student.signIn(21, current.link);
	const enrollment = student.request(current.link, await selection(student, current.link));
	try {
		await Promise.race([started.promise, enrollment.then(() => assert.fail('Enrollment did not reach GitHub'))]);
		const removal = current.access('revoke');
		const finishedEarly = await Promise.race([removal.then(() => true), delay(75, false)]);
		finish.resolve();
		assert.equal(finishedEarly, false);
		assert.equal((await removal).status, 303);
		assert([303, 403].includes((await enrollment).status));
		assert(!active);
		assert.equal((await student.request(current.studentPath)).status, 403);
	} finally {
		finish.resolve();
	}
});

test('a teacher can find and revoke pending class access after unlinking or deleting roster entries', async (t) => {
	let pending = false;
	const cancelled: number[] = [];
	const app = await setup(t, {
		organizationMembership: async () => pending ? 'pending' : 'none',
		pendingOrganizationInvitation: async () => pending ? { id: 80 } : undefined,
		async createOrganizationInvitation(teamId, account) {
			assert.equal(teamId, 20);
			assert.equal(account.id, 21);
			assert(!pending);
			pending = true;
			return { id: 80 };
		},
		invitationTeams: async () => [20],
		async cancelOrganizationInvitation(id) {
			cancelled.push(id);
			pending = false;
		},
	});
	const teacher = await teacherBrowser(app);
	const current = await openClass(teacher, 20);
	const other = await openClass(teacher, 30);
	const student = app.browser();
	await student.signIn(21, current.link);
	assert.equal((await student.request(current.link, await selection(student, current.link))).status, 303);
	assert.doesNotMatch(await (await teacher.request(other.teacherPath)).text(), /student-21/);
	assert.equal((await student.request(other.link, await selection(student, other.link))).status, 303);

	const teacherPage = async (item: typeof current) => (await teacher.request(item.teacherPath)).text();
	const unlink = (await teacherPage(current)).match(/action="([^"]*\/roster\/\d+\/unlink)"/)?.[1];
	const remove = (await teacherPage(other)).match(/action="([^"]*\/roster\/\d+\/delete)"/)?.[1];
	assert(unlink && remove);
	assert.equal((await teacher.request(unlink, { csrf: current.csrf, accountId: '21' })).status, 303);
	assert.equal((await teacher.request(remove, { csrf: other.csrf, accountId: '21' })).status, 303);
	assert(pending);
	assert.match(await teacherPage(current), /Pending GitHub invitations without a roster link[^]*student-21[^]*access\/21"/);
	assert.match(await teacherPage(other), /Pending GitHub invitations without a roster link[^]*student-21[^]*access\/21"/);

	assert.equal((await current.access('revoke')).status, 303);
	assert.deepEqual(cancelled, []);
	assert.match(await teacherPage(current), /Remove the class’s student team from the pending invitation on GitHub/);
	assert.equal((await student.request(current.link)).status, 403);
	assert.equal((await other.access('revoke')).status, 303);
	assert.match(await teacherPage(other), /Git Rolling verified/);
	assert.deepEqual(cancelled, []);

	assert.equal((await current.access('revoke')).status, 303);
	assert.deepEqual(cancelled, [80]);
	assert(!pending);
	assert.match(await teacherPage(current), /Git Rolling verified/);
});
