import type { IncomingMessage, ServerResponse } from 'node:http';
import type { classStore, Class } from './database.ts';
import type { GitHub, Team } from './github.ts';
import { assertClassAccess, type createClassAccess } from './class-access.ts';
import type { createEnrollment } from './enrollment.ts';
import type { rosterStore } from './roster.ts';
import { accountLinkControls, linkAccountByUsername, resetAccountLink, updateAccountLink } from './teacher-account-links.ts';
import { teacherRegistration, teacherRoster, updateRoster } from './teacher-roster.ts';
import { teacherAssignments } from './teacher-assignments.ts';
import { csrfInput, escapeHtml as h, HttpError, page, positiveId, readForm, redirect } from './http.ts';

function sectionIcon(path: string) {
	return `<svg class="nav-icon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
}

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
	return `<form class="stack" method="post" action="${h(path)}">
		${csrfInput(csrf)}
		<label>Class name<input name="name" required maxlength="120" value="${h(current?.name ?? '')}"></label>
		${teamSelect(teams, current?.teamId)}
		<button>${current ? 'Save class' : 'Create class'}</button>
	</form>`;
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
	request: IncomingMessage, response: ServerResponse, url: URL,
	accountName: string, csrf: string, store: ReturnType<typeof classStore>, github: GitHub, roster: ReturnType<typeof rosterStore>,
	enrollment: ReturnType<typeof createEnrollment>, access: ReturnType<typeof createClassAccess>, organization: string,
) {
	const path = url.pathname;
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
	const rowLinkMatch = /^\/teacher\/classes\/(\d+)\/roster\/(\d+)\/(link|unlink)$/.exec(path);
	if (request.method === 'POST' && rowLinkMatch) {
		const current = store.find(positiveId(rowLinkMatch[1]));
		if (!current) throw new HttpError(404, 'Class not found.');
		const entryId = positiveId(rowLinkMatch[2]);
		if (rowLinkMatch[3] === 'link') {
			return linkAccountByUsername(request, response, csrf, github, roster, current, entryId, enrollment.isPending, access);
		}
		return resetAccountLink(request, response, csrf, roster, current.id, entryId, enrollment.isPending);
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
		return redirect(response, `/teacher/classes/${classId}?tab=registration`);
	}
	const classMatch = /^\/teacher\/classes\/(\d+)(?:\/(assignments)(?:\/(\d+)(\/delete)?)?)?$/.exec(path);
	const current = classMatch ? store.find(positiveId(classMatch[1])) : undefined;
	if (classMatch && !current) throw new HttpError(404, 'Class not found.');
	if (request.method === 'GET' && path === '/teacher') {
		const classes = store.list();
		const teams = await github.listTeams();
		const links = classes.length
			? `<ul class="teacher-class-list">${classes.map((item) => {
				const slug = teams.find((team) => team.id === item.teamId)?.slug.slice('classroom50-'.length);
				const external = slug && `https://classroom50.org/${encodeURIComponent(organization)}/${encodeURIComponent(slug)}`;
				return `<li>
					<a class="class-link" href="/teacher/classes/${item.id}">${h(item.name)}</a>
					${external ? `<a class="button secondary" href="${h(external)}" target="_blank" rel="noopener noreferrer">Open in Classroom 50</a>` : ''}
				</li>`;
			}).join('')}</ul>`
			: '<p class="muted">You have no classes yet.</p>';
		return page(response, 200, 'Classes', `
			<div class="overview-grid">
				<section class="panel" aria-label="Your classes">
					<div class="section-heading"><h2>Class directory</h2><span class="list-total">${classes.length}</span></div>${links}
				</section>
				<section class="panel"><h2>New class</h2>${teams.length ? classForm('/teacher/classes', csrf, teams) : '<p>No student teams are available in the GitHub organization.</p>'}</section>
			</div>
		`, { account: accountName, csrf });
	}
	if (request.method === 'GET' && current && !classMatch?.[2]) {
		const teacherPath = `/teacher/classes/${current.id}`;
		const requestedTab = url.searchParams.get('tab');
		const tab = requestedTab === 'assignments' || requestedTab === 'registration' ? requestedTab : 'roster';
		const [teams, accountLinks] = await Promise.all([
			github.listTeams().catch(() => undefined),
			accountLinkControls(teacherPath, csrf, github, roster, current, access),
		]);
		const assignments = store.assignments(current.id);
		const tabs = [
			{ id: 'roster', icon: 'M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M17 4a4 4 0 0 1 0 7 M20 21v-2a4 4 0 0 0-3-4', label: 'Roster', content: `<div class="class-content">
				${teacherRoster(teacherPath, csrf, roster, current.id, accountLinks)}
				${accountLinks.section}
			</div>` },
			{ id: 'assignments', icon: 'M6 3h9l4 4v14H6z M14 3v5h5 M9 12h7 M9 16h5', label: 'Assignments', count: assignments.length, content: teacherAssignments(teacherPath + '/assignments', csrf, assignments) },
			{ id: 'registration', icon: 'M10 13a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-2 2 M14 11a4 4 0 0 0-6 0l-4 4a4 4 0 0 0 6 6l2-2', label: 'Registration', content: `<div class="class-grid">
				${teacherRegistration(teacherPath, csrf, current.id, roster.registration(current.id))}
				<details class="panel settings-disclosure"><summary>Class settings</summary>
					<div class="detail-body">${teams ? classForm(teacherPath, csrf, teams, current) : '<p>GitHub could not load the student teams. Reload the page to try again.</p>'}</div>
				</details>
			</div>` },
		];
		return page(response, 200, current.name, `
			<div class="class-workspace">
				<nav class="section-nav" data-class-tabs aria-label="Class sections">
					${tabs.map(({ id, label, icon, count }) => `<a id="${id}-tab" data-tab="${id}" href="${teacherPath}?tab=${id}"${tab === id ? ' aria-current="page"' : ''}>${label}${sectionIcon(icon)}${count !== undefined ? `<span class="nav-count">${count}</span>` : ''}</a>`).join('')}
				</nav>
				<div class="class-panes">${tabs.map(({ id, content }) => `<div id="${id}-panel"${tab === id ? '' : ' hidden'}>${content}</div>`).join('')}</div>
			</div>
			<script type="module" src="/class-tabs.js"></script>
		`, {
			account: accountName, csrf,
			back: '<a class="back-link" href="/teacher">All classes</a>',
			action: `<a class="button secondary student-view" href="/classes/${current.id}">Open the student page</a>`,
		});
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
			return redirect(response, `/teacher/classes/${id}${current ? '?tab=registration' : ''}`);
		}
		if (current) {
			const id = classMatch[3] ? positiveId(classMatch[3]) : undefined;
			const removing = id !== undefined && classMatch[4];
			if (removing && form.get('confirm') !== 'remove') throw new HttpError(400, 'Confirm that you want to remove the assignment link.');
			const updated = removing
				? store.removeAssignment(current.id, id)
				: store.saveAssignment(current.id, requiredText(form, 'title', 'Assignment title'), assignmentUrl(form), id);
			if (!updated) throw new HttpError(404, 'Assignment not found in this class.');
			return redirect(response, `/teacher/classes/${current.id}?tab=assignments`);
		}
	}
	throw new HttpError(404, 'Page not found.');
}
