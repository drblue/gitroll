const setup = document.querySelector('[data-setup-url]');

const shouldPoll = () => ['working', 'pending'].includes(setup?.dataset.status);

if (shouldPoll()) {
	const phases = [...setup.querySelectorAll('[data-setup-step]')];
	const panels = [...setup.querySelectorAll('[data-setup-state]')];
	const announcement = setup.querySelector('.setup-announcement');
	const progress = setup.querySelector('progress');
	const progressLabel = setup.querySelector('[data-setup-progress-label]');
	const connection = setup.querySelector('[data-setup-connection]');
	const failure = setup.querySelector('[data-setup-error]');
	const currentLabels = { working: 'In progress', pending: 'Action needed', failed: 'Paused' };
	const messages = {
		pending: 'Check your email or open the GitHub invitation, then accept it on GitHub.',
		ready: 'Your repository is ready.',
		failed: 'Repository setup stopped. You can retry setup.',
		idle: 'Accept assignment to begin repository setup.',
	};
	let timer;
	let requesting = false;
	const pollInterval = () => setup.dataset.status === 'pending' ? 7000 : 1000;
	let delay = pollInterval();

	function render({ status, step, error }) {
		setup.dataset.status = status;
		connection.hidden = true;
		const activePanel = panels.find((panel) => panel.contains(document.activeElement));
		const nextPanel = panels.find((panel) => panel.dataset.setupState === status);
		panels.forEach((panel) => { panel.hidden = panel !== nextPanel; });
		if (activePanel && activePanel !== nextPanel) nextPanel.querySelector('a, button')?.focus();
		phases.forEach((phase, index) => {
			const number = index + 1;
			const complete = number < step || status === 'ready';
			const current = number === step && Object.hasOwn(currentLabels, status);
			phase.dataset.complete = String(complete);
			if (current) phase.setAttribute('aria-current', 'step');
			else phase.removeAttribute('aria-current');
			phase.querySelector('.setup-step-status').textContent = complete && number < phases.length ? 'Done' : current ? currentLabels[status] : '';
		});
		const currentStep = phases[step - 1];
		const position = `Step ${step} of ${phases.length}`;
		progress.parentElement.hidden = status === 'idle';
		progress.value = step;
		progress.setAttribute('aria-valuetext', position);
		progressLabel.textContent = `${currentStep.dataset.progressPhrase} (${step}/${phases.length})`;
		const message = status === 'working'
			? `${position}. ${currentStep.querySelector('.setup-step-name').textContent}`
			: messages[status];
		if (announcement.textContent !== message) announcement.textContent = message;
		if (status === 'failed' && typeof error === 'string' && error) failure.textContent = error;
	}

	function schedule() {
		if (!document.hidden && shouldPoll()) timer = setTimeout(check, delay);
	}

	async function check() {
		clearTimeout(timer);
		if (requesting || document.hidden || !shouldPoll()) return;
		requesting = true;
		try {
			const response = await fetch(setup.dataset.setupUrl, {
				headers: { Accept: 'application/json' },
				cache: 'no-store',
				signal: AbortSignal.timeout(8000),
			});
			if (!response.ok) throw new Error('Setup status unavailable');
			const state = await response.json();
			if (!state || (state.status !== 'working' && !Object.hasOwn(messages, state.status))
				|| !Number.isInteger(state.step) || state.step < 1 || state.step > phases.length) {
				throw new Error('Invalid setup status');
			}
			const wasPending = setup.dataset.status === 'pending';
			render(state);
			delay = wasPending && state.status === 'pending' ? Math.min(delay * 2, 60000) : pollInterval();
		} catch {
			if (connection.hidden) {
				connection.textContent = 'Status is temporarily unavailable. This page will try again.';
				connection.hidden = false;
			}
			delay = Math.min(delay * 2, 60000);
		} finally {
			requesting = false;
			schedule();
		}
	}

	document.addEventListener('visibilitychange', () => {
		clearTimeout(timer);
		if (!document.hidden) {
			delay = pollInterval();
			void check();
		}
	});
	window.addEventListener('focus', () => {
		delay = pollInterval();
		void check();
	});
	window.addEventListener('pageshow', (event) => { if (event.persisted) void check(); });
	schedule();
}
