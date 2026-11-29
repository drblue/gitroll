import type { IncomingMessage, ServerResponse } from 'node:http';
import type { classStore, Class } from './database.ts';
import type { GitHub, Team } from './github.ts';
import { assertClassAccess, type createClassAccess } from './class-access.ts';
import type { createEnrollment } from './enrollment.ts';
import type { rosterStore } from './roster.ts';
import { accountLinkControls, linkAccountByUsername, resetAccountLink, updateAccountLink } from './teacher-account-links.ts';
import { teacherRegistration, teacherRoster, updateRoster } from './teacher-roster.ts';
import { nativeTeacherAssignments, type NativeAssignments } from './native-assignments.ts';
import { formatDeadline, parseDeadline } from './deadlines.ts';
import type { NativeReview } from './native-review.ts';
import { teacherAssignments } from './teacher-assignments.ts';
import { csrfInput, escapeHtml as h, HttpError, page, positiveId, readForm, redirect } from './http.ts';

function sectionIcon(path: string) {
	return `<svg class="nav-icon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
}

function teamSelect(teams: Team[], selected?: number | null): string {
	const options = teams.map((team) =>
		`<option value="${team.id}"${team.id === selected ? ' selected' : ''}>${h(team.name)}</option>`,
	).join('');
	const unavailable = selected != null && !teams.some((team) => team.id === selected);
	return `<label>Classroom 50 student team (optional)<select name="teamId">
		<option value="">${unavailable ? 'The previous team is unavailable. Select a new team.' : 'Native assignments only'}</option>${options}
	</select></label>`;
}

function classForm(path: string, csrf: string, teams: Team[], current?: Class): string {
	return `<form class="stack" method="post" action="${h(path)}">
		${csrfInput(csrf)}
		<label>Class name<input name="name" required maxlength="120" value="${h(current?.name ?? '')}"></label>
		${current ? `<p>Class slug: <code>${h(current.slug)}</code></p>` : '<label>Class slug (optional)<input name="classSlug" maxlength="40" placeholder="Derived from class name"></label>'}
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
	enrollment: ReturnType<typeof createEnrollment>, access: ReturnType<typeof createClassAccess>, organization: string, native: NativeAssignments, review: NativeReview,
) {
	const path = url.pathname;
	const nativeMatch = /^\/teacher\/classes\/(\d+)\/native(?:\/(\d+))?$/.exec(path);
	if (nativeMatch && request.method === 'POST') {
		const classId = positiveId(nativeMatch[1]);
		const course = store.find(classId);
		if (!course) throw new HttpError(404, 'Class not found.');
		const form = await readForm(request, csrf);
		const slug = form.get('slug')?.trim() ?? '';
		if (course.slug.length + slug.length > 59) throw new HttpError(400, `Use an assignment slug of at most ${59 - course.slug.length} characters so every GitHub login fits the repository name.`);
		await native.save(classId, {
			title: requiredText(form, 'title', 'Assignment title'), slug,
			template: form.get('template') || null,
			deadline: parseDeadline(form.get('deadline') ?? '', form.get('offset') || undefined),
		}, nativeMatch[2] ? positiveId(nativeMatch[2]) : undefined);
		return redirect(response, nativeMatch[2] ? path : `/teacher/classes/${classId}?tab=assignments`);
	}
	const accessMatch = /^\/teacher\/classes\/(\d+)\/access\/(\d+)$/.exec(path);
	if (request.method === 'POST' && accessMatch) {
		const current = store.find(positiveId(accessMatch[1]));
		if (!current) throw new HttpError(404, 'Class not found.');
		const accountId = positiveId(accessMatch[2]);
		const form = await readForm(request, csrf);
		if (form.get('teamId') !== String(current.teamId ?? '')) throw new HttpError(409, 'The student team has changed. Reload the page.');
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
	const progressMatch = /^\/teacher\/classes\/(\d+)\/native\/progress\.json$/.exec(path);
	if (request.method === 'GET' && progressMatch) {
		const classId = positiveId(progressMatch[1]);
		if (!store.find(classId)) throw new HttpError(404, 'Class not found.');
		const progress = await review.assignmentProgress(native.list(classId), true, url.searchParams.get('refresh') === '1');
		const states = [...progress.values()];
		const oldest = states.flatMap(item => item.fetchedAt ? [item.fetchedAt] : []).sort()[0] ?? null;
		response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
		return response.end(JSON.stringify({
			assignments: Object.fromEntries(progress),
			fetchedAt: oldest,
			fetchedLabel: oldest ? formatDeadline(oldest) : null,
			unavailable: states.some(item => item.unavailable),
		}));
	}
	const classMatch = /^\/teacher\/classes\/(\d+)(?:\/(assignments)(?:\/(\d+)(\/delete)?)?)?$/.exec(path);
	const current = classMatch ? store.find(positiveId(classMatch[1])) : undefined;
	if (classMatch && !current) throw new HttpError(404, 'Class not found.');
	if (request.method === 'GET' && path === '/teacher') {
		const classes = store.list();
		const teams = await github.listTeams().catch(() => []);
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
				<section class="panel"><h2>New class</h2>${classForm('/teacher/classes', csrf, teams)}</section>
			</div>
		`, { account: accountName, csrf, action: '<a class="button secondary" href="/teacher/cli">Clone coursework</a>' });
	}
	if (request.method === 'GET' && current && !classMatch?.[2]) {
		const teacherPath = `/teacher/classes/${current.id}`;
		const requestedTab = url.searchParams.get('tab');
		const tab = requestedTab === 'assignments' || requestedTab === 'registration' ? requestedTab : 'roster';
		const nativeAssignments = native.list(current.id);
		const [teams, accountLinks, progress] = await Promise.all([
			github.listTeams().catch(() => undefined),
			accountLinkControls(teacherPath, csrf, github, roster, current, access),
			review.assignmentProgress(nativeAssignments, tab === 'assignments', tab === 'assignments' && url.searchParams.get('refresh') === '1'),
		]);
		const assignments = store.assignments(current.id);
		const started = new Map<number, { title: string; path: string }[]>();
		for (const assignment of nativeAssignments) {
			for (const acceptance of native.acceptances(assignment.id)) {
				const row = started.get(acceptance.rosterId) ?? [];
				row.push({ title: assignment.title, path: teacherPath + '/native/' + assignment.id });
				started.set(acceptance.rosterId, row);
			}
		}
		const tabs = [
			{ id: 'roster', icon: 'M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M17 4a4 4 0 0 1 0 7 M20 21v-2a4 4 0 0 0-3-4', label: 'Roster', content: `<div class="class-content">
				${teacherRoster(teacherPath, csrf, roster, current.id, accountLinks, started)}
				${accountLinks.section}
			</div>` },
			{ id: 'assignments', icon: 'M6 3h9l4 4v14H6z M14 3v5h5 M9 12h7 M9 16h5', label: 'Assignments', count: assignments.length + nativeAssignments.length,
				content: nativeTeacherAssignments(teacherPath + '/native', csrf, current.slug, organization, nativeAssignments, progress, teacherPath)
					+ (current.teamId !== null ? teacherAssignments(teacherPath + '/assignments', csrf, assignments) : '') },
			{ id: 'registration', icon: 'M10 13a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-2 2 M14 11a4 4 0 0 0-6 0l-4 4a4 4 0 0 0 6 6l2-2', label: 'Registration', content: `<div class="class-grid">
				${teacherRegistration(teacherPath, csrf, current.id, roster.registration(current.id))}
				<details class="panel settings-disclosure"><summary>Class settings</summary>
					<div class="detail-body">${teams || current.teamId === null ? classForm(teacherPath, csrf, teams ?? [], current) : '<p>GitHub could not load the student teams. Reload the page to try again.</p>'}</div>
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
		});
	}
	if (request.method === 'POST' && (path === '/teacher/classes' || current)) {
		const form = await readForm(request, csrf);
		if (!classMatch?.[2]) {
			const name = requiredText(form, 'name', 'Class name');
			const teamId = form.get('teamId') ? positiveId(form.get('teamId')) : null;
			if (teamId !== null && !(await github.listTeams()).some((team) => team.id === teamId)) {
				throw new HttpError(400, 'Select an existing student team in the GitHub organization.');
			}
			if (current && teamId !== current.teamId && store.assignments(current.id).length) {
				throw new HttpError(409, 'This class has Classroom 50 assignments linked to its student team.');
			}
			const id = store.save(name, teamId, current?.id, form.get('classSlug') ?? undefined);
			return redirect(response, `/teacher/classes/${id}${current ? '?tab=registration' : ''}`);
		}
		if (current) {
			if (current.teamId === null) throw new HttpError(400, 'Select a classroom student team before adding a legacy assignment.');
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
