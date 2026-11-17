import type { ServerResponse } from 'node:http';
import type { RosterEntry } from './roster.ts';
import type { Assignment, Class } from './database.ts';
import { csrfInput, escapeHtml as h, page } from './http.ts';
import { signInLink } from './session.ts';

export function studentSignIn(response: ServerResponse, className: string, next: string) {
	return page(response, 401, className, `<p>Logga in för att öppna klassens uppgifter.</p><a href="${h(signInLink(next))}">Logga in med GitHub</a>`);
}

export function studentAssignments(response: ServerResponse, className: string, assignments: Assignment[]) {
	const list = assignments.length
		? `<ul>${assignments.map(({ url, title }) => `<li><a href="${h(url)}">${h(title)}</a></li>`).join('')}</ul>`
		: '<p>Det finns inga uppgifter ännu.</p>';
	return page(response, 200, className, `<h2>Uppgifter i Classroom 50</h2>${list}`);
}

export function studentRoster(response: ServerResponse, className: string, path: string, csrf: string, entries: RosterEntry[]) {
	const selection = entries.length ? `<form method="post" action="${h(path)}">
		${csrfInput(csrf)}
		<label>Ditt namn<select name="entryId" required>
			<option value="">Välj ditt namn</option>
			${entries.map(({ id, nameRevision, displayName }) => `<option value="${id}:${nameRevision}">${h(displayName)}</option>`).join('')}
		</select></label>
		<button>Bekräfta ditt namn</button>
	</form>` : '<p>Det finns inga lediga namn. Kontakta din lärare.</p>';
	return page(response, 200, className, `<h2>Registrera dig i klassen</h2>${selection}`);
}

export function studentRegistrationStatus(response: ServerResponse, current: Class, entry: RosterEntry, csrf: string, invitationUrl: string) {
	const instructions = entry.status === 'pending'
		? `<p>Acceptera <a href="${h(invitationUrl)}">inbjudan på GitHub</a> med kontot du använde här. Du kan också öppna inbjudan från GitHubs mejl. Kom sedan tillbaka och välj Kontrollera igen.</p>`
		: '<p>Gitroll kunde inte bekräfta medlemskapet i klassens studentteam. Försök igen eller kontakta din lärare.</p>';
	return page(response, 200, current.name, `<p>Ditt val av <strong>${h(entry.displayName)}</strong> är sparat.</p>
		${instructions}
		<form method="post" action="/classes/${current.id}/check">
			${csrfInput(csrf)}
			<button>Kontrollera igen</button>
		</form>`);
}
