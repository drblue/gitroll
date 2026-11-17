import { createPrivateKey, sign } from 'node:crypto';

export type Account = { id: number; username: string };
export type Team = { id: number; name: string };
export type Membership = 'active' | 'pending' | 'none';
export type GitHub = {
	signInUrl(state: string, codeChallenge: string): string;
	identify(code: string, codeVerifier: string): Promise<Account>;
	listTeams(): Promise<Team[]>;
	teamMembership(teamId: number, account: Account): Promise<Membership>;
};

export type GitHubConfig = {
	organization: string;
	appId: string;
	installationId: string;
	clientId: string;
	clientSecret: string;
	privateKey: string;
};

export class GitHubError extends Error {}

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

function readTeam(value: unknown): Team {
	const { id, name } = object(value);
	if (!validId(id) || typeof name !== 'string' || !name) throw new GitHubError('Unexpected GitHub team');
	return { id, name };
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

	async function api(path: string, token: string, method = 'GET'): Promise<unknown> {
		const response = await fetch('https://api.github.com' + path, {
			method,
			headers: {
				authorization: `Bearer ${token}`,
				accept: 'application/vnd.github+json',
				'X-GitHub-Api-Version': '2022-11-28',
			},
			redirect: 'error',
			signal: AbortSignal.timeout(10_000),
		});
		if (!response.ok) throw new GitHubError(`GitHub request failed (${response.status})`);
		return response.json();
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

	return {
		signInUrl(state, codeChallenge) {
			const url = new URL('https://github.com/login/oauth/authorize');
			url.search = new URLSearchParams({
				client_id: config.clientId, redirect_uri: callback, state,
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
			const token = exchange.ok ? object(await exchange.json()).access_token : null;
			if (typeof token !== 'string' || !token) throw new GitHubError('GitHub sign-in was not verified');
			return readAccount(await api('/user', token));
		},
		async listTeams() {
			const { token } = await installation();
			const teams: Team[] = [];
			for await (const item of pages(`/orgs/${org}/teams`, token)) teams.push(readTeam(item));
			return teams;
		},
		async teamMembership(teamId, account) {
			const { token, orgId } = await installation();
			for await (const item of pages(`/organizations/${orgId}/team/${teamId}/members`, token)) {
				if (readAccount(item).id === account.id) return 'active';
			}
			return 'none';
		},
	};
}
