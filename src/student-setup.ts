import type { ServerResponse } from 'node:http';
import { csrfInput, escapeHtml as h, page } from './http.ts';

export type StudentSetupState = {
	status: 'working' | 'pending' | 'ready' | 'failed' | 'idle';
	step: 1 | 2 | 3 | 4;
	error?: string;
};

const phases = [
	['Charging the flux capacitor', 'Preparing the starter template or an empty repository.'],
	['Reaching 88 mph', 'Creating your private repository in your teacher’s GitHub organization.'],
	['Inviting Marty McFly', 'Setting up collaborator access for your GitHub account.'],
	['Setting the date to November 5, 1955', 'Verifying that your account has access or a pending invitation.'],
] as const;

export function renderSetup(response: ServerResponse, title: string, base: string, csrf: string, state: StudentSetupState) {
	const classPath = base.slice(0, base.lastIndexOf('/native/'));
	const hidden = (status: StudentSetupState['status']) => state.status === status ? '' : ' hidden';
	const post = (label: string) => `<form method="post" action="${h(base)}/start">
		${csrfInput(csrf)}<button>${label}</button></form>`;
	const steps = phases.map(([name, description], index) => {
		const number = index + 1;
		const current = number === state.step && state.status !== 'ready' && state.status !== 'idle';
		const complete = number < state.step || state.status === 'ready';
		return `<li data-setup-step="${number}" data-complete="${complete}"${current ? ' aria-current="step"' : ''}>
			<span class="setup-step-number" aria-hidden="true">${number}</span>
			<div><strong>${name}</strong><p class="muted">${description}</p></div>
			<span class="setup-step-status">${complete ? 'Done' : current ? {
				working: 'In progress', pending: 'Action needed', failed: 'Paused', ready: '', idle: '',
			}[state.status] : ''}</span>
		</li>`;
	}).join('');

	const announcement = state.status === 'working' ? `Step ${state.step} of 4. ${phases[state.step - 1][1]}` : '';

	response.setHeader('Cache-Control', 'no-store');
	return page(response, 200, title, `
		<section class="panel student-panel student-setup" aria-labelledby="setup-heading" data-setup-url="${h(base)}/setup.json" data-status="${state.status}">
			<h2 id="setup-heading">Repository setup</h2>
			<p class="setup-announcement" role="status" aria-atomic="true">${announcement}</p>
			<ol class="setup-steps" role="list">${steps}</ol>
			<div class="setup-actions" data-setup-state="working"${hidden('working')}>
				<p>Setup runs in the background. You can return to your class while it finishes.</p>
				<a class="button secondary" href="${h(base)}/setup">Refresh status</a>
			</div>
			<div class="setup-actions" data-setup-state="pending"${hidden('pending')}>
				<p><strong>Accept your GitHub invitation.</strong> The invitation opens in a new tab. Accept it using the same GitHub account, then return here.</p>
				<div class="row-actions">
					<a class="button" href="${h(base)}/invitation" target="_blank" rel="noopener noreferrer" aria-label="Open GitHub invitation (opens in a new tab)">Open GitHub invitation</a>
					<a class="button secondary" href="${h(base)}/setup">Check access</a>
				</div>
			</div>
			<div class="setup-actions" data-setup-state="ready"${hidden('ready')}>
				<p><strong>Your repository is ready.</strong> Launch it to start working on GitHub.</p>
				<a class="button" href="${h(base)}/repository">Launch</a>
			</div>
			<div class="setup-actions" data-setup-state="failed"${hidden('failed')}>
				<p><strong>Setup stopped.</strong> <span data-setup-error>${h(state.error || 'Try again to resume repository setup.')}</span></p>
				${post('Retry setup')}
			</div>
			<div class="setup-actions" data-setup-state="idle"${hidden('idle')}>
				<p>Start setup to create your private assignment repository.</p>
				${post('Start assignment')}
			</div>
			<p class="muted setup-connection" data-setup-connection role="status" hidden></p>
		</section>
		<a class="back-link setup-back" href="${h(classPath)}">Back to class</a>
		<script type="module" src="/student-setup.js"></script>`);
}
