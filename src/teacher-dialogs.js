const stockholmClock = new Intl.DateTimeFormat('sv-SE', {
	timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit',
	hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

for (const label of document.querySelectorAll('[data-deadline-offset]')) {
	const offset = label.querySelector('select');
	const deadline = offset.form.elements.namedItem('deadline');
	const savedHour = deadline.defaultValue.slice(0, 13);
	const savedOffset = [...offset.options].find((option) => option.defaultSelected)?.value ?? '';
	let previousHour = savedHour;

	function updateOffset() {
		const local = deadline.value;
		const hour = local.slice(0, 13);
		const repeated = ['+02:00', '+01:00'].every((zone) => {
			const instant = Date.parse(local + zone);
			return Number.isFinite(instant) && stockholmClock.format(instant).replace(' ', 'T') === local;
		});
		if (hour !== previousHour) offset.value = hour === savedHour ? savedOffset : '';
		label.hidden = !repeated;
		offset.disabled = !repeated;
		offset.required = repeated;
		previousHour = hour;
	}

	deadline.addEventListener('input', updateOffset);
	deadline.addEventListener('change', updateOffset);
	offset.form.addEventListener('reset', () => {
		previousHour = savedHour;
		queueMicrotask(updateOffset);
	});
	updateOffset();
}

for (const form of document.querySelectorAll('[data-native-assignment]')) {
	const slug = form.elements.namedItem('slug');
	const preview = form.querySelector('[data-preview-slug]');
	function updatePreview() {
		preview.textContent = slug.value || 'assignment';
	}
	slug.addEventListener('input', updatePreview);
	form.addEventListener('reset', () => queueMicrotask(updatePreview));
}

for (const dialog of document.querySelectorAll('dialog')) {
	dialog.addEventListener('close', () => {
		for (const form of dialog.querySelectorAll('form')) form.reset();
	});
}
