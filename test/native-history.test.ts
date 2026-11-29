import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { test, type TestContext } from 'node:test';
import { HttpError } from '../src/http.ts';
import { createNativeAssignments } from '../src/native-assignments.ts';
import { createNativeReview } from '../src/native-review.ts';
import { rosterStore } from '../src/roster.ts';
import { createNativeGitHubFixture } from './native-github-fixture.ts';
import { githubHistorySource, historyStore, type PushEvent } from '../src/native-history.ts';

const exec = promisify(execFile);
const time = (minutes: number) => new Date(Date.UTC(2025, 0, 20, 12, minutes)).toISOString();

test('repository activity preserves the GitHub push time and actor', async (t) => {
	const change = { ref: 'refs/heads/topic', before: '0'.repeat(40), after: 'a'.repeat(40) };
	const actor = { id: 42, login: 'teacher' };
	t.mock.method(globalThis, 'fetch', async () => Response.json([
		{ ...change, id: 2, timestamp: time(2), actor },
		{ ...change, id: 1, pushed_at: time(1), pusher: actor },
	]));
	const source = githubHistorySource('school', async () => 'test-token');
	const events = [];
	for await (const event of source.events('school/assignment', () => false)) events.push(event);
	assert.deepEqual(events, [2, 1].map(id => ({
		id, branch: 'topic', before: null, after: change.after, pushedAt: time(id), actorId: 42, actor: 'teacher',
	})));
});

async function fixture(t: TestContext) {
	t.mock.timers.enable({ apis: ['Date'], now: Date.parse(time(0)) });
	const folder = await mkdtemp(join(tmpdir(), 'gitroll-history-'));
	const db = new DatabaseSync(':memory:');
	t.after(async () => { db.close(); await rm(folder, { recursive: true, force: true }); });
	const remote = join(folder, 'remote');
	await exec('git', ['init', '--quiet', '-b', 'main', remote]);
	async function git(...args: string[]) {
		return (await exec('git', ['-C', remote, ...args])).stdout.trim();
	}
	async function commit(message: string) {
		await git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '--allow-empty', '-qm', message);
		return git('rev-parse', 'HEAD');
	}

	const events: PushEvent[] = [];
	const repo = { repoId: 1, repoCreatedAt: time(0), defaultBranch: 'main', starterSha: null as string | null, accountId: 1 };
	const metadata = { name: 'class/test', remote, branch: 'main' };
	const source = {
		token: async () => '',
		metadata: async () => metadata,
		async *events() { yield* events; },
	};
	const history = historyStore(db, join(folder, 'archive'), source);
	function activity(branch: string, before: string | null, after: string | null, at: number, actorId = 1) {
		events.push({ id: events.length + 1, branch, before, after, pushedAt: time(at), actorId, actor: 'actor' + actorId });
	}
	async function sample(at: number) {
		t.mock.timers.setTime(Date.parse(time(at)));
		return history.current(repo, true);
	}
	return { db, folder, repo, history, metadata, git, commit, sample, events, activity, source };
}

test('keeps the exact cutoff tip through a forced rewrite, default branch switch and side branch deletion', async (t) => {
	const { history, repo, metadata, git, sample, events, activity, commit, folder } = await fixture(t);
	assert.equal((await sample(1)).branches, 0);
	const onTime = await commit('Cutoff');
	activity('main', null, onTime, 3);
	await git('branch', 'side');
	activity('side', null, onTime, 4);
	let observed = await sample(5);
	assert.equal(observed.branches, 2);
	assert.equal(observed.count, 1);
	assert.equal(observed.sha, onTime);
	assert.deepEqual(await history.deadline(repo, time(3), observed), { state: 'verified', sha: onTime, branch: 'main' });

	await git('checkout', '--orphan', 'rewrite');
	const replacement = await commit('Unrelated files');
	await git('branch', '-M', 'main');
	activity('main', onTime, replacement, 6, 42);
	events.push(events.at(-1)!);
	await git('branch', '-D', 'side');
	activity('side', onTime, null, 7);
	observed = await sample(8);
	assert.equal(observed.branches, 1);
	assert.equal(observed.count, 1);
	assert.equal(observed.events.length, 4);
	assert.equal(observed.events[2].actorId, 42);
	assert.equal(observed.sha, replacement);
	assert.deepEqual(await history.deadline(repo, time(7), observed), { state: 'verified', sha: replacement, branch: 'main' });

	await git('checkout', '-b', 'new-default');
	metadata.branch = 'new-default';
	observed = await sample(11);
	assert.deepEqual(await history.deadline(repo, time(9), observed), { state: 'unknown' });
	assert.deepEqual(await history.deadline(repo, time(3), observed), { state: 'verified', sha: onTime, branch: 'main' });
	assert.deepEqual(await history.deadline(repo, time(11), observed), { state: 'verified', sha: replacement, branch: 'new-default' });
	const bundle = join(folder, 'deadline.bundle');
	await history.archive(repo.repoId).bundle(onTime, bundle);
	assert.match((await exec('git', ['bundle', 'list-heads', bundle])).stdout, new RegExp('^' + onTime));
});

test('progress confirms student pushes beyond the starter and excludes teacher work and unchanged branches', async (t) => {
	const { repo, git, sample, activity, commit } = await fixture(t);
	await commit('Template history');
	const starter = await commit('Starter');
	repo.starterSha = starter;
	activity('main', null, starter, 1);
	const feedback = await commit('Teacher feedback');
	activity('main', starter, feedback, 2, 42);
	await git('checkout', '-b', 'working');
	activity('working', null, feedback, 3);
	const teacherOnly = await sample(4);
	assert.equal(teacherOnly.studentCoursework, false);
	assert.equal(teacherOnly.count, 1);
	const work = await commit('Student work on a side branch');
	await git('checkout', 'main');
	activity('working', feedback, work, 5);
	const started = await sample(6);
	assert.equal(started.studentCoursework, true);
	assert.equal(started.count, 1);
	assert.equal(started.sha, feedback);
});

test('an unavailable student push leaves progress unknown while known branch metrics are retained', async (t) => {
	const { sample, activity, commit } = await fixture(t);
	const feedback = await commit('Teacher feedback');
	activity('main', null, feedback, 1, 42);
	activity('working', null, 'a'.repeat(40), 2);
	const observed = await sample(3);
	assert.equal(observed.studentCoursework, null);
	assert.equal(observed.count, 1);
	assert.equal(observed.sha, feedback);
});

test('reports missing activity as unverified and accepts it when GitHub publishes the missing transition', async (t) => {
	const { history, repo, sample, events, activity, commit } = await fixture(t);
	await sample(1);
	const first = await commit('First');
	activity('main', null, first, 2);
	const second = await commit('Second');
	const third = await commit('Third');
	activity('main', second, third, 4);
	const observed = await sample(5);
	assert.deepEqual(await history.deadline(repo, time(3), observed), { state: 'unknown' });
	activity('main', first, second, 3);
	assert.equal(events.length, 3);
	assert.deepEqual(await history.deadline(repo, time(3), await sample(6)), { state: 'verified', sha: second, branch: 'main' });
});

test('an unmatched webhook keeps a cutoff unverified even when the default branch returns to the same commit', async (t) => {
	const { history, repo, git, sample, activity, commit } = await fixture(t);
	const first = await commit('First');
	activity('main', null, first, 1);
	await sample(2);
	const second = await commit('Second');
	await git('reset', '--hard', first);
	await sample(4);
	history.noteDelivery(repo, 'delivery-1', time(5), { branch: 'main', before: first, after: second, actorId: 1 });
	history.noteDelivery(repo, 'delivery-1', time(5), { branch: 'main', before: first, after: second, actorId: 1 });
	history.noteDelivery(repo, 'delivery-2', time(5), { branch: 'main', before: second, after: first, actorId: 1 });
	assert.deepEqual(await history.deadline(repo, time(3), await sample(5)), { state: 'unknown' });
	activity('main', first, second, 3);
	activity('main', second, first, 4);
	assert.deepEqual(await history.deadline(repo, time(3), await sample(6)), { state: 'verified', sha: second, branch: 'main' });
});

test('a delayed default branch edit and revert invalidate an older cutoff even when the latest branch is unchanged', async (t) => {
	const { history, repo, sample, activity, commit } = await fixture(t);
	const first = await commit('First');
	activity('main', null, first, 1);
	await sample(2);
	const beforeDelivery = await sample(5);
	assert.deepEqual(await history.deadline(repo, time(3), beforeDelivery), { state: 'verified', sha: first, branch: 'main' });
	history.noteBranchEdit(repo, 'edit-1', time(6), 'main', 'other');
	history.noteBranchEdit(repo, 'edit-2', time(6), 'other', 'main');
	const afterDelivery = await sample(7);
	assert.deepEqual(await history.deadline(repo, time(3), afterDelivery), { state: 'unknown' });
	assert.deepEqual(await history.deadline(repo, time(7), afterDelivery), { state: 'verified', sha: first, branch: 'main' });
});

test('review distinguishes matching short prefixes and verified bundles survive a GitHub outage', async (t) => {
	const { db, folder, source, repo, git, activity, sample } = await fixture(t);
	db.exec('CREATE TABLE classes(id INTEGER PRIMARY KEY); INSERT INTO classes VALUES(1)');
	const github = createNativeGitHubFixture('class');
	const student = { id: 1, username: 'student' };
	github.addAccount(student);
	const native = createNativeAssignments(db, github.github, 'class');
	const id = await native.save(1, { title: 'Exercise', slug: 'exercise', deadline: time(3), template: null });
	const accepted = await native.start(1, 'course', id, 1, student, () => {});
	assert(accepted.repoId);
	repo.repoId = accepted.repoId;
	const tree = await git('write-tree');
	async function collisionCommit(message: string) {
		const object = join(folder, 'commit-object');
		await writeFile(object, `tree ${tree}\nauthor Test <test@example.test> 1737374400 +0000\ncommitter Test <test@example.test> 1737374400 +0000\n\n${message}\n`);
		const sha = await git('hash-object', '-t', 'commit', '-w', object);
		await git('update-ref', 'refs/heads/main', sha);
		return sha;
	}
	const first = await collisionCommit('Fixture 20785');
	activity('main', null, first, 3);
	await sample(4);
	const second = await collisionCommit('Fixture 27682');
	assert.equal(first.slice(0, 7), second.slice(0, 7));
	activity('main', first, second, 5, 42);
	await sample(6);
	let offline = false;
	let metadataReads = 0;
	let nextRead = Promise.resolve();
	const review = createNativeReview({
		db, native, organization: 'class', roster: rosterStore(db), classSlug: () => 'course', archiveDir: join(folder, 'archive'),
		source: { ...source, async metadata() {
			metadataReads++;
			await nextRead;
			if (offline) throw new Error('GitHub unavailable');
			return source.metadata();
		} },
	});
	let html = '';
	const result = { writeHead() {}, end(body: string) { html = body; } } as unknown as ServerResponse;
	const teacherPath = `http://localhost/teacher/classes/1/native/${id}`;
	await review.handleTeacher({ method: 'GET' } as IncomingMessage, result, new URL(teacherPath), { account: 'teacher', csrf: 'csrf' });
	assert.match(html, new RegExp(`<dt>At deadline</dt><dd><code>${first.slice(0, 8)}</code>`));
	assert.match(html, new RegExp(`class="changed-revision"><code>${second.slice(0, 8)}</code>.*Changed since deadline`));
	assert(html.indexOf('Open deadline version') < html.indexOf('Open repository'));
	assert(html.indexOf('Open repository') < html.indexOf('Latest push'));
	assert(html.indexOf('Latest push') < html.indexOf('Set individual deadline'));
	assert.doesNotMatch(html, /Student pushed after deadline/);
	assert.match(html, /Latest commit · <time datetime="[^"]+" title="[^"]+">/);
	assert.match(html, />Details<\/button>/);
	assert.doesNotMatch(html, /commandfor="deadline-/);
	assert.match(html, /GitHub data fetched <time/);
	assert.equal(metadataReads, 0);
	const progress = await review.assignmentProgress(native.list(1), true);
	assert.equal(progress.get(id)?.accepted, 1);
	assert.equal(progress.get(id)?.inProgress, 1);
	assert.equal(metadataReads, 0);
	offline = true;
	const stale = await review.assignmentProgress(native.list(1), true, true);
	assert.equal(stale.get(id)?.unavailable, true);
	assert.equal(stale.get(id)?.inProgress, 1);
	assert.equal(metadataReads, 1);
	await review.handleTeacher({ method: 'GET' } as IncomingMessage, result, new URL(teacherPath), { account: 'teacher', csrf: 'csrf' });
	assert.match(html, /GitHub unavailable. Showing the last recorded repository state/);
	assert.equal(metadataReads, 1);
	offline = false;

	const secret = 'test-secret';
	const body = Buffer.from(JSON.stringify({
		ref: 'refs/heads/main', before: '0'.repeat(40), after: first,
		repository: { id: repo.repoId }, sender: { id: student.id },
	}));
	const signature = createHmac('sha256', secret).update(body).digest('hex');
	async function deliver(digest: string) {
		const req = Object.assign(Readable.from([body]), {
			method: 'POST',
			headers: { 'x-hub-signature-256': 'sha256=' + digest, 'x-github-event': 'push', 'x-github-delivery': 'test-delivery' },
		}) as unknown as IncomingMessage;
		let status = 0;
		const res = { writeHead(code: number) { status = code; }, end() {} } as unknown as ServerResponse;
		await review.handleWebhook(req, res, secret);
		return status;
	}
	await assert.rejects(deliver('f'.repeat(64)), (error) => error instanceof HttpError && error.status === 403);
	assert.equal(db.prepare('SELECT count(*) AS n FROM history_deliveries').get()?.n, 0);
	const blocked = Promise.withResolvers<void>();
	nextRead = blocked.promise;
	const stop = review.startPolling();
	assert.equal(await deliver(signature), 202);
	assert.equal(await deliver(signature), 202);
	assert.equal(db.prepare('SELECT count(*) AS n FROM history_deliveries').get()?.n, 1);
	let stopped = false;
	const shutdown = stop().then(() => { stopped = true; });
	await Promise.resolve();
	assert.equal(stopped, false);
	blocked.resolve();
	await shutdown;
	assert.equal(stopped, true);
	offline = true;
	assert.deepEqual(await review.deadline(id, repo.repoId), { sha: first });
	const bundle = join(folder, 'offline.bundle');
	await review.bundle(id, repo.repoId, first, bundle);
	assert.match((await exec('git', ['bundle', 'list-heads', bundle])).stdout, new RegExp('^' + first));
});
