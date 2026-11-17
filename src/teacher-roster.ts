import type { IncomingMessage, ServerResponse } from 'node:http';
import { rosterCsv, rosterName } from './csv.ts';
import { csrfInput, escapeHtml as h, HttpError, positiveId, readForm, readMultipartForm, redirect } from './http.ts';
import { assertEnrollmentIdle, type EnrollmentPending } from './teacher-account-links.ts';
import type { Account } from './github.ts';
import type { EnrollmentStatus, Registration, RosterEntry, rosterStore } from './roster.ts';

const labels: Record<EnrollmentStatus, string> = {
	claimed: 'Namn valt',
	pending: 'Väntar på att GitHub-inbjudan accepteras',
	active: 'Medlem i klassen',
	failed: 'Registreringen behöver slutföras',
};

function rosterLabel(item: RosterEntry, revoked: boolean, active: boolean | undefined) {
	if (!item.account) return 'Oregistrerad';
	if (revoked) return 'Återkallad åtkomst';
	if (active === undefined) return 'Medlemskapet kunde inte verifieras';
	if (active) return labels.active;
	return labels[item.status === 'active' ? 'failed' : item.status ?? 'claimed'];
}

export function teacherRegistration(path: string, csrf: string, classId: number, registration: Registration) {
	const registrationPath = `/register/${classId}/${registration.token}`;
	return `<section><h2>Registrering</h2>
		<p>Registreringen är ${registration.open ? 'öppen' : 'stängd'}.</p>
		<p><a href="${registrationPath}">Klassens registreringslänk</a></p>
		<form method="post" action="${h(path)}/registration">
			${csrfInput(csrf)}
			<button name="action" value="${registration.open ? 'close' : 'open'}">${registration.open ? 'Stäng registrering' : 'Öppna registrering'}</button>
			<button class="secondary" name="action" value="rotate">Byt registreringslänk</button>
		</form>
	</section>`;
}

export function teacherRoster(
	path: string, csrf: string, store: ReturnType<typeof rosterStore>, classId: number,
	accountLinks: {
		forRow(entry: RosterEntry): string;
		isRevoked(account: Account): boolean;
		activeAccounts: ReadonlySet<number> | undefined;
	},
) {
	const rosterPath = path + '/roster';
	return `<section><h2>Klasslista</h2>
		${store.entries(classId).map((item) => {
			const revoked = !!item.account && accountLinks.isRevoked(item.account);
			const active = item.account ? accountLinks.activeAccounts?.has(item.account.id) : undefined;
			return `<article>
			<p>${item.account ? h(item.account.username) + ' · ' : ''}${rosterLabel(item, revoked, active)}</p>
			${item.account && !revoked && !active ? `<form method="post" action="${h(rosterPath)}/${item.id}/retry">
				${csrfInput(csrf)}
				<input type="hidden" name="accountId" value="${item.account.id}">
				<button class="secondary">Försök slutföra registreringen igen</button>
			</form>` : ''}
			<form method="post" action="${h(rosterPath)}/${item.id}">
				${csrfInput(csrf)}
				<label>Namn<input name="name" required maxlength="120" value="${h(item.name)}"></label>
				<label>Visningsnamn<input name="displayName" maxlength="120" value="${h(item.displayName)}"></label>
				<button>Spara namn</button>
			</form>
			${accountLinks.forRow(item)}
			<form method="post" action="${h(rosterPath)}/${item.id}/delete">
				${csrfInput(csrf)}
				<input type="hidden" name="accountId" value="${item.account?.id ?? ''}">
				<button class="secondary">Ta bort från klasslistan</button>
			</form>
		</article>`;
		}).join('')}
		<h3>Lägg till namn</h3>
		<form method="post" action="${h(rosterPath)}">
			${csrfInput(csrf)}
			<label>Namn<input name="name" required maxlength="120"></label>
			<label>Visningsnamn (valfritt)<input name="displayName" maxlength="120"></label>
			<button>Lägg till namn</button>
		</form>
		<h3>Importera namn</h3>
		<form method="post" action="${h(rosterPath)}/import" enctype="multipart/form-data">
			${csrfInput(csrf)}
			<p>Ange ett namn per rad. Du kan lägga till ett särskilt visningsnamn i den andra kolumnen.</p>
			<label>CSV-fil<input name="file" type="file" accept=".csv,text/csv" required></label>
			<button>Importera</button>
		</form>
	</section>`;
}

export async function updateRoster(
	request: IncomingMessage, response: ServerResponse, teacherPath: string,
	csrf: string, store: ReturnType<typeof rosterStore>, classId: number, id: string | undefined, deleteEntry: boolean,
	isPending: EnrollmentPending,
) {
	const form = id === 'import' ? await readMultipartForm(request, csrf) : await readForm(request, csrf);
	if (id === 'import') {
		const file = form.get('file');
		if (!(file instanceof File) || !file.size) throw new HttpError(400, 'Välj en CSV-fil.');
		store.importEntries(classId, rosterCsv(await file.text()));
	} else {
		const entryId = id ? positiveId(id) : undefined;
		if (deleteEntry && entryId !== undefined) {
			const suppliedAccount = form.get('accountId');
			const accountId = suppliedAccount ? positiveId(String(suppliedAccount)) : null;
			if (accountId !== null) assertEnrollmentIdle(isPending, classId, accountId);
			store.removeEntry(classId, entryId, accountId);
		} else if (!store.saveEntry(classId, rosterName(String(form.get('name') ?? ''), String(form.get('displayName') ?? '')), entryId)) {
			throw new HttpError(404, 'Namnet finns inte i den här klassen.');
		}
	}
	return redirect(response, teacherPath);
}
