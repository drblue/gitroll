import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { classStore, openDatabase } from './database.ts';
import { createEnrollment } from './enrollment.ts';
import { invitationStore } from './invitations.ts';
import { rosterStore } from './roster.ts';
import { handleTeacher } from './teacher.ts';
import { createGitHub, GitHubError } from './github.ts';
import type { GitHub, GitHubConfig } from './github.ts';
import { escapeHtml as h, HttpError, page, positiveId, readForm, redirect } from './http.ts';
import { createSessions, signInLink } from './session.ts';
import { studentAssignments, studentRegistrationStatus, studentRoster, studentSignIn } from './student.ts';

export type AppConfig = {
	databasePath: string;
	origin: string;
	teacherIds: ReadonlySet<number>;
	github: GitHubConfig;
};

export function createApp(config: AppConfig, options: { github?: GitHub } = {}) {
	const github = options.github ?? createGitHub(config.github, config.origin);
	const sessions = createSessions(config.origin, github);
	const db = openDatabase(config.databasePath);
	const classes = classStore(db);
	const roster = rosterStore(db);
	const enrollment = createEnrollment(github, classes, roster, invitationStore(db));
	const invitationUrl = `https://github.com/orgs/${encodeURIComponent(config.github.organization)}/invitation`;
	const css = readFileSync(new URL('./style.css', import.meta.url));

	async function handle(request: IncomingMessage, response: ServerResponse) {
		const url = new URL(request.url ?? '/', config.origin);
		const path = url.pathname;
		const session = sessions.get(request);
		if (request.method === 'GET' && path === '/style.css') {
			response.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
			response.end(css);
			return;
		}
		if (request.method === 'GET' && path === '/auth/github') {
			return sessions.start(request, response, url.searchParams.get('next'));
		}
		if (request.method === 'GET' && path === '/auth/callback') {
			return sessions.callback(request, response, url.searchParams);
		}
		if (request.method === 'POST' && path === '/auth/logout') {
			const form = await readForm(request);
			if (!session || form.get('csrf') !== session.csrf) throw new HttpError(403, 'Formuläret har gått ut. Ladda om sidan.');
			return sessions.end(request, response);
		}
		if (path === '/') {
			return page(response, 200, 'Gitroll', '<p>Gå till länken du fått av din lärare för att öppna klassens uppgifter.</p><a href="/teacher">Lärarsida</a>');
		}
		if (path === '/teacher' || path.startsWith('/teacher/')) {
			if (!session) {
				return page(response, 401, 'Lärarsida', `<a href="${h(signInLink(request.method === 'GET' ? path : '/teacher'))}">Logga in med GitHub</a>`);
			}
			if (!config.teacherIds.has(session.account.id)) {
				throw new HttpError(403, 'Det här GitHub-kontot har inte tillgång till lärarsidan.');
			}
			const retry = /^\/teacher\/classes\/(\d+)\/roster\/(\d+)\/retry$/.exec(path);
			if (request.method === 'POST' && retry) {
				const form = await readForm(request);
				if (form.get('csrf') !== session.csrf) throw new HttpError(403, 'Formuläret har gått ut. Ladda om sidan.');
				const classId = positiveId(retry[1]);
				const current = classes.find(classId);
				const entry = roster.entry(classId, positiveId(retry[2]));
				if (!current || !entry) throw new HttpError(404, 'Namnet finns inte i den här klassen.');
				if (!entry.account || entry.status === 'active') throw new HttpError(409, 'Det finns ingen registrering att försöka slutföra.');
				await enrollment.enroll(current, entry.account);
				return redirect(response, `/teacher/classes/${classId}`);
			}
			return handleTeacher(request, response, path, session.account.username, session.csrf, classes, github, roster);
		}
		const registrationMatch = /^\/register\/(\d+)\/([A-Za-z0-9_-]{43})$/.exec(path);
		const studentClass = /^\/classes\/(\d+)$/.exec(path);
		const enrollmentCheck = /^\/classes\/(\d+)\/check$/.exec(path);
		const classPath = registrationMatch ?? studentClass;
		if (request.method === 'POST' && (registrationMatch || enrollmentCheck)) {
			const classId = positiveId((registrationMatch ?? enrollmentCheck)![1]);
			const current = classes.find(classId);
			if (!current) throw new HttpError(404, 'Klassen finns inte.');
			const form = await readForm(request);
			if (!session || form.get('csrf') !== session.csrf) throw new HttpError(403, 'Formuläret har gått ut. Ladda om sidan.');
			const { account } = session;
			if (registrationMatch) {
				const linked = roster.linkedEntry(classId, account.id);
				if (linked) throw new HttpError(409, 'Ditt GitHub-konto har redan ett namn i klassen.');
				const membership = await github.teamMembership(current.teamId, account).catch(() => {
					throw new HttpError(502, 'GitHub kunde inte bekräfta ditt medlemskap just nu. Försök igen.');
				});
				if (membership === 'active') return redirect(response, `/classes/${classId}`);
				roster.claim(classId, registrationMatch[2], positiveId(form.get('entryId')), account, current.teamId);
			} else if (!roster.linkedEntry(classId, account.id)) {
				throw new HttpError(403, 'Ditt GitHub-konto har inget namn i klassen.');
			}

			await enrollment.enroll(current, account);
			return redirect(response, `/classes/${classId}`);
		}

		if (request.method === 'GET' && classPath) {
			const classId = positiveId(classPath[1]);
			const current = classes.find(classId);
			if (!current) throw new HttpError(404, 'Klassen finns inte.');
			if (!session) return studentSignIn(response, current.name, path);
			const { account } = session;
			const membership = await github.teamMembership(current.teamId, account).catch(() => undefined);
			const latest = classes.find(classId);
			if (!latest || latest.teamId !== current.teamId) throw new HttpError(409, 'Klassen har ändrats. Ladda om sidan.');
			const linked = roster.linkedEntry(classId, account.id);
			if (membership === 'active') {
				if (linked) roster.setStatus(classId, linked.id, account, 'active');
				return studentAssignments(response, latest.name, classes.assignments(classId));
			}
			if (linked) return studentRegistrationStatus(response, latest, linked, session.csrf, invitationUrl);
			if (membership === undefined) throw new HttpError(502, 'GitHub kunde inte bekräfta ditt medlemskap just nu. Försök igen.');
			if (registrationMatch) {
				const registration = roster.registration(classId);
				if (registration.open && registration.token === registrationMatch[2]) {
					return studentRoster(response, latest.name, path, session.csrf, roster.availableEntries(classId));
				}
				throw new HttpError(403, 'Registreringen är stängd eller länken har bytts ut.');
			}
			throw new HttpError(403, 'Ditt GitHub-konto är inte medlem i klassens studentteam.');
		}
		throw new HttpError(404, 'Sidan finns inte.');
	}

	const server = createServer((request, response) => {
		response.setHeader('Cache-Control', 'no-store');
		response.setHeader('Referrer-Policy', 'no-referrer');
		response.setHeader('X-Content-Type-Options', 'nosniff');
		response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
		void handle(request, response).catch((error: unknown) => {
			if (response.headersSent) return response.destroy();
			const status = error instanceof HttpError ? error.status : error instanceof GitHubError ? 502 : 500;
			const message = error instanceof HttpError ? error.message : status === 502 ? 'GitHub kunde inte svara just nu. Försök igen.' : 'Ett fel uppstod. Försök igen.';
			page(response, status, 'Gitroll', `<p>${h(message)}</p>`);
		});
	});
	server.once('close', () => db.close());
	return server;
}
