import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { createApp } from '../src/app.ts';
import type { HistorySource } from '../src/native-history.ts';
import type { GitHub } from '../src/github.ts';

export async function setup(t: TestContext, override: Partial<GitHub> | { privateKey: string } = {}, historySource?: HistorySource) {
	const folder = await mkdtemp(join(tmpdir(), 'gitroll-test-'));
	const app = createApp({
		databasePath: join(folder, 'test.sqlite'),
		origin: 'http://localhost',
		teacherIds: new Set([42]),
		github: {
			organization: 'course-org',
			appId: '1',
			installationId: '2',
			clientId: 'client',
			clientSecret: 'secret',
			privateKey: 'privateKey' in override ? override.privateKey : '',
		},
	}, 'privateKey' in override ? {} : {
		historySource,
		github: {
			signInUrl: (state) => `https://github.example/login?state=${state}`,
			identify: async (code) => ({
				id: Number(code),
				username: code === '42' ? 'renamed-teacher' : code === '84' ? 'old-teacher-name' : `student-${code}`,
			}),
			listTeams: async () => [
				{ id: 20, name: 'Frontend students', slug: 'classroom50-frontend' },
				{ id: 30, name: 'Backend students', slug: 'classroom50-backend' },
			],
			lookupAccount: async () => undefined,
			listTeamMembers: async () => [],
			teamMembership: async (teamId, account) => {
				if (teamId !== 20) return 'none';
				if (account.id === 10) return 'active';
				if (account.id === 11) return 'pending';
				return 'none';
			},
			organizationMembership: async () => 'none',
			pendingOrganizationInvitation: async () => undefined,
			createOrganizationInvitation: async () => { throw new Error('Unexpected GitHub invitation write'); },
			addTeamMember: async () => { throw new Error('Unexpected GitHub team write'); },
			invitationTeams: async () => { throw new Error('Unexpected GitHub invitation lookup'); },
			cancelOrganizationInvitation: async () => { throw new Error('Unexpected GitHub invitation cancellation'); },
			removeTeamMember: async () => { throw new Error('Unexpected GitHub team removal'); },
			...override,
		},
	});
	t.after(async () => {
		await new Promise<void>((resolve, reject) => app.close((error) => error ? reject(error) : resolve()));
		await rm(folder, { recursive: true, force: true });
	});
	app.listen(0, '127.0.0.1');
	await once(app, 'listening');
	const address = app.address();
	assert(address && typeof address !== 'string');
	const base = `http://127.0.0.1:${address.port}`;

	function browser() {
		let cookie = '';
		async function request(path: string, fields?: Record<string, string> | FormData) {
			const response = await fetch(new URL(path, base), {
				redirect: 'manual',
				method: fields ? 'POST' : 'GET',
				headers: { cookie },
				body: fields instanceof FormData ? fields : fields && new URLSearchParams(fields),
			});
			const setCookies = response.headers.getSetCookie();
			for (const setCookie of setCookies) {
				const pair = setCookie.split(';', 1)[0];
				const name = pair.split('=', 1)[0];
				const previous = cookie.split('; ').filter((item) => item && !item.startsWith(name + '='));
				cookie = [...previous, pair].join('; ');
			}
			return response;
		}
		async function signIn(id: number, next: string) {
			const prompt = await request(next);
			const href = (await prompt.text()).match(/href="([^"]*\/auth\/github(?:\?[^"]*)?)"/)?.[1];
			assert(href);
			const start = await request(href.replaceAll('&amp;', '&'));
			assert.equal(start.status, 302);
			const state = new URL(start.headers.get('location')!).searchParams.get('state');
			assert(state);
			const result = await request(`/auth/callback?code=${id}&state=${state}`);
			assert.equal(result.status, 303);
			assert.equal(result.headers.get('location'), next);
		}
		async function csrf(path: string) {
			const response = await request(path);
			assert.equal(response.status, 200);
			const html = await response.text();
			const token = html.match(/name="csrf" value="([^"]+)"/)?.[1];
			assert(token);
			return token;
		}
		return { request, signIn, csrf };
	}

	return { browser, base, folder };
}

export async function teacherBrowser(app: Awaited<ReturnType<typeof setup>>) {
	const teacher = app.browser();
	await teacher.signIn(42, '/teacher');
	return teacher;
}

export async function createClass(teacher: Awaited<ReturnType<typeof teacherBrowser>>, name: string, teamId: string) {
	const response = await teacher.request('/teacher/classes', {
		csrf: await teacher.csrf('/teacher'), name, teamId,
	});
	assert.equal(response.status, 303);
	const path = response.headers.get('location');
	assert(path && path.startsWith('/teacher/classes/'));
	return path;
}
