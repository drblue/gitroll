import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { GitHubError, type NativeGitHub } from '../src/github.ts';

const hash = (text: string) => createHash('sha1').update(text).digest('hex');

export function createNativeGitHubFixture(organization = 'school') {
	type Repo = {
		id: number; full_name: string; private: boolean; description: string | null; default_branch: string;
		is_template: boolean; created_at: string; tree: string | null; head: string | null;
	};
	const repos = new Map<string, Repo>();
	const invitations = new Set<string>();
	const members = new Set<number>();
	const permissions = new Set<string>();
	let next = 0;
	function create(name: string, description: string | null, tree: string | null) {
		if (repos.has(name)) throw new GitHubError('Already exists', 422);
		const repo: Repo = {
			id: ++next, full_name: name, private: true, description, default_branch: 'main',
			is_template: false, created_at: new Date().toISOString(), tree, head: tree ? hash(name + tree) : null,
		};
		repos.set(name, repo);
		return repo;
	}
	const source = create(organization + '/template', null, hash('files A'));
	source.is_template = true;
	const controls = {
		loseCreateResponse: false, failDelete: false, failInvite: false, failGenerate: false, failMarkTemplate: false,
		basePermission: 'none' as string | undefined, rejectCreate: undefined as number | undefined, competeForName: false,
	};
	const accounts = new Map<number, { id: number; username: string }>();
	const addAccount = (account: { id: number; username: string }) => accounts.set(account.id, account);
	const request: NativeGitHub['request'] = async (route, method = 'GET', input) => {
		const data = input as Record<string, string | boolean> | undefined;
		const parts = route.split('/');
		if (route === '/orgs/' + organization) return { default_repository_permission: controls.basePermission };
		if (parts[1] === 'repositories') {
			const repo = [...repos.values()].find(repo => repo.id === Number(parts[2]));
			if (!repo) throw new GitHubError('Not found', 404);
			return { ...repo };
		}
		if (parts[1] === 'user') {
			const account = accounts.get(Number(parts[2]));
			if (!account) throw new GitHubError('Not found', 404);
			return { id: account.id, login: account.username };
		}
		function created(name: string, tree: string | null) {
			assert.equal(data?.private, true);
			if (controls.rejectCreate) throw new GitHubError('Creation rejected', controls.rejectCreate);
			if (controls.competeForName) create(name, 'unrelated repository', null);
			const res = create(name, String(data!.description), tree);
			if (controls.loseCreateResponse) { controls.loseCreateResponse = false; throw new Error('connection lost after creation'); }
			return res;
		}
		if (route === '/orgs/' + organization + '/repos' && method === 'POST') {
			assert.equal(data?.auto_init, false);
			return created(organization + '/' + data!.name, null);
		}
		const name = parts.slice(2, 4).join('/');
		const repo = repos.get(name);
		if (!repo) throw new GitHubError('Not found', 404);
		if (method === 'DELETE') {
			if (controls.failDelete) throw new GitHubError('Denied', 403);
			repos.delete(name);
			return;
		}
		if (!parts[4]) {
			if (method === 'PATCH') {
				if (controls.failMarkTemplate) throw new GitHubError('Denied', 403);
				repo.is_template = data?.is_template === true;
			}
			return { ...repo };
		}
		if (parts[4] === 'generate') {
			if (!repo.is_template || controls.failGenerate) throw new GitHubError('Denied', 403);
			return created(String(data!.owner) + '/' + data!.name, repo.tree);
		}
		if (parts[4] === 'commits') {
			if (!repo.head) throw new GitHubError('Empty', 409);
			return { sha: repo.head, commit: { tree: { sha: repo.tree } } };
		}
		if (parts[4].startsWith('invitations?')) {
			return [...accounts.values()].filter((account) => invitations.has(name + '/' + account.username))
				.map((account) => ({ invitee: { id: account.id }, permissions: 'write' }));
		}
		if (parts[4].startsWith('collaborators?')) {
			return [...accounts.values()].filter(account => permissions.has(name + '/' + account.username))
				.map(account => ({ id: account.id, permissions: { admin: false } }));
		}
		if (parts[4] === 'collaborators') {
			const key = name + '/' + parts[5];
			const account = [...accounts.values()].find((entry) => entry.username === parts[5]);
			if (!account) throw new GitHubError('Not found', 404);
			if (parts[6] === 'permission') return { user: { id: account.id }, permission: permissions.has(key) ? 'write' : 'none' };
			if (controls.failInvite) throw new GitHubError('Denied', 403);
			assert.equal(data?.permission, 'push');
			if (members.has(account.id)) {
				permissions.add(key);
				return;
			}
			invitations.add(key);
			return { invitee: { id: account.id }, permissions: 'write' };
		}
		throw new Error('Unexpected request ' + route);
	};
	const github = { request, installationToken: async () => 'fixture' };
	return { github, source, repos, invitations, permissions, members, controls, create, addAccount };
}
