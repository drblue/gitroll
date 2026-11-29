import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { GitHubError, type Account, type NativeGitHub } from './github.ts';
import { csrfInput, escapeHtml as h, HttpError } from './http.ts';
import { nativeRepositoryClient, RepositoryCreateRejected } from './native-github.ts';
import { deadlineFields, formatDeadline } from './deadlines.ts';

export type NativeAssignment = {
	id: number;
	classId: number;
	title: string;
	slug: string;
	template: string | null;
	deadline: string | null;
	lockedAt: string | null;
	sourceSha: string | null;
};

export type NativeAcceptance = {
	assignmentId: number;
	rosterId: number;
	accountId: number;
	username: string;
	startedAt: string;
	repoName: string;
	repoId: number | null;
	repoCreatedAt: string | null;
	defaultBranch: string | null;
	starterSha: string | null;
	status: 'provisioning' | 'pending' | 'ready' | 'failed';
	error: string | null;
};

export type SetupStep = 1 | 2 | 3 | 4;

type AssignmentInput = Pick<NativeAssignment, 'title' | 'slug' | 'template' | 'deadline'>;
type InternalAssignment = NativeAssignment & {
	starterId: number | null;
	starterKey: string;
	starterTree: string | null;
};
type Trial = { name: string; marker: string; repoId: number | null };

const assignmentColumns = `id, class_id AS classId, title, slug, template, deadline, locked_at AS lockedAt,
	source_sha AS sourceSha, starter_key AS starterKey, starter_tree AS starterTree, starter_id AS starterId`;
const acceptanceColumns = `assignment_id AS assignmentId, roster_id AS rosterId, account_id AS accountId,
	username, started_at AS startedAt, repo_name AS repoName, repo_id AS repoId, repo_created_at AS repoCreatedAt,
	default_branch AS defaultBranch, starter_sha AS starterSha, status, error`;

function templateName(input: string | null) {
	const raw = input?.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '');
	if (!raw) return null;
	if (!/^[\w.-]+\/[\w.-]+$/.test(raw) || raw.split('/').some((part) => part === '.' || part === '..')) {
		throw new HttpError(400, 'Enter a GitHub template as owner/name.');
	}
	return raw;
}

function actionable(error: unknown): HttpError {
	if (error instanceof HttpError) return error;
	if (error instanceof GitHubError && error.status) {
		return new HttpError(502, `GitHub returned HTTP ${error.status}. Check installation access, permissions and repository settings, then retry.`);
	}
	return new HttpError(502, 'GitHub could not confirm the operation. Check installation access, then retry.');
}

export function createNativeAssignments(db: DatabaseSync, github: NativeGitHub | undefined, organization: string, teacherIds: ReadonlySet<number> = new Set()) {
	db.exec(`
		CREATE TABLE IF NOT EXISTS native_assignments (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			class_id INTEGER NOT NULL REFERENCES classes(id),
			title TEXT NOT NULL, slug TEXT NOT NULL COLLATE NOCASE, template TEXT, deadline TEXT,
			locked_at TEXT, source_sha TEXT, starter_key TEXT NOT NULL UNIQUE, starter_tree TEXT, starter_id INTEGER,
			UNIQUE(class_id, slug)
		) STRICT;
		CREATE TABLE IF NOT EXISTS native_acceptances (
			assignment_id INTEGER NOT NULL REFERENCES native_assignments(id), roster_id INTEGER NOT NULL,
			account_id INTEGER NOT NULL, username TEXT NOT NULL, started_at TEXT NOT NULL,
			repo_name TEXT NOT NULL UNIQUE COLLATE NOCASE, repo_id INTEGER UNIQUE, marker TEXT NOT NULL,
			repo_created_at TEXT, default_branch TEXT, starter_sha TEXT, status TEXT NOT NULL, error TEXT,
			PRIMARY KEY(assignment_id, roster_id), UNIQUE(assignment_id, account_id)
		) STRICT;
		CREATE TABLE IF NOT EXISTS native_assignment_invites (
			assignment_id INTEGER PRIMARY KEY REFERENCES native_assignments(id) ON DELETE CASCADE,
			code TEXT NOT NULL UNIQUE CHECK (length(code) = 8)
		) STRICT;
		CREATE TABLE IF NOT EXISTS native_trials (
			class_id INTEGER NOT NULL REFERENCES classes(id), slug TEXT NOT NULL COLLATE NOCASE,
			name TEXT NOT NULL, marker TEXT NOT NULL, repo_id INTEGER,
			PRIMARY KEY(class_id, slug)
		) STRICT;
		CREATE TABLE IF NOT EXISTS native_operations (
			class_id INTEGER PRIMARY KEY, holder TEXT NOT NULL, expires_at INTEGER NOT NULL
		) STRICT;
	`);
	const client = github && nativeRepositoryClient(github, organization, teacherIds);
	const operations = new Map<number, Promise<void>>();
	const inviteChecks = new Map<string, Promise<'pending' | 'ready' | 'failed'>>();

	function find(classId: number, id: number) {
		return db.prepare(`SELECT ${assignmentColumns} FROM native_assignments WHERE class_id=? AND id=?`)
			.get(classId, id) as InternalAssignment | undefined;
	}

	function acceptance(id: number, rosterId: number) {
		return db.prepare(`SELECT ${acceptanceColumns} FROM native_acceptances WHERE assignment_id=? AND roster_id=?`)
			.get(id, rosterId) as NativeAcceptance | undefined;
	}

	// Use a short-lived database lease as well as a process queue: a second server must
	// never mutate the starter while the first is generating or verifying a repository.
	async function serialize<T>(classId: number, fn: () => Promise<T>): Promise<T> {
		const prior = operations.get(classId) ?? Promise.resolve();
		const task = prior.then(async () => {
			const holder = randomUUID();
			const ttl = 120_000;
			const lease = db.prepare(`INSERT INTO native_operations VALUES (?,?,?)
				ON CONFLICT(class_id) DO UPDATE SET holder=excluded.holder, expires_at=excluded.expires_at
				WHERE expires_at <= ?`).run(classId, holder, Date.now() + ttl, Date.now());
			if (!lease.changes) throw new HttpError(409, 'This class has another operation in progress. Try again shortly.');
			const refresh = setInterval(() => db.prepare('UPDATE native_operations SET expires_at=? WHERE class_id=? AND holder=?')
				.run(Date.now() + ttl, classId, holder), ttl / 3);
			refresh.unref();
			try {
				return await fn();
			} finally {
				clearInterval(refresh);
				db.prepare('DELETE FROM native_operations WHERE class_id=? AND holder=?').run(classId, holder);
			}
		});
		const tail = task.then(() => {}, () => {});
		operations.set(classId, tail);
		try {
			return await task;
		} finally {
			if (operations.get(classId) === tail) operations.delete(classId);
		}
	}

	function repositoryAccess() {
		if (!client) throw new HttpError(503, 'The organization installation is unavailable for native assignments.');
		return client;
	}

	function trialFor(classId: number, slug: string) {
		return db.prepare('SELECT name,marker,repo_id AS repoId FROM native_trials WHERE class_id=? AND slug=?')
			.get(classId, slug) as Trial | undefined;
	}

	async function cleanTrial(classId: number, slug: string, trial: Trial) {
		try {
			await repositoryAccess().removeTrial(trial.name, trial.marker, trial.repoId);
			db.prepare('DELETE FROM native_trials WHERE class_id=? AND slug=?').run(classId, slug);
		} catch {
			throw new HttpError(502, `Could not verify cleanup of ${organization}/${trial.name}. Check installation access and retry with the same slug.`);
		}
	}

	async function verifyTemplate(classId: number, slug: string, template: string | null) {
		const previous = trialFor(classId, slug);
		if (previous) await cleanTrial(classId, slug, previous);
		if (!template) return;
		const remote = repositoryAccess();
		const before = await remote.template(template);
		const trial: Trial = { name: 'gitroll-trial-' + randomUUID(), marker: 'Git Rolling verification ' + randomUUID(), repoId: null };
		db.prepare('INSERT INTO native_trials(class_id,slug,name,marker) VALUES (?,?,?,?)').run(classId, slug, trial.name, trial.marker);
		try {
			const repo = await remote.ensure(trial.name, trial.marker, template);
			trial.repoId = repo.id;
			db.prepare('UPDATE native_trials SET repo_id=? WHERE class_id=? AND slug=?').run(repo.id, classId, slug);
			if ((await remote.commit(repo)).tree !== before.tree) {
				throw new HttpError(409, 'The template contents changed during verification. Retry to verify the new revision.');
			}
		} finally {
			await cleanTrial(classId, slug, trial);
		}
	}

	async function freeze(item: InternalAssignment) {
		if (item.lockedAt || !item.template) return;
		const remote = repositoryAccess();
		const name = 'gitroll-starter-' + item.starterKey;
		const marker = 'Git Rolling starter ' + item.starterKey;
		const source = await remote.template(item.template);
		const reset = db.prepare('UPDATE native_assignments SET source_sha=NULL,starter_tree=NULL,starter_id=NULL WHERE id=?');
		let starterId = item.starterId;
		if (item.sourceSha && item.sourceSha !== source.sha) {
			await remote.removeTrial(name, marker, starterId);
			reset.run(item.id);
			starterId = null;
		}
		db.prepare('UPDATE native_assignments SET source_sha=?,starter_tree=? WHERE id=?').run(source.sha, source.tree, item.id);
		const snapshot = await remote.ensure(name, marker, item.template, starterId);
		const copied = await remote.commit(snapshot);
		await remote.markTemplate(snapshot);
		const latest = await remote.template(item.template);
		if (copied.tree !== source.tree || latest.id !== source.id || latest.sha !== source.sha) {
			await remote.removeTrial(name, marker, snapshot.id);
			reset.run(item.id);
			throw new HttpError(409, 'The template changed while locking the starter. Start the assignment again.');
		}
		db.prepare('UPDATE native_assignments SET starter_id=? WHERE id=?').run(snapshot.id, item.id);
	}

	return {
		find,
		invitePath(id: number) {
			const select = db.prepare('SELECT code FROM native_assignment_invites WHERE assignment_id = ?');
			const insert = db.prepare(`INSERT INTO native_assignment_invites (assignment_id, code) VALUES (?, ?)
				ON CONFLICT DO NOTHING`);
			for (let attempt = 0; attempt < 8; attempt++) {
				const existing = select.get(id);
				if (existing) return `/a/${existing.code}`;
				const code = randomBytes(6).toString('base64url');
				if (insert.run(id, code).changes) return `/a/${code}`;
			}
			throw new HttpError(503, 'Could not create the assignment invite link. Reload the page to try again.');
		},
		findInvite(code: string) {
			return db.prepare(`SELECT a.id, a.class_id AS classId FROM native_assignment_invites AS i
				JOIN native_assignments AS a ON a.id = i.assignment_id WHERE i.code = ?`)
				.get(code) as { id: number; classId: number } | undefined;
		},
		list(classId: number) {
			return db.prepare(`SELECT ${assignmentColumns} FROM native_assignments WHERE class_id=? ORDER BY id`)
				.all(classId) as NativeAssignment[];
		},
		acceptance,
		async reconcileInvitation(id: number, rosterId: number, accountId: number, assertEligible: () => void = () => {}) {
			const saved = acceptance(id, rosterId);
			if (saved?.status !== 'pending' || !saved.repoId || saved.accountId !== accountId) return saved;
			const eligibleLink = `SELECT 1 FROM roster_entries
				JOIN native_assignments ON native_assignments.class_id=roster_entries.class_id
				WHERE native_assignments.id=? AND roster_entries.id=? AND roster_entries.account_id=?
					AND NOT EXISTS (SELECT 1 FROM class_access_revocations
						WHERE class_id=roster_entries.class_id AND account_id=roster_entries.account_id)
					AND NOT EXISTS (SELECT 1 FROM native_operations
						WHERE class_id=roster_entries.class_id AND expires_at>?)`;
			if (!db.prepare(eligibleLink).get(id, rosterId, accountId, Date.now())) return saved;
			assertEligible();
			const key = saved.repoId + '/' + accountId;
			let check = inviteChecks.get(key);
			if (!check) {
				check = repositoryAccess().invitationStatus(saved.repoId, accountId).finally(() => inviteChecks.delete(key));
				inviteChecks.set(key, check);
			}
			let status: 'pending' | 'ready' | 'failed';
			try {
				status = await check;
			} catch (error) {
				throw actionable(error);
			}
			assertEligible();
			const error = status === 'failed' ? 'Your GitHub invitation is no longer active. Retry setup to request a new invitation.' : null;
			if (status !== 'pending') db.prepare(`UPDATE native_acceptances SET status=?,error=?
				WHERE assignment_id=? AND roster_id=? AND account_id=? AND repo_id=? AND started_at=? AND status='pending'
					AND EXISTS (${eligibleLink})`).run(status, error, id, rosterId, accountId, saved.repoId, saved.startedAt, id, rosterId, accountId, Date.now());
			return acceptance(id, rosterId);
		},
		acceptances(id: number) {
			return db.prepare(`SELECT ${acceptanceColumns} FROM native_acceptances WHERE assignment_id=? ORDER BY roster_id`)
				.all(id) as NativeAcceptance[];
		},
		async save(classId: number, input: AssignmentInput, id?: number) {
			const { title, slug, deadline } = input;
			if (!title.trim() || title.trim().length > 120 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 55) {
				throw new HttpError(400, 'Enter a title and a lowercase slug with letters, numbers and single hyphens.');
			}
			const template = templateName(input.template);
			return serialize(classId, async () => {
				const old = id === undefined ? undefined : find(classId, id);
				if (id !== undefined && !old) throw new HttpError(404, 'Assignment not found in this class.');
				const other = db.prepare('SELECT id FROM native_assignments WHERE class_id=? AND slug=?').get(classId, slug);
				if (other && other.id !== id) throw new HttpError(409, 'This assignment slug already exists in the class.');
				if (old?.lockedAt && (old.slug !== slug || old.template !== template)) throw new HttpError(409, 'The first acceptance locked the assignment slug and starter.');
				try {
					if (!old?.lockedAt) {
						await verifyTemplate(classId, slug, template);
						if (old?.sourceSha) {
							await repositoryAccess().removeTrial('gitroll-starter-' + old.starterKey, 'Git Rolling starter ' + old.starterKey, old.starterId);
							db.prepare('UPDATE native_assignments SET starter_id=NULL,source_sha=NULL,starter_tree=NULL WHERE id=?').run(old.id);
						}
					}
				} catch (error) { throw actionable(error); }
				if (old) {
					db.prepare('UPDATE native_assignments SET title=?,slug=?,template=?,deadline=? WHERE id=?')
						.run(title.trim(), slug, template, deadline, old.id);
					return old.id;
				}
				return Number(db.prepare('INSERT INTO native_assignments(class_id,title,slug,template,deadline,starter_key) VALUES(?,?,?,?,?,?)')
					.run(classId, title.trim(), slug, template, deadline, randomUUID()).lastInsertRowid);
			});
		},
		async start(classId: number, classSlug: string, id: number, rosterId: number, account: Account, assertEligible: () => void,
			classmates: () => ReadonlySet<number> = () => new Set(), progress: (step: SetupStep) => void = () => {},
			requestedAt = new Date().toISOString()) {
			return serialize(classId, async () => {
				assertEligible();
				const target = find(classId, id);
				if (!target) throw new HttpError(404, 'Assignment not found in this class.');
				const existing = acceptance(id, rosterId);
				if (existing && existing.accountId !== account.id) throw new HttpError(409, 'The roster account changed. Ask your teacher to reconcile repository access.');
				const repoName = existing?.repoName ?? `${classSlug}-${target.slug}-${account.username}`;
				if (!existing && !/^[a-z\d][a-z\d-]{0,99}$/i.test(repoName)) throw new HttpError(409, 'The course, assignment and GitHub account names must fit a 100-character repository name.');
				if (!existing && db.prepare('SELECT 1 FROM native_acceptances WHERE (assignment_id=? AND account_id=?) OR repo_name=?')
					.get(id, account.id, repoName)) throw new HttpError(409, 'This account or repository is associated with another roster entry. Ask the teacher to reconcile it.');
				const remote = repositoryAccess();
				let reservation: string | undefined;
				try {
					await remote.assertOrganizationIsolation();
					if (!existing) await remote.assertAvailable(repoName);
					const startedAt = existing?.startedAt ?? requestedAt;
					await freeze(target);
					assertEligible();
					if (!existing) {
						// Both statements commit together so an empty assignment also locks exactly once.
						const marker = 'Git Rolling assignment ' + randomUUID();
						db.exec('BEGIN IMMEDIATE');
						try {
							db.prepare('UPDATE native_assignments SET locked_at=COALESCE(locked_at,?) WHERE id=?').run(startedAt, id);
							db.prepare(`INSERT INTO native_acceptances(assignment_id,roster_id,account_id,username,started_at,repo_name,marker,status)
								VALUES(?,?,?,?,?,?,?,'provisioning')`).run(id, rosterId, account.id, account.username, startedAt, repoName, marker);
							db.exec('COMMIT');
							reservation = marker;
						} catch (error) { db.exec('ROLLBACK'); throw error; }
					}
					const saved = find(classId, id)!;
					const marker = reservation ?? String(db.prepare('SELECT marker FROM native_acceptances WHERE assignment_id=? AND roster_id=?').get(id, rosterId)!.marker);
					const frozen = saved.template ? `${organization}/gitroll-starter-${saved.starterKey}` : null;
					progress(2);
					const repo = existing?.repoId ? await remote.recorded(existing.repoId) : await remote.ensure(repoName, marker, frozen);
					db.prepare(`UPDATE native_acceptances SET repo_id=?,repo_name=?,repo_created_at=?,default_branch=COALESCE(default_branch,?)
						WHERE assignment_id=? AND roster_id=?`).run(repo.id, repo.full_name.split('/')[1], repo.created_at, repo.default_branch, id, rosterId);
					if (frozen && !existing?.starterSha) {
						const first = await remote.commit(repo);
						if (first.tree !== saved.starterTree) throw new HttpError(409, 'The student repository does not match the frozen starter. Review the repository before granting access.');
						db.prepare('UPDATE native_acceptances SET starter_sha=? WHERE assignment_id=? AND roster_id=?').run(first.sha, id, rosterId);
					}
					assertEligible();
					progress(3);
					const status = await remote.grant(repo, account, classmates(), assertEligible, () => progress(4));
					assertEligible();
					db.prepare('UPDATE native_acceptances SET status=?,error=NULL WHERE assignment_id=? AND roster_id=?').run(status, id, rosterId);
					return acceptance(id, rosterId)!;
				} catch (error) {
					const failure = actionable(error);
					if (reservation && error instanceof RepositoryCreateRejected) {
						db.exec('BEGIN IMMEDIATE');
						try {
							db.prepare('DELETE FROM native_acceptances WHERE assignment_id=? AND roster_id=? AND marker=? AND repo_id IS NULL')
								.run(id, rosterId, reservation);
							db.prepare(`UPDATE native_assignments SET locked_at=NULL WHERE id=?
								AND NOT EXISTS (SELECT 1 FROM native_acceptances WHERE assignment_id=?)`).run(id, id);
							db.exec('COMMIT');
						} catch (error) { db.exec('ROLLBACK'); throw error; }
					}
					db.prepare("UPDATE native_acceptances SET status='failed',error=? WHERE assignment_id=? AND roster_id=?").run(failure.message, id, rosterId);
					throw failure;
				}
			});
		},
	};
}

export type NativeAssignments = ReturnType<typeof createNativeAssignments>;

export function assignmentForm(path: string, csrf: string, classSlug: string, organization: string, item?: NativeAssignment) {
	const id = item ? 'edit-native-' + item.id : 'new-native';
	const locked = item?.lockedAt ? ' readonly' : '';
	return `<dialog class="panel assignment-dialog" id="${id}" aria-labelledby="${id}-title">
		<h2 id="${id}-title">${item ? 'Edit ' + h(item.title) : 'New assignment'}</h2>
		<form class="stack" method="post" action="${h(item ? path + '/' + item.id : path)}" data-native-assignment>
			${csrfInput(csrf)}
			<label>Assignment title<input name="title" required maxlength="120" value="${h(item?.title ?? '')}"></label>
			<label>Assignment slug<input name="slug" aria-describedby="${id}-repo" required maxlength="${Math.min(55, 59 - classSlug.length)}" pattern="[a-z0-9]+(-[a-z0-9]+)*" autocapitalize="none" value="${h(item?.slug ?? '')}"${locked}></label>
			<p class="muted" id="${id}-repo">Repository name <code>${h(organization)}/${h(classSlug)}-<span data-preview-slug>${h(item?.slug || 'assignment')}</span>-github-login</code></p>
			<label>Template repository (optional)<input name="template" aria-describedby="${id}-starter" placeholder="owner/template" value="${h(item?.template ?? '')}"${locked}></label>
			<p class="muted" id="${id}-starter">Leave the template blank for an empty repository.</p>
			${deadlineFields(item?.deadline ?? null)}
			${item?.deadline ? `<p class="muted">Saved deadline <time datetime="${h(item.deadline)}">${h(formatDeadline(item.deadline))}</time></p>` : ''}
			<div class="row-actions">
				<button>${item ? 'Save assignment' : 'Publish assignment'}</button>
				<button class="secondary" type="button" commandfor="${id}" command="close">Cancel</button>
			</div>
		</form>
	</dialog>`;
}

export type AssignmentProgress = {
	accepted: number;
	inProgress: number;
	fetchedAt: string | null;
	unavailable: boolean;
};

export function courseworkDataStatus(fetchedAt: string | null, unavailable: boolean) {
	return [
		fetchedAt ? `GitHub data fetched <time datetime="${h(fetchedAt)}">${h(formatDeadline(fetchedAt))}</time>.` : 'No GitHub data fetched yet.',
		unavailable ? 'Some GitHub data is unavailable or out of date.' : '',
	].filter(Boolean).join(' ');
}

export function nativeTeacherAssignments(
	path: string, csrf: string, classSlug: string, organization: string, assignments: NativeAssignment[],
	progress: ReadonlyMap<number, AssignmentProgress>, base: string,
) {
	const rows = assignments.map((item) => {
		const title = h(item.title);
		const href = h(path) + '/' + item.id;
		const summary = progress.get(item.id);
		return `<tr role="row" data-assignment-progress="${item.id}">
			<th scope="row" role="rowheader"><a href="${href}">${title}</a></th>
			<td role="cell" data-label="Accepted assignments" data-accepted-assignments>${summary?.accepted ?? 0}</td>
			<td role="cell" data-label="In progress" data-in-progress>${summary && !summary.unavailable ? summary.inProgress : summary?.fetchedAt ? summary.inProgress + ' known' : '—'}</td>
			<td role="cell" data-label="Deadline">${item.deadline ? `<time datetime="${h(item.deadline)}">${h(formatDeadline(item.deadline))}</time>` : 'None'}</td>
			<td role="cell" class="assignment-table-action"><a class="button secondary" href="${href}" aria-label="View ${title}">View</a></td>
		</tr>`;
	});
	const states = [...progress.values()];
	const oldest = states.flatMap(item => item.fetchedAt ? [item.fetchedAt] : []).sort()[0] ?? null;
	const status = courseworkDataStatus(oldest, states.some(item => item.unavailable));
	return `<section aria-labelledby="coursework-title" class="coursework-section" data-coursework-endpoint="${h(path)}/progress.json">
		<div class="section-heading">
			<h2 id="coursework-title">Assignments</h2>
			<button type="button" commandfor="new-native" command="show-modal">New assignment</button>
		</div>
		${rows.length ? `<div class="panel assignment-overview"><table class="assignment-table" role="table">
			<thead role="rowgroup"><tr role="row"><th scope="col">Title</th><th scope="col">Accepted assignments</th><th scope="col">In progress</th><th scope="col">Deadline</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead>
			<tbody role="rowgroup">${rows.join('')}</tbody>
		</table>
		<div class="coursework-data">
			<p class="muted" data-coursework-status role="status">${status}</p>
			<form action="${h(base)}" method="get" data-coursework-refresh>
				<input type="hidden" name="tab" value="assignments"><input type="hidden" name="refresh" value="1">
				<button class="secondary">Refresh</button>
			</form>
		</div></div>` : '<p class="panel muted">No assignments yet.</p>'}
		${assignmentForm(path, csrf, classSlug, organization)}
	</section>`;
}

export function nativeStudentAssignments(
	classId: number, assignments: NativeAssignment[], acceptances: NativeAcceptance[],
	activeSetupIds: ReadonlySet<number> = new Set(),
) {
	if (!assignments.length) return '';
	const rows = assignments.map((item) => {
		const saved = acceptances.find((entry) => entry.assignmentId === item.id);
		const path = `/classes/${classId}/native/${item.id}`;
		const active = activeSetupIds.has(item.id);
		const status = active ? 'Repository setup is in progress.' : saved?.status === 'failed'
			? 'Repository setup stopped.' : saved?.status === 'pending' ? 'GitHub invitation pending.' : '';
		const action = active ? 'View setup progress' : saved?.status === 'pending' ? 'Continue setup'
			: saved?.status === 'failed' || saved?.status === 'provisioning' ? 'Resume setup' : 'View assignment';
		return `<li><strong class="row-name">${h(item.title)}</strong>
			${item.deadline ? `<p class="muted">Deadline <time datetime="${h(item.deadline)}">${h(formatDeadline(item.deadline))}</time></p>` : ''}
			${status ? `<p class="muted">${status}</p>` : ''}
			<a class="button" href="${path}/setup" aria-label="${action} for ${h(item.title)}">${action}</a>
		</li>`;
	});
	return `<section class="panel student-panel"><h2>Class assignments</h2><ul class="assignment-list">${rows.join('')}</ul></section>`;
}
