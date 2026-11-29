import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClass, setup, teacherBrowser } from './helpers.ts';

test('a teacher can import CSV names and distinguish, add and remove roster entries', async (t) => {
	const app = await setup(t);
	const teacher = await teacherBrowser(app);
	const path = await createClass(teacher, 'Webb', '20');
	const csrf = await teacher.csrf(path);
	const csv = new FormData();
	csv.set('csrf', csrf);
	csv.set('file', new File(['\uFEFFNamn;Visningsnamn\r\n"Alex, Åker";"Alex, Åker (A)"\r\n"Alex, Åker";"Alex, Åker (B)"\r\n'], 'class.csv'));
	assert.equal((await teacher.request(path + '/roster/import', csv)).status, 303);

	const invalid = new FormData();
	invalid.set('csrf', csrf);
	invalid.set('file', new File(['Valid row\r\n"Oavslutat citat'], 'fel.csv'));
	assert.equal((await teacher.request(path + '/roster/import', invalid)).status, 400);

	const html = await (await teacher.request(path)).text();
	assert.match(html, /Alex, Åker \(A\)/);
	assert.match(html, /Alex, Åker \(B\)/);
	assert.match(html, /Not registered/);
	assert.doesNotMatch(html, /Valid row/);
	const entry = html.match(/action="([^"]*\/roster\/\d+)"[^]*?value="Alex, Åker \(A\)"/)?.[1];
	assert(entry);
	assert.equal((await teacher.request(entry, { csrf, name: 'Alex, Åker', displayName: 'Alex from group A' })).status, 303);
	assert.equal((await teacher.request(path + '/roster', { csrf, name: 'Kim' })).status, 303);
	assert.equal((await teacher.request(entry + '/delete', { csrf })).status, 303);
	const updated = await (await teacher.request(path)).text();
	assert.match(updated, /Kim|Alex, Åker \(B\)/);
	assert.doesNotMatch(updated, /Alex, Åker \(A\)|Alex from group A/);
});

function registrationLink(html: string) {
	const path = html.match(/href="(\/register\/\d+\/[\w-]+)"/)?.[1];
	assert(path);
	return path;
}

test('only signed-in students can see names while their class registration link is current and open', async (t) => {
	const app = await setup(t);
	const teacher = await teacherBrowser(app);
	const path = await createClass(teacher, 'Webb', '20');
	const otherClass = await createClass(teacher, 'System', '30');
	const csrf = await teacher.csrf(path);
	const page = () => teacher.request(path + '?tab=registration').then((response) => response.text());
	const oldLink = registrationLink(await page());
	assert.match(oldLink, /\/[\w-]{43}$/);
	assert.equal((await teacher.request(path + '/roster', { csrf, name: 'Agneta' })).status, 303);
	assert.equal((await teacher.request(otherClass + '/roster', { csrf, name: 'Kenneth' })).status, 303);
	const student = app.browser();
	const guest = await student.request(oldLink);
	assert.equal(guest.status, 401);
	assert.doesNotMatch(await guest.text(), /Agneta|Kenneth/);

	await student.signIn(12, oldLink);
	assert.equal((await student.request(oldLink)).status, 403);
	assert.equal((await teacher.request(path + '/registration', { csrf, action: 'open' })).status, 303);
	const available = await student.request(oldLink);
	assert.equal(available.status, 200);
	const html = await available.text();
	assert.match(html, /Agneta/);
	assert.doesNotMatch(html, /Kenneth/);
	assert.doesNotMatch(await (await student.request(path.replace('/teacher', ''))).text(), /Agneta/);
	assert.equal((await teacher.request(path + '/registration', { csrf, action: 'close' })).status, 303);
	assert.equal((await student.request(oldLink)).status, 403);
	assert.equal((await teacher.request(path + '/registration', { csrf, action: 'open' })).status, 303);
	assert.equal((await teacher.request(path + '/registration', { csrf, action: 'rotate' })).status, 303);
	assert.equal((await student.request(oldLink)).status, 403);
	const newLink = registrationLink(await page());
	assert.notEqual(newLink, oldLink);
	assert.match(await (await student.request(newLink)).text(), /Agneta/);
});

function rosterChoice(html: string, name: string) {
	const id = [...html.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)].find((match) => match[2] === name)?.[1];
	assert(id);
	return id;
}

async function classRegistration(app: Awaited<ReturnType<typeof setup>>) {
	const teacher = await teacherBrowser(app);
	const teacherPath = await createClass(teacher, 'Webb', '20');
	const classPath = teacherPath.replace('/teacher', '');
	const csrf = await teacher.csrf(teacherPath);
	for (const name of ['Agneta', 'Bea']) {
		assert.equal((await teacher.request(teacherPath + '/roster', { csrf, name })).status, 303);
	}
	assert.equal((await teacher.request(teacherPath + '/registration', { csrf, action: 'open' })).status, 303);
	const link = registrationLink(await (await teacher.request(teacherPath + '?tab=registration')).text());
	return { teacher, teacherPath, classPath, csrf, link };
}

test('concurrent claims leave one linked account per entry and one entry per account', async (t) => {
	const app = await setup(t);
	const { teacher, teacherPath, link } = await classRegistration(app);
	const student = app.browser();
	const other = app.browser();
	await student.signIn(21, link);
	await other.signIn(22, link);
	const html = await (await student.request(link)).text();
	const agneta = rosterChoice(html, 'Agneta');
	const bea = rosterChoice(html, 'Bea');
	const firstCsrf = await student.csrf(link);
	const secondCsrf = await other.csrf(link);

	const claims = await Promise.all([
		student.request(link, { csrf: firstCsrf, entryId: agneta }),
		student.request(link, { csrf: firstCsrf, entryId: bea }),
		other.request(link, { csrf: secondCsrf, entryId: agneta }),
	]);
	assert.equal(claims.filter(({ status }) => status === 303).length, claims[2].status === 303 ? 2 : 1);
	assert.equal(claims.filter(({ status }) => status === 409).length, claims[2].status === 303 ? 1 : 2);
	const teacherPage = await (await teacher.request(teacherPath)).text();
	assert.equal([...teacherPage.matchAll(/student-21/g)].length, 1);
	assert.equal([...teacherPage.matchAll(/student-22/g)].length, Number(claims[2].status === 303));
	assert.match(teacherPage, /Registration incomplete/);
	const newcomer = app.browser();
	await newcomer.signIn(23, link);
	const remaining = await (await newcomer.request(link)).text();
	assert.doesNotMatch(remaining, /<option value="[^"]+">Agneta<\/option>/);
	if (claims[1].status === 303) assert.doesNotMatch(remaining, /<option value="[^"]+">Bea<\/option>/);
});

test('an organization member resumes their claimed registration and opens every assignment after team membership is verified', async (t) => {
	const memberships = new Set<number>();
	const writes: Array<[number, number]> = [];
	let allowTeamWrite = false;
	const app = await setup(t, {
		listTeamMembers: async (team) => team === 20 ? [...memberships].map((id) => ({ id, username: `student-${id}` })) : [],
		async teamMembership(team, account) {
			return team === 20 && memberships.has(account.id) ? 'active' : 'none';
		},
		async organizationMembership(account) {
			return account.id === 21 ? 'active' : 'none';
		},
		async addTeamMember(team, account) {
			writes.push([team, account.id]);
			if (allowTeamWrite && team === 20) memberships.add(account.id);
		},
	});
	const { teacher, teacherPath, classPath, csrf, link } = await classRegistration(app);
	assert.equal((await teacher.request(teacherPath + '/assignments', {
		csrf, title: 'Web project', url: 'https://classroom50.example/frontend',
	})).status, 303);
	const student = app.browser();
	await student.signIn(21, link);
	const entryId = rosterChoice(await (await student.request(link)).text(), 'Agneta');
	const studentCsrf = await student.csrf(link);
	assert.equal((await teacher.request(teacherPath + '/registration', { csrf, action: 'close' })).status, 303);
	assert.equal((await student.request(link, { csrf: studentCsrf, entryId })).status, 403);
	assert.equal((await teacher.request(teacherPath + '/registration', { csrf, action: 'open' })).status, 303);
	assert.equal((await teacher.request(teacherPath + '/registration', { csrf, action: 'rotate' })).status, 303);
	assert.equal((await student.request(link, { csrf: studentCsrf, entryId })).status, 403);
	const newLink = registrationLink(await (await teacher.request(teacherPath + '?tab=registration')).text());
	assert.equal((await student.request(newLink, { csrf: studentCsrf, entryId })).status, 303);
	assert.deepEqual(writes, [[20, 21]]);
	assert.equal((await teacher.request(teacherPath, { csrf, name: 'Webb', teamId: '30' })).status, 409);
	assert.equal((await teacher.request(teacherPath + '/registration', { csrf, action: 'close' })).status, 303);
	assert.equal((await teacher.request(teacherPath + '/registration', { csrf, action: 'rotate' })).status, 303);

	const returning = app.browser();
	await returning.signIn(21, link);
	const waiting = await returning.request(link);
	assert.equal(waiting.status, 200);
	const waitingPage = await waiting.text();
	assert.match(waitingPage, /Check again/);
	assert.doesNotMatch(waitingPage, /Web project|classroom50\.example|Bea|Select your name/);
	allowTeamWrite = true;
	assert.equal((await returning.request(classPath + '/check', { csrf: await returning.csrf(classPath) })).status, 303);
	assert.deepEqual(writes, [[20, 21], [20, 21]]);
	assert.equal((await teacher.request(teacherPath + '/assignments', {
		csrf, title: 'Second assignment', url: 'https://classroom50.example/andraprojektet',
	})).status, 303);
	const assignments = await (await returning.request(classPath)).text();
	assert.match(assignments, /Web project/);
	assert.match(assignments, /Second assignment/);
	assert.doesNotMatch(assignments, /Select your name/);
	const roster = await (await teacher.request(teacherPath)).text();
	const studentRow = roster.match(/<summary>[\s\S]*?<\/summary>/g)?.find(row => row.includes('@student-21'));
	assert.match(studentRow ?? '', /data-tone="success">Class member/);
	assert.match(studentRow ?? '', /class="clone-folder"/);
});

test('a student cannot confirm a roster name changed since their selection page was shown', async (t) => {
	const app = await setup(t);
	const { teacher, teacherPath, csrf, link } = await classRegistration(app);
	const student = app.browser();
	await student.signIn(21, link);
	const studentPage = async () => (await student.request(link)).text();
	const stale = rosterChoice(await studentPage(), 'Agneta');
	const studentCsrf = await student.csrf(link);
	const teacherPage = await (await teacher.request(teacherPath)).text();
	const entry = teacherPage.match(/action="([^"]*\/roster\/\d+)"[^]*?value="Agneta"/)?.[1];
	assert(entry);

	assert.equal((await teacher.request(entry, { csrf, name: 'Agneta', displayName: 'Eva' })).status, 303);
	const rejected = await student.request(link, { csrf: studentCsrf, entryId: stale });
	assert.equal(rejected.status, 409);
	assert.match(await rejected.text(), /Reload the page/);

	const relabelled = rosterChoice(await studentPage(), 'Eva');
	assert.equal((await teacher.request(entry, { csrf, name: 'Another roster name', displayName: 'Eva' })).status, 303);
	assert.equal((await student.request(link, { csrf: studentCsrf, entryId: relabelled })).status, 409);
	assert.equal((await student.request(link, { csrf: studentCsrf, entryId: rosterChoice(await studentPage(), 'Eva') })).status, 303);
});
