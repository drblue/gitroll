const list = document.querySelector('[data-invitation-status]');
const queue = [...(list?.querySelectorAll('[data-invitation-pending]') ?? [])];

if (queue.length) {
	const batchSize = 4;
	const interval = 10000;
	let timer;
	let delay = interval;
	let checking = false;

	function schedule() {
		if (!document.hidden && queue.length) timer = setTimeout(check, delay);
	}

	async function check() {
		clearTimeout(timer);
		if (document.hidden || checking || !queue.length) return;
		checking = true;
		const batch = queue.splice(0, batchSize);
		try {
			const url = new URL(list.dataset.invitationStatus, location.href);
			for (const row of batch) url.searchParams.append('student', row.dataset.reviewEntry);
			const response = await fetch(url, {
				cache: 'no-store',
				headers: { Accept: 'application/json' },
				signal: AbortSignal.timeout(10000),
			});
			if (!response.ok) throw new Error('Invitation status unavailable');
			const results = await response.json();
			if (!Array.isArray(results)) throw new Error('Invalid invitation status');
			for (const row of batch) {
				const result = results.find((item) => String(item?.student) === row.dataset.reviewEntry);
				if (result?.status === 'ready' || result?.status === 'failed') {
					const ready = result.status === 'ready';
					for (const mark of row.querySelectorAll('[data-review-access]')) {
						mark.textContent = ready ? mark.dataset.reviewReady ?? 'Repository access ready'
							: mark.dataset.reviewReady ? 'Provisioning failed' : 'Repository invitation no longer active';
						if (mark.dataset.reviewReady) mark.dataset.tone = ready ? 'success' : 'danger';
					}
					row.removeAttribute('data-invitation-pending');
				} else if (result?.status !== 'unavailable') {
					queue.push(row);
				}
			}
			delay = queue.length > batchSize ? interval : Math.min(delay * 2, 60000);
		} catch {
			queue.push(...batch);
			delay = Math.min(delay * 2, 60000);
		} finally {
			checking = false;
			schedule();
		}
	}

	document.addEventListener('visibilitychange', () => {
		clearTimeout(timer);
		if (!document.hidden) {
			delay = interval;
			void check();
		}
	});
	window.addEventListener('pageshow', (event) => { if (event.persisted) void check(); });
	schedule();
}
