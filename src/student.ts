import type { ServerResponse } from 'node:http';
import type { RosterEntry } from './roster.ts';
import type { Assignment, Class } from './database.ts';
import { csrfInput, escapeHtml as h, page } from './http.ts';
import { signInLink } from './session.ts';

export function studentSignIn(response: ServerResponse, className: string, next: string) {
	return page(response, 401, className, `
		<section class="panel student-panel">
			<h2>Sign in to your class</h2>
			<p>Use your GitHub account to register or open your assignments.</p>
			<a class="button" href="${h(signInLink(next))}">Sign in with GitHub <span aria-hidden="true">→</span></a>
			<p class="student-note muted">Git Invited reads your public GitHub profile to verify your username and account ID. It cannot read or change your private repository contents.</p>
		</section>`);
}

export function studentAssignments(response: ServerResponse, className: string, assignments: Assignment[]) {
	const list = assignments.length
		? `<ul class="link-list">${assignments.map(({ url, title }) => `<li><a href="${h(url)}" target="_blank" rel="noopener noreferrer">${h(title)}<span class="link-arrow" aria-hidden="true">↗</span></a></li>`).join('')}</ul>`
		: '<p>There are no assignments yet.</p>';
	return page(response, 200, className, `<section class="panel student-panel">
		<div class="section-heading"><h2>Assignments in Classroom 50</h2><span class="status" data-tone="success">Class member</span></div>
		${list}</section>`);
}

export function studentRoster(response: ServerResponse, className: string, username: string, path: string, csrf: string, entries: RosterEntry[]) {
	const selection = entries.length ? `<form class="stack" method="post" action="${h(path)}">
		${csrfInput(csrf)}
		<label>Your name<select name="entryId" required>
			<option value="">Select your name</option>
			${entries.map(({ id, nameRevision, displayName }) => `<option value="${id}:${nameRevision}">${h(displayName)}</option>`).join('')}
		</select></label>
		<button>Confirm your name</button>
	</form>` : '<p>No names are available. Contact your teacher.</p>';
	return page(response, 200, className, `<section class="panel student-panel">
		<h2>Register for this class</h2>
		<p class="muted">Signed in as <strong>@${h(username)}</strong></p>
		${entries.length ? '<p>Choose the name that your teacher added to the class roster.</p>' : ''}
		${selection}</section>`);
}

export function studentRegistrationStatus(response: ServerResponse, current: Class, entry: RosterEntry, csrf: string, invitationUrl: string) {
	const pending = entry.status === 'pending';
	return page(response, 200, current.name, `<section class="panel student-panel">
		<h2>${pending ? 'Accept your GitHub invitation' : 'Check your registration'}</h2>
		<p class="muted">You selected <strong>${h(entry.displayName)}</strong> with <strong>@${h(entry.account?.username ?? '')}</strong>.</p>
		${pending ? `<p>Accept the invitation with the same GitHub account. Then return here to check your class membership.</p>
		<a class="button" href="${h(invitationUrl)}">Open invitation on GitHub <span aria-hidden="true">↗</span></a>`
			: entry.status === 'claimed'
				? '<p>Your GitHub account is linked. Select Check again to complete your enrollment.</p>'
				: '<p>Git Invited could not verify your membership in this class’s student team. Try again or contact your teacher.</p>'}
		<form class="row-actions" method="post" action="/classes/${current.id}/check">
			${csrfInput(csrf)}
			<button${pending ? ' class="secondary"' : ''}>Check again</button>
		</form></section>`);
}
