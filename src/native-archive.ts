import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export const isCommitId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value);

export function repositoryArchive(root: string, repoId: number) {
	if (!Number.isSafeInteger(repoId) || repoId < 1) throw new Error('Invalid repository ID');
	const dir = join(root, String(repoId));
	async function git(args: string[], token?: string, maxBuffer = 8 * 1024 * 1024) {
		const env: NodeJS.ProcessEnv = {
			...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1',
			GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1',
		};
		if (token) {
			env.GIT_CONFIG_COUNT = '1';
			env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraHeader';
			env.GIT_CONFIG_VALUE_0 = 'Authorization: Basic ' + Buffer.from('x-access-token:' + token).toString('base64');
		}
		try {
			const { stdout } = await exec('git', ['-c', 'http.followRedirects=false', '-C', dir, ...args], {
				env, timeout: 120_000, maxBuffer, encoding: 'utf8',
			});
			return stdout;
		} catch {
			throw new Error('Could not read or preserve Git repository evidence.');
		}
	}

	return {
		async initialize() {
			await mkdir(dir, { recursive: true, mode: 0o700 });
			await git(['init', '--bare', '--quiet']);
		},
		async heads(remote: string, token: string) {
			const output = await git(['ls-remote', '--symref', remote, 'HEAD', 'refs/heads/*'], token);
			const heads = new Map<string, string>();
			let defaultBranch: string | undefined;
			let defaultSha: string | undefined;
			for (const line of output.trim().split('\n').filter(Boolean)) {
				const [value, ref] = line.split('\t');
				if (ref === 'HEAD') {
					if (value.startsWith('ref: refs/heads/')) defaultBranch = value.slice(16);
					else if (isCommitId(value)) defaultSha = value;
					else throw new Error('Unexpected remote HEAD.');
					continue;
				}
				if (!isCommitId(value) || !ref?.startsWith('refs/heads/')) throw new Error('Unexpected remote branch.');
				heads.set(ref.slice(11), value);
			}
			if (defaultBranch && heads.get(defaultBranch) !== defaultSha) throw new Error('Inconsistent remote HEAD.');
			return { heads, defaultBranch };
		},
		async preserve(remote: string, token: string, ids: Iterable<string>) {
			const wanted = [...new Set(ids)];
			if (wanted.some((sha) => !isCommitId(sha))) throw new Error('Invalid commit ID');
			const refs = new Set((await git(['for-each-ref', '--format=%(objectname)', 'refs/heads'])).trim().split('\n'));
			const missing = wanted.filter((sha) => !refs.has(sha));
			for (let i = 0; i < missing.length; i += 64) {
				const batch = missing.slice(i, i + 64);
				const refspec = (sha: string) => sha + ':refs/heads/' + sha;
				try {
					await git(['fetch', '--no-tags', '--quiet', remote, ...batch.map(refspec)], token);
				} catch {
					// An unreachable old tip must not prevent retention of the other objects.
					for (const sha of batch) {
						try { await git(['fetch', '--no-tags', '--quiet', remote, refspec(sha)], token); } catch { /* remains unverified */ }
					}
				}
			}
		},
		async has(sha: string) {
			if (!isCommitId(sha)) return false;
			try { return (await git(['rev-parse', '--verify', 'refs/heads/' + sha + '^{commit}'])).trim() === sha; }
			catch { return false; }
		},
		async metrics(sha: string, starter: string | null) {
			if (!isCommitId(sha)) throw new Error('Invalid commit ID');
			const revisions = starter && isCommitId(starter) ? [sha, '^' + starter] : [sha];
			const [count, date] = await Promise.all([
				git(['rev-list', '--count', ...revisions]), git(['show', '-s', '--format=%cI', sha]),
			]);
			const total = Number(count.trim());
			return { count: total, committedAt: total ? date.trim() : null };
		},
		async addsCoursework(sha: string, exclusions: string[]) {
			if (!isCommitId(sha) || exclusions.some(commit => !isCommitId(commit))) throw new Error('Invalid commit ID');
			return !!(await git(['rev-list', '--max-count=1', sha, ...exclusions.map(commit => '^' + commit)])).trim();
		},
		async bundle(sha: string, output: string) {
			if (!isCommitId(sha)) throw new Error('Invalid commit ID');
			await git(['bundle', 'create', output, 'refs/heads/' + sha]);
		},
		async browse(sha: string, path: string) {
			if (!isCommitId(sha) || path.includes('\0') || path.length > 4096 || path.split('/').some((s) => s === '.' || s === '..'))
				throw new Error('Invalid revision path');
			const object = sha + ':' + path;
			const type = (await git(['cat-file', '-t', object])).trim();
			if (type === 'tree') {
				const output = await git(['ls-tree', '-z', object]);
				const entries = output.split('\0').filter(Boolean).map((item) => {
					const tab = item.indexOf('\t');
					const [mode, kind] = item.slice(0, tab).split(' ');
					return { name: item.slice(tab + 1), type: kind, mode };
				});
				return { entries };
			}
			if (type !== 'blob') return { note: 'This entry references another repository.' };
			if (Number(await git(['cat-file', '-s', object])) > 256 * 1024) return { note: 'File exceeds the browser preview limit. Use the deadline clone to inspect it.' };
			const content = await git(['cat-file', 'blob', object]);
			return content.includes('\0') ? { note: 'Binary file. Use the deadline clone to inspect it.' } : { content };
		},
	};
}
