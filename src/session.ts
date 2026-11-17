import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Account, GitHub } from './github.ts';
import { HttpError, redirect } from './http.ts';

type Session = { account: Account; csrf: string; expires: number };
type OAuthAttempt = { state: string; verifier: string; next: string; expires: number };

const sessionSeconds = 8 * 60 * 60;
const oauthSeconds = 10 * 60;
const token = () => randomBytes(32).toString('base64url');

function cookie(request: IncomingMessage, name: string) {
	return request.headers.cookie?.split(';').map((part) => part.trim())
		.find((part) => part.startsWith(name + '='))?.slice(name.length + 1) ?? '';
}

function safeReturn(value: string | null) {
	const path = value ?? '/';
	const localOrigin = 'http://gitroll.invalid';
	if (!path.startsWith('/') || /[\\\r\n]/.test(path)) return '/';
	const url = new URL(path, localOrigin);
	return url.origin === localOrigin && url.pathname.startsWith('/') && !url.pathname.startsWith('//')
		? url.pathname + url.search : '/';
}

export function signInLink(next: string): string {
	return '/auth/github?' + new URLSearchParams({ next });
}

export function createSessions(origin: string, github: GitHub) {
	const sessions = new Map<string, Session>();
	const attempts = new Map<string, OAuthAttempt>();
	let nextSweep = 0;
	const secure = new URL(origin).protocol === 'https:' ? '; Secure' : '';

	function setCookie(response: ServerResponse, name: string, value: string, seconds: number) {
		response.appendHeader('Set-Cookie', `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure}`);
	}

	function sweep() {
		const now = Date.now();
		if (now < nextSweep) return;
		nextSweep = now + 60_000;
		for (const [key, session] of sessions) if (session.expires < now) sessions.delete(key);
		for (const [key, attempt] of attempts) if (attempt.expires < now) attempts.delete(key);
	}

	function get(request: IncomingMessage): Session | undefined {
		sweep();
		const session = sessions.get(cookie(request, 'gitroll_session'));
		return (session && session.expires > Date.now()) ? session : undefined;
	}

	function start(request: IncomingMessage, response: ServerResponse, next: string | null) {
		sweep();
		attempts.delete(cookie(request, 'gitroll_oauth'));
		const key = token();
		const state = token();
		const verifier = token();
		const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
		attempts.set(key, { state, verifier, next: safeReturn(next), expires: Date.now() + oauthSeconds * 1000 });
		setCookie(response, 'gitroll_oauth', key, oauthSeconds);
		redirect(response, github.signInUrl(state, codeChallenge), 302);
	}

	async function callback(request: IncomingMessage, response: ServerResponse, query: URLSearchParams) {
		const key = cookie(request, 'gitroll_oauth');
		const attempt = attempts.get(key);
		const code = query.get('code');
		if (!code || !attempt || attempt.expires < Date.now() || attempt.state !== query.get('state')) {
			throw new HttpError(400, 'Inloggningen gick inte att verifiera. Försök igen.');
		}
		attempts.delete(key);
		setCookie(response, 'gitroll_oauth', '', 0);
		let account: Account;
		try {
			account = await github.identify(code, attempt.verifier);
		} catch {
			throw new HttpError(502, 'Inloggningen hos GitHub kunde inte slutföras. Försök igen.');
		}
		sessions.delete(cookie(request, 'gitroll_session'));
		const id = token();
		sessions.set(id, { account, csrf: token(), expires: Date.now() + sessionSeconds * 1000 });
		setCookie(response, 'gitroll_session', id, sessionSeconds);
		redirect(response, attempt.next);
	}

	function end(request: IncomingMessage, response: ServerResponse) {
		sessions.delete(cookie(request, 'gitroll_session'));
		setCookie(response, 'gitroll_session', '', 0);
		redirect(response, '/');
	}

	return { get, start, callback, end };
}
