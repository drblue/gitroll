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
	const forms = [...dialog.querySelectorAll('form')];
	const values = () => JSON.stringify(forms.map((form) => [...new FormData(form)]));
	const original = values();
	const canClose = () => values() === original || window.confirm('Unsaved changes, close anyway?');

	function onBackdrop(event) {
		if (event.target !== dialog) return false;
		const { left, right, top, bottom } = dialog.getBoundingClientRect();
		return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
	}

	let pressedBackdrop = false;
	dialog.addEventListener('pointerdown', (event) => { pressedBackdrop = onBackdrop(event); });
	dialog.addEventListener('click', (event) => {
		if (pressedBackdrop && onBackdrop(event)) {
			if (canClose()) dialog.close();
		} else if (event.target.closest('[command="close"]') && !canClose()) {
			event.preventDefault();
		}
		pressedBackdrop = false;
	});
	dialog.addEventListener('cancel', (event) => {
		if (!canClose()) event.preventDefault();
	});
	dialog.addEventListener('close', () => {
		for (const form of forms) form.reset();
	});
}
