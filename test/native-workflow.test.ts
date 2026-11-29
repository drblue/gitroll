import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { PushEvent } from '../src/native-history.ts';
import { createNativeGitHubFixture } from './native-github-fixture.ts';
import { setup, createClass, teacherBrowser } from './helpers.ts';

const exec = promisify(execFile);

test('outside student claims once, starts a private assignment, and the teacher reviews and clones both revisions', async (t) => {
	const day = '2025-02-10T10:';
	t.mock.timers.enable({ apis: ['Date'], now: Date.parse(day + '00:00Z') });
	const organization = 'course-org';
	const github = createNativeGitHubFixture(organization);
	const student = { id: 21, username: 'student-21' };
	github.addAccount(student);
	const events: PushEvent[] = [];
	let remote = '';
	const repoName = 'course-org/web-quiz-student-21';
	let membershipChecks = 0;
	const gate = Promise.withResolvers<void>();
	let repositoryCreates = 0;
	const app = await setup(t, {
		native: { ...github.github, async request(path, method, body) {
			if (method === 'POST' && path === '/orgs/course-org/repos') {
				repositoryCreates++;
				await gate.promise;
			}
			return github.github.request(path, method, body);
		} },
		teamMembership: async () => { membershipChecks++; return 'none'; },
	}, {
		async metadata(id) {
			assert.equal(id, github.repos.get(repoName)?.id);
			return { name: repoName, remote, branch: 'main' };
		},
		token: async () => '',
		async *events() { yield* events; },
	});
	const teacher = await teacherBrowser(app);
	const course = await createClass(teacher, 'Web', '');
	const csrf = await teacher.csrf(course);
	await teacher.request(course + '/roster', { csrf, givenNames: 'Frida', familyNames: 'Öberg' });
	const csv = new FormData();
	csv.set('csrf', csrf);
	csv.set('file', new File(['Given names,Family names\n"Martin","von Essen"'], 'students.csv'));
	csv.set('preview', '1');
	assert.match(await (await teacher.request(course + '/roster/import', csv)).text(), /martin<\/code>/);
	csv.delete('preview');
	assert.equal((await teacher.request(course + '/roster/import', csv)).status, 303);
	assert.equal((await teacher.request(course + '/native', { csrf, title: 'Quiz', slug: 'quiz', deadline: '2025-02-10T11:05' })).status, 303);
	assert.equal((await teacher.request(course + '/native', { csrf, title: 'Second', slug: 'second' })).status, 303);
	await teacher.request(course + '/registration', { csrf, action: 'open' });
	const link = (await (await teacher.request(course)).text()).match(/href="(\/register\/\d+\/[\w-]+)"/)![1];
	const outside = app.browser();
	await outside.signIn(student.id, link);
	const token = await outside.csrf(link);
	const registered = await outside.request(link, { csrf: token, entryId: '1:1' });
	assert.equal(registered.status, 303);
	const studentPath = registered.headers.get('location')!;
	const home = await (await outside.request(studentPath)).text();
	assert.match(home, /Quiz/);
	assert.match(home, /Second/);
	const setupPage = home.match(/href="([^"]+\/native\/1\/setup)"[^>]*>View assignment<\/a>/)![1];
	assert.doesNotMatch(home, /\/native\/1\/start/);
	const idle = await (await outside.request(setupPage)).text();
	const start = idle.match(/action="([^"]+\/native\/1\/start)"/)![1];
	assert.match(idle, /<button>Accept assignment<\/button>/);
	assert.match(idle, /class="setup-progress" hidden/);
	assert.match(idle, /Preparing an empty repository/);
	assert.deepEqual([...idle.matchAll(/data-setup-step="(\d)" data-complete="false"/g)].map(([, step]) => Number(step)), [1, 2, 3, 4, 5]);
	assert.equal((await outside.request(start, { csrf: 'incorrect' })).status, 403);
	const state = async () => {
		const response = await outside.request(setupPage + '.json');
		assert.equal(response.status, 200);
		return response.json() as Promise<{ status: string; step: number; error?: string }>;
	};
	async function waitFor(status: string, step: number) {
		for (let attempt = 0; attempt < 100; attempt++) {
			const seen = await state();
			if (seen.status === status && seen.step === step) return;
			await delay(10);
		}
		assert.fail(`Expected ${status} at step ${step}`);
	}
	// The repository operation is deliberately held open until both POSTs return.
	try {
		const first = await outside.request(start, { csrf: token });
		assert.equal(first.status, 303);
		assert.equal(first.headers.get('location'), setupPage);
		assert.equal((await outside.request(start, { csrf: token })).headers.get('location'), setupPage);
		await waitFor('working', 2);
		const progress = await outside.request(setupPage);
		const html = await progress.text();
		assert.match(html, /<progress value="2" max="5"/);
		assert.match(html, /Reaching 88 mph \(2\/5\)/);
		assert.match(html, /data-setup-step="1" data-complete="true"/);
		assert.match(html, /data-setup-step="2" data-complete="false"[^>]*aria-current="step"/);
		assert.equal(repositoryCreates, 1);
		assert.equal((await app.browser().request(setupPage + '.json')).status, 401);
		const signedOut = await app.browser().request(setupPage);
		assert.equal(signedOut.status, 401);
		assert.match(await signedOut.text(), /Sign in with GitHub/);
	} finally { gate.resolve(); }
	await waitFor('pending', 4);
	const pending = await (await outside.request(setupPage)).text();
	assert.match(pending, /data-setup-state="pending">/);
	assert.match(pending, /Setting the date to November 5, 1955 \(4\/5\)/);
	assert.match(pending, /Check your email or open the invitation below/);
	assert.match(pending, /class="button" href="[^"]+\/invitation"[^>]*>Open GitHub invitation<\/a>/);
	assert.equal((await outside.request(studentPath + '/native/1/invitation')).headers.get('location'), 'https://github.com/' + repoName + '/invitations');
	const repo = github.repos.get(repoName)!;
	repo.private = false;
	try {
		const classPage = await outside.request(studentPath);
		assert.equal(classPage.status, 200);
		assert.match(await classPage.text(), /Second/);
		const blocked = await state();
		assert.equal(blocked.status, 'failed');
		assert.match(blocked.error ?? '', /visibility changed/);
	} finally { repo.private = true; }
	// Accept on GitHub without returning to the student page. The teacher must see it.
	const collaborator = repoName + '/' + student.username;
	assert.ok(github.invitations.delete(collaborator));
	github.permissions.add(collaborator);
	const afterAcceptance = await (await teacher.request(course + '/native/1')).text();
	assert.match(afterAcceptance, /Repository access ready/);
	assert.doesNotMatch(afterAcceptance, /Repository invitation pending/);
	assert.equal(github.invitations.size, 0);
	assert.equal(repositoryCreates, 1);
	await waitFor('ready', 5);
	assert.match(await (await outside.request(studentPath)).text(), /href="[^"]+\/native\/1\/setup"[^>]*>View assignment<\/a>/);
	const ready = await (await outside.request(setupPage)).text();
	assert.match(ready, /data-setup-state="ready">/);
	assert.match(ready, /Your repository is ready\.<\/strong> Go to your repo to start working on GitHub\./);
	assert.match(ready, /class="button" href="[^"]+\/repository">Go to your repo<\/a>/);
	assert.match(ready, /Great Scott! \(5\/5\)/);
	assert.equal([...ready.matchAll(/data-complete="true"/g)].length, 5);
	assert.equal((await outside.request(studentPath + '/native/1/repository')).headers.get('location'), 'https://github.com/' + repoName);
	const classmate = app.browser();
	await classmate.signIn(22, link);
	assert.equal((await classmate.request(studentPath + '/native/1/repository')).status, 403);
	assert.equal((await classmate.request(setupPage + '.json')).status, 403);
	assert.equal(membershipChecks, 0);
	const review = course + '/native/1';
	assert.equal((await outside.request(review)).status, 403);

	remote = join(app.folder, 'repository');
	await mkdir(remote);
	async function git(...args: string[]) {
		return (await exec('git', ['-C', remote, ...args], { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } })).stdout.trim();
	}
	await git('init', '-q', '-b', 'main');
	async function push(text: string, minute: string, actorId: number, actor: string) {
		await writeFile(join(remote, 'work.txt'), text);
		await git('add', 'work.txt');
		await git('-c', 'user.name=Class', '-c', 'user.email=class@example.test', 'commit', '-qm', text);
		const sha = await git('rev-parse', 'HEAD');
		events.push({ id: events.length + 1, branch: 'main', before: events.at(-1)?.after ?? null, after: sha,
			pushedAt: day + minute + ':00.000Z', actor, actorId });
		return sha;
	}
	const atCutoff = await push('Handed in', '04', student.id, student.username);
	const current = await push('Teacher feedback', '09', 42, 'renamed-teacher');
	t.mock.timers.setTime(Date.parse(day + '12:00Z'));
	const html = await (await teacher.request(review)).text();
	assert.match(html, /Changed since deadline/);
	assert.match(html, /Not started/);
	assert.match(html, /@renamed-teacher/);
	assert.doesNotMatch(html, /Student pushed after deadline/);
	assert.match(html, /2 commits/);
	const repositoryId = github.repos.get(repoName)!.id;
	assert.equal((await teacher.request(review + '/repository/' + repositoryId)).headers.get('location'), 'https://github.com/' + repoName);
	assert.equal((await teacher.request(review + '/branches/' + repositoryId)).headers.get('location'), 'https://github.com/' + repoName + '/branches');
	assert.equal((await teacher.request(review + '/repository/999')).status, 404);
	const snapshot = html.match(/href="([^"]+\/snapshot\/\d+[^"]*)"/)![1];
	assert.match(await (await teacher.request(snapshot)).text(), new RegExp(atCutoff));
	const issued = await (await teacher.request('/teacher/cli', { csrf })).text();
	const grant = issued.match(/readonly [^>]*value="([a-zA-Z0-9_-]{43})"/)![1];
	const clone = async (dest: string, mode: 'latest' | 'deadline' = 'latest') => {
		return exec(process.execPath, [fileURLToPath(new URL('../bin/gitroll.ts', import.meta.url)), 'clone', '--class', 'web',
			'--assignment', 'quiz', '--dest', join(app.folder, dest), '--at', mode], { env: {
				...process.env, GITROLL_ORIGIN: app.base, GITROLL_TOKEN: grant, GIT_CONFIG_COUNT: '1',
				GIT_CONFIG_KEY_0: 'url.' + remote + '.insteadOf', GIT_CONFIG_VALUE_0: 'https://github.com/' + repoName + '.git',
			} });
	};
	assert.match((await clone('grading')).stdout, /1 cloned/);
	assert.match((await clone('deadline', 'deadline')).stdout, /1 cloned/);
	for (const [dir, sha] of [['grading', current], ['deadline', atCutoff]]) {
		assert.equal((await exec('git', ['-C', join(app.folder, dir, 'frida'), 'rev-parse', 'HEAD'])).stdout.trim(), sha);
	}
	await writeFile(join(app.folder, 'grading/frida/work.txt'), 'Local grading notes');
	assert.match((await clone('grading')).stdout, /1 already present/);
	assert.equal(await readFile(join(app.folder, 'grading/frida/work.txt'), 'utf8'), 'Local grading notes');
	assert.equal((await teacher.request(review + '/extensions/1', { csrf, deadline: '2025-02-10T11:10' })).status, 303);
	assert.match(await (await teacher.request(review)).text(), /Current and at deadline/);
	assert.match((await clone('extended', 'deadline')).stdout, /1 cloned/);
	assert.equal(await readFile(join(app.folder, 'extended/frida/work.txt'), 'utf8'), 'Teacher feedback');
});

test('mixed classes gate legacy links on the team and native starts on the roster', async (t) => {
	const app = await setup(t);
	const teacher = await teacherBrowser(app);
	const course = await createClass(teacher, 'Mixed', '20');
	const csrf = await teacher.csrf(course);
	const legacy = 'https://classroom50.org/example';
	await teacher.request(course + '/assignments', { csrf, title: 'Legacy', url: legacy });
	await teacher.request(course + '/native', { csrf, title: 'Native quiz', slug: 'quiz' });
	await teacher.request(course + '/roster', { csrf, givenNames: 'Alice', familyNames: 'A' });
	await teacher.request(course + '/registration', { csrf, action: 'open' });
	const link = (await (await teacher.request(course)).text()).match(/href="(\/register\/\d+\/[\w-]+)"/)![1];
	const member = app.browser();
	await member.signIn(10, link);
	assert.match(await (await member.request('/classes/1')).text(), new RegExp(legacy));
	assert.doesNotMatch(await (await member.request('/classes/1')).text(), /View assignment/);
	assert.match(await (await member.request(link)).text(), /Confirm your name/);
	const outside = app.browser();
	await outside.signIn(21, link);
	const token = await outside.csrf(link);
	assert.equal((await outside.request(link, { csrf: token, entryId: '1:1' })).status, 303);
	const page = await (await outside.request('/classes/1')).text();
	assert.match(page, /View assignment/);
	assert.doesNotMatch(page, new RegExp(legacy));
	assert.equal((await teacher.request(course + '/access/21', { csrf, teamId: '20', action: 'revoke' })).status, 303);
	assert.equal((await outside.request('/classes/1/native/1/start', { csrf: token })).status, 403);
});
