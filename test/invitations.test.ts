import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClass, setup, teacherBrowser } from './helpers.ts';

async function openClass(teacher: Awaited<ReturnType<typeof teacherBrowser>>, name: string, teamId: string) {
	const teacherPath = await createClass(teacher, name, teamId);
	const csrf = await teacher.csrf(teacherPath);
	assert.equal((await teacher.request(teacherPath + '/roster', { csrf, name: 'Agneta' })).status, 303);
	assert.equal((await teacher.request(teacherPath + '/registration', { csrf, action: 'open' })).status, 303);
	assert.equal((await teacher.request(teacherPath + '/assignments', {
		csrf, title: 'Web project', url: 'https://classroom50.example/projekt',
	})).status, 303);
	const html = await (await teacher.request(teacherPath + '?tab=registration')).text();
	const link = html.match(/href="(\/register\/\d+\/[\w-]+)"/)?.[1];
	assert(link);
	return { teacherPath, csrf, link, studentPath: teacherPath.replace('/teacher', '') };
}

async function chooseName(student: ReturnType<Awaited<ReturnType<typeof setup>>['browser']>, link: string) {
	const html = await (await student.request(link)).text();
	const entryId = html.match(/<option value="([^"]+)">Agneta<\/option>/)?.[1];
	assert(entryId);
	assert.equal((await student.request(link, { csrf: await student.csrf(link), entryId })).status, 303);
}

test('an outside account receives one invitation and opens assignments once the class team confirms membership', async (t) => {
	let accepted = false;
	let invitation: [number, number] | undefined;
	const app = await setup(t, {
		teamMembership: async (teamId, account) => accepted && invitation?.[0] === teamId && invitation[1] === account.id ? 'active' : 'none',
		organizationMembership: async () => accepted ? 'active' : invitation ? 'pending' : 'none',
		pendingOrganizationInvitation: async () => invitation && !accepted ? { id: 80 } : undefined,
		async createOrganizationInvitation(teamId, account) {
			assert.equal(invitation, undefined);
			invitation = [teamId, account.id];
			return { id: 80 };
		},
	});
	const teacher = await teacherBrowser(app);
	const current = await openClass(teacher, 'Webb', '20');
	const student = app.browser();
	await student.signIn(21, current.link);
	await chooseName(student, current.link);

	assert.deepEqual(invitation, [20, 21]);
	const before = await (await student.request(current.studentPath)).text();
	assert.match(before, /https:\/\/github\.com\/orgs\/course-org\/invitation/);
	assert.match(before, /<button\b[^>]*>Check again<\/button>/);
	assert.doesNotMatch(before, /Web project|Select your name/);
	assert.match(await (await teacher.request(current.teacherPath)).text(), /student-21<\/span><\/span>\s*<span class="status" data-tone="warning">GitHub invitation pending/);

	const csrf = await student.csrf(current.studentPath);
	accepted = true;
	assert.equal((await student.request(current.studentPath + '/check', { csrf })).status, 303);
	assert.match(await (await student.request(current.studentPath)).text(), /Web project/);
});

test('a teacher can retry failed and expired invitations for a linked student', async (t) => {
	let state: 'error' | 'pending' | 'expired' | 'accepted' = 'error';
	let invitations = 0;
	const app = await setup(t, {
		teamMembership: async () => state === 'accepted' ? 'active' : 'none',
		organizationMembership: async () => state === 'accepted' ? 'active' : 'none',
		pendingOrganizationInvitation: async () => state === 'pending' ? { id: 70 + invitations } : undefined,
		async createOrganizationInvitation() {
			invitations++;
			if (state === 'error') throw new Error('GitHub did not confirm the invitation');
			assert.equal(state, 'expired');
			state = 'pending';
			return { id: 70 + invitations };
		},
	});
	const teacher = await teacherBrowser(app);
	const current = await openClass(teacher, 'Webb', '20');
	const student = app.browser();
	await student.signIn(21, current.link);
	await chooseName(student, current.link);

	const failed = await (await teacher.request(current.teacherPath)).text();
	assert.match(failed, /student-21<\/span><\/span>\s*<span class="status" data-tone="warning">Registration incomplete/);
	const retry = failed.match(/action="([^"]*\/roster\/\d+\/retry)"[^<]*>[^]*?name="accountId" value="(\d+)"/);
	assert(retry);
	const [, retryPath, accountId] = retry;
	assert.equal(accountId, '21');
	const studentCsrf = await student.csrf(current.studentPath);
	assert.equal((await student.request(retryPath, { csrf: studentCsrf, accountId })).status, 403);
	assert.equal((await teacher.request(retryPath, { csrf: studentCsrf, accountId })).status, 403);
	assert.equal((await teacher.request(retryPath, { csrf: current.csrf, accountId: '22' })).status, 409);

	state = 'expired';
	assert.equal((await teacher.request(current.teacherPath + '/registration', { csrf: current.csrf, action: 'close' })).status, 303);
	assert.equal((await teacher.request(retryPath, { csrf: current.csrf, accountId })).status, 303);
	assert.equal(invitations, 2);
	assert.equal((await teacher.request(retryPath, { csrf: current.csrf, accountId })).status, 303);
	assert.equal(invitations, 2);
	assert.match(await (await student.request(current.studentPath)).text(), /Agneta/);

	state = 'expired';
	assert.equal((await teacher.request(retryPath, { csrf: current.csrf, accountId })).status, 303);
	assert.equal(invitations, 3);
	state = 'accepted';
	assert.equal((await student.request(current.studentPath + '/check', { csrf: studentCsrf })).status, 303);
	assert.match(await (await student.request(current.studentPath)).text(), /Web project/);
});

test('simultaneous registrations in two classes share one organization invitation', async (t) => {
	let accepted = false;
	let invitationTeam: number | undefined;
	const invitations: number[] = [];
	const additionalTeams: number[] = [];
	const app = await setup(t, {
		teamMembership: async (teamId) => accepted && (teamId === invitationTeam || additionalTeams.includes(teamId)) ? 'active' : 'none',
		organizationMembership: async () => accepted ? 'active' : 'none',
		pendingOrganizationInvitation: async () => invitationTeam && !accepted ? { id: 80 } : undefined,
		async createOrganizationInvitation(teamId, account) {
			assert.equal(account.id, 21);
			invitations.push(teamId);
			await new Promise((resolve) => setTimeout(resolve, 25));
			invitationTeam = teamId;
			return { id: 80 };
		},
		async addTeamMember(teamId, account) {
			assert.equal(account.id, 21);
			additionalTeams.push(teamId);
		},
	});
	const teacher = await teacherBrowser(app);
	const classes = await Promise.all([openClass(teacher, 'Webb', '20'), openClass(teacher, 'System', '30')]);
	const student = app.browser();
	await student.signIn(21, classes[0].link);
	await Promise.all(classes.map(({ link }) => chooseName(student, link)));
	assert.equal(invitations.length, 1);
	assert.deepEqual(additionalTeams, []);
	for (const { studentPath } of classes) {
		const waiting = await (await student.request(studentPath)).text();
		assert.match(waiting, /Accept|Check again/);
		assert.doesNotMatch(waiting, /Web project|Select your name/);
	}
	const other = invitationTeam === 20 ? classes[1] : classes[0];
	const csrf = await student.csrf(other.studentPath);
	accepted = true;
	assert.equal((await student.request(other.studentPath + '/check', { csrf })).status, 303);
	assert.deepEqual(additionalTeams, [invitationTeam === 20 ? 30 : 20]);
	for (const { studentPath } of classes) {
		assert.match(await (await student.request(studentPath)).text(), /Web project/);
	}
});
