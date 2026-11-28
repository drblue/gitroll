import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { access, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import test from 'node:test';
import { createCloneApi, type CloneItem, type CloneManifest } from '../src/native-clone.ts';
import { HttpError } from '../src/http.ts';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/gitroll.ts', import.meta.url));

test('an authenticated teacher clones latest and retained deadline work without overwriting local grading', async (t) => {
	const dir = await mkdtemp(join(tmpdir(), 'gitroll-cli-test-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const originRepo = join(dir, 'course.git');
	const work = join(dir, 'work');
	const config = join(dir, 'gitconfig');
	const env = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
	const git = async (args: string[], cwd = dir) => (await run('git', args, { cwd, env })).stdout.trim();
	await git(['config', '--global', 'user.name', 'Pilot student']);
	await git(['config', '--global', 'user.email', 'student@example.test']);
	await git(['config', '--global', 'protocol.allow', 'never']);
	await git(['config', '--global', 'protocol.file.allow', 'always']);
	await git(['config', '--global', 'url.' + dir + '/.insteadOf', 'https://github.com/pilot/']);
	await git(['init', '--bare', '--initial-branch=main', originRepo]);
	await git(['init', '--initial-branch=main', work]);
	await writeFile(join(work, 'work.txt'), 'On time\n');
	await git(['add', 'work.txt'], work);
	await git(['commit', '-m', 'On time'], work);
	const deadline = await git(['rev-parse', 'HEAD'], work);
	await git(['update-ref', 'refs/heads/' + deadline, deadline], work);
	const bundlePath = join(dir, 'preserved.bundle');
	await git(['bundle', 'create', bundlePath, 'refs/heads/' + deadline], work);
	await git(['checkout', '--orphan', 'replacement'], work);
	await writeFile(join(work, 'work.txt'), 'Replacement history\n');
	await git(['add', 'work.txt'], work);
	await git(['commit', '-m', 'Replacement'], work);
	await git(['push', originRepo, 'HEAD:main'], work);
	const current = await git(['rev-parse', 'HEAD'], work);
	const repos: CloneItem[] = [
		{ student: 'Martin Olsson', folder: 'martin', repositoryId: 11, repositoryUrl: 'https://github.com/pilot/course.git' },
		{ student: 'Frida Öberg', folder: 'frida', repositoryId: null, repositoryUrl: null, unavailable: 'Not started' },
	];
	let bundles = 0;
	let renamedDuringClone = false;
	let metadataRequests = 0;
	const api = createCloneApi(new Set([42]), {
		classes: () => [{ id: 1, slug: 'web', name: 'Web' }],
		assignments: () => [{ id: 9, slug: 'project', name: 'Project' }],
		latestUrl: async (classId, assignmentId, repoId) => {
			assert.equal(classId, 1);
			assert.equal(assignmentId, 9);
			const url = repos.find((repo) => repo.repositoryId === repoId)?.repositoryUrl;
			if (!url) throw new HttpError(409, 'Repository unavailable');
			if (renamedDuringClone && ++metadataRequests === 2) return 'https://github.com/pilot/renamed.git';
			return url;
		},
		manifest: async (classId, assignmentId, mode): Promise<CloneManifest> => ({
			classId, assignmentId, mode, repositories: repos.map((repo) => mode === 'deadline' ? { ...repo, sha: deadline } : repo),
		}),
		bundle: async (assignmentId, repoId, sha, file) => {
			assert.equal(assignmentId, 9);
			assert.equal(repoId, 11);
			assert.equal(sha, deadline);
			bundles++;
			await copyFile(bundlePath, file);
		},
	});
	const server = createServer(async (req, res) => {
		const url = new URL(req.url!, 'http://localhost');
		try {
			if (url.pathname === '/teacher/cli') {
				await api.teacher(req, res, { id: 42, username: 'teacher' }, 'test-csrf');
			} else await api.api(req, res, url);
		} catch (error) { res.writeHead(error instanceof HttpError ? error.status : 500).end(); }
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
	const address = server.address();
	assert(address && typeof address !== 'string');
	const site = 'http://127.0.0.1:' + address.port;
	const tokenUrl = site + '/teacher/cli';
	assert.equal((await fetch(site + '/api/clone/classes')).status, 401);
	assert.equal((await fetch(tokenUrl, { method: 'POST', body: new URLSearchParams({ csrf: 'wrong' }) })).status, 403);
	async function newToken() {
		const res = await fetch(tokenUrl, { method: 'POST', body: new URLSearchParams({ csrf: 'test-csrf' }) });
		return (await res.text()).match(/value="([A-Za-z0-9_-]{43})"/)![1];
	}
	const token = await newToken();
	const clone = (dest: string, extra: string[] = []) => run(process.execPath, [
		cli, 'clone', '--class', 'web', '--assignment', 'project', '--dest', dest, ...extra,
	], { env: { ...env, GITROLL_ORIGIN: site, GITROLL_TOKEN: token } });
	const latest = join(dir, 'Latest versions');
	assert.match((await clone(latest)).stdout, /1 cloned, 0 already present, 1 unavailable/);
	assert.equal(await git(['rev-parse', 'HEAD'], join(latest, 'martin')), current);
	const interrupted = join(dir, 'Interrupted and retried');
	renamedDuringClone = true;
	await assert.rejects(clone(interrupted), (error: { stdout: string }) => /repository moved during cloning/.test(error.stdout));
	await assert.rejects(access(join(interrupted, 'martin')));
	renamedDuringClone = false;
	const interruptedState = new DatabaseSync(join(interrupted, '.gitroll.sqlite'));
	const stage = interruptedState.prepare('SELECT stage FROM checkouts WHERE repository_id=11').get()?.stage;
	interruptedState.close();
	assert.equal(typeof stage, 'string');
	const abandoned = join(interrupted, String(stage));
	await mkdir(abandoned);
	await writeFile(join(abandoned, 'unfinished.bundle'), 'abandoned work');
	const concurrent = await Promise.all([clone(interrupted), clone(interrupted)]);
	assert.equal(concurrent.filter((result) => /1 cloned, 0 already present/.test(result.stdout)).length, 1);
	assert.equal(concurrent.filter((result) => /0 cloned, 1 already present/.test(result.stdout)).length, 1);
	await assert.rejects(access(abandoned));
	await writeFile(join(latest, 'martin', 'work.txt'), 'Grading notes');
	// Simulate interruption after promoting the checkout but before recording completion.
	const latestState = new DatabaseSync(join(latest, '.gitroll.sqlite'));
	latestState.prepare('UPDATE checkouts SET completed=0 WHERE repository_id=11').run();
	latestState.close();
	repos[0].folder = 'martin-o';
	repos.push({ student: 'Martin Wallin', folder: 'martin-w', repositoryId: 12, repositoryUrl: 'https://github.com/pilot/new.git' });
	// The missing remote fails, and can be retried when ready.
	await assert.rejects(clone(latest), (error: { stdout: string }) => /1 already present, 1 unavailable, 1 failed/.test(error.stdout));
	await git(['clone', '--bare', originRepo, join(dir, 'new.git')]);
	assert.match((await clone(latest)).stdout, /1 cloned, 1 already present, 1 unavailable/);
	assert.equal(await readFile(join(latest, 'martin', 'work.txt'), 'utf8'), 'Grading notes');
	await assert.rejects(access(join(latest, 'martin-o')));
	await assert.rejects(clone(latest, ['--at', 'deadline']), /different assignment, Git Rolling site or version mode/);
	assert.equal(bundles, 0);
	repos.pop();
	const atDeadline = join(dir, 'At deadline');
	assert.match((await clone(atDeadline, ['--at', 'deadline'])).stdout, /1 cloned/);
	assert.equal(bundles, 1);
	assert.equal(await git(['rev-parse', 'HEAD'], join(atDeadline, 'martin-o')), deadline);
	assert.equal(await readFile(join(atDeadline, 'martin-o', 'work.txt'), 'utf8'), 'On time\n');
	await assert.rejects(git(['symbolic-ref', '-q', 'HEAD'], join(atDeadline, 'martin-o')));
	assert.match((await clone(atDeadline, ['--at', 'deadline'])).stdout, /1 already present/);
	assert.equal(bundles, 1);
	const conflicts = join(dir, 'Unrelated files');
	await mkdir(join(conflicts, 'martin-o'), { recursive: true });
	await writeFile(join(conflicts, 'martin-o', 'unrelated.txt'), 'Keep this file');
	await assert.rejects(clone(conflicts), (error: {stdout: string}) => /Unrelated directory/.test(error.stdout));
	repos[0].folder = 'martin-revised';
	assert.match((await clone(conflicts)).stdout, /1 cloned/);
	assert.equal(await readFile(join(conflicts, 'martin-o', 'unrelated.txt'), 'utf8'), 'Keep this file');
	assert.equal(await git(['rev-parse', 'HEAD'], join(conflicts, 'martin-revised')), current);
	const occupied = join(dir, 'occupied');
	await writeFile(occupied, 'Keep this file');
	await assert.rejects(clone(join(occupied, 'nested')), /destination or its parent is occupied by a file/);
	assert.equal(await readFile(occupied, 'utf8'), 'Keep this file');
	repos.push({ student:'Unsafe', folder:'../outside', repositoryId:13, repositoryUrl:'https://github.com/pilot/other.git' });
	await assert.rejects(clone(conflicts), (error: {stdout: string}) => /Set a unique folder name/.test(error.stdout));
	await assert.rejects(access(join(dir, 'outside')));
	await newToken();
	assert.equal((await fetch(site + '/api/clone/classes', { headers: { authorization: 'Bearer ' + token } })).status, 401);
});
