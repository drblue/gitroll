import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { createClass, setup, teacherBrowser } from './helpers.ts';

test('the GitHub integration uses the renamed login to add a regular member to the verified student team', async (t) => {
	const { privateKey } = generateKeyPairSync('rsa', {
		modulusLength: 2048,
		privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
		publicKeyEncoding: { format: 'pem', type: 'spki' },
	});
	const localFetch = globalThis.fetch;
	const student = { id: 21, login: 'new-login' };
	const organization = { id: 70, login: 'Course-Org', type: 'Organization' };
	const studentTeam = { id: 20, name: 'Frontend students', slug: 'classroom50-frontend', privacy: 'secret' };
	const staffTeam = { id: 30, name: 'Frontend staff', slug: 'classroom50-frontend-ta', privacy: 'closed' };
	const paths = { team: '/organizations/70/team/20', members: '/organizations/70/team/20/members' };
	let member = false;

	t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], options?: RequestInit) => {
		const url = new URL(String(input));
		if (url.hostname === '127.0.0.1') return localFetch(input, options);
		assert(['github.com', 'api.github.com'].includes(url.hostname));
		if (url.pathname === '/login/oauth/access_token') {
			return Response.json({ access_token: new URLSearchParams(String(options?.body)).get('code') });
		}
		if (url.pathname === '/user') {
			const token = new Headers(options?.headers).get('authorization');
			return Response.json(token === 'Bearer 42' ? { id: 42, login: 'teacher' } : { id: 21, login: 'old-login' });
		}
		if (url.pathname === '/orgs/course-org/installation') return Response.json({ id: 2, account: organization });
		if (url.pathname === '/app/installations/2/access_tokens') {
			return Response.json({ token: 'installation', expires_at: new Date(Date.now() + 3_600_000).toISOString() });
		}
		assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer installation');
		if (url.pathname === '/orgs/course-org/teams') return Response.json([studentTeam, staffTeam]);
		if (url.pathname === '/user/21') return Response.json(student);
		if (url.pathname === '/orgs/course-org/memberships/new-login') {
			return Response.json({ state: 'active', user: student, organization });
		}
		if (url.pathname === paths.team) return Response.json(studentTeam);
		if (url.pathname === paths.members) return Response.json(member ? [student] : []);
		if (url.pathname === paths.team + '/memberships/new-login') {
			assert.equal(options?.method, 'PUT');
			assert.deepEqual(JSON.parse(String(options?.body)), { role: 'member' });
			member = true;
			return Response.json({ role: 'member', state: 'active' });
		}
		assert.fail(`Unexpected GitHub request to ${url.pathname}`);
	});

	const app = await setup(t, { privateKey });
	const teacher = await teacherBrowser(app);
	assert.doesNotMatch(await (await teacher.request('/teacher')).text(), /Frontend staff/);
	const path = await createClass(teacher, 'Webb', '20');
	const csrf = await teacher.csrf(path);
	assert.equal((await teacher.request(path + '/roster', { csrf, name: 'Agneta' })).status, 303);
	assert.equal((await teacher.request(path + '/registration', { csrf, action: 'open' })).status, 303);
	const html = await (await teacher.request(path)).text();
	const link = html.match(/href="(\/register\/\d+\/[\w-]+)"/)?.[1];
	assert(link);
	const browser = app.browser();
	await browser.signIn(21, link);
	const roster = await (await browser.request(link)).text();
	const entryId = roster.match(/<option value="(\d+)">Agneta<\/option>/)?.[1];
	assert(entryId);
	assert.equal((await browser.request(link, { csrf: await browser.csrf(link), entryId })).status, 303);
	assert(member);
	assert.match(await (await browser.request(path.replace('/teacher', ''))).text(), /Uppgifter i Classroom 50/);
});
