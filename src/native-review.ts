import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { isCommitId } from './native-archive.ts';
import { githubHistorySource, historyStore, type CurrentEvidence, type DeadlineEvidence, type HistorySource } from './native-history.ts';
import { formatDeadline, deadlineFields, parseDeadline } from './deadlines.ts';
import { csrfInput, escapeHtml as h, HttpError, page, positiveId, readForm, redirect } from './http.ts';
import { assignmentForm, courseworkDataStatus, type AssignmentProgress, type NativeAssignments, type NativeAssignment, type NativeAcceptance } from './native-assignments.ts';
import type { NativeGitHub } from './github.ts';
import type { rosterStore, RosterEntry } from './roster.ts';

type Workspace = { account: string; csrf: string };
type Options = {
	db: DatabaseSync; native: NativeAssignments; github?: NativeGitHub; organization: string; archiveDir: string;
	roster: ReturnType<typeof rosterStore>; classSlug(id: number): string; source?: HistorySource;
};
const maxWebhookBytes = 25 * 1024 * 1024;
const deletedRef = '0'.repeat(40);
const invitationBatchSize = 4;
const evidenceTtl = 5 * 60_000;
const invitationReady = 'Repository access ready';
const deadlineLabels = {
	none: 'No deadline', pending: 'Deadline has not passed', unknown: 'Could not verify the deadline version',
	empty: 'Empty repository at deadline', missing: 'No repository at deadline',
};
function shortRevision(sha: string, other?: string) {
	let length = 7;
	while (other && other !== sha && other.slice(0,length) === sha.slice(0,length)) length++;
	return sha.slice(0,length);
}

function versionFields(state: CurrentEvidence, deadline: DeadlineEvidence, path: string) {
	const current = state.sha;
	if (!('sha' in deadline)) {
		const cutoff = deadline.state === 'none' ? '' : `<dt>At deadline</dt><dd>${deadlineLabels[deadline.state]}</dd>`;
		return cutoff + `<dt>Current version</dt><dd>${current ? `<code>${shortRevision(current)}</code> on ${h(state.branch)}` : 'Empty repository'}</dd>`;
	}
	const archive = `<a href="${h(path)}">Open deadline version</a>`;
	const preserved = `<code>${shortRevision(deadline.sha,current ?? undefined)}</code> on ${h(deadline.branch)}${deadline.state === 'starter' ? ' · Starter code only' : ''}`;
	if (deadline.sha === current) {
		const branches = deadline.branch === state.branch ? '' : ` · Current default branch ${h(state.branch)}`;
		return `<dt>Current and at deadline</dt><dd>${preserved}${branches} · ${archive}</dd>`;
	}
	return `<dt>At deadline</dt><dd>${preserved} · ${archive}</dd>
		<dt>Current version</dt><dd>${current ? `<span class="changed-revision"><code>${shortRevision(current,deadline.sha)}</code> on ${h(state.branch)} · Changed since deadline</span>` : 'Empty repository'}</dd>`;
}

function relativeCommitTime(date: string) {
	const minutes = Math.round((Date.parse(date) - Date.now()) / 60_000);
	if (Math.abs(minutes) < 1) return 'Just now';
	const hours = Math.round(minutes / 60);
	const days = Math.round(hours / 24);
	const formatter = new Intl.RelativeTimeFormat('en', { numeric: 'always' });
	if (Math.abs(minutes) < 60) return formatter.format(minutes, 'minute');
	if (Math.abs(hours) < 24) return formatter.format(hours, 'hour');
	return formatter.format(days, 'day');
}

export function createNativeReview({ db, native, github, organization, archiveDir, roster, classSlug, source }: Options) {
	db.exec(`
		CREATE TABLE IF NOT EXISTS native_extensions (
			assignment_id INTEGER NOT NULL REFERENCES native_assignments(id), roster_id INTEGER NOT NULL, deadline TEXT NOT NULL,
			PRIMARY KEY(assignment_id,roster_id)
		) STRICT;
		CREATE TABLE IF NOT EXISTS history_deliveries (
			id TEXT PRIMARY KEY, received_at TEXT NOT NULL, repo INTEGER NOT NULL, commits TEXT NOT NULL, processed INTEGER NOT NULL DEFAULT 0
		) STRICT;
	`);
	const historySource = source ?? githubHistorySource(organization,async () => {
		if (!github) throw new Error('GitHub installation unavailable');
		return github.installationToken();
	});
	const history = historyStore(db, archiveDir, historySource);
	type RepositoryState = { current?: CurrentEvidence; unavailable: boolean };
	const failedReads = new Map<number, number>();

	function repositoryState(repoId: number): RepositoryState {
		const current = history.cached(repoId);
		const sampled = current ? Date.parse(current.at) : 0;
		const failed = failedReads.get(repoId);
		if (failed !== undefined && sampled > failed) failedReads.delete(repoId);
		return { current, unavailable: !current?.courseworkMetrics || Date.now() - sampled >= evidenceTtl || failedReads.has(repoId) };
	}

	async function readRepository(a: NativeAcceptance, force: boolean): Promise<RepositoryState> {
		if (!a.repoId) return { unavailable: false };
		const previous = repositoryState(a.repoId);
		const failure = failedReads.get(a.repoId);
		if (!force && !previous.unavailable) return previous;
		if (!force && failure !== undefined && Date.now() - failure < evidenceTtl) return previous;
		try {
			const current = await history.current(a, true);
			failedReads.delete(a.repoId);
			return { current, unavailable: false };
		} catch {
			failedReads.set(a.repoId, Date.now());
			return repositoryState(a.repoId);
		}
	}

	function fetchedAt(states: RepositoryState[]) {
		return states.flatMap(state => state.current ? [state.current.at] : []).sort()[0] ?? null;
	}

	async function repositoryStates(acceptances: NativeAcceptance[], fetch: boolean, force: boolean) {
		const states = new Map<number, RepositoryState>();
		const withRepository = acceptances.filter(a => a.repoId !== null);
		for (let i = 0; i < withRepository.length; i += 4) {
			await Promise.all(withRepository.slice(i, i + 4).map(async (a) => {
				const id = a.repoId!;
				states.set(id, fetch ? await readRepository(a, force) : repositoryState(id));
			}));
		}
		return states;
	}

	async function assignmentProgress(assignments: NativeAssignment[], fetch: boolean, force = false) {
		const byAssignment = assignments.map(item => native.acceptances(item.id).filter(a => a.repoId !== null));
		const allStates = await repositoryStates(byAssignment.flat(), fetch, force);
		return new Map(assignments.map((assignment, index): [number, AssignmentProgress] => {
			const acceptances = byAssignment[index];
			const states = acceptances.map(a => allStates.get(a.repoId!)!);
			return [assignment.id, {
				accepted: acceptances.length,
				inProgress: states.filter(state => state.current?.studentCoursework).length,
				fetchedAt: fetchedAt(states),
				unavailable: states.some((state, i) => state.unavailable
					|| state.current?.studentCoursework == null
					|| (!state.current.studentCoursework && history.hasUnmatchedStudentPush(acceptances[i].repoId!, acceptances[i].accountId))),
			}];
		}));
	}

	function accepted(id: number) {
		const row = db.prepare('SELECT assignment_id AS aid,roster_id AS rid FROM native_acceptances WHERE repo_id=?').get(id);
		return row && native.acceptance(Number(row.aid),Number(row.rid));
	}
	function extension(assignment: number, student: number) {
		const row = db.prepare('SELECT deadline FROM native_extensions WHERE assignment_id=? AND roster_id=?').get(assignment,student);
		return row ? String(row.deadline) : null;
	}
	function findByAssignment(id: number) {
		const row = db.prepare('SELECT class_id FROM native_assignments WHERE id=?').get(id);
		return row && native.find(Number(row.class_id),id);
	}
	async function deadline(id: number, repoId: number): Promise<{ sha: string } | { reason: string }> {
		const assignment = findByAssignment(id);
		const a = accepted(repoId);
		if (!assignment || !a || a.assignmentId !== id) return { reason: 'Repository is unavailable for this assignment' };
		const cutoff = extension(id,a.rosterId) ?? assignment.deadline;
		if (!cutoff) return { reason: deadlineLabels.none };
		if (cutoff > new Date().toISOString()) return { reason: deadlineLabels.pending };
		if (a.repoCreatedAt && a.repoCreatedAt > cutoff) return { reason: deadlineLabels.missing };
		try {
			const cached = history.cached(repoId);
			if (cached && cached.at >= cutoff) {
				const version = await history.deadline(a,cutoff,cached);
				if ('sha' in version) return { sha: version.sha };
			}
			const current = await history.current(a).catch(() => cached);
			if (!current || current.at < cutoff) return { reason: deadlineLabels.unknown };
			const version = await history.deadline(a,cutoff,current);
			return 'sha' in version ? { sha: version.sha } : { reason: deadlineLabels[version.state] };
		} catch { return { reason: deadlineLabels.unknown }; }
	}

	function extensionFields(student: number, base: string, value: string | null, csrf: string) {
		return `<details class="form-disclosure">
			<summary>${value ? 'Edit deadline' : 'Set individual deadline'}</summary>
			<form class="stack detail-body" method="post" action="${base}/extensions/${student}">${csrfInput(csrf)}
				${deadlineFields(value, true)}
				<div class="row-actions">
					<button>Save individual deadline</button>
					${value ? '<button class="secondary" name="clear" value="1" formnovalidate>Use assignment deadline</button>' : ''}
				</div>
			</form>
		</details>`;
	}

	async function reviewRow(entry: Pick<RosterEntry,'id'|'displayName'|'account'>, a: NativeAcceptance | undefined, assn: NativeAssignment, base: string, csrf: string, state: RepositoryState | undefined) {
		let invitationError: string | undefined;
		if (a?.status === 'pending' && entry.account?.id === a.accountId) {
			try {
				a = await native.reconcileInvitation(assn.id, entry.id, a.accountId);
			} catch (error) {
				invitationError = error instanceof HttpError ? error.message : 'Reload the page to retry.';
			}
		}
		const individual = extension(assn.id,entry.id);
		const cutoff = individual ?? assn.deadline;
		const studentLate = !!(a && cutoff && a.startedAt > cutoff);
		let summary = a ? 'Assignment started' : 'Not started';
		let tone = 'neutral';
		if (a?.status === 'failed') { summary = 'Provisioning failed'; tone = 'danger'; }
		else if (a?.status === 'provisioning') summary = 'Provisioning';
		else if (studentLate) { summary = 'Started after deadline'; tone = 'warning'; }
		else if (invitationError) { summary = 'Could not verify repository invitation'; tone = 'warning'; }
		else if (a?.status === 'pending') summary = 'Repository invitation pending';
		else if (a && individual) { summary = 'Extension granted'; tone = 'success'; }
		else if (a?.status === 'ready') { summary = invitationReady; tone = 'success'; }
		let metrics = '';
		let latestCommit = '';
		const lacksRepository = !a?.repoId || (a.repoCreatedAt && cutoff && a.repoCreatedAt > cutoff);
		const provisioning = a?.error ? `<dt>Provisioning</dt><dd>${h(a.error)}</dd>` : '';
		const pending = cutoff && Date.parse(cutoff) > Date.now();
		const unavailableVersion = pending ? deadlineLabels.pending : lacksRepository ? deadlineLabels.missing : deadlineLabels.unknown;
		const cutoffStatus = cutoff ? `<dt>At deadline</dt><dd>${unavailableVersion}</dd>` : '';
		let content = provisioning + (lacksRepository ? cutoffStatus : '');

		const repoId = a?.repoId;
		if (a && repoId) {
			try {
				const current = state?.current;
				if (!current) throw new Error('Repository evidence unavailable');
				const version = await history.deadline(a,cutoff,current);
				const repoUrl = base + '/repository/' + repoId;
				const late = current.events.filter(e => cutoff && e.pushedAt > cutoff).reverse();
				const latest = current.events.at(-1);
				const activityPending = history.hasUnmatchedPush(repoId);
				const pushText = (e: NonNullable<typeof latest>) => `<time datetime="${h(e.pushedAt)}">${h(formatDeadline(e.pushedAt))}</time> · ${h(e.actorId ? '@' + e.actor : e.actor)} · <code>${h(e.branch)}</code>${e.after === null ? ' · Branch deleted' : e.before === null ? ' · Branch created' : ''}`;
				if (!studentLate && a.status !== 'failed' && a.status !== 'provisioning' && late.some(e => e.after !== null && e.actorId === a.accountId)) {
					summary = 'Student pushed after deadline';
					tone = 'warning';
				}
				const commitAt = current.committedAt;
				if (commitAt) latestCommit = `<small>Latest commit · <time datetime="${h(commitAt)}" title="${h(formatDeadline(commitAt))}">${h(relativeCommitTime(commitAt))}</time></small>`;
				metrics = `${current.count} ${current.count === 1 ? 'commit' : 'commits'}<small>${current.branches} ${current.branches === 1 ? 'branch' : 'branches'}</small>`;
				content = `${versionFields(current,version,base + '/snapshot/' + repoId)}
					<dt>Repository</dt><dd><a href="${h(repoUrl)}">Open repository</a> · <a href="${base}/branches/${repoId}">View branches</a></dd>
					${state?.unavailable ? '<dt>Evidence</dt><dd>GitHub unavailable. Showing the last recorded repository state.</dd>' : ''}
					<dt>Latest coursework commit on ${h(current.branch)}</dt><dd>${current.committedAt ? `<time datetime="${h(current.committedAt)}">${h(formatDeadline(current.committedAt))}</time>` : 'No coursework commit'}${cutoff && current.committedAt && Date.parse(current.committedAt) > Date.parse(cutoff) ? ' · Dated after deadline' : ''}</dd>
					<dt>Latest push</dt><dd>${latest ? pushText(latest) : 'No recorded push'}</dd>
					${activityPending ? '<dt>Push evidence</dt><dd>Some GitHub push activity is still unverified.</dd>' : ''}
					${late.length ? `<dt>After-deadline activity</dt><dd><ul>${late.map(e => `<li>${pushText(e)}</li>`).join('')}</ul></dd>` : ''}
					${provisioning}`;
			} catch {
				if (!a.error && !studentLate) { summary = 'Repository evidence unavailable'; tone = 'warning'; }
				content = provisioning + '<dt>Repository evidence</dt><dd>Could not load repository evidence. Select Refresh to retry.</dd>' + cutoffStatus;
			}
		}
		const owner = a ? '@' + a.username : entry.account ? '@' + entry.account.username : 'Unlinked';
		const mismatch = a && a.accountId !== entry.account?.id;
		const access = invitationError ? 'Could not verify repository invitation'
			: a?.status === 'pending' ? 'Repository invitation pending'
				: a?.status === 'ready' ? invitationReady : '';
		const watchInvitation = a?.status === 'pending' && !mismatch;
		const accessMarker = watchInvitation ? ' data-review-access' : '';
		const summaryMarker = watchInvitation && access === summary
			? ` data-review-access data-review-ready="${individual ? 'Extension granted' : invitationReady}"` : '';
		const name = h(entry.displayName);
		const workId = 'work-' + entry.id;
		const work = `<dialog class="panel assignment-dialog work-dialog" id="${workId}" aria-labelledby="${workId}-title">
			<h2 id="${workId}-title">Details for ${name}</h2>
			<dl>${content}
				${access ? `<dt>Repository access</dt><dd${accessMarker}>${access}${invitationError ? '. ' + h(invitationError) : ''}</dd>` : ''}
				<dt>${individual ? 'Individual deadline' : 'Assignment deadline'}</dt><dd>${cutoff ? h(formatDeadline(cutoff)) : 'None'}</dd>
				${a ? `<dt>Started</dt><dd>${h(formatDeadline(a.startedAt))}${studentLate ? ' · After deadline' : ''}</dd>` : ''}
				${mismatch ? '<dt>Account link</dt><dd>The original repository owner differs from the current roster link. Reconcile repository access in GitHub.</dd>' : ''}
			</dl>
			${extensionFields(entry.id,base,individual,csrf)}
			<button class="secondary" type="button" commandfor="${workId}" command="close">Close</button>
		</dialog>`;
		return `<li class="review-row" data-review-entry="${entry.id}"${watchInvitation ? ' data-invitation-pending' : ''}>
			<div class="review-identity"><strong>${name}</strong><small>${h(owner)}</small></div>
			<div class="review-state"><span class="status" data-tone="${tone}"${summaryMarker}>${summary}</span>
				${access && access !== summary ? `<small${accessMarker}>${access}</small>` : ''}
				${metrics ? `<div class="review-metrics">${metrics}</div>` : ''}
				${latestCommit}
				${individual ? `<small>Individual deadline · ${h(formatDeadline(individual))}</small>` : ''}
			</div>
			<div class="row-actions">
				<button class="secondary" type="button" commandfor="${workId}" command="show-modal" aria-label="Details for ${name}">Details</button>
			</div>
			${work}
		</li>`;
	}

	async function snapshot(assignment: NativeAssignment, repoId: number, url: URL, res: ServerResponse, workspace: Workspace, base: string) {
		const version = await deadline(assignment.id,repoId);
		if ('reason' in version) throw new HttpError(409,version.reason);
		const path = url.searchParams.get('path') ?? '';
		const contents = await history.archive(repoId).browse(version.sha,path).catch(() => { throw new HttpError(404,'File unavailable in the preserved revision.'); });
		const href = (p: string) => base + '/snapshot/' + repoId + '?' + new URLSearchParams({ path: p });
		const body = contents.entries ? `<ul class="link-list">${contents.entries.map(e => `<li><a href="${h(href([path,e.name].filter(Boolean).join('/')))}">${h(e.name)}${e.type === 'tree' ? '/' : ''}</a></li>`).join('')}</ul>` :
			contents.content !== undefined ? `<pre class="snapshot-code"><code>${h(contents.content)}</code></pre>` : `<p>${h(contents.note ?? '')}</p>`;
		page(res,200,'At deadline',`<section class="panel"><h2>${h(path || assignment.title)}</h2><p><code>${version.sha}</code></p>
			${path ? `<a href="${h(href(path.split('/').slice(0,-1).join('/')))}">Parent directory</a>` : ''}${body}</section>`,
			{ ...workspace, back: `<a class="back-link" href="${base}">Assignment review</a>` });
	}

	async function handleTeacher(req: IncomingMessage, res: ServerResponse, url: URL, workspace: Workspace) {
		const match = /^\/teacher\/classes\/(\d+)\/native\/(\d+)(?:\/(review|extensions|snapshot|repository|branches|invitation-status\.json)(?:\/(\d+))?)?$/.exec(url.pathname);
		if (!match || (req.method === 'POST' && match[3] !== 'extensions')) return false;
		const classId = positiveId(match[1]), id = positiveId(match[2]);
		const a = native.find(classId,id);
		if (!a) throw new HttpError(404,'Assignment not found.');
		const base = `/teacher/classes/${classId}/native/${id}`;
		if (req.method === 'GET' && match[3] === 'invitation-status.json' && !match[4]) {
			const requested = url.searchParams.getAll('student');
			if (requested.length < 1 || requested.length > invitationBatchSize) throw new HttpError(400, 'Select one to four students.');
			const ids = new Set(requested.map(positiveId));
			const results = await Promise.all([...ids].map(async (student) => {
				const entry = roster.entry(classId, student);
				const saved = native.acceptance(id, student);
				if (!entry?.account || !saved?.repoId || saved.accountId !== entry.account.id) return { student, status: 'unavailable' };
				try {
					const checked = saved.status === 'pending'
						? await native.reconcileInvitation(id, student, saved.accountId)
						: saved;
					const status = checked?.status;
					return { student, status: status === 'ready' || status === 'pending' || status === 'failed' ? status : 'unavailable' };
				} catch {
					return { student, status: 'pending' };
				}
			}));
			res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
			res.end(JSON.stringify(results));
			return true;
		}
		if (match[3] === 'invitation-status.json') return false;
		const entries = roster.entries(classId);
		const started = native.acceptances(id);
		if (match[3] === 'extensions' && req.method === 'POST') {
			const student = positiveId(match[4]);
			if (!entries.some(e => e.id === student) && !started.some(e => e.rosterId === student)) throw new HttpError(404,'Student not found.');
			const form = await readForm(req,workspace.csrf);
			const value = form.get('clear') === '1' ? null : parseDeadline(form.get('deadline') ?? '',form.get('offset') ?? undefined);
			if (!value && form.get('clear') !== '1') throw new HttpError(400,'Enter a deadline.');
			if (value && a.deadline && Date.parse(value) < Date.parse(a.deadline)) throw new HttpError(400,'An extension must be on or after the assignment deadline.');
			if (value) db.prepare('INSERT INTO native_extensions VALUES (?,?,?) ON CONFLICT(assignment_id,roster_id) DO UPDATE SET deadline=excluded.deadline').run(id,student,value);
			else db.prepare('DELETE FROM native_extensions WHERE assignment_id=? AND roster_id=?').run(id,student);
			redirect(res,base);
			return true;
		}
		if (req.method !== 'GET') return false;
		if (match[3] === 'repository' || match[3] === 'branches') {
			const repoId = positiveId(match[4]);
			if (accepted(repoId)?.assignmentId !== id) throw new HttpError(404, 'Repository not found in this assignment.');
			const remote = await repositoryUrl(repoId).catch(() => { throw new HttpError(502, 'GitHub could not verify the current private repository. Try again.'); });
			redirect(res, remote.replace(/\.git$/, '') + (match[3] === 'branches' ? '/branches' : ''));
			return true;
		}
		if (match[3] === 'snapshot') {
			await snapshot(a,positiveId(match[4]),url,res,workspace,base);
			return true;
		}
		if (match[3] === 'extensions') return false;
		const students: Pick<RosterEntry,'id'|'displayName'|'account'>[] = [...entries];
		for (const old of started) if (!students.some(e => e.id === old.rosterId))
			students.push({ id: old.rosterId, displayName: 'Removed roster entry', account: null });
		const states = await repositoryStates(started, true, url.searchParams.get('refresh') === '1');
		const byStudent = new Map(started.map(acceptance => [acceptance.rosterId, acceptance]));
		const rows: string[] = [];
		for (let i = 0; i < students.length; i += 4) rows.push(...await Promise.all(students.slice(i,i+4).map(entry => {
			const acceptance = byStudent.get(entry.id);
			return reviewRow(entry,acceptance,a,base,workspace.csrf,acceptance?.repoId ? states.get(acceptance.repoId) : undefined);
		})));
		const data = [...states.values()];
		const body = `<section class="panel assignment-metadata" aria-label="Assignment settings">
			<dl class="coursework-facts">
				<div><dt>Deadline</dt><dd>${a.deadline ? `<time datetime="${h(a.deadline)}">${h(formatDeadline(a.deadline))}</time>` : 'None'}</dd></div>
				<div><dt>Starter</dt><dd>${a.template ? h(a.template) : 'Empty repository'}</dd></div>
				${a.lockedAt ? `<div><dt>Starter locked</dt><dd><time datetime="${h(a.lockedAt)}">${h(formatDeadline(a.lockedAt))}</time>${a.sourceSha ? ' · <code>' + h(a.sourceSha) + '</code>' : ''}</dd></div>` : ''}
			</dl>
			<div class="row-actions">
				<a class="button secondary" data-copy-assignment-invite href="${h(native.invitePath(id))}">Copy invite link</a>
				<span class="visually-hidden" data-assignment-invite-status role="status"></span>
				<button class="secondary" type="button" commandfor="edit-native-${id}" command="show-modal">Edit</button>
			</div>
			<dialog class="panel assignment-dialog" data-assignment-invite-copy aria-labelledby="assignment-invite-copy-title">
				<h2 id="assignment-invite-copy-title">Copy invite link</h2>
				<form class="stack" method="dialog">
					<label>Invite link<input type="url" readonly autofocus aria-describedby="assignment-invite-copy-help"></label>
					<p id="assignment-invite-copy-help" class="muted">Copy the selected link using your keyboard or the context menu.</p>
					<div class="row-actions"><button class="secondary">Close</button></div>
				</form>
			</dialog>
			${assignmentForm(`/teacher/classes/${classId}/native`,workspace.csrf,classSlug(classId),organization,a)}
			<script src="/assignment-invite.js" defer></script>
		</section>
		<section class="panel"><div class="section-heading"><h2>Student work</h2><span class="list-total">${students.length} ${students.length === 1 ? 'student' : 'students'}</span></div>
			${rows.length ? `<ul class="review-list" data-invitation-status="${base}/invitation-status.json">${rows.join('')}</ul><script type="module" src="/teacher-review.js"></script>` : '<p>No students on the class roster.</p>'}
			<div class="coursework-data">
				<p class="muted">${courseworkDataStatus(fetchedAt(data),data.some(state => state.unavailable))}</p>
				<form action="${base}" method="get"><button class="secondary" name="refresh" value="1">Refresh</button></form>
			</div>
		</section>`;
		page(res,200,a.title,body,{ ...workspace, back: `<a class="back-link" href="/teacher/classes/${classId}?tab=assignments">Class assignments</a>` });
		return true;
	}

	// Webhook deliveries are durably queued before returning to GitHub. Polling also processes
	// queued commits after a restart, including tips which have already been force-pushed away.
	let active: Promise<void> | undefined;
	let stopped = false;
	let queued = false;
	let pollQueued = false;
	async function processWork(all: boolean) {
		const queue = db.prepare('SELECT * FROM history_deliveries WHERE processed=0 ORDER BY received_at').all();
		const repoIds = new Set(queue.map(row => Number(row.repo)));
		if (all) for (const row of db.prepare('SELECT repo_id FROM native_acceptances WHERE repo_id IS NOT NULL').all()) repoIds.add(Number(row.repo_id));
		for (const id of repoIds) {
			if (stopped) break;
			const a = accepted(id);
			if (!a) continue;
			try {
				const pending = queue.filter(row => row.repo === id);
				const commits: string[] = pending.flatMap(row => JSON.parse(String(row.commits)));
				const retained = await history.retainDelivery(a,commits);
				await history.current(a,true);
				if (retained) for (const row of pending) db.prepare('UPDATE history_deliveries SET processed=1 WHERE id=?').run(row.id);
			} catch { /* A later sync will retry. Review and clone expose unresolved evidence. */ }
		}
	}
	function wake(all = false) {
		if (stopped) return;
		if (active) { queued = true; pollQueued ||= all; return; }
		active = processWork(all).catch((error) => console.error('GitHub evidence polling failed', error)).finally(() => {
			active = undefined;
			if (queued && !stopped) {
				const poll = pollQueued;
				queued = false;
				pollQueued = false;
				void wake(poll);
			}
		});
		return active;
	}

	async function handleWebhook(req: IncomingMessage, res: ServerResponse, secret?: string) {
		if (req.method !== 'POST') throw new HttpError(405,'POST required.');
		if (!secret) throw new HttpError(503,'Webhook verification is not configured.');
		const sig = req.headers['x-hub-signature-256'];
		if (typeof sig !== 'string' || !/^sha256=[0-9a-f]{64}$/.test(sig)) throw new HttpError(403,'Invalid webhook signature.');
		const tooLarge = () => {
			req.resume();
			throw new HttpError(413,'Webhook is too large.');
		};
		if (Number(req.headers['content-length']) > maxWebhookBytes) tooLarge();
		const chunks: Buffer[] = [];
		let size = 0;
		for await (const chunk of req.iterator({ destroyOnReturn: false })) {
			const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			size += data.length;
			if (size > maxWebhookBytes) tooLarge();
			chunks.push(data);
		}
		const body = Buffer.concat(chunks);
		const digest = createHmac('sha256',secret).update(body).digest();
		if (!timingSafeEqual(digest,Buffer.from(sig.slice(7),'hex'))) throw new HttpError(403,'Invalid webhook signature.');
		const id = req.headers['x-github-delivery'];
		if (typeof id !== 'string' || !id || id.length > 128) throw new HttpError(400,'Missing webhook delivery ID.');
		const event = req.headers['x-github-event'];
		if (event === 'push' || event === 'repository') {
			let payload;
			try { payload = JSON.parse(body.toString()); } catch { throw new HttpError(400,'Invalid webhook JSON.'); }
			const repoId = payload?.repository?.id;
			const branchPush = event === 'push' && typeof payload?.ref === 'string' && payload.ref.startsWith('refs/heads/');
			const oldBranch = payload?.changes?.default_branch?.from ?? payload?.changes?.master_branch?.from;
			const newBranch = payload?.repository?.default_branch ?? payload?.repository?.master_branch;
			const branchEdit = event === 'repository' && payload?.action === 'edited'
				&& typeof oldBranch === 'string' && typeof newBranch === 'string' && oldBranch !== newBranch;
			const a = (branchPush || branchEdit) && Number.isSafeInteger(repoId) && accepted(repoId);
			if (a) {
				const at = new Date().toISOString();
				const before = isCommitId(payload.before) ? payload.before : null;
				const after = isCommitId(payload.after) ? payload.after : null;
				if (branchPush && ((!before && payload.before !== deletedRef) || (!after && payload.after !== deletedRef)))
					throw new HttpError(400,'Invalid webhook revisions.');
				const commits = branchPush ? [before,after].filter(isCommitId) : [];
				db.exec('BEGIN IMMEDIATE');
				try {
					const saved = db.prepare('INSERT OR IGNORE INTO history_deliveries (id,received_at,repo,commits) VALUES (?,?,?,?)')
						.run(id,at,repoId,JSON.stringify(commits));
					if (saved.changes && branchEdit) history.noteBranchEdit(a,id,at,oldBranch,newBranch);
					if (saved.changes && branchPush) history.noteDelivery(a,id,at,{
						branch: payload.ref.slice(11), before, after,
						actorId: Number.isSafeInteger(payload.sender?.id) ? payload.sender.id : null,
					});
					db.exec('COMMIT');
				} catch (error) { db.exec('ROLLBACK'); throw error; }
				void wake();
			}
		}
		res.writeHead(202);
		res.end();
	}

	async function repositoryUrl(repoId: number) {
		const { name } = await historySource.metadata(repoId);
		if (!/^[\w.-]+\/[\w.-]+$/.test(name)) throw new Error('Invalid GitHub repository name');
		return 'https://github.com/' + name + '.git';
	}

	return {
		deadline, handleTeacher, handleWebhook, assignmentProgress, individualDeadline: extension,
		repositoryUrl,
		async bundle(id: number, repoId: number, sha: string, output: string) {
			const resolved = await deadline(id,repoId);
			if (!('sha' in resolved) || sha !== resolved.sha) throw new HttpError(409,'The deadline version has changed or is unavailable.');
			await history.archive(repoId).bundle(sha,output);
		},
		startPolling() {
			stopped = false;
			const timer = setInterval(() => { void wake(true); },5 * 60_000);
			timer.unref();
			void wake(true);
			return async () => { stopped = true; clearInterval(timer); await active; };
		},
	};
}

export type NativeReview = ReturnType<typeof createNativeReview>;
