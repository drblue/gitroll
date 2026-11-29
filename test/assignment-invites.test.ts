import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { createNativeGitHubFixture } from './native-github-fixture.ts';
import { createClass, setup, teacherBrowser } from './helpers.ts';

async function invitePath(teacher: Awaited<ReturnType<typeof teacherBrowser>>, assignmentPath: string) {
	const response = await teacher.request(assignmentPath);
	assert.equal(response.status, 200);
	const html = await response.text();
	const link = html.match(/<a\b[^>]*data-copy-assignment-invite[^>]*>Copy invite link<\/a>/)?.[0];
	const path = link?.match(/href="(\/a\/[A-Za-z0-9_-]{8})"/)?.[1];
	assert(path);
	assert.match(html, /src="\/assignment-invite\.js"/);
	assert.match(html, /<dialog [^>]*data-assignment-invite-copy[^>]*>[\s\S]+<input type="url" readonly autofocus/);
	return path;
}

async function nameChoice(student: ReturnType<Awaited<ReturnType<typeof setup>>['browser']>, invite: string) {
	const response = await student.request(invite);
	assert.equal(response.status, 200);
	const html = await response.text();
	assert.match(html, /Register for this class/);
	const registrationToken = html.match(/name="registrationToken" value="([^"]+)"/)?.[1];
	const entryId = html.match(/<option value="(\d+:\d+)">/)?.[1];
	assert(registrationToken && entryId);
	return { csrf: await student.csrf(invite), registrationToken, entryId };
}

test('an assignment invite registers a new student and takes a returning student to the intended assignment', async (t) => {
	const fixture = createNativeGitHubFixture('course-org');
	const account = { id: 21, username: 'student-21' };
	fixture.addAccount(account);
	const app = await setup(t, { native: fixture.github });
	const teacher = await teacherBrowser(app);
	const course = await createClass(teacher, 'Web', '');
	const csrf = await teacher.csrf(course);
	assert.equal((await teacher.request(course + '/roster', { csrf, name: 'Frida' })).status, 303);
	assert.equal((await teacher.request(course + '/registration', { csrf, action: 'open' })).status, 303);
	for (const title of ['First', 'Second']) {
		assert.equal((await teacher.request(course + '/native', { csrf, title, slug: title.toLowerCase() })).status, 303);
	}
	const first = await invitePath(teacher, course + '/native/1');
	const second = await invitePath(teacher, course + '/native/2');
	const reposBeforeRegistration = fixture.repos.size;
	assert.notEqual(first, second);
	assert.equal(await invitePath(teacher, course + '/native/1'), first);
	const student = app.browser();
	await student.signIn(account.id, first);
	const choice = await nameChoice(student, first);
	assert.equal((await student.request(first, { ...choice, csrf: 'incorrect' })).status, 403);
	const claim = await student.request(first, choice);
	const studentCourse = course.replace('/teacher', '');
	const firstSetup = studentCourse + '/native/1/setup';
	assert.equal(claim.status, 303);
	assert.equal(claim.headers.get('location'), firstSetup);
	assert.deepEqual(await (await student.request(firstSetup + '.json')).json(), { status: 'idle', step: 1 });
	assert.equal(fixture.repos.size, reposBeforeRegistration);

	const start = await student.request(firstSetup.replace(/setup$/, 'start'), { csrf: choice.csrf });
	assert.equal(start.status, 303);
	let state;
	for (let attempt = 0; attempt < 100; attempt++) {
		const progress = await (await student.request(firstSetup + '.json')).json() as { status: string };
		state = progress.status;
		if (state === 'pending') break;
		await delay(10);
	}
	assert.equal(state, 'pending');
	assert.ok(fixture.repos.has('course-org/web-first-student-21'));
	const reposAfterAcceptance = fixture.repos.size;
	assert.equal((await teacher.request(course + '/registration', { csrf, action: 'close' })).status, 303);
	const returning = await student.request(second);
	const secondSetup = studentCourse + '/native/2/setup';
	assert.equal(returning.status, 303);
	assert.equal(returning.headers.get('location'), secondSetup);
	assert.deepEqual(await (await student.request(secondSetup + '.json')).json(), { status: 'idle', step: 1 });
	assert.equal(fixture.repos.size, reposAfterAcceptance);
	assert.equal((await teacher.request(course + '/access/21', { csrf, teamId: '', action: 'revoke' })).status, 303);
	const revoked = await student.request(second);
	assert.equal(revoked.status, 403);
	assert.match(await revoked.text(), /access to this class has been revoked/);
	assert.equal((await student.request(secondSetup)).status, 403);
});

test('ordinary invite clicks offer a selected URL when clipboard access is unavailable or denied', async () => {
	const source = readFileSync(new URL('../src/assignment-invite.js', import.meta.url), 'utf8');
	for (const reason of ['unavailable', 'denied']) {
		let click: (event: unknown) => Promise<void> = async () => assert.fail('Missing click listener');
		let selected = false;
		const field = { value: '', select() { selected = true; } };
		const dialog = { open: false, showModal() { this.open = true; }, querySelector: () => field };
		const href = 'https://gitroll.example/a/8G-tWH_7';
		const link = { href, textContent: 'Copy invite link', addEventListener: (_: string, callback: typeof click) => { click = callback; } };
		const status = { textContent: '' };
		const elements = { '[data-copy-assignment-invite]': link, '[data-assignment-invite-status]': status, '[data-assignment-invite-copy]': dialog };
		const clipboard = reason === 'denied' ? { writeText: async () => { throw new Error('Denied'); } } : undefined;
		runInNewContext(source, { document: { querySelector: (selector: keyof typeof elements) => elements[selector] }, navigator: { clipboard }, clearTimeout });
		for (const modifier of [{ button: 1 }, { metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }]) {
			await click({ button: 0, ...modifier, preventDefault: () => assert.fail('Expected native navigation') });
			assert.equal(dialog.open, false);
		}
		let prevented = false;
		await click({ button: 0, preventDefault: () => { prevented = true; } });
		assert.equal(prevented, true);
		assert.equal(dialog.open, true);
		assert.equal(field.value, href);
		assert.equal(selected, true);
	}
});

test('a new student cannot use an assignment invite form after registration closes or rotates', async (t) => {
	const app = await setup(t);
	const teacher = await teacherBrowser(app);
	const course = await createClass(teacher, 'Web', '');
	const csrf = await teacher.csrf(course);
	assert.equal((await teacher.request(course + '/roster', { csrf, name: 'Frida' })).status, 303);
	assert.equal((await teacher.request(course + '/native', { csrf, title: 'Exercise', slug: 'exercise' })).status, 303);
	const invite = await invitePath(teacher, course + '/native/1');
	const student = app.browser();
	await student.signIn(21, invite);
	assert.equal((await student.request(invite)).status, 403);
	assert.equal((await teacher.request(course + '/registration', { csrf, action: 'open' })).status, 303);
	const original = await nameChoice(student, invite);
	assert.equal((await teacher.request(course + '/registration', { csrf, action: 'rotate' })).status, 303);
	assert.equal((await student.request(invite, original)).status, 403);
	const refreshed = await nameChoice(student, invite);
	assert.equal((await teacher.request(course + '/registration', { csrf, action: 'close' })).status, 303);
	assert.equal((await student.request(invite, refreshed)).status, 403);
	assert.equal((await student.request(invite)).status, 403);
});
