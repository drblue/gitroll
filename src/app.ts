import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createNativeAssignments, nativeStudentAssignments, type NativeAcceptance, type SetupStep } from './native-assignments.ts';
import { createNativeReview } from './native-review.ts';
import type { HistorySource } from './native-history.ts';
import { createCloneApi, createCloneSource } from './native-clone.ts';
import { classStore, openDatabase } from './database.ts';
import { assertClassAccess, classAccessStore, createClassAccess } from './class-access.ts';
import { createEnrollment } from './enrollment.ts';
import { invitationStore } from './invitations.ts';
import { rosterStore } from './roster.ts';
import { handleTeacher } from './teacher.ts';
import { createGitHub, GitHubError } from './github.ts';
import type { Account, GitHub, GitHubConfig } from './github.ts';
import { escapeHtml as h, expiredForm, HttpError, page, positiveId, readForm, redirect } from './http.ts';
import { createSessions, signInLink } from './session.ts';
import { studentAssignments, registrationStatusPanel, studentRegistrationStatus, studentRoster, studentSignIn } from './student.ts';
import { renderSetup, type StudentSetupState } from './student-setup.ts';

function setupKey(classId: number, assignmentId: number, rosterId: number, accountId: number) {
	return `${classId}:${assignmentId}:${rosterId}:${accountId}`;
}

export type AppConfig = {
	databasePath: string;
	historyDir?: string;
	webhookSecret?: string;
	origin: string;
	teacherIds: ReadonlySet<number>;
	github: GitHubConfig;
};

export function createApp(config: AppConfig, options: { github?: GitHub; historySource?: HistorySource } = {}) {
	const github = options.github ?? createGitHub(config.github, config.origin);
	const sessions = createSessions(config.origin, github);
	const db = openDatabase(config.databasePath);
	const classes = classStore(db);
	const roster = rosterStore(db);
	const organization = config.github.organization;
	const native = createNativeAssignments(db, github.native, organization, config.teacherIds);
	const review = createNativeReview({
		db, native, github: github.native, organization, roster, classSlug: id => classes.find(id)!.slug, source: options.historySource,
		archiveDir: config.historyDir ?? join(dirname(config.databasePath), 'history'),
	});
	const clone = createCloneApi(config.teacherIds, createCloneSource(classes, roster, native, review));
	const invitations = invitationStore(db);
	const access = classAccessStore(db);
	const classAccess = createClassAccess(github, classes, roster, invitations, access);
	const enrollment = createEnrollment(github, classes, roster, invitations, access);
	const invitationUrl = `https://github.com/orgs/${encodeURIComponent(config.github.organization)}/invitation`;
	const css = readFileSync(new URL('./style.css', import.meta.url));
	const classTabsScript = readFileSync(new URL('./class-tabs.js', import.meta.url));
	const teacherReviewScript = readFileSync(new URL('./teacher-review.js', import.meta.url));
	const teacherDialogsScript = readFileSync(new URL('./teacher-dialogs.js', import.meta.url));
	const studentSetupScript = readFileSync(new URL('./student-setup.js', import.meta.url));
	const assignmentInviteScript = readFileSync(new URL('./assignment-invite.js', import.meta.url));
	const logo = readFileSync(new URL('./logo.png', import.meta.url));
	const setupJobs = new Map<string, { step: SetupStep; task: Promise<void> }>();
	const setupFailures = new Map<string, { step: SetupStep; error: string }>();

	function assertNativeLink(classId: number, rosterId: number, accountId: number) {
		assertClassAccess(access, classId, accountId);
		if (roster.linkedEntry(classId, accountId)?.id !== rosterId) {
			throw new HttpError(409, 'Your class registration has changed. Ask your teacher to check your account link.');
		}
	}

	function claimRosterName(current: NonNullable<ReturnType<typeof classes.find>>, token: string, form: URLSearchParams, account: Account) {
		const choice = /^(\d+):(\d+)$/.exec(form.get('entryId') ?? '');
		if (!choice) throw new HttpError(400, 'Select your name from the class roster.');
		roster.claim(current.id, token, positiveId(choice[1]), positiveId(choice[2]), account, current.teamId);
	}

	async function refreshPending(classId: number, saved: NativeAcceptance) {
		const { assignmentId, rosterId, accountId } = saved;
		const assertEligible = () => assertNativeLink(classId, rosterId, accountId);
		let conflict: string | undefined;
		try {
			await native.reconcileInvitation(assignmentId, rosterId, accountId, assertEligible);
		} catch (error) {
			if (!(error instanceof HttpError)) throw error;
			if (error.status === 409) conflict = error.message;
			else if (error.status !== 502 && error.status !== 503) throw error;
		}
		assertEligible();
		const latest = native.find(classId, assignmentId) && native.acceptance(assignmentId, rosterId);
		if (!latest || latest.accountId !== accountId) {
			throw new HttpError(409, 'Your assignment repository changed. Reload the page.');
		}
		if (conflict && latest.status === 'pending' && latest.repoId === saved.repoId) {
			return { ...latest, status: 'failed' as const, error: conflict };
		}
		return latest;
	}

	async function handle(request: IncomingMessage, response: ServerResponse) {
		const url = new URL(request.url ?? '/', config.origin);
		const path = url.pathname;
		const session = sessions.get(request);
		if (path.startsWith('/api/clone/')) return clone.api(request, response, url);
		if (path === '/webhooks/github' && request.method === 'POST') {
			return review.handleWebhook(request, response, config.webhookSecret);
		}
		if (request.method === 'GET' && path === '/style.css') {
			response.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
			response.end(css);
			return;
		}
		if (request.method === 'GET' && path === '/class-tabs.js') {
			response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
			response.end(classTabsScript);
			return;
		}
		if (request.method === 'GET' && path === '/teacher-dialogs.js') {
			response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
			response.end(teacherDialogsScript);
			return;
		}
		if (request.method === 'GET' && path === '/teacher-review.js') {
			response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
			response.end(teacherReviewScript);
			return;
		}
		if (request.method === 'GET' && path === '/student-setup.js') {
			response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
			response.end(studentSetupScript);
			return;
		}
		if (request.method === 'GET' && path === '/assignment-invite.js') {
			response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
			response.end(assignmentInviteScript);
			return;
		}
		if (request.method === 'GET' && path === '/logo.png') {
			response.writeHead(200, { 'Content-Type': 'image/png' });
			response.end(logo);
			return;
		}
		if (request.method === 'GET' && path === '/auth/github') {
			return sessions.start(request, response, url.searchParams.get('next'));
		}
		if (request.method === 'GET' && path === '/auth/callback') {
			return sessions.callback(request, response, url.searchParams);
		}
		if (request.method === 'POST' && path === '/auth/logout') {
			if (!session) throw expiredForm();
			await readForm(request, session.csrf);
			return sessions.end(request, response);
		}
		if (path === '/') {
			return page(response, 200, 'Git Rolling', '<p>Use the link your teacher shared to open your class assignments.</p><a href="/teacher">Teacher dashboard</a>');
		}
		if (path === '/teacher' || path.startsWith('/teacher/')) {
			if (!session) {
				return page(response, 401, 'Teacher dashboard', `<section class="panel student-panel"><a class="button" href="${h(signInLink(request.method === 'GET' ? path + url.search : '/teacher'))}">Sign in with GitHub</a></section>`);
			}
			if (!config.teacherIds.has(session.account.id)) {
				throw new HttpError(403, 'This GitHub account does not have access to the teacher dashboard.');
			}
			if (path === '/teacher/cli') return clone.teacher(request, response, session.account, session.csrf);
			if (await review.handleTeacher(request, response, url, { account: session.account.username, csrf: session.csrf })) return;
			return handleTeacher(request, response, url, session.account.username, session.csrf, classes, github, roster, enrollment, classAccess, organization, native, review);
		}
		const invite = /^\/a\/([A-Za-z0-9_-]{8})$/.exec(path);
		if (invite && (request.method === 'GET' || request.method === 'POST')) {
			const assignment = native.findInvite(invite[1]);
			if (!assignment) throw new HttpError(404, 'Assignment invite not found.');
			const { classId, id } = assignment;
			const current = classes.find(classId);
			if (!current) throw new HttpError(404, 'Class not found.');
			if (!session) {
				if (request.method === 'POST') throw expiredForm();
				return studentSignIn(response, current.name, path, true);
			}
			const { account, csrf } = session;
			const setupPath = `/classes/${classId}/native/${id}/setup`;
			const form = request.method === 'POST' ? await readForm(request, csrf) : undefined;
			assertClassAccess(access, classId, account.id);
			if (roster.linkedEntry(classId, account.id)) return redirect(response, setupPath);
			if (form) {
				claimRosterName(current, form.get('registrationToken') ?? '', form, account);
				if (current.teamId === null) await enrollment.enroll(current, account);
				assertClassAccess(access, classId, account.id);
				return redirect(response, setupPath);
			}
			const registration = roster.registration(classId);
			if (!registration.open) throw new HttpError(403, 'Registration is closed. Contact your teacher.');
			return studentRoster(response, current.name, account.username, path, csrf, roster.availableEntries(classId), registration.token);
		}
		const repository = /^\/classes\/(\d+)\/native\/(\d+)\/(repository|invitation)$/.exec(path);
		if (request.method === 'GET' && repository) {
			if (!session) throw new HttpError(401, 'Sign in to your class to open this repository.');
			const classId = positiveId(repository[1]), assignmentId = positiveId(repository[2]);
			const accountId = session.account.id;
			function ownedRepository() {
				assertClassAccess(access, classId, accountId);
				const entry = roster.linkedEntry(classId, accountId);
				const acceptance = entry && native.find(classId, assignmentId) && native.acceptance(assignmentId, entry.id);
				if (!acceptance?.repoId || acceptance.accountId !== accountId || !['ready', 'pending'].includes(acceptance.status)) {
					throw new HttpError(403, 'This repository is unavailable for your class registration.');
				}
				return acceptance.repoId;
			}
			const id = ownedRepository();
			const remote = await review.repositoryUrl(id).catch(() => {
				throw new HttpError(502, 'GitHub could not verify the private repository. Retry from your class page.');
			});
			if (ownedRepository() !== id) throw new HttpError(409, 'Your assignment repository changed. Reload the page.');
			return redirect(response, remote.replace(/\.git$/, '') + (repository[3] === 'invitation' ? '/invitations' : ''));
		}
		const setup = /^\/classes\/(\d+)\/native\/(\d+)\/(start|setup|setup\.json)$/.exec(path);
		const starting = request.method === 'POST' && setup?.[3] === 'start';
		if (setup && (starting || (request.method === 'GET' && setup[3] !== 'start'))) {
			if (!session) {
				if (starting) throw expiredForm();
				if (setup[3] === 'setup') return studentSignIn(response, 'Repository setup', path);
				throw new HttpError(401, 'Sign in to your class to view repository setup.');
			}
			if (starting) await readForm(request, session.csrf);
			const classId = positiveId(setup[1]), assignmentId = positiveId(setup[2]);
			const { account } = session;
			const current = classes.find(classId);
			if (!current) throw new HttpError(404, 'Class not found.');
			assertClassAccess(access, classId, account.id);
			const linked = roster.linkedEntry(classId, account.id);
			if (!linked) throw new HttpError(403, 'Register with your class before starting a native assignment.');
			const assignment = native.find(classId, assignmentId);
			if (!assignment) throw new HttpError(404, 'Assignment not found in this class.');
			let saved = native.acceptance(assignmentId, linked.id);
			if (saved && saved.accountId !== account.id) {
				throw new HttpError(409, 'The roster account changed. Ask your teacher to reconcile repository access.');
			}
			const key = setupKey(classId, assignmentId, linked.id, account.id);
			const base = `/classes/${classId}/native/${assignmentId}`;
			if (!starting) {
				if (!setupJobs.has(key) && saved?.status === 'pending') saved = await refreshPending(classId, saved);
				const active = setupJobs.get(key);
				const failure = setupFailures.get(key);
				let state: StudentSetupState;
				if (active) state = { status: 'working', step: active.step };
				else if (saved?.status === 'pending' || saved?.status === 'ready') state = { status: saved.status, step: saved.status === 'ready' ? 5 : 4 };
				else if (failure) state = { status: 'failed', ...failure };
				else if (saved) {
					state = { status: 'failed', step: saved.repoId ? 3 : 2, error: saved.error ?? 'Repository setup was interrupted. Try again.' };
				} else state = { status: 'idle', step: 1 };
				if (setup[3] === 'setup.json') {
					response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
					response.end(JSON.stringify(state));
					return;
				}
				return renderSetup(response, assignment.title, base, session.csrf, state, !!assignment.template);
			}
			const eligible = () => assertNativeLink(classId, linked.id, account.id);
			if (!setupJobs.has(key) && saved?.status !== 'ready') {
				setupFailures.delete(key);
				const requestedAt = new Date().toISOString();
				let step: SetupStep = 1;
				const task = enrollment.runForAccount(account.id, () =>
					native.start(classId, current.slug, assignmentId, linked.id, account, eligible,
						() => new Set(roster.entries(classId).flatMap((entry) => entry.account ? [entry.account.id] : [])),
						(next) => { step = next; }, requestedAt))
					.then(() => {}, (error: unknown) => {
						const message = error instanceof HttpError ? error.message : 'Repository setup could not finish. Try again.';
						setupFailures.set(key, { step, error: message });
						if (setupFailures.size > 512) {
							const oldest = setupFailures.keys().next().value;
							if (oldest !== undefined) setupFailures.delete(oldest);
						}
					})
					.finally(() => { setupJobs.delete(key); });
				setupJobs.set(key, { get step() { return step; }, task });
			}
			return redirect(response, base + '/setup');
		}
		const registrationMatch = /^\/register\/(\d+)\/([A-Za-z0-9_-]{43})$/.exec(path);
		const studentClass = /^\/classes\/(\d+)$/.exec(path);
		const enrollmentCheck = /^\/classes\/(\d+)\/check$/.exec(path);
		const classPath = registrationMatch ?? studentClass;
		if (request.method === 'POST' && (registrationMatch || enrollmentCheck)) {
			const classId = positiveId((registrationMatch ?? enrollmentCheck)![1]);
			const current = classes.find(classId);
			if (!current) throw new HttpError(404, 'Class not found.');
			if (!session) throw expiredForm();
			const form = await readForm(request, session.csrf);
			const { account } = session;
			assertClassAccess(access, classId, account.id);
			if (registrationMatch) {
				const linked = roster.linkedEntry(classId, account.id);
				if (linked) throw new HttpError(409, 'Your GitHub account is already linked to a name in this class.');
				const nativeRegistration = current.teamId === null || native.list(classId).length > 0;
				const membership = nativeRegistration ? 'none' : await github.teamMembership(current.teamId!, account).catch(() => {
					throw new HttpError(502, 'GitHub could not verify your membership. Try again.');
				});
				assertClassAccess(access, classId, account.id);
				if (membership === 'active') return redirect(response, `/classes/${classId}`);
				claimRosterName(current, registrationMatch[2], form, account);
				if (nativeRegistration && current.teamId !== null) return redirect(response, `/classes/${classId}`);
			} else if (!roster.linkedEntry(classId, account.id)) {
				throw new HttpError(403, 'Your GitHub account is not linked to a name in this class.');
			}

			await enrollment.enroll(current, account);
			assertClassAccess(access, classId, account.id);
			return redirect(response, `/classes/${classId}`);
		}

		if (request.method === 'GET' && classPath) {
			const classId = positiveId(classPath[1]);
			const current = classes.find(classId);
			if (!current) throw new HttpError(404, 'Class not found.');
			if (!session) return studentSignIn(response, current.name, path, current.teamId === null || native.list(classId).length > 0);
			const { account } = session;
			assertClassAccess(access, classId, account.id);
			const assignments = native.list(classId);
			const membership = current.teamId === null ? 'none' : await github.teamMembership(current.teamId, account).catch(() => undefined);
			assertClassAccess(access, classId, account.id);
			const latest = classes.find(classId);
			if (!latest || latest.teamId !== current.teamId) throw new HttpError(409, 'The class has changed. Reload the page.');
			const linked = roster.linkedEntry(classId, account.id);
			if (linked && (assignments.length || latest.teamId === null)) {
				const accepted = assignments.flatMap((assignment) => {
					const a = native.acceptance(assignment.id, linked.id);
					return a && a.accountId === account.id ? [a] : [];
				});
				const refreshed = await Promise.all(accepted.map((saved) => saved.status === 'pending'
					&& !setupJobs.has(setupKey(classId, saved.assignmentId, linked.id, account.id)) ? refreshPending(classId, saved) : saved));
				assertNativeLink(classId, linked.id, account.id);
				const personalized = assignments.map((a) => ({ ...a, deadline: review.individualDeadline(a.id, linked.id) ?? a.deadline }));
				const activeSetupIds = new Set(assignments.filter(({ id }) => setupJobs.has(setupKey(classId, id, linked.id, account.id)))
					.map(({ id }) => id));
				const nativeRows = nativeStudentAssignments(classId, personalized, refreshed, activeSetupIds);
				const legacy = classes.assignments(classId);
				const pending = latest.teamId !== null && legacy.length && membership !== 'active'
					? registrationStatusPanel(latest, linked, session.csrf, invitationUrl) : '';
				return studentAssignments(response, latest.name, legacy, nativeRows, !!legacy.length && membership === 'active', pending);
			}
			if (membership === 'active' && !(registrationMatch && assignments.length && !linked)) {
				if (linked) roster.setStatus(classId, linked.id, account, 'active');
				return studentAssignments(response, latest.name, classes.assignments(classId));
			}
			if (linked) return studentRegistrationStatus(response, latest, linked, session.csrf, invitationUrl);
			if (membership === undefined && !assignments.length) throw new HttpError(502, 'GitHub could not verify your membership. Try again.');
			if (registrationMatch) {
				const registration = roster.registration(classId);
				if (registration.open && registration.token === registrationMatch[2]) {
					return studentRoster(response, latest.name, account.username, path, session.csrf, roster.availableEntries(classId));
				}
				throw new HttpError(403, 'Registration is closed or the link has been replaced.');
			}
			if (current.teamId === null || assignments.length) throw new HttpError(403, 'Use the registration link shared by your teacher to join this class.');
			throw new HttpError(403, 'Your GitHub account is not a member of this class’s student team.');
		}
		throw new HttpError(404, 'Page not found.');
	}

	const server = createServer((request, response) => {
		response.setHeader('Cache-Control', 'no-store');
		response.setHeader('Referrer-Policy', 'no-referrer');
		response.setHeader('X-Content-Type-Options', 'nosniff');
		response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
		void handle(request, response).catch((error: unknown) => {
			if (response.headersSent) return response.destroy();
			const status = error instanceof HttpError ? error.status : error instanceof GitHubError ? 502 : 500;
			const message = error instanceof HttpError ? error.message : status === 502 ? 'GitHub did not respond. Try again.' : 'Something went wrong. Try again.';
			page(response, status, 'Git Rolling', `<p>${h(message)}</p>`);
		});
	});
	let stopPolling: (() => void | Promise<void>) | undefined;
	server.once('listening', () => { stopPolling = review.startPolling(); });
	server.once('close', () => {
		void Promise.allSettled([Promise.resolve(stopPolling?.()), ...[...setupJobs.values()].map(({ task }) => task)])
			.then(() => db.close());
	});
	return server;
}
