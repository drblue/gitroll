import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import type { CloneItem, CloneManifest } from './native-clone.ts';
import { safeFolder } from './folder-names.ts';

type CloneAccess = {
	latestUrl(repoId: number): Promise<string>;
	download(assignmentId: number, repoId: number, sha: string, path: string): Promise<void>;
};
export type CloneOutcome = { category: 'cloned' | 'present' | 'unavailable' | 'failed'; student: string; detail: string };

export class DestinationMismatch extends Error {}

async function fileState(path: string) {
	try { return await lstat(path); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
}

async function git(args: string[], cwd: string) {
	const env = { ...process.env };
	delete env.GITROLL_TOKEN;
	if (!process.stdin.isTTY) env.GIT_TERMINAL_PROMPT = '0';
	return await new Promise<string>((resolve, reject) => {
		const child = spawn('git', args, { cwd, env, stdio: ['inherit', 'pipe', 'pipe'] });
		let stdout = '';
		let stderr = '';
		child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout = (stdout + chunk).slice(-8192); });
		child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-8192); });
		child.on('error', reject);
		child.on('close', (code) => code === 0 ? resolve(stdout.trim()) : reject(new Error(stderr.trim() || 'Git failed.')));
	});
}

async function lock(db: DatabaseSync) {
	while (true) {
		try { db.exec('BEGIN IMMEDIATE'); return; }
		catch (error) {
			if (!(error instanceof Error) || !('errcode' in error) || error.errcode !== 5) throw error;
			await delay(100);
		}
	}
}

async function transaction<T>(db: DatabaseSync, run: () => T | Promise<T>) {
	await lock(db);
	try {
		const result = await run();
		db.exec('COMMIT');
		return result;
	} catch (error) { db.exec('ROLLBACK'); throw error; }
}

type Reservation = { folder: string; stage: string; completed: number };
function reservation(db: DatabaseSync, repositoryId: number) {
	const stored = db.prepare('SELECT folder, stage, completed FROM checkouts WHERE repository_id = ?').get(repositoryId) as Reservation | undefined;
	if (stored && (!safeFolder(stored.folder) || !/^\.gitroll-stage-[a-f0-9-]{36}$/.test(stored.stage))) {
		throw new Error('Invalid destination record.');
	}
	return stored;
}

async function isCheckout(checkout: string, repoId: number) {
	const gitDir = join(checkout, '.git');
	const marker = join(gitDir, 'gitroll-id');
	return (await fileState(checkout))?.isDirectory() && (await fileState(gitDir))?.isDirectory() &&
		(await fileState(marker))?.isFile() && await readFile(marker, 'utf8') === String(repoId);
}

function githubUrl(url: string | null) {
	if (typeof url !== 'string' || !/^https:\/\/github\.com\/[a-zA-Z\d-]+\/[a-zA-Z\d_.-]+\.git$/.test(url)) {
		throw new Error('Invalid GitHub repository URL.');
	}
	return url;
}

async function cloneOne(
	db: DatabaseSync, dir: string, item: CloneItem, manifest: CloneManifest, access: CloneAccess,
): Promise<Omit<CloneOutcome, 'student'>> {
	const repoId = item.repositoryId;
	if (repoId === null) return { category: 'unavailable', detail: item.unavailable ?? 'No repository' };
	if (!Number.isSafeInteger(repoId) || repoId <= 0) throw new Error('Invalid repository ID.');
	await transaction(db, async () => {
		const previous = reservation(db, repoId);
		if (item.unavailable || previous?.completed || (previous && await isCheckout(join(dir, previous.folder), repoId))) return;
		const proposal = item.folder;
		if (!proposal || !safeFolder(proposal)) throw new Error('Set a unique folder name on the class roster.');
		if (previous?.folder === proposal) return;
		if (db.prepare('SELECT 1 FROM checkouts WHERE folder = ?').get(proposal)) {
			throw new Error(`Folder "${proposal}" belongs to another repository in this destination.`);
		}
		db.prepare(`INSERT INTO checkouts(repository_id, folder, stage) VALUES (?,?,?)
			ON CONFLICT(repository_id) DO UPDATE SET folder=excluded.folder`).run(repoId, proposal, '.gitroll-stage-' + randomUUID());
	});
	// A crash releases this SQLite lock. The committed reservation survives a crash between rename and commit.
	return await transaction(db, async () => {
		const stored = reservation(db, repoId);
		if (!stored) return { category: 'unavailable', detail: item.unavailable ?? 'No repository' };
		const { folder, stage } = stored;
		const checkout = join(dir, folder);
		const scratch = join(dir, stage);
		const existing = await fileState(checkout);
		if (existing) {
			if (!await isCheckout(checkout, repoId)) {
				throw new Error(`Unrelated directory or file at "${folder}". Choose another destination or move the conflict.`);
			}
			db.prepare('UPDATE checkouts SET completed=1 WHERE repository_id=?').run(repoId);
			return { category: 'present', detail: folder };
		}
		if (item.unavailable) return { category: 'unavailable', detail: item.unavailable };
		// Only this reserved scratch directory is ever removed. A checkout becomes visible after Git succeeds.
		await rm(scratch, { recursive: true, force: true });
		await mkdir(scratch, { mode: 0o700 });
		try {
			// A Git child left running after interruption cannot write to the next attempt's paths.
			const attempt = await mkdtemp(join(scratch, 'attempt-'));
			const tempCheckout = join(attempt, 'work');
			if (manifest.mode === 'latest') {
				const url = githubUrl(await access.latestUrl(repoId));
				await git(['-c', 'http.followRedirects=false', 'clone', '--no-checkout', '--', url, tempCheckout], attempt);
				if (await access.latestUrl(repoId) !== url) throw new Error('The GitHub repository moved during cloning. Retry to use its current address.');
				await git(['reset', '--hard'], tempCheckout);
			} else {
				const sha = item.sha;
				if (!sha || !/^[a-f0-9]{40}$/.test(sha)) throw new Error('Invalid deadline revision.');
				const bundle = join(attempt, 'revision.bundle');
				await access.download(manifest.assignmentId, repoId, sha, bundle);
				await git(['init', '--quiet', tempCheckout], attempt);
				await git(['fetch', '--no-tags', '--', bundle, 'refs/heads/' + sha], tempCheckout);
				const fetched = await git(['rev-parse', 'FETCH_HEAD^{commit}'], tempCheckout);
				if (fetched !== sha) throw new Error('Deadline download did not match the verified revision.');
				await git(['checkout', '--detach', sha], tempCheckout);
				if (item.repositoryUrl) await git(['remote', 'add', 'origin', githubUrl(item.repositoryUrl)], tempCheckout);
			}
			await writeFile(join(tempCheckout, '.git', 'gitroll-id'), String(repoId), { flag: 'wx' });
			if (await fileState(checkout)) throw new Error(`Folder "${folder}" was created during cloning.`);
			await rename(tempCheckout, checkout);
		} finally { await rm(scratch, { recursive: true, force: true }); }
		db.prepare('UPDATE checkouts SET completed=1 WHERE repository_id=?').run(repoId);
		return { category: 'cloned', detail: folder };
	});
}

export async function cloneWorkspace(
	destination: string, origin: string, manifest: CloneManifest, access: CloneAccess,
	report: (result: CloneOutcome) => void = () => {},
) {
	const dir = resolve(destination);
	try { await mkdir(dir, { recursive: true }); }
	catch (error) {
		if (!['EEXIST', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
		throw new DestinationMismatch('The destination or its parent is occupied by a file. Choose another destination.');
	}
	if (!(await lstat(dir)).isDirectory()) throw new DestinationMismatch('The destination is a symbolic link. Choose another directory.');
	const statePath = join(dir, '.gitroll.sqlite');
	const existing = await fileState(statePath);
	if (existing && !existing.isFile()) throw new Error('Invalid destination metadata.');
	const db = new DatabaseSync(statePath);
	try {
		await transaction(db, () => {
			db.exec(`
			CREATE TABLE IF NOT EXISTS destination (
				id INTEGER PRIMARY KEY CHECK(id = 1), origin TEXT NOT NULL, class_id INTEGER NOT NULL,
				assignment_id INTEGER NOT NULL, mode TEXT NOT NULL
			) STRICT;
			CREATE TABLE IF NOT EXISTS checkouts (
				repository_id INTEGER PRIMARY KEY, folder TEXT NOT NULL UNIQUE, stage TEXT NOT NULL UNIQUE, completed INTEGER NOT NULL DEFAULT 0
			) STRICT;`);
			const { classId, assignmentId, mode } = manifest;
			db.prepare('INSERT OR IGNORE INTO destination VALUES (1,?,?,?,?)').run(origin, classId, assignmentId, mode);
			if (!db.prepare('SELECT 1 FROM destination WHERE origin=? AND class_id=? AND assignment_id=? AND mode=?')
				.get(origin, classId, assignmentId, mode)) {
				throw new DestinationMismatch('This directory belongs to a different assignment, Git Rolling site or version mode. Choose another destination.');
			}
		});
		const outcomes: CloneOutcome[] = [];
		for (const item of manifest.repositories) {
			let outcome: Omit<CloneOutcome, 'student'>;
			try { outcome = await cloneOne(db, dir, item, manifest, access); }
			catch (error) { outcome = { category: 'failed', detail: error instanceof Error ? error.message : 'Clone failed.' }; }
			const result = { ...outcome, student: item.student };
			outcomes.push(result);
			report(result);
		}
		return outcomes;
	} finally { db.close(); }
}
