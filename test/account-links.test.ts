import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClass, setup, teacherBrowser } from './helpers.ts';

function rosterRow(html: string, displayName: string) {
	const row = [...html.matchAll(/<article>([\s\S]*?)<\/article>/g)].find((match) => match[1].includes(`value="${displayName}"`))?.[1];
	assert(row);
	const path = row.match(/action="([^"]+\/roster\/\d+)"/)?.[1];
	assert(path);
	return { row, path, id: path.split('/').at(-1)! };
}

test('a teacher can link an active student team member to an available roster name', async (t) => {
	const app = await setup(t, {
		listTeamMembers: async (teamId: number) => teamId === 20 ? [{ id: 10, username: 'current-login' }] : [],
	});
	const teacher = await teacherBrowser(app);
	const path = await createClass(teacher, 'Webb', '20');
	const other = await createClass(teacher, 'System', '30');
	const csrf = await teacher.csrf(path);
	assert.equal((await teacher.request(path + '/roster', { csrf, name: 'Agneta' })).status, 303);
	assert.equal((await teacher.request(other + '/roster', { csrf, name: 'Bea' })).status, 303);
	const html = await (await teacher.request(path)).text();
	assert.match(html, /Teammedlemmar utan namn i klasslistan/);
	assert.match(html, /current-login/);
	assert.doesNotMatch(await (await teacher.request(other)).text(), /current-login/);

	const { id } = rosterRow(html, 'Agneta');
	const linkPath = path + '/account-links/10';
	assert.equal((await teacher.request(linkPath, { csrf: 'invalid', teamId: '20', entryId: id })).status, 403);
	assert.equal((await teacher.request(linkPath, { csrf, teamId: '20', entryId: id })).status, 303);
	assert.equal((await teacher.request(path + '/account-links/11', { csrf, teamId: '20', entryId: id })).status, 409);
	const after = await (await teacher.request(path)).text();
	assert.match(rosterRow(after, 'Agneta').row, /current-login · Medlem i klassen/);
	assert.doesNotMatch(after, /action="[^"]*\/account-links\/10"/);
});

test('moving, resetting and deleting roster links preserves GitHub team access', async (t) => {
	const members = [{ id: 10, username: 'student-10' }, { id: 11, username: 'student-11' }];
	const writes: number[] = [];
	const app = await setup(t, {
		listTeamMembers: async () => members,
		teamMembership: async (teamId, account) => teamId === 20 && members.some(({ id }) => id === account.id) ? 'active' : 'none',
		addTeamMember: async (_teamId, account) => { writes.push(account.id); },
	});
	const teacher = await teacherBrowser(app);
	const path = await createClass(teacher, 'Webb', '20');
	const classPath = path.replace('/teacher', '');
	const csrf = await teacher.csrf(path);
	for (const name of ['Agneta', 'Bea']) {
		assert.equal((await teacher.request(path + '/roster', { csrf, name })).status, 303);
	}
	const page = () => teacher.request(path).then((response) => response.text());
	const html = await page();
	const agneta = rosterRow(html, 'Agneta');
	const bea = rosterRow(html, 'Bea');
	const linkPath = path + '/account-links/10';
	assert.equal((await teacher.request(linkPath, { csrf, teamId: '20', entryId: agneta.id })).status, 303);
	assert.equal((await teacher.request(path + '/account-links/11', { csrf, teamId: '20', entryId: agneta.id })).status, 409);
	assert.equal((await teacher.request(linkPath, { csrf, teamId: '20', entryId: bea.id })).status, 409);

	assert.equal((await teacher.request(path + '/account-links/11', { csrf, teamId: '20', entryId: bea.id })).status, 303);
	assert.equal((await teacher.request(linkPath, { csrf, teamId: '20', sourceEntryId: agneta.id, entryId: bea.id })).status, 409);
	assert.match(rosterRow(await page(), 'Agneta').row, /student-10 · Medlem i klassen/);
	assert.equal((await teacher.request(bea.path + '/unlink', { csrf, accountId: '11' })).status, 303);

	assert.match(rosterRow(await page(), 'Agneta').row, /Flytta konto/);
	assert.equal((await teacher.request(linkPath, { csrf, sourceEntryId: agneta.id, teamId: '20', entryId: bea.id })).status, 303);
	const corrected = await page();
	assert.match(rosterRow(corrected, 'Bea').row, /student-10 · Medlem i klassen/);
	assert.match(rosterRow(corrected, 'Agneta').row, /Oregistrerad/);
	assert.equal((await teacher.request(agneta.path + '/unlink', { csrf, accountId: '10' })).status, 409);
	assert.equal((await teacher.request(bea.path + '/unlink', { csrf, accountId: '10' })).status, 303);
	assert.match(rosterRow(await page(), 'Bea').row, /Oregistrerad/);

	assert.equal((await teacher.request(path + '/account-links/11', { csrf, teamId: '20', entryId: bea.id })).status, 303);
	assert.equal((await teacher.request(bea.path + '/unlink', { csrf, accountId: '10' })).status, 409);
	assert.equal((await teacher.request(bea.path + '/delete', { csrf, accountId: '11' })).status, 303);
	assert.doesNotMatch(await page(), /value="Bea"/);

	for (const id of [10, 11]) {
		const student = app.browser();
		await student.signIn(id, classPath);
		assert.match(await (await student.request(classPath)).text(), /Uppgifter i Classroom 50/);
	}
	assert.deepEqual(writes, []);
});

test('a teacher can reset an account link when its in-flight enrollment has finished', async (t) => {
	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const members: number[] = [];
	const app = await setup(t, {
		teamMembership: async (_teamId, account) => members.includes(account.id) ? 'active' : 'none',
		organizationMembership: async () => 'active',
		async addTeamMember(_teamId, account) {
			started.resolve();
			await finish.promise;
			members.push(account.id);
		},
	});
	const teacher = await teacherBrowser(app);
	const path = await createClass(teacher, 'Webb', '20');
	const csrf = await teacher.csrf(path);
	assert.equal((await teacher.request(path + '/roster', { csrf, name: 'Agneta' })).status, 303);
	assert.equal((await teacher.request(path + '/registration', { csrf, action: 'open' })).status, 303);
	const html = await (await teacher.request(path)).text();
	const registration = html.match(/href="(\/register\/\d+\/[\w-]+)"/)?.[1];
	assert(registration);
	const entry = rosterRow(html, 'Agneta');
	const student = app.browser();
	await student.signIn(21, registration);
	const claim = student.request(registration, { csrf: await student.csrf(registration), entryId: entry.id });
	await Promise.race([started.promise, claim.then(() => assert.fail('Enrollment completed before the team write'))]);

	const unlink = () => teacher.request(entry.path + '/unlink', { csrf, accountId: '21' });
	try {
		assert.match(await (await unlink()).text(), /Registreringen pågår/);
		assert.equal((await teacher.request(entry.path + '/delete', { csrf, accountId: '21' })).status, 409);
	} finally {
		finish.resolve();
	}
	assert.equal((await claim).status, 303);
	assert.equal((await unlink()).status, 303);
	assert.deepEqual(members, [21]);
});
