import type { IncomingMessage, ServerResponse } from 'node:http';
import { assertClassAccess, type classAccessStore, type createClassAccess } from './class-access.ts';
import type { Class } from './database.ts';
import type { Account, GitHub } from './github.ts';
import { csrfInput, escapeHtml as h, HttpError, positiveId, readForm, redirect } from './http.ts';
import type { RosterEntry, rosterStore } from './roster.ts';

export type EnrollmentPending = (classId: number, accountId: number) => boolean;

export function assertEnrollmentIdle(isPending: EnrollmentPending, classId: number, accountId: number) {
	if (isPending(classId, accountId)) throw new HttpError(409, 'Registration is in progress. Reload the page and try again.');
}

export async function accountLinkControls(
	path: string, csrf: string, github: GitHub, roster: ReturnType<typeof rosterStore>, current: Class,
	access: ReturnType<typeof createClassAccess>,
) {
	const entries = roster.entries(current.id);
	const members = current.teamId === null
		? entries.flatMap((item) => item.account ? [item.account] : [])
		: await github.listTeamMembers(current.teamId).catch(() => undefined);
	const linked = new Set(entries.map((entry) => entry.account?.id));
	const activeAccounts = members && new Set(members.map((member) => member.id));
	const pending = current.teamId === null ? [] : await access.pendingWithoutRoster(current, activeAccounts);
	const revoked = access.list(current.id);
	const revokedIds = new Set(revoked.map((account) => account.id));
	const isRevoked = (account: Account) => revokedIds.has(account.id);
	const available = entries.filter((entry) => !entry.account);
	const choices = available.map((entry) => `<option value="${entry.id}">${h(entry.displayName)}</option>`).join('');

	function linkForm(account: Account, label: string, sourceEntryId?: number) {
		return `<form class="stack" method="post" action="${h(path)}/account-links/${account.id}">
			${sourceEntryId === undefined ? '' : `<input type="hidden" name="sourceEntryId" value="${sourceEntryId}">`}
			${csrfInput(csrf)}
			<input type="hidden" name="teamId" value="${current.teamId ?? ''}">
			<label>Roster name<select name="entryId" required><option value="">Select a name</option>${choices}</select></label>
			<button>${label}</button>
		</form>`;
	}

	function accessForm(account: Account, action: 'revoke' | 'restore', label: string) {
		return `<form class="row-actions" method="post" action="${h(path)}/access/${account.id}">
			${csrfInput(csrf)}
			<input type="hidden" name="teamId" value="${current.teamId ?? ''}">
			<button class="secondary${label === 'Revoke access' ? ' danger' : ''}" name="action" value="${action}">${label}</button>
		</form>`;
	}

	const unlinked = members?.filter((member) => !linked.has(member.id) && !isRevoked(member));
	let content: string;
	if (!unlinked) {
		content = '<p>GitHub could not load the team members. Reload the page to try again.</p>';
	} else if (!unlinked.length) {
		content = '<p>All active team members are linked to a name on the roster.</p>';
	} else if (!available.length) {
		content = `<p>Add a name to the roster before linking an account.</p>
			<ul class="account-list">${unlinked.map((member) => `<li><strong>${h(member.username)}</strong>${accessForm(member, 'revoke', 'Revoke access')}</li>`).join('')}</ul>`;
	} else {
		content = `<ul class="account-list">${unlinked.map((member) => {
			const id = `manage-account-${member.id}`;
			const title = `Manage ${h(member.username)}`;
			return `<li><strong>${h(member.username)}</strong>
				<button class="secondary" type="button" aria-label="${title}" commandfor="${id}" command="show-modal">Manage</button>
				<dialog class="panel assignment-dialog" id="${id}" aria-labelledby="${id}-title">
					<h2 id="${id}-title">${title}</h2>
					${linkForm(member, 'Link account')}
					${accessForm(member, 'revoke', 'Revoke access')}
					<button class="secondary" type="button" commandfor="${id}" command="close">Close</button>
				</dialog>
			</li>`;
		}).join('')}</ul>`;
	}

	const revocations = revoked.map((account) => {
		const message = current.teamId === null ? 'Class registration is blocked. Review direct repository access on GitHub.' : account.outcome === 'manual'
			? 'Remove the class’s student team from the pending invitation on GitHub. If the invitation has already been accepted, remove the account from the team.'
			: account.outcome === 'unverified'
				? 'Git Rolling could not verify that access was removed on GitHub. Check the invitation and the student team on GitHub.'
				: 'Git Rolling verified that this account has no access through the class’s student team.';
		return `<article class="account-record"><p><strong>${h(account.username)}</strong> · ${message}</p>
			${account.outcome !== 'verified' ? accessForm(account, 'revoke', 'Check GitHub again') : ''}
			${accessForm(account, 'restore', 'Allow registration again')}
		</article>`;
	}).join('');
	const pendingAccounts = pending.map(({ account, pending }) => `<article class="account-record">
		<p>${h(account.username)}${pending === undefined ? ' · Invitation status could not be verified' : ''}</p>
		${accessForm(account, 'revoke', 'Revoke access')}
	</article>`).join('');

	return {
		activeAccounts,
		isRevoked,
		section: current.teamId === null && !revocations ? '' : `<details class="panel settings-disclosure"${pendingAccounts || revocations || !unlinked ? ' open' : ''}>
			<summary>Account access${unlinked?.length ? `<span class="status" data-tone="neutral">${unlinked.length} unlinked</span>` : ''}</summary>
			<div class="detail-body stack">
				${current.teamId !== null ? `<section><h2>Team members without a roster link</h2>${content}</section>` : ''}
				${pendingAccounts ? `<section><h2>Pending GitHub invitations without a roster link</h2>${pendingAccounts}</section>` : ''}
				${revocations ? `<section><h2>Access revoked</h2>${revocations}</section>` : ''}
			</div>
		</details>`,
		forRow(entry: RosterEntry) {
			const account = entry.account;
			if (!account) return `<form class="stack" method="post" action="${h(path)}/roster/${entry.id}/link">
				${csrfInput(csrf)}
				<input type="hidden" name="teamId" value="${current.teamId ?? ''}">
				<input type="hidden" name="nameRevision" value="${entry.nameRevision}">
				<label>GitHub username<input name="username" maxlength="40" autocomplete="off" autocapitalize="none" spellcheck="false" required></label>
				<button>Link GitHub account</button>
			</form>`;
			const move = !isRevoked(account) && available.length && activeAccounts?.has(account.id) ? linkForm(account, 'Move account', entry.id) : '';
			return `${move}${isRevoked(account) ? '' : accessForm(account, 'revoke', 'Revoke access')}
				<form class="row-actions" method="post" action="${h(path)}/roster/${entry.id}/unlink">
					${csrfInput(csrf)}
					<input type="hidden" name="accountId" value="${account.id}">
					<button class="secondary">Remove GitHub link</button>
				</form>`;
		},
	};
}

export async function updateAccountLink(
	request: IncomingMessage, response: ServerResponse, csrf: string, github: GitHub,
	roster: ReturnType<typeof rosterStore>, current: Class, accountId: number, isPending: EnrollmentPending, access: ReturnType<typeof classAccessStore>,
) {
	const form = await readForm(request, csrf);
	if (form.get('teamId') !== String(current.teamId ?? '')) throw new HttpError(409, 'The student team has changed. Reload the page.');
	const entryId = positiveId(form.get('entryId'));
	const source = form.get('sourceEntryId');
	const sourceEntryId = source === null ? undefined : positiveId(source);
	let member: Account | undefined;
	if (current.teamId === null) {
		member = sourceEntryId ? roster.entry(current.id, sourceEntryId)?.account ?? undefined : undefined;
		if (member?.id !== accountId) throw new HttpError(409, 'The roster account link has changed. Reload the page.');
	} else {
		const members = await github.listTeamMembers(current.teamId).catch(() => {
			throw new HttpError(502, 'GitHub could not load the team members. Try again.');
		});
		member = members.find((item) => item.id === accountId);
		if (!member) throw new HttpError(409, 'This account is not an active member of the class’s student team.');
	}
	assertClassAccess(access, current.id, accountId);
	assertEnrollmentIdle(isPending, current.id, accountId);
	roster.linkAccount(current.id, current.teamId, entryId, member, { sourceEntryId });
	return redirect(response, `/teacher/classes/${current.id}`);
}

export async function linkAccountByUsername(
	request: IncomingMessage, response: ServerResponse, csrf: string, github: GitHub,
	roster: ReturnType<typeof rosterStore>, current: Class, entryId: number, isPending: EnrollmentPending,
	access: ReturnType<typeof classAccessStore>,
) {
	const form = await readForm(request, csrf);
	if (form.get('teamId') !== String(current.teamId ?? '')) throw new HttpError(409, 'The student team has changed. Reload the page.');
	const nameRevision = positiveId(form.get('nameRevision'));
	const entry = roster.entry(current.id, entryId);
	if (!entry || entry.account || entry.nameRevision !== nameRevision) throw new HttpError(409, 'The roster has changed. Reload the page.');
	const username = form.get('username')?.trim().replace(/^@/, '') ?? '';
	if (!/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(username)) throw new HttpError(400, 'Enter a valid GitHub username.');
	const account = await github.lookupAccount(username).catch(() => {
		throw new HttpError(502, 'GitHub could not look up that username. Try again.');
	});
	if (!account) throw new HttpError(404, 'No GitHub user was found with that username.');
	const membership = current.teamId === null ? 'active' : await github.teamMembership(current.teamId, account).catch(() => {
		throw new HttpError(502, 'GitHub could not verify class membership. Try again.');
	});
	assertClassAccess(access, current.id, account.id);
	assertEnrollmentIdle(isPending, current.id, account.id);
	roster.linkAccount(current.id, current.teamId, entryId, account, {
		nameRevision, status: membership === 'active' ? 'active' : 'claimed',
	});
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
