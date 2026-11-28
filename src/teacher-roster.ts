import type { IncomingMessage, ServerResponse } from 'node:http';
import { rosterCsv, rosterName } from './csv.ts';
import { csrfInput, escapeHtml as h, HttpError, positiveId, readForm, readMultipartForm, redirect } from './http.ts';
import { assertEnrollmentIdle, type EnrollmentPending } from './teacher-account-links.ts';
import type { Account } from './github.ts';
import type { EnrollmentStatus, Registration, RosterEntry, rosterStore } from './roster.ts';

const labels: Record<EnrollmentStatus, string> = {
	claimed: 'Account linked',
	pending: 'GitHub invitation pending',
	active: 'Class member',
	failed: 'Registration incomplete',
};

function rosterLabel(item: RosterEntry, revoked: boolean, active: boolean | undefined) {
	if (!item.account) return 'Not registered';
	if (revoked) return 'Access revoked';
	if (active === undefined) return 'Membership could not be verified';
	if (active) return labels.active;
	return labels[item.status === 'active' ? 'failed' : item.status ?? 'claimed'];
}

export function teacherRegistration(path: string, csrf: string, classId: number, registration: Registration) {
	const registrationPath = `/register/${classId}/${registration.token}`;
	return `<section id="registration" class="panel registration-panel">
		<div class="section-heading"><h2>Registration</h2>
			<span class="status" data-tone="${registration.open ? 'success' : 'neutral'}">Registration is ${registration.open ? 'open' : 'closed'}.</span>
		</div>
		<p class="muted">Share this link with students in this class.</p>
		<div class="share-link">
			<a data-registration-url href="${registrationPath}">Class registration link</a>
			<button type="button" class="secondary" data-copy-registration hidden>Copy link</button>
			<span class="muted" role="status" data-copy-feedback></span>
		</div>
		<form class="row-actions" method="post" action="${h(path)}/registration">
			${csrfInput(csrf)}
			<button class="secondary" name="action" value="${registration.open ? 'close' : 'open'}">${registration.open ? 'Close registration' : 'Open registration'}</button>
			<button class="secondary" name="action" value="rotate">Replace registration link</button>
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
	const entries = store.entries(classId);
	return `<section id="roster" class="panel">
		<div class="section-heading"><h2>Class roster</h2>
			<span class="list-total">${entries.length} ${entries.length === 1 ? 'student' : 'students'}</span>
		</div>
		<div class="roster-toolbar">
		${entries.length ? `<div class="roster-filter" data-roster-filter hidden>
			<label><span class="visually-hidden">Find a student</span><input type="search" placeholder="Find by name or @username" autocomplete="off"></label>
			<span class="muted" data-filter-count role="status"></span>
		</div>` : ''}
		<div class="roster-tools">
		<details class="form-disclosure"><summary>Add name</summary>
		<form class="stack detail-body" method="post" action="${h(rosterPath)}">
			${csrfInput(csrf)}
			<label>Name<input name="name" required maxlength="120"></label>
			<label>Display name (optional)<input name="displayName" maxlength="120"></label>
			<button>Add name</button>
		</form></details>
		<details class="form-disclosure"><summary>Import names</summary>
		<form class="stack detail-body" method="post" action="${h(rosterPath)}/import" enctype="multipart/form-data">
			${csrfInput(csrf)}
			<p>Enter one name per row. Use the second column for an optional display name.</p>
			<label>CSV file<input name="file" type="file" accept=".csv,text/csv" required></label>
			<button>Import CSV</button>
		</form></details>
		</div>
		</div>
		${entries.length ? `
		<div class="roster-columns" aria-hidden="true"><span>Student</span><span>GitHub account</span><span>Registration</span></div>
		<div class="roster-list row-list">${entries.map((item) => {
			const revoked = !!item.account && accountLinks.isRevoked(item.account);
			const active = item.account ? accountLinks.activeAccounts?.has(item.account.id) : undefined;
			const tone = !item.account ? 'neutral' : revoked ? 'danger' : active ? 'success' : 'warning';
			return `<details class="roster-entry">
			<summary>
				<span class="row-name">${h(item.displayName)}</span>
				<span class="account-name">${item.account ? `@${h(item.account.username)}` : '<span class="unlinked">Unlinked</span>'}</span>
				<span class="status" data-tone="${tone}">${rosterLabel(item, revoked, active)}</span>
			</summary>
			<div class="detail-body">
			${item.account && !revoked && !active ? `<form class="row-actions" method="post" action="${h(rosterPath)}/${item.id}/retry">
				${csrfInput(csrf)}
				<input type="hidden" name="accountId" value="${item.account.id}">
				<button class="secondary">${item.status === 'claimed' ? 'Complete registration' : 'Retry registration'}</button>
			</form>` : ''}
			<form class="stack" method="post" action="${h(rosterPath)}/${item.id}">
				${csrfInput(csrf)}
				<label>Name<input name="name" required maxlength="120" value="${h(item.name)}"></label>
				<label>Display name<input name="displayName" maxlength="120" value="${h(item.displayName)}"></label>
				<button>Save name</button>
			</form>
			<div class="account-actions">
			${accountLinks.forRow(item)}
			<form class="row-actions" method="post" action="${h(rosterPath)}/${item.id}/delete">
				${csrfInput(csrf)}
				<input type="hidden" name="accountId" value="${item.account?.id ?? ''}">
				<button class="secondary danger">Remove from roster</button>
			</form>
			</div></div>
		</details>`;
		}).join('')}</div>` : '<p class="muted">No names have been added yet.</p>'}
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
		if (!(file instanceof File) || !file.size) throw new HttpError(400, 'Choose a CSV file.');
		store.importEntries(classId, rosterCsv(await file.text()));
	} else {
		const entryId = id ? positiveId(id) : undefined;
		if (deleteEntry && entryId !== undefined) {
			const suppliedAccount = form.get('accountId');
			const accountId = suppliedAccount ? positiveId(String(suppliedAccount)) : null;
			if (accountId !== null) assertEnrollmentIdle(isPending, classId, accountId);
			store.removeEntry(classId, entryId, accountId);
		} else if (!store.saveEntry(classId, rosterName(String(form.get('name') ?? ''), String(form.get('displayName') ?? '')), entryId)) {
			throw new HttpError(404, 'This name was not found on the class roster.');
		}
	}
	return redirect(response, teacherPath);
}
