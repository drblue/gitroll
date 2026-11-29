import type { ServerResponse } from 'node:http';
import { csrfInput, escapeHtml as h, page } from './http.ts';

export type StudentSetupState = {
	status: 'working' | 'pending' | 'ready' | 'failed' | 'idle';
	step: 1 | 2 | 3 | 4 | 5;
	error?: string;
};

const steps = [
	['🧑‍🍳', 'Preparing starter template', 'Charging the flux capacitor'],
	['👩‍🎨', 'Creating your private repository', 'Reaching 88 mph'],
	['👨🏻‍🏫', 'Inviting you as collaborator', 'Inviting Marty McFly'],
	['🪪', 'Checking status of pending invitation', 'Setting the date to November 5, 1955'],
	['🎉', 'Done', 'Great Scott!'],
] as const;

const statusLabels = { working: 'In progress', pending: 'Action needed', failed: 'Paused', ready: '', idle: '' };

export function renderSetup(response: ServerResponse, title: string, base: string, csrf: string, state: StudentSetupState, hasTemplate: boolean) {
	const classPath = base.slice(0, base.lastIndexOf('/native/'));
	const hidden = (status: StudentSetupState['status']) => state.status === status ? '' : ' hidden';
	const post = (label: string) => `<form method="post" action="${h(base)}/start">
		${csrfInput(csrf)}<button>${label}</button></form>`;
	const list = steps.map(([emoji, title, phrase], index) => {
		const name = index === 0 && !hasTemplate ? 'Preparing an empty repository' : title;
		const number = index + 1;
		const current = number === state.step && state.status !== 'ready' && state.status !== 'idle';
		const complete = number < state.step || state.status === 'ready';
		return `<li data-setup-step="${number}" data-complete="${complete}" data-progress-phrase="${phrase}"${current ? ' aria-current="step"' : ''}>
			<span class="setup-step-number" aria-hidden="true">${number}</span>
			<strong><span aria-hidden="true">${emoji}</span> <span class="setup-step-name">${name}</span></strong>
			<span class="setup-step-status">${complete && number < steps.length ? 'Done' : current ? statusLabels[state.status] : ''}</span>
		</li>`;
	}).join('');

	const total = steps.length;
	const phrase = steps[state.step - 1][2];
	response.setHeader('Cache-Control', 'no-store');
	return page(response, 200, title, `
		<section class="panel student-panel student-setup" aria-labelledby="setup-heading" data-setup-url="${h(base)}/setup.json" data-status="${state.status}">
			<h2 id="setup-heading">Repository setup</h2>
			<p class="setup-announcement" role="status" aria-atomic="true"></p>
			<div class="setup-progress"${state.status === 'idle' ? ' hidden' : ''}>
				<progress value="${state.step}" max="${total}" aria-label="Repository setup progress" aria-valuetext="Step ${state.step} of ${total}"></progress>
				<span aria-hidden="true" data-setup-progress-label>${phrase} (${state.step}/${total})</span>
			</div>
			<ol class="setup-steps" role="list">${list}</ol>
			<div class="setup-actions" data-setup-state="working"${hidden('working')}>
				<p>Setup runs in the background. You can return to your class while it finishes.</p>
				<a class="button secondary" href="${h(base)}/setup">Refresh status</a>
			</div>
			<div class="setup-actions" data-setup-state="pending"${hidden('pending')}>
				<p><strong>Accept your GitHub invitation.</strong> Check your email or open the invitation below. Accept it on GitHub with your linked account, then return here.</p>
				<div class="row-actions">
					<a class="button" href="${h(base)}/invitation" target="_blank" rel="noopener noreferrer" aria-label="Open GitHub invitation (opens in a new tab)">Open GitHub invitation</a>
					<a class="button secondary" href="${h(base)}/setup">Check access</a>
				</div>
			</div>
			<div class="setup-actions" data-setup-state="ready"${hidden('ready')}>
				<p><strong>Your repository is ready.</strong> Go to your repo to start working on GitHub.</p>
				<a class="button" href="${h(base)}/repository">Go to your repo</a>
			</div>
			<div class="setup-actions" data-setup-state="failed"${hidden('failed')}>
				<p><strong>Setup stopped.</strong> <span data-setup-error>${h(state.error || 'Try again to resume repository setup.')}</span></p>
				${post('Retry setup')}
			</div>
			<div class="setup-actions" data-setup-state="idle"${hidden('idle')}>
				${post('Accept assignment')}
			</div>
			<p class="muted setup-connection" data-setup-connection role="status" hidden></p>
		</section>
		<a class="back-link setup-back" href="${h(classPath)}">Back to class</a>
		<script type="module" src="/student-setup.js"></script>`);
}
