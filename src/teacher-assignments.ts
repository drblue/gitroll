import type { Assignment } from './database.ts';
import { csrfInput, escapeHtml as h } from './http.ts';

function classroom50Assignment(url: string): string | undefined {
	const link = URL.parse(url);
	if (link?.origin !== 'https://classroom50.org') return;
	const match = /^(\/[\w.-]+\/[\w.-]+\/assignments\/[\w.-]+)(?:\/(?:accept|settings|submission|submissions|groups))?\/?$/.exec(link.pathname);
	return match ? link.origin + match[1] : undefined;
}

function assignmentDialog(path: string, csrf: string, assignment?: Assignment) {
	const id = assignment ? `assignment-${assignment.id}` : 'new-assignment';
	const action = assignment ? `${path}/${assignment.id}` : path;
	return `<dialog class="panel assignment-dialog" id="${id}" aria-labelledby="${id}-title">
		<h2 id="${id}-title">${assignment ? 'Edit assignment' : 'New assignment'}</h2>
		<form class="stack" method="post" action="${h(action)}">
			${csrfInput(csrf)}
			<label>Assignment title<input name="title" required maxlength="120" value="${h(assignment?.title ?? '')}"></label>
			<label>Assignment link<input name="url" type="url" required maxlength="2048" value="${h(assignment?.url ?? '')}"></label>
			<div class="row-actions">
				<button>${assignment ? 'Save assignment' : 'Add assignment'}</button>
				<button class="secondary" type="button" commandfor="${id}" command="close">Cancel</button>
			</div>
		</form>
		${assignment ? `<details class="form-disclosure">
			<summary>Remove assignment link</summary>
			<form class="stack detail-body" method="post" action="${h(action)}/delete">
				${csrfInput(csrf)}
				<p>This removes the link from Git Rolling. The assignment and student repositories stay in Classroom 50 and GitHub.</p>
				<label class="confirm-checkbox"><input type="checkbox" name="confirm" value="remove" required> I want to remove this link.</label>
				<button class="secondary danger">Remove link</button>
			</form>
		</details>` : ''}
	</dialog>`;
}

export function teacherAssignments(path: string, csrf: string, assignments: Assignment[]) {
	return `<section class="panel">
		<div class="section-heading">
			<h2>Classroom 50 assignments</h2>
			<button type="button" commandfor="new-assignment" command="show-modal">New assignment link</button>
		</div>
		${assignments.length ? `<ul class="assignment-list">${assignments.map((assignment) => {
			const classroom50 = classroom50Assignment(assignment.url);
			return `<li>
				<strong class="row-name">${h(assignment.title)}</strong>
				<div class="row-actions">
					<button class="secondary" type="button" commandfor="assignment-${assignment.id}" command="show-modal">Edit</button>
					${classroom50 ? `<a class="button secondary" href="${h(classroom50)}/settings" target="_blank" rel="noopener noreferrer">Edit in Classroom 50</a>` : ''}
					<a class="button secondary" href="${h(classroom50 ?? assignment.url)}" target="_blank" rel="noopener noreferrer">View in Classroom 50</a>
				</div>
			</li>`;
		}).join('')}</ul>` : '<p class="muted">This class has no assignments yet.</p>'}
		${assignmentDialog(path, csrf)}
		${assignments.map((assignment) => assignmentDialog(path, csrf, assignment)).join('')}
	</section>`;
}
