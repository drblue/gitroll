import type { ServerResponse } from 'node:http';
import type { Assignment } from './database.ts';
import { escapeHtml as h, page } from './http.ts';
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
