import { createPrivateKey, sign } from 'node:crypto';

export type Account = { id: number; username: string };
export type Team = { id: number; name: string; slug: string };
export type Membership = 'active' | 'pending' | 'none';
export type NativeGitHub = {
	request(path: string, method?: string, body?: object): Promise<unknown>;
	installationToken(): Promise<string>;
};

export type GitHub = {
	native?: NativeGitHub;
	signInUrl(state: string, codeChallenge: string): string;
	identify(code: string, codeVerifier: string): Promise<Account>;
	lookupAccount(username: string): Promise<Account | undefined>;
	listTeams(): Promise<Team[]>;
	listTeamMembers(teamId: number): Promise<Account[]>;
	teamMembership(teamId: number, account: Account): Promise<Membership>;
	organizationMembership(account: Account): Promise<Membership>;
	pendingOrganizationInvitation(account: Account): Promise<{ id: number } | undefined>;
	createOrganizationInvitation(teamId: number, account: Account): Promise<{ id: number }>;
	addTeamMember(teamId: number, account: Account): Promise<void>;
	invitationTeams(id: number): Promise<number[]>;
	cancelOrganizationInvitation(id: number): Promise<void>;
	removeTeamMember(teamId: number, account: Account): Promise<void>;
};

export type GitHubConfig = {
	organization: string;
	appId: string;
	installationId: string;
	clientId: string;
	clientSecret: string;
	privateKey: string;
};

export class GitHubError extends Error {
	readonly status: number | undefined;

	constructor(message: string, status?: number) {
		super(message);
		this.status = status;
	}
}

function object(value: unknown): Record<string, unknown> {
	if (typeof value !== 'object' || !value || Array.isArray(value)) throw new GitHubError('Unexpected GitHub response');
	return value as Record<string, unknown>;
}

function validId(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function readAccount(value: unknown): Account {
	const { id, login } = object(value);
	if (!validId(id) || typeof login !== 'string' || !login) throw new GitHubError('Unexpected GitHub account');
	return { id, username: login };
}

function readTeam(value: unknown): Team | undefined {
	const { id, name, slug, privacy } = object(value);
	if (!validId(id) || typeof name !== 'string' || !name || typeof slug !== 'string') throw new GitHubError('Unexpected GitHub team');
	if (privacy !== 'secret' || !slug.startsWith('classroom50-') || slug === 'classroom50-') return;
	return { id, name, slug };
}

export function createGitHub(config: GitHubConfig, origin: string): GitHub {
	const callback = new URL('/auth/callback', origin).href;
	const privateKey = createPrivateKey(config.privateKey);
	const org = encodeURIComponent(config.organization);
	let saved: { token: string; expiresAt: number; orgId: number } | undefined;
	let pending: Promise<NonNullable<typeof saved>> | undefined;

	function appToken() {
		const now = Math.floor(Date.now() / 1000);
		const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
		const payload = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({ iat: now - 60, exp: now + 540, iss: config.appId });
		return payload + '.' + sign('RSA-SHA256', Buffer.from(payload), privateKey).toString('base64url');
	}

	async function api(path: string, token: string, method = 'GET', body?: object): Promise<unknown> {
		const response = await fetch('https://api.github.com' + path, {
			method,
			headers: {
				authorization: `Bearer ${token}`,
				...(body && { 'content-type': 'application/json' }),
				accept: 'application/vnd.github+json',
				'X-GitHub-Api-Version': '2022-11-28',
			},
			body: body && JSON.stringify(body),
			redirect: 'error',
			signal: AbortSignal.timeout(10_000),
		});
		if (!response.ok) throw new GitHubError(`GitHub request failed (${response.status})`, response.status);
		return response.status === 204 ? undefined : response.json();
	}

	async function refreshInstallation() {
		const jwt = appToken();
		const installation = object(await api(`/orgs/${org}/installation`, jwt));
		const account = object(installation.account);
		if (String(installation.id) !== config.installationId || !validId(account.id) || account.type !== 'Organization'
			|| typeof account.login !== 'string' || account.login.toLowerCase() !== config.organization.toLowerCase()) {
			throw new GitHubError('Installation does not match the configured GitHub organization');
		}
		const auth = object(await api(`/app/installations/${config.installationId}/access_tokens`, jwt, 'POST'));
		const expiresAt = typeof auth.expires_at === 'string' ? Date.parse(auth.expires_at) : NaN;
		if (typeof auth.token !== 'string' || !auth.token || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
			throw new GitHubError('Installation authentication failed');
		}
		return saved = { token: auth.token, expiresAt, orgId: account.id };
	}

	function installation() {
		if (saved && saved.expiresAt > Date.now() + 60_000) return Promise.resolve(saved);
		return pending ??= refreshInstallation().finally(() => { pending = undefined; });
	}

	async function* pages(path: string, token: string): AsyncGenerator<unknown> {
		for (let page = 1; ; page++) {
			const data = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`, token);
			if (!Array.isArray(data)) throw new GitHubError('Unexpected GitHub list response');
			yield* data as unknown[];
			if (data.length < 100) return;
		}
	}

	async function accountById(id: number, token: string) {
		const account = readAccount(await api(`/user/${id}`, token));
		if (account.id !== id) throw new GitHubError('GitHub returned a different account');
		return account;
	}

	async function studentTeamPath(teamId: number, { token, orgId }: { token: string; orgId: number }) {
		const path = `/organizations/${orgId}/team/${teamId}`;
		const team = readTeam(await api(path, token));
		if (team?.id !== teamId) throw new GitHubError('The team is not a Classroom 50 student team');
		return path;
	}

	async function* teamMembers(teamId: number) {
		const auth = await installation();
		const path = await studentTeamPath(teamId, auth);
		for await (const item of pages(`${path}/members`, auth.token)) yield readAccount(item);
	}

	async function membershipInOrganization(account: Account, { token, orgId }: { token: string; orgId: number }) {
		try {
			const membership = object(await api(`/orgs/${org}/memberships/${encodeURIComponent(account.username)}`, token));
			const organization = object(membership.organization);
			const member = readAccount(membership.user);
			if (organization.id !== orgId || member.id !== account.id
				|| (membership.state !== 'active' && membership.state !== 'pending')) {
				throw new GitHubError('GitHub did not confirm organization membership for this account');
			}
			return membership.state;
		} catch (error) {
			if (error instanceof GitHubError && error.status === 404) return 'none';
			throw error;
		}
	}

	return {
		native: {
			async request(path, method, body) {
				if (!path.startsWith('/') || path.startsWith('//')) throw new GitHubError('Invalid GitHub API path');
				return api(path, (await installation()).token, method, body);
			},
			async installationToken() {
				return (await installation()).token;
			},
		},
		signInUrl(state, codeChallenge) {
			const url = new URL('https://github.com/login/oauth/authorize');
			url.search = new URLSearchParams({
				client_id: config.clientId, redirect_uri: callback, state, scope: '',
				code_challenge: codeChallenge, code_challenge_method: 'S256',
			}).toString();
			return url.href;
		},
		async identify(code, codeVerifier) {
			const exchange = await fetch('https://github.com/login/oauth/access_token', {
				method: 'POST',
				headers: { accept: 'application/json' },
				body: new URLSearchParams({
					client_id: config.clientId, client_secret: config.clientSecret,
					code, redirect_uri: callback, code_verifier: codeVerifier,
				}),
				redirect: 'error',
				signal: AbortSignal.timeout(10_000),
			});
			const { access_token: token, scope } = exchange.ok ? object(await exchange.json()) : {};
			if (typeof token !== 'string' || !token.startsWith('gho_') || scope !== '') {
				throw new GitHubError('GitHub sign-in requires a scope-free OAuth App token');
			}
			return readAccount(await api('/user', token));
		},
		async lookupAccount(username) {
			const { token } = await installation();
			try {
				const user = object(await api(`/users/${encodeURIComponent(username)}`, token));
				if (user.type !== 'User') return;
				const account = readAccount(user);
				return account.username.toLowerCase() === username.toLowerCase() ? account : undefined;
			} catch (error) {
				if (error instanceof GitHubError && error.status === 404) return;
				throw error;
			}
		},
		async listTeams() {
			const { token } = await installation();
			const teams: Team[] = [];
			for await (const item of pages(`/orgs/${org}/teams`, token)) {
				const team = readTeam(item);
				if (team) teams.push(team);
			}
			return teams;
		},
		async listTeamMembers(teamId) {
			const members: Account[] = [];
			for await (const member of teamMembers(teamId)) members.push(member);
			return members;
		},
		async teamMembership(teamId, account) {
			for await (const member of teamMembers(teamId)) {
				if (member.id === account.id) return 'active';
			}
			return 'none';
		},
		async organizationMembership(account) {
			const auth = await installation();
			return membershipInOrganization(await accountById(account.id, auth.token), auth);
		},
		async pendingOrganizationInvitation(account) {
			const { token } = await installation();
			const current = await accountById(account.id, token);
			for await (const item of pages(`/orgs/${org}/invitations`, token)) {
				const { id, login } = object(item);
				if (!validId(id) || (login !== null && (typeof login !== 'string' || !login))) {
					throw new GitHubError('Unexpected GitHub invitation');
				}
				if (login?.toLowerCase() === current.username.toLowerCase()) return { id };
			}
		},
		async createOrganizationInvitation(teamId, account) {
			const auth = await installation();
			await studentTeamPath(teamId, auth);
			const { id } = object(await api(`/orgs/${org}/invitations`, auth.token, 'POST', {
				invitee_id: account.id,
				role: 'direct_member',
				team_ids: [teamId],
			}));
			if (!validId(id)) throw new GitHubError('GitHub did not confirm the invitation ID');
			return { id };
		},
		async invitationTeams(id) {
			const { token } = await installation();
			const teamIds: number[] = [];
			for await (const item of pages(`/orgs/${org}/invitations/${id}/teams`, token)) {
				const { id: teamId } = object(item);
				if (!validId(teamId)) throw new GitHubError('Unexpected GitHub invitation team');
				teamIds.push(teamId);
			}
			return teamIds;
		},
		async cancelOrganizationInvitation(id) {
			const { token } = await installation();
			await api(`/orgs/${org}/invitations/${id}`, token, 'DELETE');
		},
		async removeTeamMember(teamId, account) {
			const auth = await installation();
			const path = await studentTeamPath(teamId, auth);
			const current = await accountById(account.id, auth.token);
			await api(`${path}/memberships/${encodeURIComponent(current.username)}`, auth.token, 'DELETE');
		},
		async addTeamMember(teamId, account) {
			const auth = await installation();
			const path = await studentTeamPath(teamId, auth);
			const current = await accountById(account.id, auth.token);
			if (await membershipInOrganization(current, auth) !== 'active') {
				throw new GitHubError('Only active organization members can be added to the student team');
			}
			await api(`${path}/memberships/${encodeURIComponent(current.username)}`, auth.token, 'PUT', { role: 'member' });
		},
	};
}
