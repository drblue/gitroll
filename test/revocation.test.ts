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
		csrf, title: 'Webbprojekt ' + teamId, url: 'https://classroom50.example/projekt/' + teamId,
	})).status, 303);
	const html = await (await teacher.request(teacherPath)).text();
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
	assert.match(await (await student.request(current.studentPath)).text(), /Webbprojekt 20/);

	assert.equal((await current.access('revoke')).status, 303);
	assert.deepEqual([...teams], [30]);
	assert.equal((await student.request(current.studentPath + '/check', { csrf: claim.csrf })).status, 403);
	const teacherPage = await (await teacher.request(current.teacherPath)).text();
	assert.match(teacherPage, /Återkallad åtkomst/);
	assert.match(teacherPage, /student-21/);
	const reset = teacherPage.match(/action="([^"]*\/roster\/\d+\/unlink)"/)?.[1];
	assert(reset);
	assert.equal((await teacher.request(reset, { csrf: current.csrf, accountId: '21' })).status, 303);
	assert.equal((await student.request(current.link, claim)).status, 403);
	const blocked = await student.request(current.link);
	assert.equal(blocked.status, 403);
	assert.doesNotMatch(await blocked.text(), /Agneta|Webbprojekt/);
	assert.match(await (await student.request(other.studentPath)).text(), /Webbprojekt 30/);

	assert.equal((await current.access('restore')).status, 303);
	assert.deepEqual([...teams], [30]);
	assert.equal((await student.request(current.link, claim)).status, 303);
	assert.match(await (await student.request(current.studentPath)).text(), /Webbprojekt 20/);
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
		assert.match(before, /access\/21"[^]*?Återkalla åtkomst/);

		if (mode === 'other linked class') {
			const other = await openClass(teacher, 30);
			assert.equal((await student.request(other.link, await selection(student, other.link))).status, 303);
			assert.match(await (await student.request(other.studentPath)).text(), /Kontrollera igen/);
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
			assert.match(summary, /Ta bort klassens studentteam från den väntande inbjudan i GitHub/);
			assert.doesNotMatch(summary, /Gitroll har bekräftat/);
			// If the student accepts the preserved invitation, Gitroll still denies access.
			pending = false;
			active = true;
			const blocked = await student.request(current.studentPath);
			assert.equal(blocked.status, 403);
			assert.doesNotMatch(await blocked.text(), /Webbprojekt/);
			assert.equal((await current.access('revoke')).status, 303);
			assert.deepEqual(removals, [20]);
		} else if (mode === 'cannot confirm cancellation') {
			assert.deepEqual(cancellations, [80]);
			assert(pending);
			assert.match(summary, /Gitroll kunde inte bekräfta att åtkomsten i GitHub har tagits bort/);
			assert.doesNotMatch(summary, /Gitroll har bekräftat/);
		} else {
			assert.equal(pending, mode === 'external unrelated');
			assert.deepEqual(cancellations, mode === 'exclusive' || mode === 'accepted during cancellation' ? [80] : []);
			assert.deepEqual(removals, mode === 'accepted before revocation' || mode === 'accepted during cancellation' ? [20] : []);
			assert(!active);
			assert.match(summary, /Gitroll har bekräftat/);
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
	assert.match(await (await student.request(current.studentPath)).text(), /Webbprojekt 20/);
	const before = await (await teacher.request(current.teacherPath)).text();
	assert.match(before, /access\/21"[^]*?Återkalla åtkomst/);

	assert.equal((await current.access('revoke')).status, 303);
	assert(active);
	assert.equal((await student.request(current.studentPath)).status, 403);
	const unverified = await (await teacher.request(current.teacherPath)).text();
	assert.match(unverified, /Gitroll kunde inte bekräfta att åtkomsten i GitHub har tagits bort/);
	assert.doesNotMatch(unverified, /Gitroll har bekräftat/);

	canRemove = true;
	assert.equal((await current.access('revoke')).status, 303);
	assert(!active);
	assert.match(await (await teacher.request(current.teacherPath)).text(), /Gitroll har bekräftat/);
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
	assert.match(await teacherPage(current), /Väntande GitHub-inbjudningar utan namn i klasslistan[^]*student-21[^]*access\/21"/);
	assert.match(await teacherPage(other), /Väntande GitHub-inbjudningar utan namn i klasslistan[^]*student-21[^]*access\/21"/);

	assert.equal((await current.access('revoke')).status, 303);
	assert.deepEqual(cancelled, []);
	assert.match(await teacherPage(current), /Ta bort klassens studentteam från den väntande inbjudan i GitHub/);
	assert.equal((await student.request(current.link)).status, 403);
	assert.equal((await other.access('revoke')).status, 303);
	assert.match(await teacherPage(other), /Gitroll har bekräftat/);
	assert.deepEqual(cancelled, []);

	assert.equal((await current.access('revoke')).status, 303);
	assert.deepEqual(cancelled, [80]);
	assert(!pending);
	assert.match(await teacherPage(current), /Gitroll har bekräftat/);
});
