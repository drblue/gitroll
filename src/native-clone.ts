import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Account } from './github.ts';
import { csrfInput, escapeHtml as h, HttpError, page, positiveId, readForm } from './http.ts';
import { folderNames } from './folder-names.ts';
import type { classStore } from './database.ts';
import type { rosterStore } from './roster.ts';
import type { NativeAssignments } from './native-assignments.ts';

export type CloneMode = 'latest' | 'deadline';
export type CloneChoice = { id: number; slug: string; name: string };
export type CloneItem = {
	student: string;
	folder: string | null;
	repositoryId: number | null;
	repositoryUrl: string | null;
	sha?: string;
	unavailable?: string;
};
export type CloneManifest = { assignmentId: number; classId: number; mode: CloneMode; repositories: CloneItem[] };

type DeadlineSource = {
	repositoryUrl(repoId: number): Promise<string>;
	deadline(assignmentId: number, repoId: number): Promise<{ sha: string } | { reason: string }>;
	bundle(assignmentId: number, repoId: number, sha: string, outputPath: string): Promise<void>;
};

export function createCloneSource(
	classes: ReturnType<typeof classStore>, roster: ReturnType<typeof rosterStore>,
	assignments: NativeAssignments, history: DeadlineSource,
) {
	return {
		classes: (): CloneChoice[] => classes.list().map(({ id, slug, name }) => ({ id, slug, name })),
		assignments: (classId: number): CloneChoice[] =>
			assignments.list(classId).map(({ id, slug, title }) => ({ id, slug, name: title })),
		async latestUrl(classId: number, assignmentId: number, repoId: number) {
			if (!assignments.find(classId, assignmentId)) throw new HttpError(404, 'Assignment not found.');
			const acceptance = assignments.acceptances(assignmentId).find((entry) => entry.repoId === repoId);
			const entry = acceptance && roster.entries(classId).find((entry) => entry.id === acceptance.rosterId);
			if (!acceptance || !entry?.account || entry.account.id !== acceptance.accountId ||
				acceptance.status === 'failed' || acceptance.status === 'provisioning') {
				throw new HttpError(409, 'Repository access requires teacher review.');
			}
			try { return await history.repositoryUrl(repoId); }
			catch { throw new HttpError(409, 'The recorded private GitHub repository could not be verified.'); }
		},
		async manifest(classId: number, assignmentId: number, mode: CloneMode): Promise<CloneManifest> {
			if (!assignments.find(classId, assignmentId)) throw new HttpError(404, 'Assignment not found.');
			const entries = roster.entries(classId);
			const folders = folderNames(entries);
			const accepted = new Map(assignments.acceptances(assignmentId).map((a) => [a.rosterId, a]));
			const repositories: CloneItem[] = [];
			for (const entry of entries) {
				const acceptance = accepted.get(entry.id);
				accepted.delete(entry.id);
				const item: CloneItem = {
					student: entry.displayName, folder: folders.get(entry.id) ?? null,
					repositoryId: acceptance?.repoId ?? null, repositoryUrl: null,
				};
				repositories.push(item);
				if (!acceptance) item.unavailable = 'Not started';
				else if (!entry.account || entry.account.id !== acceptance.accountId) item.unavailable = 'Account link requires teacher review';
				else if (!acceptance.repoId || acceptance.status === 'failed' || acceptance.status === 'provisioning') item.unavailable = 'Repository provisioning incomplete';
				else if (mode === 'deadline') {
					try {
						const revision = await history.deadline(assignmentId, acceptance.repoId);
						if ('sha' in revision) item.sha = revision.sha;
						else item.unavailable = revision.reason;
					} catch { item.unavailable = 'Deadline revision could not be verified'; }
					if (item.sha) item.repositoryUrl = await history.repositoryUrl(acceptance.repoId).catch(() => null);
				}
			}
			for (const acceptance of accepted.values()) repositories.push({
				student: acceptance.username, folder: null, repositoryId: acceptance.repoId, repositoryUrl: null,
				unavailable: 'Roster entry removed; teacher review required',
			});
			return { classId, assignmentId, mode, repositories };
		},
		bundle: history.bundle.bind(history),
	};
}

type CloneSource = ReturnType<typeof createCloneSource>;

function json(response: ServerResponse, status: number, body: unknown) {
	response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
	response.end(JSON.stringify(body));
}

export function createCloneApi(teacherIds: ReadonlySet<number>, source: CloneSource) {
	// The grant lasts for a grading session. Restarts and re-issuance invalidate it.
	const grants = new Map<number, { digest: string; expires: number }>();
	const digest = (token: string) => createHash('sha256').update(token).digest('hex');
	return {
		async teacher(request: IncomingMessage, response: ServerResponse, account: Account, csrf: string) {
			if (!teacherIds.has(account.id)) throw new HttpError(403, 'Teacher access required.');
			let token = '';
			if (request.method === 'POST') {
				await readForm(request, csrf);
				token = randomBytes(32).toString('base64url');
				grants.set(account.id, { digest: digest(token), expires: Date.now() + 8 * 60 * 60 * 1000 });
			} else if (request.method !== 'GET') throw new HttpError(405, 'Method not allowed.');
			return page(response, 200, 'Clone coursework', `<section class="panel">
				<h2>CLI access</h2>
				<p>Set GITROLL_ORIGIN to this site's origin and GITROLL_TOKEN to a teacher token. Run <code>gitroll clone</code> to select a class and assignment.</p>
				<p>This token grants read access to class rosters and deadline downloads for eight hours. Creating another token replaces your previous one.</p>
				${token ? `<label>CLI token<input readonly spellcheck="false" value="${h(token)}"></label>` : ''}
				<form method="post" action="/teacher/cli">${csrfInput(csrf)}<button>Create CLI token</button></form>
			</section>`, { account: account.username, csrf });
		},
		async api(request: IncomingMessage, response: ServerResponse, url: URL) {
			const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '');
			const key = bearer && digest(bearer[1]);
			const authorized = key && [...grants].some(([id, g]) =>
				g.expires > Date.now() && g.digest === key && teacherIds.has(id));
			if (!authorized) return json(response, 401, { error: 'Create a current teacher token at /teacher/cli.' });
			if (request.method !== 'GET') return json(response, 405, { error: 'GET required.' });
			if (url.pathname === '/api/clone/classes') return json(response, 200, source.classes());
			const repository = /^\/api\/clone\/classes\/(\d+)\/assignments\/(\d+)\/repositories\/(\d+)$/.exec(url.pathname);
			if (repository) {
				try {
					const url = await source.latestUrl(positiveId(repository[1]), positiveId(repository[2]), positiveId(repository[3]));
					return json(response, 200, { url });
				} catch (error) {
					if (!(error instanceof HttpError)) throw error;
					return json(response, error.status, { error: error.message });
				}
			}
			const collection = /^\/api\/clone\/classes\/(\d+)\/assignments(?:\/(\d+))?$/.exec(url.pathname);
			if (collection) {
				const classId = positiveId(collection[1]);
				if (!collection[2]) return json(response, 200, source.assignments(classId));
				const mode = url.searchParams.get('at') ?? 'latest';
				if (mode !== 'latest' && mode !== 'deadline') return json(response, 400, { error: 'Choose latest or deadline.' });
				return json(response, 200, await source.manifest(classId, positiveId(collection[2]), mode));
			}
			const bundle = /^\/api\/clone\/bundles\/(\d+)\/(\d+)\/([a-f0-9]{40})$/.exec(url.pathname);
			if (bundle) {
				const dir = await mkdtemp(join(tmpdir(), 'gitroll-download-'));
				const file = join(dir, 'deadline.bundle');
				try {
					await source.bundle(positiveId(bundle[1]), positiveId(bundle[2]), bundle[3], file);
					response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': (await stat(file)).size });
					await pipeline(createReadStream(file), response);
				} finally { await rm(dir, { recursive: true, force: true }); }
				return;
			}
			return json(response, 404, { error: 'Clone API endpoint not found.' });
		},
	};
}
