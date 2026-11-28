import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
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
	const app = await setup(t, {
		native: github.github,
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
	const start = home.match(/action="([^"]+\/native\/\d+\/start)"/)![1];
	assert.equal((await outside.request(start, { csrf: 'incorrect' })).status, 403);
	assert.equal((await outside.request(start, { csrf: token })).status, 303);
	assert.match(await (await outside.request(studentPath)).text(), /Open GitHub invitation/);
	github.permissions.add(repoName + '/' + student.username);
	assert.equal((await outside.request(start, { csrf: token })).status, 303);
	assert.match(await (await outside.request(studentPath)).text(), /Open repository/);
	assert.equal((await outside.request(studentPath + '/native/1/repository')).headers.get('location'), 'https://github.com/' + repoName);
	const classmate = app.browser();
	await classmate.signIn(22, link);
	assert.equal((await classmate.request(studentPath + '/native/1/repository')).status, 403);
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
	assert.doesNotMatch(await (await member.request('/classes/1')).text(), /Start assignment/);
	assert.match(await (await member.request(link)).text(), /Confirm your name/);
	const outside = app.browser();
	await outside.signIn(21, link);
	const token = await outside.csrf(link);
	assert.equal((await outside.request(link, { csrf: token, entryId: '1:1' })).status, 303);
	const page = await (await outside.request('/classes/1')).text();
	assert.match(page, /Start assignment/);
	assert.doesNotMatch(page, new RegExp(legacy));
	assert.equal((await teacher.request(course + '/access/21', { csrf, teamId: '20', action: 'revoke' })).status, 303);
	assert.equal((await outside.request('/classes/1/native/1/start', { csrf: token })).status, 403);
});
