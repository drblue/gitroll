import type { IncomingMessage, ServerResponse } from 'node:http';
import { folderNames } from './folder-names.ts';
import { rosterCsv, rosterName, structuredName } from './csv.ts';
import { csrfInput, escapeHtml as h, HttpError, positiveId, page, readForm, readMultipartForm, redirect } from './http.ts';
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
	started: Map<number, { title: string; path: string }[]>,
) {
	const rosterPath = path + '/roster';
	const entries = store.entries(classId);
	const folders = folderNames(entries);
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
			<label>Given names<input name="givenNames" required maxlength="120"></label>
			<label>Family names<input name="familyNames" required maxlength="120"></label>
			<label>Display name (optional)<input name="displayName" maxlength="120"></label>
			<div class="row-actions"><button>Add name</button><button class="secondary" name="preview" value="1" formtarget="_blank">Preview folder</button></div>
		</form></details>
		<details class="form-disclosure"><summary>Import names</summary>
		<form class="stack detail-body" method="post" action="${h(rosterPath)}/import" enctype="multipart/form-data">
			${csrfInput(csrf)}
			<p>Use a header row: <code>Given names,Family names</code>. Older files with <code>Name,Display name</code> can be imported and split here later.</p>
			<label>CSV file<input name="file" type="file" accept=".csv,text/csv" required></label>
			<div class="row-actions"><button>Import CSV</button><button class="secondary" name="preview" value="1" formtarget="_blank">Preview folders</button></div>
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
				${item.givenNames === null ? `<p>Original roster name: <strong>${h(item.name)}</strong>. Review the name split before cloning.</p>` : ''}
				<label>Given names<input name="givenNames" required maxlength="120" value="${h(item.givenNames ?? '')}"></label>
				<label>Family names<input name="familyNames" required maxlength="120" value="${h(item.familyNames ?? '')}"></label>
				<p>Clone folder: <strong>${h(folders.get(item.id) ?? 'Needs a name split or a unique override')}</strong></p>
				<label>Folder override (optional)<input name="folderOverride" maxlength="200" value="${h(item.folderOverride ?? '')}"></label>
				<label>Display name<input name="displayName" maxlength="120" value="${h(item.displayName)}"></label>
				<div class="row-actions"><button>Save name</button><button class="secondary" name="preview" value="1" formtarget="_blank">Preview folder</button></div>
			</form>
			<div class="account-actions">
			${started.has(item.id) ? `<p>Changing this account link requires checking access to existing work on GitHub. Review ${started.get(item.id)!.map((a) => `<a href="${h(a.path)}">${h(a.title)}</a>`).join(', ')}.</p>` : ''}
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
		const names = rosterCsv(await file.text());
		if (form.get('preview') === '1') return previewFolders(names);
		store.importEntries(classId, names);
	} else {
		const entryId = id ? positiveId(id) : undefined;
		if (deleteEntry && entryId !== undefined) {
			const suppliedAccount = form.get('accountId');
			const accountId = suppliedAccount ? positiveId(String(suppliedAccount)) : null;
			if (accountId !== null) assertEnrollmentIdle(isPending, classId, accountId);
			store.removeEntry(classId, entryId, accountId);
		} else {
			const display = String(form.get('displayName') ?? '');
			const name = form.has('givenNames') || form.has('familyNames')
				? structuredName(String(form.get('givenNames') ?? ''), String(form.get('familyNames') ?? ''), display, String(form.get('folderOverride') ?? ''))
				: rosterName(String(form.get('name') ?? ''), display);
			if (form.get('preview') === '1') return previewFolders([name], entryId);
			if (!store.saveEntry(classId, name, entryId)) throw new HttpError(404, 'This name was not found on the class roster.');
		}
	}
	return redirect(response, teacherPath);

	function previewFolders(names: ReturnType<typeof rosterCsv>, entryId?: number) {
		const proposed = names.map((person, index) => ({
			id: entryId ?? -index - 1, name: person.name, givenNames: person.givenNames ?? null,
			familyNames: person.familyNames ?? null, folderOverride: person.folderOverride ?? null,
		}));
		const rows = [...store.entries(classId).filter((item) => item.id !== entryId), ...proposed];
		const folders = folderNames(rows);
		return page(response, 200, 'Clone folder preview', `<section class="panel"><h2>Class roster</h2>
			<ul>${rows.map((row) => `<li>${h(row.name)} · <code>${h(folders.get(row.id) ?? 'Needs a name split or a unique override')}</code></li>`).join('')}</ul>
			<p>Return to the roster form to save these names.</p></section>`);
	}
}
