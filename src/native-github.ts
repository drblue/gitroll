import { setTimeout as delay } from 'node:timers/promises';
import { GitHubError, type Account, type NativeGitHub } from './github.ts';
import { HttpError } from './http.ts';

export class RepositoryCreateRejected extends HttpError {}

export type CommitTree = { sha: string; tree: string };
type Repository = {
	id: number;
	full_name: string;
	private: boolean;
	visibility: unknown;
	is_template: boolean;
	default_branch: string;
	created_at: string;
	description: string | null;
};

function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new GitHubError('Incomplete GitHub response');
	return value as Record<string, unknown>;
}

function repository(value: unknown): Repository {
	const item = record(value);
	if (typeof item.id !== 'number' || !Number.isSafeInteger(item.id) || item.id <= 0
		|| typeof item.full_name !== 'string' || typeof item.private !== 'boolean'
		|| typeof item.default_branch !== 'string' || typeof item.created_at !== 'string'
		|| !Number.isFinite(Date.parse(item.created_at))) throw new GitHubError('Invalid repository returned by GitHub');
	return {
		id: item.id, full_name: item.full_name, private: item.private, visibility: item.visibility, is_template: item.is_template === true,
		default_branch: item.default_branch, created_at: item.created_at,
		description: typeof item.description === 'string' ? item.description : null,
	};
}

function path(fullName: string) {
	const parts = fullName.split('/');
	if (parts.length !== 2 || parts.some((part) => !/^[a-z0-9_.-]+$/i.test(part) || part === '.' || part === '..')) {
		throw new HttpError(400, 'Enter a template repository as owner/name.');
	}
	return '/repos/' + parts.map(encodeURIComponent).join('/');
}

function privateRepository(item: Repository, fullName: string, marker: string, id?: number | null) {
	if (item.full_name.toLowerCase() !== fullName.toLowerCase() || !item.private || (item.visibility !== undefined && item.visibility !== 'private')
		|| (id ? item.id !== id : item.description !== marker)) {
		throw new HttpError(409, 'The repository name is already in use, its visibility changed, or its identity could not be verified.');
	}
	return item;
}

export function nativeRepositoryClient(github: NativeGitHub, organization: string, teacherIds: ReadonlySet<number>) {
	async function find(fullName: string) {
		try {
			return repository(await github.request(path(fullName)));
		} catch (error) {
			if (error instanceof GitHubError && error.status === 404) return null;
			throw error;
		}
	}

	async function commit(item: Repository): Promise<CommitTree> {
		// GitHub can acknowledge generation before its default branch is readable.
		for (let attempt = 0; ; attempt++) {
			try {
				const data = record(await github.request(path(item.full_name) + '/commits/' + encodeURIComponent(item.default_branch)));
				const tree = record(record(data.commit).tree).sha;
				if (typeof data.sha !== 'string' || !/^[a-f0-9]{40}$/i.test(data.sha)
					|| typeof tree !== 'string' || !/^[a-f0-9]{40}$/i.test(tree)) throw new GitHubError('Invalid commit or tree ID');
				return { sha: data.sha, tree };
			} catch (error) {
				if (!(error instanceof GitHubError) || ![404, 409].includes(error.status ?? 0) || attempt >= 4) throw error;
				await delay(200 * 2 ** attempt);
			}
		}
	}

	async function assertOrganizationIsolation() {
		const result = record(await github.request('/orgs/' + encodeURIComponent(organization)));
		if (result.default_repository_permission !== undefined && result.default_repository_permission !== 'none') {
			throw new HttpError(409, 'Organization base permissions allow access to student repositories. Set base permissions to No permission in GitHub before starting assignments.');
		}
	}

	async function assertRepositoryIsolation(base: string, accountId: number, classmates: ReadonlySet<number>) {
		// GitHub may omit organization settings for an installation. The collaborator
		// list includes effective permissions inherited from teams and organization defaults.
		for (let page = 1; ; page++) {
			const result = await github.request(base + '/collaborators?affiliation=all&per_page=100&page=' + page);
			if (!Array.isArray(result)) throw new GitHubError('GitHub did not return effective repository access');
			for (const value of result) {
				const collaborator = record(value);
				const permissions = record(collaborator.permissions);
				if (typeof collaborator.id !== 'number' || typeof permissions.admin !== 'boolean') {
					throw new GitHubError('GitHub did not identify a repository collaborator');
				}
				if (collaborator.id !== accountId && !teacherIds.has(collaborator.id) &&
					(!permissions.admin || classmates.has(collaborator.id))) {
					throw new HttpError(409, 'Another account has access to this student repository. Check GitHub organization base permissions, teams and repository collaborators before retrying.');
				}
			}
			if (result.length < 100) return;
		}
	}

	async function recorded(id: number) {
		const item = repository(await github.request('/repositories/' + id));
		const [owner] = item.full_name.split('/');
		path(item.full_name);
		if (owner.toLowerCase() !== organization.toLowerCase()) {
			throw new HttpError(409, 'The recorded repository has moved outside the organization.');
		}
		return privateRepository(item, item.full_name, '', id);
	}

	async function currentUsername(accountId: number) {
		const user = record(await github.request('/user/' + accountId));
		if (user.id !== accountId || typeof user.login !== 'string' || !user.login) {
			throw new GitHubError('GitHub account identity could not be verified');
		}
		return encodeURIComponent(user.login);
	}

	async function hasWriteAccess(base: string, username: string, accountId: number) {
		let result: Record<string, unknown>;
		try {
			result = record(await github.request(base + '/collaborators/' + username + '/permission'));
		} catch (error) {
			if (error instanceof GitHubError && error.status === 404) return false;
			throw error;
		}
		if (record(result.user).id !== accountId) throw new GitHubError('GitHub returned permissions for another account');
		if (result.permission === 'admin' || result.permission === 'maintain'
			|| (result.permission === 'write' && result.role_name && result.role_name !== 'write')) {
			throw new HttpError(409, 'This account has a different repository role. Review its GitHub permissions.');
		}
		if (result.permission === 'write') return true;
		if (result.permission === 'read' || result.permission === 'triage' || result.permission === 'none') return false;
		throw new GitHubError('GitHub returned an unknown repository permission');
	}

	async function pendingInvitation(base: string, accountId: number) {
		for (let page = 1; ; page++) {
			const results = await github.request(base + '/invitations?per_page=100&page=' + page);
			if (!Array.isArray(results)) throw new GitHubError('GitHub did not return repository invitations');
			for (const value of results) {
				const invitation = record(value);
				if (invitation.expired !== true && invitation.invitee && record(invitation.invitee).id === accountId) {
					if (invitation.permissions !== 'write') throw new HttpError(409, 'An invitation with different permissions already exists. Review it in GitHub.');
					return true;
				}
			}
			if (results.length < 100) return false;
		}
	}

	async function verifyIdentity(repo: Repository) {
		const current = await find(repo.full_name);
		if (!current) throw new HttpError(409, 'The recorded repository is unavailable.');
		privateRepository(current, repo.full_name, '', repo.id);
	}

	return {
		assertOrganizationIsolation,
		async assertAvailable(name: string) {
			if (await find(organization + '/' + name)) {
				throw new HttpError(409, 'The repository name is already in use. Ask the teacher to choose a different assignment slug.');
			}
		},
		async template(fullName: string) {
			const item = await find(fullName);
			if (!item || !item.is_template) throw new HttpError(422, 'The installation must be able to read this repository and it must be marked as a template.');
			return { ...await commit(item), id: item.id };
		},
		recorded,
		async invitationStatus(id: number, accountId: number): Promise<'pending' | 'ready' | 'failed'> {
			const repo = await recorded(id);
			const base = path(repo.full_name);
			if (await pendingInvitation(base, accountId)) return 'pending';
			const username = await currentUsername(accountId);
			const hasAccess = await hasWriteAccess(base, username, accountId);
			await verifyIdentity(repo);
			return hasAccess ? 'ready' : 'failed';
		},
		async ensure(name: string, marker: string, template: string | null, savedId?: number | null) {
			const fullName = organization + '/' + name;
			const existing = await find(fullName);
			if (existing) {
				if (!savedId && existing.description !== marker) {
					throw new RepositoryCreateRejected(409, 'The repository name is already in use. Ask the teacher to choose a different assignment slug.');
				}
				return privateRepository(existing, fullName, marker, savedId);
			}
			if (savedId) throw new HttpError(409, 'The recorded repository is unavailable. Check its name, visibility and installation access.');
			const options = { name, private: true, description: marker };
			try {
				const result = template
					? await github.request(path(template) + '/generate', 'POST', { ...options, owner: organization, include_all_branches: false })
					: await github.request('/orgs/' + encodeURIComponent(organization) + '/repos', 'POST', { ...options, auto_init: false });
				return privateRepository(repository(result), fullName, marker);
			} catch (error) {
				if (!(error instanceof GitHubError) || (error.status !== 403 && error.status !== 422)) throw error;
				const after = await find(fullName);
				if (after?.description === marker) return privateRepository(after, fullName, marker);
				throw new RepositoryCreateRejected(502, `GitHub returned HTTP ${error.status}. Check installation access, permissions and repository settings, then retry.`);
			}
		},
		commit,
		async markTemplate(item: Repository) {
			if (item.is_template) return;
			const saved = repository(await github.request(path(item.full_name), 'PATCH', { is_template: true }));
			if (!saved.private || saved.id !== item.id || !saved.is_template) throw new GitHubError('GitHub did not confirm a private starter template');
		},
		async removeTrial(name: string, marker: string, id: number | null) {
			const fullName = organization + '/' + name;
			const existing = await find(fullName);
			if (!existing) return;
			if (existing.description !== marker) throw new HttpError(409, 'Trial cleanup requires teacher attention. The repository marker changed.');
			privateRepository(existing, fullName, marker, id);
			await github.request(path(fullName), 'DELETE');
		},
		async grant(repo: Repository, account: Account, classmates: ReadonlySet<number>, assertEligible: () => void,
			verify: () => void): Promise<'pending' | 'ready'> {
			const base = path(repo.full_name);
			await assertRepositoryIsolation(base, account.id, classmates);
			const username = await currentUsername(account.id);
			if (await hasWriteAccess(base, username, account.id)) {
				verify();
				await verifyIdentity(repo);
				return 'ready';
			}
			if (await pendingInvitation(base, account.id)) {
				verify();
				return 'pending';
			}
			await verifyIdentity(repo);
			assertEligible();
			const invite = await github.request(base + '/collaborators/' + username, 'PUT', { permission: 'push' });
			verify();
			if (invite === undefined) {
				if (await hasWriteAccess(base, username, account.id)) {
					await verifyIdentity(repo);
					return 'ready';
				}
				throw new GitHubError('GitHub did not confirm write access');
			}
			const invitation = record(invite);
			if (record(invitation.invitee).id !== account.id || invitation.permissions !== 'write') {
				throw new GitHubError('GitHub did not confirm the intended invitation');
			}
			return 'pending';
		},
	};
}
