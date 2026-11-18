import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClass, setup, teacherBrowser } from './helpers.ts';

test('only an approved numeric GitHub account can use teacher controls', async (t) => {
	const app = await setup(t);
	const guest = app.browser();
	const signIn = await guest.request('/teacher');
	assert.equal(signIn.status, 401);
	const signInPage = await signIn.text();
	assert.match(signInPage, /<html lang="en"(?:\s|>)/);
	assert.match(signInPage, /Sign in with GitHub/);
	assert.equal((await guest.request('/teacher/classes', { name: 'Design', teamId: '20' })).status, 401);

	const unapproved = app.browser();
	await unapproved.signIn(84, '/teacher');
	assert.equal((await unapproved.request('/teacher')).status, 403);
	assert.equal((await unapproved.request('/teacher/classes', { name: 'Design', teamId: '20' })).status, 403);

	const teacher = app.browser();
	await teacher.signIn(42, '/teacher');
	const home = await teacher.request('/teacher');
	assert.equal(home.status, 200);
	assert.match(await home.text(), /renamed-teacher/);
});

test('a teacher can manage separate classes and assignment lists', async (t) => {
	const app = await setup(t);
	const teacher = await teacherBrowser(app);
	const home = await teacher.request('/teacher');
	assert.match(await home.text(), /Frontend students/);
	const csrf = await teacher.csrf('/teacher');
	assert.equal((await teacher.request('/teacher/classes', { name: 'Forged', teamId: '20' })).status, 403);
	assert.equal((await teacher.request('/teacher/classes', { csrf, name: 'Other org', teamId: '999' })).status, 400);

	const front = await createClass(teacher, 'Webb', '20');
	const back = await createClass(teacher, 'System', '30');
	assert.notEqual(front, back);
	assert.equal((await teacher.request(front, { csrf, name: 'Web development', teamId: '20' })).status, 303);

	assert.equal((await teacher.request(front + '/assignments', {
		csrf, title: 'First assignment', url: 'https://classroom50.example/first',
	})).status, 303);
	assert.equal((await teacher.request(front + '/assignments', {
		csrf, title: 'Second assignment', url: 'https://classroom50.example/second',
	})).status, 303);
	assert.equal((await teacher.request(front + '/assignments', {
		csrf, title: 'Invalid link', url: 'javascript:alert(1)',
	})).status, 400);

	const frontPage = await (await teacher.request(front)).text();
	assert.match(frontPage, /Web development/);
	assert.match(frontPage, /First assignment/);
	assert.match(frontPage, /Second assignment/);
	const backPage = await (await teacher.request(back)).text();
	assert.match(backPage, /System/);
	assert.doesNotMatch(backPage, /Web development|First assignment|Second assignment/);

	const editPath = frontPage.match(/action="([^"]*\/assignments\/\d+)"/)?.[1];
	assert(editPath);
	const crossover = editPath.replace(front, back);
	assert.equal((await teacher.request(crossover, {
		csrf, title: 'Affected assignment', url: 'https://classroom50.example/changed',
	})).status, 404);
	assert.equal((await teacher.request(editPath, {
		csrf, title: 'Updated assignment', url: 'https://classroom50.example/updated',
	})).status, 303);
	const edited = await (await teacher.request(front)).text();
	assert.match(edited, /Updated assignment/);
	assert.match(edited, /https:\/\/classroom50\.example\/updated/);
	assert.equal((await teacher.request(editPath + '/delete', { csrf })).status, 303);
	assert.doesNotMatch(await (await teacher.request(front)).text(), /Updated assignment/);
});

test('only an active member of the selected student team can open its assignments', async (t) => {
	const app = await setup(t, {
		async teamMembership(teamId, account) {
			if (account.id === 13) throw new Error('GitHub unavailable');
			if (teamId === 20 && account.id === 10) return 'active';
			if (teamId === 20 && account.id === 11) return 'pending';
			return 'none';
		},
	});
	const teacher = await teacherBrowser(app);
	const front = await createClass(teacher, 'Webb', '20');
	const back = await createClass(teacher, 'System', '30');
	const csrf = await teacher.csrf('/teacher');
	assert.equal((await teacher.request(front + '/assignments', {
		csrf, title: 'Web project', url: 'https://classroom50.example/frontend',
	})).status, 303);
	assert.equal((await teacher.request(back + '/assignments', {
		csrf, title: 'Systems project', url: 'https://classroom50.example/backend',
	})).status, 303);
	const frontStudent = front.replace('/teacher', '');
	const backStudent = back.replace('/teacher', '');

	const member = app.browser();
	const guest = await member.request(frontStudent);
	assert.equal(guest.status, 401);
	assert.doesNotMatch(await guest.text(), /Web project|classroom50\.example/);
	await member.signIn(10, frontStudent);
	const assignments = await member.request(frontStudent);
	assert.equal(assignments.status, 200);
	const list = await assignments.text();
	assert.match(list, /href="https:\/\/classroom50\.example\/frontend">Web project(?:<span[^>]*>.*?<\/span>)?<\/a>/);
	assert.doesNotMatch(list, /Systems project/);

	const otherClass = await member.request(backStudent);
	assert.equal(otherClass.status, 403);
	assert.doesNotMatch(await otherClass.text(), /Systems project|classroom50\.example/);

	for (const [id, status] of [[11, 403], [12, 403], [13, 502]]) {
		const student = app.browser();
		await student.signIn(id, frontStudent);
		const denied = await student.request(frontStudent);
		assert.equal(denied.status, status);
		assert.doesNotMatch(await denied.text(), /Web project|classroom50\.example/);
	}
});
