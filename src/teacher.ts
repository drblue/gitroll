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
	return `<label>Studentteam i Classroom 50<select name="teamId" required>
		<option value="">${unavailable ? 'Det tidigare teamet finns inte. Välj ett nytt team.' : 'Välj studentteam'}</option>${options}
	</select></label>`;
}

function classForm(path: string, csrf: string, teams: Team[], current?: Class): string {
	return `<form method="post" action="${h(path)}">
		${csrfInput(csrf)}
		<label>Klassnamn<input name="name" required maxlength="120" value="${h(current?.name ?? '')}"></label>
		${teamSelect(teams, current?.teamId)}
		<button>${current ? 'Spara klass' : 'Skapa klass'}</button>
	</form>`;
}

function assignmentForm(path: string, csrf: string, current?: Assignment): string {
	const action = current ? `${path}/${current.id}` : path;
	return `<form method="post" action="${h(action)}">
		${csrfInput(csrf)}
		<label>Uppgiftens titel<input name="title" required maxlength="120" value="${h(current?.title ?? '')}"></label>
		<label>Länk till uppgiften<input name="url" type="url" required maxlength="2048" value="${h(current?.url ?? '')}"></label>
		<button>${current ? 'Spara uppgift' : 'Lägg till uppgift'}</button>
	</form>
	${current ? `<form method="post" action="${h(action)}/delete">${csrfInput(csrf)}<button class="secondary">Ta bort uppgift</button></form>` : ''}`;
}

function requiredText(form: URLSearchParams, key: string, label: string): string {
	const value = form.get(key)?.trim();
	if (!value || value.length > 120) throw new HttpError(400, `${label} måste innehålla 1–120 tecken.`);
	return value;
}

function assignmentUrl(form: URLSearchParams): string {
	const value = form.get('url')?.trim();
	const url = value && value.length <= 2048 ? URL.parse(value) : null;
	if (!url || url.protocol !== 'https:' || url.username || url.password) {
		throw new HttpError(400, 'Ange en giltig HTTPS-länk till uppgiften i Classroom 50.');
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
		if (!current) throw new HttpError(404, 'Klassen finns inte.');
		const accountId = positiveId(accessMatch[2]);
		const form = await readForm(request);
		if (form.get('csrf') !== csrf) throw new HttpError(403, 'Formuläret har gått ut. Ladda om sidan.');
		if (positiveId(form.get('teamId')) !== current.teamId) throw new HttpError(409, 'Studentteamet har ändrats. Ladda om sidan.');
		const action = form.get('action');
		if (action === 'revoke') {
			await enrollment.runForAccount(accountId, () => access.revoke(current, accountId));
		} else if (action === 'restore') {
			await enrollment.runForAccount(accountId, () => access.restoreEligibility(current, accountId));
		} else {
			throw new HttpError(400, 'Välj en åtgärd för klassåtkomst.');
		}
		return redirect(response, `/teacher/classes/${current.id}`);
	}
	const retryMatch = /^\/teacher\/classes\/(\d+)\/roster\/(\d+)\/retry$/.exec(path);
	if (request.method === 'POST' && retryMatch) {
		const form = await readForm(request);
		if (form.get('csrf') !== csrf) throw new HttpError(403, 'Formuläret har gått ut. Ladda om sidan.');
		const classId = positiveId(retryMatch[1]);
		const current = store.find(classId);
		const entry = roster.entry(classId, positiveId(retryMatch[2]));
		if (!current || !entry) throw new HttpError(404, 'Namnet finns inte i den här klassen.');
		if (entry.account?.id !== positiveId(form.get('accountId'))) {
			throw new HttpError(409, 'Kontokopplingen har ändrats. Ladda om sidan.');
		}
		assertClassAccess(access, classId, entry.account.id);
		if (entry.status === 'active') throw new HttpError(409, 'Registreringen är redan slutförd.');
		await enrollment.enroll(current, entry.account);
		return redirect(response, `/teacher/classes/${classId}`);
	}
	const accountLinkMatch = /^\/teacher\/classes\/(\d+)\/account-links\/(\d+)$/.exec(path);
	if (request.method === 'POST' && accountLinkMatch) {
		const current = store.find(positiveId(accountLinkMatch[1]));
		if (!current) throw new HttpError(404, 'Klassen finns inte.');
		return updateAccountLink(request, response, csrf, github, roster, current, positiveId(accountLinkMatch[2]), enrollment.isPending, access);
	}
	const resetMatch = /^\/teacher\/classes\/(\d+)\/roster\/(\d+)\/unlink$/.exec(path);
	if (request.method === 'POST' && resetMatch) {
		const classId = positiveId(resetMatch[1]);
		if (!store.find(classId)) throw new HttpError(404, 'Klassen finns inte.');
		return resetAccountLink(request, response, csrf, roster, classId, positiveId(resetMatch[2]), enrollment.isPending);
	}
	const rosterMatch = /^\/teacher\/classes\/(\d+)\/roster(?:\/(import|(\d+)(\/delete)?))?$/.exec(path);
	if (request.method === 'POST' && rosterMatch) {
		const classId = positiveId(rosterMatch[1]);
		if (!store.find(classId)) throw new HttpError(404, 'Klassen finns inte.');
		return updateRoster(request, response, `/teacher/classes/${classId}`, csrf, roster, classId, rosterMatch[2] === 'import' ? 'import' : rosterMatch[3], !!rosterMatch[4], enrollment.isPending);
	}
	const registrationMatch = /^\/teacher\/classes\/(\d+)\/registration$/.exec(path);
	if (request.method === 'POST' && registrationMatch) {
		const classId = positiveId(registrationMatch[1]);
		if (!store.find(classId)) throw new HttpError(404, 'Klassen finns inte.');
		const form = await readForm(request);
		if (form.get('csrf') !== csrf) throw new HttpError(403, 'Formuläret har gått ut. Ladda om sidan.');
		const action = form.get('action');
		if (action !== 'open' && action !== 'close' && action !== 'rotate') throw new HttpError(400, 'Välj en registreringsåtgärd.');
		roster.updateRegistration(classId, action);
		return redirect(response, `/teacher/classes/${classId}`);
	}
	const classMatch = /^\/teacher\/classes\/(\d+)(?:\/(assignments)(?:\/(\d+)(\/delete)?)?)?$/.exec(path);
	const current = classMatch ? store.find(positiveId(classMatch[1])) : undefined;
	if (classMatch && !current) throw new HttpError(404, 'Klassen finns inte.');
	if (request.method === 'GET' && path === '/teacher') {
		const classes = store.list();
		const links = classes.length
			? '<ul>' + classes.map((item) => `<li><a href="/teacher/classes/${item.id}">${h(item.name)}</a></li>`).join('') + '</ul>'
			: '<p>Du har inga klasser ännu.</p>';
		const teams = await github.listTeams();
		return page(response, 200, 'Klasser', `
			<p>Inloggad som ${h(accountName)}</p>
			${links}
			<section><h2>Ny klass</h2>${teams.length ? classForm('/teacher/classes', csrf, teams) : '<p>Det finns inga tillgängliga team i GitHub-organisationen.</p>'}</section>
			<form method="post" action="/auth/logout">${csrfInput(csrf)}<button class="secondary">Logga ut</button></form>
		`);
	}
	if (request.method === 'GET' && current && !classMatch?.[2]) {
		const teacherPath = `/teacher/classes/${current.id}`;
		const assignments = store.assignments(current.id);
		const [teams, accountLinks] = await Promise.all([
			github.listTeams(), accountLinkControls(teacherPath, csrf, github, roster, current, access),
		]);
		return page(response, 200, current.name, `
			<p><a href="/teacher">Alla klasser</a> · <a href="/classes/${current.id}">Öppna klassens elevsida</a></p>
			<section><h2>Klassinställningar</h2>${classForm(teacherPath, csrf, teams, current)}</section>
			${teacherRegistration(teacherPath, csrf, current.id, roster.registration(current.id))}
			${teacherRoster(teacherPath, csrf, roster, current.id, accountLinks.forRow, accountLinks.isRevoked)}
			${accountLinks.section}
			<section><h2>Uppgifter</h2>
				${assignments.length ? assignments.map((item) => `<article>${assignmentForm(teacherPath + '/assignments', csrf, item)}</article>`).join('') : '<p>Klassen har inga uppgifter ännu.</p>'}
				<h3>Ny uppgift</h3>${assignmentForm(teacherPath + '/assignments', csrf)}
			</section>
		`);
	}
	if (request.method === 'POST' && (path === '/teacher/classes' || current)) {
		const form = await readForm(request);
		if (form.get('csrf') !== csrf) throw new HttpError(403, 'Formuläret har gått ut. Ladda om sidan.');
		if (!classMatch?.[2]) {
			const name = requiredText(form, 'name', 'Klassnamnet');
			const teamId = positiveId(form.get('teamId'));
			if (!(await github.listTeams()).some((team) => team.id === teamId)) {
				throw new HttpError(400, 'Välj ett befintligt team i GitHub-organisationen.');
			}
			const id = store.save(name, teamId, current?.id);
			return redirect(response, `/teacher/classes/${id}`);
		}
		if (current) {
			const id = classMatch[3] ? positiveId(classMatch[3]) : undefined;
			const updated = id !== undefined && classMatch[4]
				? store.removeAssignment(current.id, id)
				: store.saveAssignment(current.id, requiredText(form, 'title', 'Titeln'), assignmentUrl(form), id);
			if (!updated) throw new HttpError(404, 'Uppgiften finns inte i den här klassen.');
			return redirect(response, `/teacher/classes/${current.id}`);
		}
	}
	throw new HttpError(404, 'Sidan finns inte.');
}
