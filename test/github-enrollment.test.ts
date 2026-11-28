import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createClass, setup, teacherBrowser } from './helpers.ts';
import { createGitHub } from '../src/github.ts';

test('GitHub sign-in requests no scopes and rejects tokens with additional access', async (t) => {
	const { privateKey } = generateKeyPairSync('rsa', {
		modulusLength: 2048,
		privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
		publicKeyEncoding: { format: 'pem', type: 'spki' },
	});
	const github = createGitHub({
		organization: 'course-org', appId: '1', installationId: '2',
		clientId: 'oauth-client', clientSecret: 'oauth-secret', privateKey,
	}, 'http://localhost:3000');
	const url = new URL(github.signInUrl('state', 'challenge'));
	assert.equal(url.searchParams.get('client_id'), 'oauth-client');
	assert.equal(url.searchParams.get('scope'), '');

	let response = { access_token: 'gho_test', scope: 'repo' };
	t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0]) => {
		assert.equal(String(input), 'https://github.com/login/oauth/access_token');
		return Response.json(response);
	});
	await assert.rejects(github.identify('code', 'verifier'), /scope-free OAuth App token/);
	response = { access_token: 'ghu_test', scope: '' };
	await assert.rejects(github.identify('code', 'verifier'), /scope-free OAuth App token/);
});

async function runEnrollment(t: TestContext, startsOutside: boolean, revokeBeforeAcceptance = false) {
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
	let pending = false;
	let accepted = false;
	let cancelled = false;
	let removed = false;

	t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], options?: RequestInit) => {
		const url = new URL(String(input));
		if (url.hostname === '127.0.0.1') return localFetch(input, options);
		assert(['github.com', 'api.github.com'].includes(url.hostname));
		if (url.pathname === '/login/oauth/access_token') {
			const form = new URLSearchParams(String(options?.body));
			assert.equal(form.get('client_id'), 'client');
			return Response.json({ access_token: `gho_${form.get('code')}`, scope: '' });
		}
		if (url.pathname === '/user') {
			const token = new Headers(options?.headers).get('authorization');
			return Response.json(token === 'Bearer gho_42' ? { id: 42, login: 'teacher' } : { id: 21, login: 'old-login' });
		}
		if (url.pathname === '/orgs/course-org/installation') return Response.json({ id: 2, account: organization });
		if (url.pathname === '/app/installations/2/access_tokens') {
			return Response.json({ token: 'installation', expires_at: new Date(Date.now() + 3_600_000).toISOString() });
		}
		assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer installation');
		if (url.pathname === '/orgs/course-org/teams') return Response.json([studentTeam, staffTeam]);
		if (url.pathname === '/user/21') return Response.json(student);
		if (url.pathname === '/orgs/course-org/memberships/new-login') {
			if (startsOutside && !accepted) return new Response(null, { status: 404 });
			return Response.json({ state: 'active', user: student, organization });
		}
		if (url.pathname === '/orgs/course-org/invitations') {
			if (options?.method === 'GET') return Response.json(pending ? [{ id: 77, login: student.login }] : []);
			assert(startsOutside);
			assert.equal(options?.method, 'POST');
			assert.equal(pending, false);
			assert.deepEqual(JSON.parse(String(options?.body)), { invitee_id: 21, role: 'direct_member', team_ids: [20] });
			pending = true;
			return Response.json({ id: 77 }, { status: 201 });
		}
		if (url.pathname === '/orgs/course-org/invitations/77/teams') {
			assert(revokeBeforeAcceptance && pending);
			assert.equal(options?.method, 'GET');
			return Response.json([studentTeam]);
		}
		if (url.pathname === '/orgs/course-org/invitations/77') {
			assert(revokeBeforeAcceptance && pending);
			assert.equal(options?.method, 'DELETE');
			pending = false;
			cancelled = true;
			return new Response(null, { status: 204 });
		}
		if (url.pathname === paths.team) return Response.json(studentTeam);
		if (url.pathname === paths.members) return Response.json(member ? [student] : []);
		if (url.pathname === paths.team + '/memberships/new-login') {
			if (options?.method === 'DELETE') {
				assert(member);
				member = false;
				removed = true;
				return new Response(null, { status: 204 });
			}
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
	const classPath = path.replace('/teacher', '');
	const csrf = await teacher.csrf(path);
	assert.equal((await teacher.request(path + '/roster', { csrf, name: 'Agneta' })).status, 303);
	assert.equal((await teacher.request(path + '/registration', { csrf, action: 'open' })).status, 303);
	const html = await (await teacher.request(path + '?tab=registration')).text();
	const link = html.match(/href="(\/register\/\d+\/[\w-]+)"/)?.[1];
	assert(link);
	const browser = app.browser();
	await browser.signIn(21, link);
	const roster = await (await browser.request(link)).text();
	const entryId = roster.match(/<option value="([^"]+)">Agneta<\/option>/)?.[1];
	assert(entryId);
	assert.equal((await browser.request(link, { csrf: await browser.csrf(link), entryId })).status, 303);
	async function revoke() {
		assert.equal((await teacher.request(path + '/access/21', { csrf, teamId: '20', action: 'revoke' })).status, 303);
		assert.match(await (await teacher.request(path)).text(), /Git Rolling verified/);
		assert.equal((await browser.request(classPath)).status, 403);
	}
	if (startsOutside) {
		assert(pending);
		assert.equal(member, false);
		if (revokeBeforeAcceptance) {
			await revoke();
			assert(cancelled);
			assert(!pending);
			assert(!removed);
			return;
		}
		const studentCsrf = await browser.csrf(classPath);
		assert.equal((await browser.request(classPath + '/check', { csrf: studentCsrf })).status, 303);
		assert.match(await (await browser.request(classPath)).text(), /invitation on GitHub/);
		accepted = true;
		pending = false;
		assert.equal((await browser.request(classPath + '/check', { csrf: studentCsrf })).status, 303);
	}
	assert(member);
	assert.match(await (await browser.request(classPath)).text(), /Assignments in Classroom 50/);
	await revoke();
	assert(removed);
	assert(!member);
}

test('the GitHub integration uses the renamed login to add a regular member to the verified student team', async (t) => {
	await runEnrollment(t, false);
});

test('the GitHub App invites the numeric account ID as a regular member with only the selected student team', async (t) => {
	await runEnrollment(t, true);
});

test('the GitHub App checks attached teams and handles a successful invitation cancellation with no response body', async (t) => {
	await runEnrollment(t, true, true);
});
