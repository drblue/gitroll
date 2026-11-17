import type { IncomingMessage, ServerResponse } from 'node:http';
import { assertClassAccess, type classAccessStore, type createClassAccess } from './class-access.ts';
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
	access: ReturnType<typeof createClassAccess>,
) {
	const members = await github.listTeamMembers(current.teamId).catch(() => undefined);
	const entries = roster.entries(current.id);
	const linked = new Set(entries.map((entry) => entry.account?.id));
	const activeAccounts = members && new Set(members.map((member) => member.id));
	const pending = await access.pendingWithoutRoster(current, activeAccounts);
	const revoked = access.list(current.id);
	const revokedIds = new Set(revoked.map((account) => account.id));
	const isRevoked = (account: Account) => revokedIds.has(account.id);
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

	function accessForm(account: Account, action: 'revoke' | 'restore', label: string) {
		return `<form method="post" action="${h(path)}/access/${account.id}">
			${csrfInput(csrf)}
			<input type="hidden" name="teamId" value="${current.teamId}">
			<button class="secondary" name="action" value="${action}">${label}</button>
		</form>`;
	}

	const unlinked = members?.filter((member) => !linked.has(member.id) && !isRevoked(member));
	let content: string;
	if (!unlinked) {
		content = '<p>GitHub kunde inte läsa teammedlemmarna just nu. Ladda om sidan för att försöka igen.</p>';
	} else if (!unlinked.length) {
		content = '<p>Alla aktiva teammedlemmar har ett namn i klasslistan.</p>';
	} else if (!available.length) {
		content = `<p>Lägg till ett ledigt namn i klasslistan för att koppla ett konto.</p>
			<ul>${unlinked.map((member) => `<li>${h(member.username)}${accessForm(member, 'revoke', 'Återkalla åtkomst')}</li>`).join('')}</ul>`;
	} else {
		content = unlinked.map((member) => linkForm(member, 'Koppla konto') + accessForm(member, 'revoke', 'Återkalla åtkomst')).join('');
	}

	const revocations = revoked.map((account) => {
		const message = account.outcome === 'manual'
			? 'Ta bort klassens studentteam från den väntande inbjudan i GitHub. Om inbjudan redan har accepterats, ta bort kontot från teamet.'
			: account.outcome === 'unverified'
				? 'Gitroll kunde inte bekräfta att åtkomsten i GitHub har tagits bort. Kontrollera inbjudan och studentteamet i GitHub.'
				: 'Gitroll har bekräftat att kontot inte har tillgång genom klassens studentteam.';
		return `<article><p>${h(account.username)} · ${message}</p>
			${account.outcome !== 'verified' ? accessForm(account, 'revoke', 'Kontrollera GitHub igen') : ''}
			${accessForm(account, 'restore', 'Tillåt registrering igen')}
		</article>`;
	}).join('');
	const pendingAccounts = pending.map(({ account, pending }) => `<article>
		<p>${h(account.username)}${pending === undefined ? ' · Inbjudans status kunde inte verifieras' : ''}</p>
		${accessForm(account, 'revoke', 'Återkalla åtkomst')}
	</article>`).join('');

	return {
		activeAccounts,
		isRevoked,
		section: `<section><h2>Teammedlemmar utan namn i klasslistan</h2>${content}</section>
			${pendingAccounts ? `<section><h2>Väntande GitHub-inbjudningar utan namn i klasslistan</h2>${pendingAccounts}</section>` : ''}
			${revocations ? `<section><h2>Återkallad åtkomst</h2>${revocations}</section>` : ''}`,
		forRow(entry: RosterEntry) {
			const account = entry.account;
			if (!account) return '';
			const move = !isRevoked(account) && available.length && activeAccounts?.has(account.id) ? linkForm(account, 'Flytta konto', entry.id) : '';
			return `${move}${isRevoked(account) ? '' : accessForm(account, 'revoke', 'Återkalla åtkomst')}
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
	roster: ReturnType<typeof rosterStore>, current: Class, accountId: number, isPending: EnrollmentPending, access: ReturnType<typeof classAccessStore>,
) {
	const form = await readForm(request, csrf);
	if (positiveId(form.get('teamId')) !== current.teamId) throw new HttpError(409, 'Studentteamet har ändrats. Ladda om sidan.');
	const entryId = positiveId(form.get('entryId'));
	const source = form.get('sourceEntryId');
	const sourceEntryId = source === null ? undefined : positiveId(source);
	const members = await github.listTeamMembers(current.teamId).catch(() => {
		throw new HttpError(502, 'GitHub kunde inte läsa teammedlemmarna just nu. Försök igen.');
	});
	const member = members.find((item) => item.id === accountId);
	if (!member) throw new HttpError(409, 'Kontot är inte aktivt i klassens studentteam.');
	assertClassAccess(access, current.id, accountId);
	assertEnrollmentIdle(isPending, current.id, accountId);
	roster.linkMember(current.id, current.teamId, entryId, member, sourceEntryId);
	return redirect(response, `/teacher/classes/${current.id}`);
}

export async function resetAccountLink(
	request: IncomingMessage, response: ServerResponse, csrf: string,
	roster: ReturnType<typeof rosterStore>, classId: number, entryId: number, isPending: EnrollmentPending,
) {
	const form = await readForm(request, csrf);
	const accountId = positiveId(form.get('accountId'));
	assertEnrollmentIdle(isPending, classId, accountId);
	roster.unlinkMember(classId, entryId, accountId);
	return redirect(response, `/teacher/classes/${classId}`);
}
