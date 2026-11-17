import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Class } from './database.ts';
import type { Account, GitHub } from './github.ts';
import { csrfInput, escapeHtml as h, HttpError, positiveId, readForm, redirect } from './http.ts';
import type { RosterEntry, rosterStore } from './roster.ts';

export type EnrollmentPending = (classId: number, accountId: number) => boolean;

export function assertEnrollmentIdle(isPending: EnrollmentPending, classId: number, accountId: number) {
	if (isPending(classId, accountId)) throw new HttpError(409, 'Registreringen pågår. Ladda om sidan och försök igen.');
}

export async function accountLinkControls(
	path: string, csrf: string, github: GitHub, roster: ReturnType<typeof rosterStore>, current: Class,
) {
	const members = await github.listTeamMembers(current.teamId).catch(() => undefined);
	const entries = roster.entries(current.id);
	const linked = new Set(entries.map((entry) => entry.account?.id));
	const active = new Set(members?.map((member) => member.id));
	const available = entries.filter((entry) => !entry.account);
	const choices = available.map((entry) => `<option value="${entry.id}">${h(entry.displayName)}</option>`).join('');

	function linkForm(account: Account, label: string, sourceEntryId?: number) {
		return `<form method="post" action="${h(path)}/account-links/${account.id}">
			${sourceEntryId === undefined ? `<p>${h(account.username)}</p>` : `<input type="hidden" name="sourceEntryId" value="${sourceEntryId}">`}
			${csrfInput(csrf)}
			<input type="hidden" name="teamId" value="${current.teamId}">
			<label>Namn i klasslistan<select name="entryId" required><option value="">Välj namn</option>${choices}</select></label>
			<button>${label}</button>
		</form>`;
	}

	const unlinked = members?.filter((member) => !linked.has(member.id));
	let content: string;
	if (!unlinked) {
		content = '<p>GitHub kunde inte läsa teammedlemmarna just nu. Ladda om sidan för att försöka igen.</p>';
	} else if (!unlinked.length) {
		content = '<p>Alla aktiva teammedlemmar har ett namn i klasslistan.</p>';
	} else if (!available.length) {
		content = `<p>Lägg till ett ledigt namn i klasslistan för att koppla ett konto.</p>
			<ul>${unlinked.map((member) => `<li>${h(member.username)}</li>`).join('')}</ul>`;
	} else {
		content = unlinked.map((member) => linkForm(member, 'Koppla konto')).join('');
	}

	return {
		section: `<section><h2>Teammedlemmar utan namn i klasslistan</h2>${content}</section>`,
		forRow(entry: RosterEntry) {
			const account = entry.account;
			if (!account) return '';
			const move = available.length && active.has(account.id) ? linkForm(account, 'Flytta konto', entry.id) : '';
			return `${move}
				<form method="post" action="${h(path)}/roster/${entry.id}/unlink">
					${csrfInput(csrf)}
					<input type="hidden" name="accountId" value="${account.id}">
					<button class="secondary">Återställ kontokoppling</button>
				</form>`;
		},
	};
}

export async function updateAccountLink(
	request: IncomingMessage, response: ServerResponse, csrf: string, github: GitHub,
	roster: ReturnType<typeof rosterStore>, current: Class, accountId: number, isPending: EnrollmentPending,
) {
	const form = await readForm(request);
	if (form.get('csrf') !== csrf) throw new HttpError(403, 'Formuläret har gått ut. Ladda om sidan.');
	if (positiveId(form.get('teamId')) !== current.teamId) throw new HttpError(409, 'Studentteamet har ändrats. Ladda om sidan.');
	const entryId = positiveId(form.get('entryId'));
	const source = form.get('sourceEntryId');
	const sourceEntryId = source === null ? undefined : positiveId(source);
	const members = await github.listTeamMembers(current.teamId).catch(() => {
		throw new HttpError(502, 'GitHub kunde inte läsa teammedlemmarna just nu. Försök igen.');
	});
	const member = members.find((item) => item.id === accountId);
	if (!member) throw new HttpError(409, 'Kontot är inte aktivt i klassens studentteam.');
	assertEnrollmentIdle(isPending, current.id, accountId);
	roster.linkMember(current.id, current.teamId, entryId, member, sourceEntryId);
	return redirect(response, `/teacher/classes/${current.id}`);
}

export async function resetAccountLink(
	request: IncomingMessage, response: ServerResponse, csrf: string,
	roster: ReturnType<typeof rosterStore>, classId: number, entryId: number, isPending: EnrollmentPending,
) {
	const form = await readForm(request);
	if (form.get('csrf') !== csrf) throw new HttpError(403, 'Formuläret har gått ut. Ladda om sidan.');
	const accountId = positiveId(form.get('accountId'));
	assertEnrollmentIdle(isPending, classId, accountId);
	roster.unlinkMember(classId, entryId, accountId);
	return redirect(response, `/teacher/classes/${classId}`);
}
