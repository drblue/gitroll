import type { IncomingMessage, ServerResponse } from 'node:http';
import type { classStore, Assignment, Class } from './database.ts';
import type { GitHub, Team } from './github.ts';
import { assertClassAccess, type createClassAccess } from './class-access.ts';
import type { createEnrollment } from './enrollment.ts';
import type { rosterStore } from './roster.ts';
import { accountLinkControls, resetAccountLink, updateAccountLink } from './teacher-account-links.ts';
import { teacherRegistration, teacherRoster, updateRoster } from './teacher-roster.ts';
import { csrfInput, escapeHtml as h, HttpError, page, positiveId, readForm, redirect } from './http.ts';

function teamSelect(teams: Team[], selected?: number): string {
	const options = teams.map((team) =>
		`<option value="${team.id}"${team.id === selected ? ' selected' : ''}>${h(team.name)}</option>`,
	).join('');
	const unavailable = selected !== undefined && !teams.some((team) => team.id === selected);
	return `<label>Classroom 50 student team<select name="teamId" required>
		<option value="">${unavailable ? 'The previous team is unavailable. Select a new team.' : 'Select a student team'}</option>${options}
	</select></label>`;
}

function classForm(path: string, csrf: string, teams: Team[], current?: Class): string {
	return `<form method="post" action="${h(path)}">
		${csrfInput(csrf)}
		<label>Class name<input name="name" required maxlength="120" value="${h(current?.name ?? '')}"></label>
		${teamSelect(teams, current?.teamId)}
		<button>${current ? 'Save class' : 'Create class'}</button>
	</form>`;
}

function assignmentForm(path: string, csrf: string, current?: Assignment): string {
	const action = current ? `${path}/${current.id}` : path;
	return `<form method="post" action="${h(action)}">
		${csrfInput(csrf)}
		<label>Assignment title<input name="title" required maxlength="120" value="${h(current?.title ?? '')}"></label>
		<label>Assignment link<input name="url" type="url" required maxlength="2048" value="${h(current?.url ?? '')}"></label>
		<button>${current ? 'Save assignment' : 'Add assignment'}</button>
	</form>
	${current ? `<form method="post" action="${h(action)}/delete">${csrfInput(csrf)}<button class="secondary">Remove assignment</button></form>` : ''}`;
}

function requiredText(form: URLSearchParams, key: string, label: string): string {
	const value = form.get(key)?.trim();
	if (!value || value.length > 120) throw new HttpError(400, `${label} must be 1–120 characters long.`);
	return value;
}

function assignmentUrl(form: URLSearchParams): string {
	const value = form.get('url')?.trim();
	const url = value && value.length <= 2048 ? URL.parse(value) : null;
	if (!url || url.protocol !== 'https:' || url.username || url.password) {
		throw new HttpError(400, 'Enter a valid HTTPS link to the Classroom 50 assignment.');
	}
	return url.href;
}

export async function handleTeacher(
	request: IncomingMessage, response: ServerResponse, path: string,
	accountName: string, csrf: string, store: ReturnType<typeof classStore>, github: GitHub, roster: ReturnType<typeof rosterStore>,
	enrollment: ReturnType<typeof createEnrollment>, access: ReturnType<typeof createClassAccess>,
) {
	const accessMatch = /^\/teacher\/classes\/(\d+)\/access\/(\d+)$/.exec(path);
	if (request.method === 'POST' && accessMatch) {
		const current = store.find(positiveId(accessMatch[1]));
		if (!current) throw new HttpError(404, 'Class not found.');
		const accountId = positiveId(accessMatch[2]);
		const form = await readForm(request, csrf);
		if (positiveId(form.get('teamId')) !== current.teamId) throw new HttpError(409, 'The student team has changed. Reload the page.');
		const action = form.get('action');
		if (action === 'revoke') {
			await enrollment.runForAccount(accountId, () => access.revoke(current, accountId));
		} else if (action === 'restore') {
			await enrollment.runForAccount(accountId, () => access.restoreEligibility(current, accountId));
		} else {
			throw new HttpError(400, 'Select a class access action.');
		}
		return redirect(response, `/teacher/classes/${current.id}`);
	}
	const retryMatch = /^\/teacher\/classes\/(\d+)\/roster\/(\d+)\/retry$/.exec(path);
	if (request.method === 'POST' && retryMatch) {
		const form = await readForm(request, csrf);
		const classId = positiveId(retryMatch[1]);
		const current = store.find(classId);
		const entry = roster.entry(classId, positiveId(retryMatch[2]));
		if (!current || !entry) throw new HttpError(404, 'This name was not found on the class roster.');
		if (entry.account?.id !== positiveId(form.get('accountId'))) {
			throw new HttpError(409, 'The account link has changed. Reload the page.');
		}
		assertClassAccess(access, classId, entry.account.id);
		await enrollment.enroll(current, entry.account);
		return redirect(response, `/teacher/classes/${classId}`);
	}
	const accountLinkMatch = /^\/teacher\/classes\/(\d+)\/account-links\/(\d+)$/.exec(path);
	if (request.method === 'POST' && accountLinkMatch) {
		const current = store.find(positiveId(accountLinkMatch[1]));
		if (!current) throw new HttpError(404, 'Class not found.');
		return updateAccountLink(request, response, csrf, github, roster, current, positiveId(accountLinkMatch[2]), enrollment.isPending, access);
	}
	const resetMatch = /^\/teacher\/classes\/(\d+)\/roster\/(\d+)\/unlink$/.exec(path);
	if (request.method === 'POST' && resetMatch) {
		const classId = positiveId(resetMatch[1]);
		if (!store.find(classId)) throw new HttpError(404, 'Class not found.');
		return resetAccountLink(request, response, csrf, roster, classId, positiveId(resetMatch[2]), enrollment.isPending);
	}
	const rosterMatch = /^\/teacher\/classes\/(\d+)\/roster(?:\/(import|(\d+)(\/delete)?))?$/.exec(path);
	if (request.method === 'POST' && rosterMatch) {
		const classId = positiveId(rosterMatch[1]);
		if (!store.find(classId)) throw new HttpError(404, 'Class not found.');
		return updateRoster(request, response, `/teacher/classes/${classId}`, csrf, roster, classId, rosterMatch[2] === 'import' ? 'import' : rosterMatch[3], !!rosterMatch[4], enrollment.isPending);
	}
	const registrationMatch = /^\/teacher\/classes\/(\d+)\/registration$/.exec(path);
	if (request.method === 'POST' && registrationMatch) {
		const classId = positiveId(registrationMatch[1]);
		if (!store.find(classId)) throw new HttpError(404, 'Class not found.');
		const form = await readForm(request, csrf);
		const action = form.get('action');
		if (action !== 'open' && action !== 'close' && action !== 'rotate') throw new HttpError(400, 'Select a registration action.');
		roster.updateRegistration(classId, action);
		return redirect(response, `/teacher/classes/${classId}`);
	}
	const classMatch = /^\/teacher\/classes\/(\d+)(?:\/(assignments)(?:\/(\d+)(\/delete)?)?)?$/.exec(path);
	const current = classMatch ? store.find(positiveId(classMatch[1])) : undefined;
	if (classMatch && !current) throw new HttpError(404, 'Class not found.');
	if (request.method === 'GET' && path === '/teacher') {
		const classes = store.list();
		const links = classes.length
			? '<ul>' + classes.map((item) => `<li><a href="/teacher/classes/${item.id}">${h(item.name)}</a></li>`).join('') + '</ul>'
			: '<p>You have no classes yet.</p>';
		const teams = await github.listTeams();
		return page(response, 200, 'Classes', `
			<p>Signed in as ${h(accountName)}</p>
			${links}
			<section><h2>New class</h2>${teams.length ? classForm('/teacher/classes', csrf, teams) : '<p>No student teams are available in the GitHub organization.</p>'}</section>
			<form method="post" action="/auth/logout">${csrfInput(csrf)}<button class="secondary">Sign out</button></form>
		`);
	}
	if (request.method === 'GET' && current && !classMatch?.[2]) {
		const teacherPath = `/teacher/classes/${current.id}`;
		const assignments = store.assignments(current.id);
		const [teams, accountLinks] = await Promise.all([
			github.listTeams(), accountLinkControls(teacherPath, csrf, github, roster, current, access),
		]);
		return page(response, 200, current.name, `
			<p><a href="/teacher">All classes</a> · <a href="/classes/${current.id}">Open the student page</a></p>
			<section><h2>Class settings</h2>${classForm(teacherPath, csrf, teams, current)}</section>
			${teacherRegistration(teacherPath, csrf, current.id, roster.registration(current.id))}
			${teacherRoster(teacherPath, csrf, roster, current.id, accountLinks)}
			${accountLinks.section}
			<section><h2>Assignments</h2>
				${assignments.length ? assignments.map((item) => `<article>${assignmentForm(teacherPath + '/assignments', csrf, item)}</article>`).join('') : '<p>This class has no assignments yet.</p>'}
				<h3>New assignment</h3>${assignmentForm(teacherPath + '/assignments', csrf)}
			</section>
		`);
	}
	if (request.method === 'POST' && (path === '/teacher/classes' || current)) {
		const form = await readForm(request, csrf);
		if (!classMatch?.[2]) {
			const name = requiredText(form, 'name', 'Class name');
			const teamId = positiveId(form.get('teamId'));
			if (!(await github.listTeams()).some((team) => team.id === teamId)) {
				throw new HttpError(400, 'Select an existing student team in the GitHub organization.');
			}
			const id = store.save(name, teamId, current?.id);
			return redirect(response, `/teacher/classes/${id}`);
		}
		if (current) {
			const id = classMatch[3] ? positiveId(classMatch[3]) : undefined;
			const updated = id !== undefined && classMatch[4]
				? store.removeAssignment(current.id, id)
				: store.saveAssignment(current.id, requiredText(form, 'title', 'Assignment title'), assignmentUrl(form), id);
			if (!updated) throw new HttpError(404, 'Assignment not found in this class.');
			return redirect(response, `/teacher/classes/${current.id}`);
		}
	}
	throw new HttpError(404, 'Page not found.');
}
