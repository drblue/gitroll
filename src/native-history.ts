import type { DatabaseSync } from 'node:sqlite';
import { repositoryArchive, isCommitId } from './native-archive.ts';

export type RepositoryEvidence = {
	repoId: number | null; repoCreatedAt: string | null; defaultBranch: string | null;
	starterSha: string | null; accountId?: number;
};
export type PushEvent = {
	id: number; branch: string; before: string | null; after: string | null;
	pushedAt: string; actorId: number | null; actor: string;
};
export type HistorySource = {
	metadata(repoId: number): Promise<{ name: string; remote: string; branch: string }>;
	token(): Promise<string>;
	events(remoteName: string, has: (id: number) => boolean): AsyncIterable<PushEvent>;
};
export type DeliveredPush = { branch: string; before: string | null; after: string | null; actorId: number | null };
type Observation = { at: string; branch: string; sha: string | null };
export type CurrentEvidence = {
	at: string; branch: string; sha: string | null; repoName: string; branches: number;
	count: number; committedAt: string | null; courseworkMetrics?: 1; studentCoursework?: boolean | null; events: PushEvent[];
};
export type DeadlineEvidence = { state: 'verified' | 'starter'; sha: string; branch: string } |
	{ state: 'pending' | 'none' | 'missing' | 'empty' | 'unknown' };

const iso = (v: unknown) => {
	if (typeof v !== 'string' || !Number.isFinite(Date.parse(v))) throw new Error('Invalid GitHub timestamp');
	return new Date(v).toISOString();
};
function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid GitHub record');
	return value as Record<string, unknown>;
}

export function githubHistorySource(organization: string, installationToken: () => Promise<string>): HistorySource {
	async function api(url: URL) {
		if (url.origin !== 'https://api.github.com') throw new Error('Unexpected GitHub pagination origin');
		const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000), headers: {
			Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + await installationToken(),
			'X-GitHub-Api-Version': '2022-11-28',
		} });
		if (!response.ok) throw new Error('GitHub repository evidence unavailable (' + response.status + ')');
		return response;
	}
	return {
		token: installationToken,
		async metadata(id) {
			const meta = record(await (await api(new URL('https://api.github.com/repositories/' + id))).json());
			const owner = record(meta.owner);
			if (meta.id !== id || meta.private !== true || (meta.visibility !== undefined && meta.visibility !== 'private') || typeof owner.login !== 'string' || owner.login.toLowerCase() !== organization.toLowerCase() ||
				typeof meta.name !== 'string' || !/^[\w.-]+$/.test(meta.name) || typeof meta.default_branch !== 'string')
				throw new Error('The private repository identity could not be verified');
			const name = owner.login + '/' + meta.name;
			return { name, remote: 'https://github.com/' + name + '.git', branch: meta.default_branch };
		},
		async *events(name, has) {
			let url: URL | null = new URL('https://api.github.com/repos/' + name + '/activity?per_page=100&direction=desc');
			const visited = new Set<string>();
			while (url) {
				if (visited.has(url.href)) throw new Error('Invalid GitHub activity pagination');
				visited.add(url.href);
				const response = await api(url);
				const page: unknown = await response.json();
				if (!Array.isArray(page)) throw new Error('Invalid GitHub activity page');
				for (const raw of page) {
					const row = record(raw);
					if (typeof row.ref !== 'string' || !row.ref.startsWith('refs/heads/')) continue;
					if (typeof row.id !== 'number' || !Number.isSafeInteger(row.id)) throw new Error('Invalid activity ID');
					if (has(row.id)) continue;
					const commit = (v: unknown) => {
						if (v == null || v === '0'.repeat(40)) return null;
						if (!isCommitId(v)) throw new Error('Invalid GitHub activity revision');
						return v;
					};
					const actor = record(row.actor ?? row.pusher ?? {});
					yield { id: row.id, branch: row.ref.slice(11), before: commit(row.before), after: commit(row.after),
						pushedAt: iso(row.timestamp ?? row.pushed_at), actorId: typeof actor.id === 'number' ? actor.id : null,
						actor: typeof actor.login === 'string' ? actor.login : 'Unknown actor' };
				}
				const next: string | undefined = response.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
				url = next ? new URL(next) : null;
			}
		},
	};
}

export function historyStore(db: DatabaseSync, dir: string, source: HistorySource) {
	db.exec(`
		CREATE TABLE IF NOT EXISTS history_current (
			repo INTEGER PRIMARY KEY, sample TEXT NOT NULL
		) STRICT;
		CREATE TABLE IF NOT EXISTS history_activity (
			repo INTEGER NOT NULL, id INTEGER NOT NULL, branch TEXT NOT NULL, before_sha TEXT, after_sha TEXT,
			pushed_at TEXT NOT NULL, actor_id INTEGER, actor TEXT NOT NULL, PRIMARY KEY(repo,id)
		) STRICT;
		CREATE TABLE IF NOT EXISTS history_delivered_pushes (
			id TEXT PRIMARY KEY, repo INTEGER NOT NULL, branch TEXT NOT NULL, before_sha TEXT, after_sha TEXT,
			actor_id INTEGER, received_at TEXT NOT NULL, from_at TEXT NOT NULL
		) STRICT;
		CREATE TABLE IF NOT EXISTS history_branch_deliveries (
			id TEXT PRIMARY KEY, repo INTEGER NOT NULL, before_branch TEXT NOT NULL, after_branch TEXT NOT NULL,
			received_at TEXT NOT NULL
		) STRICT;
		CREATE TABLE IF NOT EXISTS history_branch_transitions (
			repo INTEGER NOT NULL, from_at TEXT NOT NULL, until_at TEXT NOT NULL,
			before_branch TEXT NOT NULL, after_branch TEXT NOT NULL, PRIMARY KEY(repo,from_at,until_at)
		) STRICT;
		CREATE INDEX IF NOT EXISTS delivered_pushes_by_repo ON history_delivered_pushes(repo, branch, from_at);
		CREATE INDEX IF NOT EXISTS activity_by_time ON history_activity(repo,pushed_at,id);
		CREATE TABLE IF NOT EXISTS history_samples (
			repo INTEGER NOT NULL, at TEXT NOT NULL, branch TEXT NOT NULL, sha TEXT, PRIMARY KEY(repo,at)
		) STRICT;
		CREATE TABLE IF NOT EXISTS history_branch_gaps (
			repo INTEGER NOT NULL, from_at TEXT NOT NULL, until_at TEXT NOT NULL, PRIMARY KEY(repo,from_at,until_at)
		) STRICT;
	`);
	const activity = db.prepare('SELECT id, branch, before_sha AS before, after_sha AS after, pushed_at AS pushedAt, actor_id AS actorId, actor FROM history_activity WHERE repo=? ORDER BY pushed_at,id');
	const known = db.prepare('SELECT 1 FROM history_activity WHERE repo=? AND id=?');
	const save = db.prepare('INSERT OR IGNORE INTO history_activity VALUES (?,?,?,?,?,?,?,?)');
	const last = db.prepare('SELECT at,branch,sha FROM history_samples WHERE repo=? ORDER BY at DESC LIMIT 1');
	const gap = db.prepare('INSERT OR IGNORE INTO history_branch_gaps VALUES (?,?,?)');
	const unmatchedTransition = `
		(SELECT count(*) FROM history_delivered_pushes prior
			WHERE prior.repo=h.repo AND prior.branch=h.branch AND prior.before_sha IS h.before_sha
			AND prior.after_sha IS h.after_sha AND prior.actor_id IS h.actor_id AND prior.received_at<=h.received_at)
			> (SELECT count(*) FROM history_activity a
			WHERE a.repo=h.repo AND a.branch=h.branch AND a.before_sha IS h.before_sha
			AND a.after_sha IS h.after_sha AND (h.actor_id IS NULL OR a.actor_id=h.actor_id)
			AND a.pushed_at<=h.received_at)`;
	const unmatchedPushes = db.prepare(`
		SELECT 1 FROM history_delivered_pushes h
		WHERE h.repo=? AND h.branch=? AND h.from_at<?
		AND NOT EXISTS(SELECT 1 FROM history_samples s WHERE s.repo=h.repo AND s.at>=h.received_at AND s.at<=?)
		AND ${unmatchedTransition} LIMIT 1`);
	const anyUnmatchedPush = db.prepare(`SELECT 1 FROM history_delivered_pushes h WHERE h.repo=? AND ${unmatchedTransition} LIMIT 1`);
	const unmatchedStudentPush = db.prepare(`
		SELECT 1 FROM history_delivered_pushes h
		WHERE h.repo=? AND h.actor_id=? AND h.after_sha IS NOT NULL AND h.after_sha IS NOT h.before_sha AND ${unmatchedTransition}
		LIMIT 1`);
	const reads = new Map<number, Promise<CurrentEvidence>>();
	function invalidateBranch(repo: number, from: string, until: string) { gap.run(repo, from, until); }
	async function sync(a: RepositoryEvidence) {
		const id = a.repoId;
		if (!id) throw new Error('Provisioning is incomplete');
		const previous = last.get(id) as Observation | undefined;
		const repo = await source.metadata(id);
		const token = await source.token();
		const archive = repositoryArchive(dir, id);
		await archive.initialize();
		const { heads, defaultBranch } = await archive.heads(repo.remote, token);
		const branch = defaultBranch ?? repo.branch;
		const at = new Date().toISOString();
		const sha = heads.get(branch) ?? null;
		const events: PushEvent[] = [];
		for await (const event of source.events(repo.name, (eventId) => !!known.get(id,eventId))) events.push(event);
		// Persist a page sequence as one unit so an interrupted download cannot advance pagination.
		db.exec('BEGIN IMMEDIATE');
		try {
			for (const e of events) save.run(id,e.id,e.branch,e.before,e.after,e.pushedAt,e.actorId,e.actor);
			db.exec('COMMIT');
		} catch (e) { db.exec('ROLLBACK'); throw e; }
		const history = activity.all(id) as PushEvent[];
		const ids = new Set<string>(sha ? [sha] : []);
		if (a.starterSha) ids.add(a.starterSha);
		for (const event of history) {
			if (event.before) ids.add(event.before);
			if (event.after) ids.add(event.after);
		}
		await archive.preserve(repo.remote, token, ids);
		const metrics = sha ? await archive.metrics(sha,a.starterSha) : { count: 0, committedAt: null };
		let studentCoursework = cached(id)?.studentCoursework === true;
		let unknownCoursework = false;
		const earlierHeads = new Map<string,string>();
		for (const event of history) {
			if (studentCoursework || event.pushedAt > at) break;
			if (a.accountId && event.actorId === a.accountId && event.after && event.after !== event.before) {
				// Exclude the starter and code already present on any previously observed branch.
				const exclusions = [...new Set([a.starterSha, event.before, ...earlierHeads.values()].filter(isCommitId))];
				try {
					studentCoursework = await archive.addsCoursework(event.after, exclusions);
				} catch {
					unknownCoursework = true;
				}
				if (studentCoursework) break;
			}
			if (event.after) earlierHeads.set(event.branch, event.after);
		}
		const anchorBranch = previous?.branch ?? a.defaultBranch;
		if (anchorBranch && anchorBranch !== branch) {
			const from = previous?.at ?? a.repoCreatedAt ?? earliestObservation;
			invalidateBranch(id, from, at);
			db.prepare('INSERT OR IGNORE INTO history_branch_transitions VALUES (?,?,?,?,?)')
				.run(id,from,at,anchorBranch,branch);
		}
		db.prepare('INSERT OR REPLACE INTO history_samples VALUES (?,?,?,?)').run(id, at, branch, sha);
		const sample = { at, branch, sha, repoName: repo.name, branches: heads.size, courseworkMetrics: 1 as const, studentCoursework: !studentCoursework && unknownCoursework ? null : studentCoursework, ...metrics };
		db.prepare('INSERT OR REPLACE INTO history_current VALUES (?,?)').run(id,JSON.stringify(sample));
		return { ...sample, events: history };
	}
	function cached(repoId: number): CurrentEvidence | undefined {
		const row = db.prepare('SELECT sample FROM history_current WHERE repo=?').get(repoId);
		if (row) return { ...JSON.parse(String(row.sample)), events: activity.all(repoId) };
	}
	function current(a: RepositoryEvidence, force = false) {
		if (!a.repoId) return Promise.reject(new Error('Provisioning is incomplete'));
		const id = a.repoId;
		const pending = reads.get(id);
		if (pending) return pending;
		const prior = cached(id);
		if (!force && prior && Date.now() - Date.parse(prior.at) < 30_000) return Promise.resolve(prior);
		const result = sync(a).finally(() => reads.delete(id));
		reads.set(id,result);
		return result;
	}

	async function deadline(a: RepositoryEvidence, cutoff: string | null, state: CurrentEvidence): Promise<DeadlineEvidence> {
		if (!cutoff) return { state: 'none' };
		const time = iso(cutoff);
		if (Date.parse(time) > Date.now()) return { state: 'pending' };
		if (a.repoCreatedAt && iso(a.repoCreatedAt) > time) return { state: 'missing' };
		if (time > state.at || !a.repoId || !a.repoCreatedAt || !a.defaultBranch) return { state: 'unknown' };
		if (db.prepare('SELECT 1 FROM history_branch_gaps WHERE repo=? AND from_at<? AND until_at>?').get(a.repoId,time,time))
			return { state: 'unknown' };
		const obs = db.prepare('SELECT at,branch,sha FROM history_samples WHERE repo=? AND at>=? AND at<=? ORDER BY at LIMIT 1').get(a.repoId,time,state.at) as Observation | undefined;
		if (!obs) return { state: 'unknown' };
		const branch = obs.branch;
		// A delayed edit can span an older cutoff even if the most recent sample
		// shows the original branch. Reconcile against observed changes of direction.
		const unmatchedEdit = db.prepare(`
			SELECT 1 FROM history_branch_deliveries d
			WHERE d.repo=?
			AND NOT EXISTS(SELECT 1 FROM history_samples s WHERE s.repo=d.repo AND s.at>=d.received_at AND s.at<=?)
			AND (SELECT count(*) FROM history_branch_deliveries prior
				WHERE prior.repo=d.repo AND prior.before_branch=d.before_branch AND prior.after_branch=d.after_branch
				AND prior.received_at<=d.received_at)
				> (SELECT count(*) FROM history_branch_transitions t
				WHERE t.repo=d.repo AND t.before_branch=d.before_branch AND t.after_branch=d.after_branch
				AND t.from_at<=d.received_at AND t.until_at<=?)
			LIMIT 1
		`).get(a.repoId,time,state.at);
		if (unmatchedEdit) return { state: 'unknown' };
		// A delivery identifies a transition but its receipt time does not establish
		// the GitHub push time. Wait for matching activity before verifying the cutoff.
		if (unmatchedPushes.get(a.repoId,branch,time,time)) return { state: 'unknown' };
		let tip = obs.sha;
		const later = state.events.filter(e => e.branch === branch && e.pushedAt > time && e.pushedAt <= obs.at).reverse();
		for (const e of later) {
			if (e.after !== tip) return { state: 'unknown' };
			tip = e.before;
		}
		// Cross-check the rewind against all known transitions from an earlier observation
		// or the provisioning baseline. A truncated or delayed activity page can leave
		// the current tip available before the transition chain is complete.
		const anchor = db.prepare('SELECT at,branch,sha FROM history_samples WHERE repo=? AND branch=? AND at<=? ORDER BY at DESC LIMIT 1')
			.get(a.repoId,branch,time) as Observation | undefined;
		const branchGap = db.prepare('SELECT 1 FROM history_branch_gaps WHERE repo=? AND until_at>? AND until_at<=? LIMIT 1');
		const baseline = anchor?.at ?? iso(a.repoCreatedAt);
		if (!anchor && a.defaultBranch !== branch) return { state: 'unknown' };
		if (branchGap.get(a.repoId,baseline,time)) return { state: 'unknown' };
		let expected = anchor ? anchor.sha : a.starterSha;
		for (const event of state.events) {
			if (event.branch !== branch || event.pushedAt > time) continue;
			if (anchor ? event.pushedAt <= baseline : event.pushedAt < new Date(Math.floor(Date.parse(baseline) / 1000) * 1000).toISOString()) continue;
			if (!anchor && event.before === null && event.after === a.starterSha && expected === a.starterSha) continue;
			if (event.before !== expected) return { state: 'unknown' };
			expected = event.after;
		}
		if (tip !== expected) return { state: 'unknown' };
		if (!tip) return { state: 'empty' };
		if (!await repositoryArchive(dir,a.repoId).has(tip)) return { state: 'unknown' };
		return { state: tip === a.starterSha ? 'starter' : 'verified', sha: tip, branch };
	}

	return {
		current, cached, deadline,
		hasUnmatchedPush(id: number) { return !!anyUnmatchedPush.get(id); },
		hasUnmatchedStudentPush(id: number, accountId: number) { return !!unmatchedStudentPush.get(id,accountId); },
		async retainDelivery(a: RepositoryEvidence, commits: string[]) {
			if (!a.repoId || !commits.length) return true;
			const repo = await source.metadata(a.repoId);
			const archive = repositoryArchive(dir,a.repoId);
			await archive.initialize();
			await archive.preserve(repo.remote,await source.token(),commits);
			for (const sha of new Set(commits)) if (!await archive.has(sha)) return false;
			return true;
		},
		noteDelivery(a: RepositoryEvidence, deliveryId: string, receivedAt: string, push: DeliveredPush) {
			if (!a.repoId) return;
			db.prepare('INSERT OR IGNORE INTO history_delivered_pushes VALUES (?,?,?,?,?,?,?,?)')
				.run(deliveryId,a.repoId,push.branch,push.before,push.after,push.actorId,receivedAt,a.repoCreatedAt ?? earliestObservation);
		},
		noteBranchEdit(a: RepositoryEvidence, deliveryId: string, receivedAt: string, before: string, after: string) {
			if (!a.repoId) return;
			db.prepare('INSERT OR IGNORE INTO history_branch_deliveries VALUES (?,?,?,?,?)')
				.run(deliveryId,a.repoId,before,after,receivedAt);
		},
		archive(id: number) { return repositoryArchive(dir,id); },
	};
}
const earliestObservation = '1970-01-01T00:00:00.000Z';
