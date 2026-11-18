import type { ServerResponse } from 'node:http';
import type { RosterEntry } from './roster.ts';
import type { Assignment, Class } from './database.ts';
import { csrfInput, escapeHtml as h, page } from './http.ts';
import { signInLink } from './session.ts';

export function studentSignIn(response: ServerResponse, className: string, next: string) {
	return page(response, 401, className, `
		<p>Sign in to open your class assignments.</p>
		<p>Git Invited uses your public GitHub profile to verify your username and account ID. It cannot read or change your private repository contents.</p>
		<p>If you need an invitation, Git Invited sends it using its own access to the course organization.</p>
		<a href="${h(signInLink(next))}">Sign in with GitHub</a>`);
}

export function studentAssignments(response: ServerResponse, className: string, assignments: Assignment[]) {
	const list = assignments.length
		? `<ul>${assignments.map(({ url, title }) => `<li><a href="${h(url)}">${h(title)}</a></li>`).join('')}</ul>`
		: '<p>There are no assignments yet.</p>';
	return page(response, 200, className, `<h2>Assignments in Classroom 50</h2>${list}`);
}

export function studentRoster(response: ServerResponse, className: string, path: string, csrf: string, entries: RosterEntry[]) {
	const selection = entries.length ? `<form method="post" action="${h(path)}">
		${csrfInput(csrf)}
		<label>Your name<select name="entryId" required>
			<option value="">Select your name</option>
			${entries.map(({ id, nameRevision, displayName }) => `<option value="${id}:${nameRevision}">${h(displayName)}</option>`).join('')}
		</select></label>
		<button>Confirm your name</button>
	</form>` : '<p>No names are available. Contact your teacher.</p>';
	return page(response, 200, className, `<h2>Register for this class</h2>${selection}`);
}

export function studentRegistrationStatus(response: ServerResponse, current: Class, entry: RosterEntry, csrf: string, invitationUrl: string) {
	const instructions = entry.status === 'pending'
		? `<p>Accept the <a href="${h(invitationUrl)}">invitation on GitHub</a> using the same account. You can also use the link in GitHub’s invitation email. Then return here and select <strong>Check again</strong>.</p>`
		: '<p>Git Invited could not verify your membership in this class’s student team. Try again or contact your teacher.</p>';
	return page(response, 200, current.name, `<p>You selected <strong>${h(entry.displayName)}</strong>. Your choice is saved.</p>
		${instructions}
		<form method="post" action="/classes/${current.id}/check">
			${csrfInput(csrf)}
			<button>Check again</button>
		</form>`);
}
