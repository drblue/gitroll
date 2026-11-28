import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { GitHubError } from '../src/github.ts';
import { classAccessStore } from '../src/class-access.ts';
import { createNativeAssignments } from '../src/native-assignments.ts';
import { rosterStore } from '../src/roster.ts';
import { createClass, setup, teacherBrowser } from './helpers.ts';
import { createNativeGitHubFixture } from './native-github-fixture.ts';

const hash = (text: string) => createHash('sha1').update(text).digest('hex');
const alice = { id: 21, username: 'alice' };
const bob = { id: 22, username: 'bob' };
const classId = 1;
const course = 'course';
const base = { title: 'Build a calculator', slug: 'calculator', template: 'school/template', deadline: null };
const eligible = () => {};

function fixture(t: TestContext) {
	const db = new DatabaseSync(':memory:');
	t.after(() => db.close());
	db.exec('CREATE TABLE classes(id INTEGER PRIMARY KEY); INSERT INTO classes VALUES(1)');
	const githubFixture = createNativeGitHubFixture();
	githubFixture.addAccount(alice);
	githubFixture.addAccount(bob);
	return { service: createNativeAssignments(db, githubFixture.github, 'school'), db, ...githubFixture };
}

test('trial generation verifies a private copy; first acceptance freezes the current starter for concurrent and late starts', async (t) => {
	const { service, source, repos } = fixture(t);
	const id = await service.save(classId, base);
	assert.equal(repos.size, 1, 'the private trial was deleted');
	await service.save(classId, { ...base, slug: 'project' }, id);
	source.tree = hash('files B');
	source.head = hash('commit B');
	const [a, b] = await Promise.all([service.start(classId, course, id, 101, alice, eligible), service.start(classId, course, id, 102, bob, eligible)]);
	assert.equal(a.status, 'pending');
	assert.equal(b.status, 'pending');
	assert.equal(service.find(classId, id)?.sourceSha, source.head);
	source.tree = hash('files C');
	for (const student of [a, b]) {
		assert.equal(repos.get('school/' + student.repoName)?.tree, hash('files B'));
		assert.equal(student.starterSha, repos.get('school/' + student.repoName)?.head);
	}
	await assert.rejects(service.save(classId, { ...base, slug: 'new' }, id), /locked/);
	await service.save(classId, { ...base, slug: 'project', title: 'Updated' }, id);
	assert.equal(service.find(classId, id)?.title, 'Updated');
});

test('empty assignment recovers a lost create response and pending invitation; retries never recreate a repo or transfer access', async (t) => {
	const { service, db, controls, repos, permissions, invitations, github } = fixture(t);
	const id = await service.save(classId, { ...base, template: null });
	controls.loseCreateResponse = true;
	await assert.rejects(service.start(classId, course, id, 5, alice, eligible));
	assert.equal(service.acceptance(id, 5)?.status, 'failed');
	await assert.rejects(service.save(classId, { ...base, template: null, slug: 'another-slug' }, id), /locked/);
	const restored = createNativeAssignments(db, github, 'school');
	controls.failInvite = true;
	await assert.rejects(restored.start(classId, course, id, 5, alice, eligible));
	const saved = restored.acceptance(id, 5)!;
	assert.equal(saved.repoId, repos.get('school/' + saved.repoName)?.id);
	assert.equal(saved.starterSha, null);
	controls.failInvite = false;
	const pending = await restored.start(classId, course, id, 5, alice, eligible);
	assert.equal(pending.repoId, saved.repoId);
	assert.equal(pending.status, 'pending');
	const key = 'school/' + saved.repoName + '/alice';
	invitations.delete(key);
	permissions.add(key);
	assert.equal((await restored.start(classId, course, id, 5, alice, eligible)).status, 'ready');
	await assert.rejects(restored.start(classId, course, id, 5, bob, eligible), /reconcile/);
	assert.equal(invitations.size, 0);
	repos.get('school/' + saved.repoName)!.private = false;
	await assert.rejects(restored.start(classId, course, id, 5, alice, eligible), /visibility/);
});

test('inaccessible templates, regular repositories and cleanup failures block publication; a retry reconciles the trial', async (t) => {
	const { service, repos, controls, source } = fixture(t);
	await assert.rejects(service.save(classId, { ...base, template: 'school/missing' }), /read/);
	source.is_template = false;
	await assert.rejects(service.save(classId, base), /marked as a template/);
	source.is_template = true;
	controls.failGenerate = true;
	await assert.rejects(service.save(classId, base), /403/);
	controls.failGenerate = false;
	controls.failDelete = true;
	await assert.rejects(service.save(classId, base), /cleanup/);
	assert.equal(service.list(classId).length, 0);
	assert.equal(repos.size, 2);
	controls.failDelete = false;
	await service.save(classId, base);
	assert.equal(repos.size, 1);
});

test('pre-existing repository collision never grants access; a revoked claim cannot start another assignment', async (t) => {
	const { service, create, repos, invitations } = fixture(t);
	const id = await service.save(classId, { ...base, template: null });
	create('school/course-calculator-alice', 'unrelated', null);
	await assert.rejects(service.start(classId, course, id, 4, alice, eligible), /already in use/);
	assert.equal(invitations.size, 0);
	assert.equal(repos.get('school/course-calculator-alice')?.description, 'unrelated');
	assert.equal(service.find(classId, id)?.lockedAt, null);
	assert.equal(service.acceptance(id, 4), undefined);
	await service.save(classId, { ...base, template: null, slug: 'calculator-new' }, id);
	assert.equal((await service.start(classId, course, id, 4, alice, eligible)).repoName, 'course-calculator-new-alice');
	await assert.rejects(service.start(classId, course, id, 5, bob, () => { throw new Error('revoked'); }), /revoked/);
	assert.equal(service.acceptance(id, 5), undefined);
});

test('publication through the teacher form blocks a failed trial and retries cleanup before publishing', async (t) => {
	const { github, repos, controls } = createNativeGitHubFixture('course-org');
	const app = await setup(t, { native: github });
	const teacher = await teacherBrowser(app);
	const classPath = await createClass(teacher, 'Course', '');
	const listPath = classPath + '?tab=assignments';
	const fields = { csrf: await teacher.csrf(listPath), title: base.title, slug: base.slug, template: 'course-org/template' };
	const publishPath = classPath + '/native';

	controls.failGenerate = true;
	const denied = await teacher.request(publishPath, fields);
	assert.equal(denied.status, 502);
	assert.match(await denied.text(), /GitHub returned HTTP 403/);
	assert.doesNotMatch(await (await teacher.request(listPath)).text(), /Build a calculator/);
	assert.equal(repos.size, 1);

	controls.failGenerate = false;
	controls.failDelete = true;
	const cleanupFailed = await teacher.request(publishPath, fields);
	assert.equal(cleanupFailed.status, 502);
	assert.match(await cleanupFailed.text(), /Could not verify cleanup/);
	assert.doesNotMatch(await (await teacher.request(listPath)).text(), /Build a calculator/);
	assert.equal(repos.size, 2);

	controls.failDelete = false;
	const published = await teacher.request(publishPath, fields);
	assert.equal(published.status, 303);
	assert.equal(published.headers.get('location'), listPath);
	assert.match(await (await teacher.request(listPath)).text(), /Build a calculator/);
	assert.equal(repos.size, 1);
});

test('a failed first start reverifies the source on retry and freezes its new revision', async (t) => {
	const { service, source, controls, repos } = fixture(t);
	const id = await service.save(classId, base);
	controls.failMarkTemplate = true;
	await assert.rejects(service.start(classId, course, id, 5, alice, eligible), /403/);
	assert.equal(service.find(classId, id)?.lockedAt, null);
	assert.equal(service.acceptance(id, 5), undefined);
	assert.equal(repos.size, 2);

	controls.failMarkTemplate = false;
	source.tree = hash('new starter files');
	source.head = hash('new starter commit');
	const started = await service.start(classId, course, id, 5, alice, eligible);
	assert.equal(started.status, 'pending');
	assert.equal(service.find(classId, id)?.sourceSha, source.head);
	assert.equal(repos.get('school/' + started.repoName)?.tree, source.tree);
	assert.equal(repos.size, 3);
});

test('an existing organization member receives verified write access without an invitation', async (t) => {
	const { service, members, invitations, permissions } = fixture(t);
	members.add(alice.id);
	const id = await service.save(classId, { ...base, template: null });
	const result = await service.start(classId, course, id, 5, alice, eligible);
	assert.equal(result.status, 'ready');
	assert.equal(invitations.size, 0);
	assert(permissions.has('school/' + result.repoName + '/alice'));
});

test('organization-wide access blocks provisioning before creating a student repository', async (t) => {
	const { service, controls, repos } = fixture(t);
	controls.basePermission = 'read';
	const id = await service.save(classId, { ...base, template: null });
	await assert.rejects(service.start(classId, course, id, 5, alice, eligible), /base permissions/);
	assert.equal(service.find(classId, id)?.lockedAt, null);
	assert.equal(service.acceptance(id, 5), undefined);
	assert.equal(repos.size, 1);
});

test('the effective access check catches inherited access when organization settings are hidden', async (t) => {
	const { db, github, addAccount, permissions, invitations, controls } = fixture(t);
	const service = createNativeAssignments(db, github, 'school', new Set([bob.id]));
	const id = await service.save(classId, { ...base, template: null });
	const namespace = 'school/course-calculator-alice/';
	const classmate = { id: 42, username: 'charlie' };
	// Populate an effective grant before the fresh repository's collaborator list is read.
	addAccount(classmate);
	controls.basePermission = undefined;
	permissions.add(namespace + bob.username);
	permissions.add(namespace + classmate.username);
	await assert.rejects(service.start(classId, course, id, 5, alice, eligible), /Another account has access/);
	assert.equal(invitations.size, 0);
	permissions.delete(namespace + classmate.username);
	const saved = await service.start(classId, course, id, 5, alice, eligible);
	assert.equal(saved.status, 'pending');
	assert(invitations.has(namespace + alice.username));
});

test('definitively rejected creation releases the reservation so a teacher can correct the draft', async (t) => {
	const { service, controls, repos, invitations } = fixture(t);
	const id = await service.save(classId, { ...base, template: null });
	controls.rejectCreate = 403;
	await assert.rejects(service.start(classId, course, id, 5, alice, eligible), /403/);
	assert.equal(service.acceptance(id, 5), undefined);
	assert.equal(service.find(classId, id)?.lockedAt, null);
	assert.equal(repos.size, 1);

	controls.rejectCreate = undefined;
	controls.competeForName = true;
	await assert.rejects(service.start(classId, course, id, 5, alice, eligible), /422/);
	assert.equal(service.acceptance(id, 5), undefined);
	assert.equal(service.find(classId, id)?.lockedAt, null);
	assert.equal(repos.get('school/course-calculator-alice')?.description, 'unrelated repository');
	assert.equal(invitations.size, 0);

	controls.competeForName = false;
	await service.save(classId, { ...base, template: null, slug: 'corrected' }, id);
	assert.equal((await service.start(classId, course, id, 5, alice, eligible)).repoName, 'course-corrected-alice');
	controls.rejectCreate = 422;
	await assert.rejects(service.start(classId, course, id, 6, bob, eligible), /422/);
	assert.equal(service.acceptance(id, 6), undefined);
	assert.ok(service.find(classId, id)?.lockedAt, 'an earlier acceptance still locks the assignment');
});

test('a pending invitation can be checked after a GitHub repository rename by recorded ID', async (t) => {
	const { service, repos, permissions, invitations, create } = fixture(t);
	const id = await service.save(classId, { ...base, template: null });
	const pending = await service.start(classId, course, id, 5, alice, eligible);
	const old = 'school/' + pending.repoName;
	const renamed = 'school/renamed_by_teacher';
	const remote = repos.get(old)!;
	repos.delete(old);
	remote.full_name = renamed;
	repos.set(renamed, remote);
	const unrelated = create(old, 'unrelated repository', null);

	invitations.delete(old + '/alice');
	permissions.add(renamed + '/alice');
	const ready = await service.start(classId, course, id, 5, alice, eligible);
	assert.equal(ready.status, 'ready');
	assert.equal(ready.repoName, 'renamed_by_teacher');
	assert.equal(ready.repoId, pending.repoId);
	assert.equal(repos.get(old)?.id, unrelated.id);
	assert.equal(invitations.size, 0);
});

test('read-only invitation reconciliation verifies the current GitHub identity and roster link', async (t) => {
	const { service, db, github, permissions, invitations, addAccount } = fixture(t);
	const roster = rosterStore(db);
	const access = classAccessStore(db);
	db.exec('ALTER TABLE classes ADD COLUMN team_id INTEGER');
	roster.saveEntry(classId, { name: 'Alice' });
	roster.linkAccount(classId, null, 1, alice, { status: 'claimed' });
	const id = await service.save(classId, { ...base, template: null });
	const pending = await service.start(classId, course, id, 1, alice, eligible);
	const repo = 'school/' + pending.repoName;
	let permissionResponse: (() => unknown) | undefined;
	const checked = createNativeAssignments(db, {
		...github,
		async request(route, method = 'GET') {
			assert.equal(method, 'GET');
			if (permissionResponse && route.endsWith('/permission')) return permissionResponse();
			return github.request(route, method);
		},
	}, 'school');

	assert.equal((await checked.reconcileInvitation(id, 1, alice.id))?.status, 'pending');
	assert.ok(invitations.delete(repo + '/alice'));
	permissionResponse = () => { throw new GitHubError('Not a collaborator', 404); };
	const expired = await checked.reconcileInvitation(id, 1, alice.id);
	assert.equal(expired?.status, 'failed');
	assert.match(expired?.error ?? '', /request a new invitation/);
	assert.equal(invitations.size, 0);
	const retried = await service.start(classId, course, id, 1, alice, eligible);
	assert.equal(retried.repoId, pending.repoId);
	assert.equal(retried.status, 'pending');
	assert.ok(invitations.delete(repo + '/alice'));
	permissionResponse = () => { throw new GitHubError('Unavailable', 503); };
	await assert.rejects(checked.reconcileInvitation(id, 1, alice.id), /GitHub returned HTTP 503/);
	permissionResponse = () => ({ permission: 'write', role_name: 'maintain', user: { id: alice.id } });
	await assert.rejects(checked.reconcileInvitation(id, 1, alice.id), /different repository role/);
	permissionResponse = () => ({ permission: 'write', user: { id: bob.id } });
	await assert.rejects(checked.reconcileInvitation(id, 1, alice.id), /GitHub could not confirm/);
	assert.equal(service.acceptance(id, 1)?.status, 'pending');

	permissionResponse = () => {
		roster.unlinkMember(classId, 1, alice.id);
		return { permission: 'write', user: { id: alice.id } };
	};
	assert.equal((await checked.reconcileInvitation(id, 1, alice.id))?.status, 'pending');
	roster.linkAccount(classId, null, 1, alice);

	permissionResponse = () => {
		access.save(classId, alice, 'verified');
		return { permission: 'write', user: { id: alice.id } };
	};
	assert.equal((await checked.reconcileInvitation(id, 1, alice.id))?.status, 'pending');
	access.restore(classId, alice.id);

	permissionResponse = undefined;
	addAccount({ ...alice, username: 'alice-renamed' });
	permissions.add(repo + '/alice-renamed');
	assert.equal((await checked.reconcileInvitation(id, 1, alice.id))?.status, 'ready');
	assert.equal(service.acceptance(id, 1)?.status, 'ready');
	assert.equal(invitations.size, 0);
});
