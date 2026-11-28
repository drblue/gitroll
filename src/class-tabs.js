const navigation = document.querySelector('[data-class-tabs]');
const tabs = [...navigation.querySelectorAll('a[data-tab]')].map((link) => ({
	link,
	panel: document.getElementById(link.dataset.tab + '-panel'),
}));

navigation.setAttribute('role', 'tablist');
const sideNavigation = matchMedia('(min-width: 60rem)');
function updateOrientation() {
	navigation.setAttribute('aria-orientation', sideNavigation.matches ? 'vertical' : 'horizontal');
}
updateOrientation();
sideNavigation.addEventListener('change', updateOrientation);

for (const { link, panel } of tabs) {
	link.setAttribute('role', 'tab');
	link.setAttribute('aria-controls', panel.id);
	panel.setAttribute('role', 'tabpanel');
	panel.setAttribute('aria-labelledby', link.id);
	panel.tabIndex = 0;
}

function select(active) {
	for (const tab of tabs) {
		const selected = tab === active;
		tab.link.setAttribute('aria-selected', String(selected));
		tab.link.removeAttribute('aria-current');
		tab.link.tabIndex = selected ? 0 : -1;
		tab.panel.hidden = !selected;
	}
}

function selectFromLocation() {
	const name = new URLSearchParams(location.search).get('tab');
	select(tabs.find(({ link }) => link.dataset.tab === name) ?? tabs[0]);
}

function activate(tab) {
	if (tab.link.href !== location.href) history.pushState(null, '', tab.link.href);
	select(tab);
}

for (const [index, tab] of tabs.entries()) {
	tab.link.addEventListener('click', (event) => {
		if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		activate(tab);
	});
	tab.link.addEventListener('keydown', (event) => {
		const last = tabs.length - 1;
		const next = {
			[sideNavigation.matches ? 'ArrowUp' : 'ArrowLeft']: index === 0 ? last : index - 1,
			[sideNavigation.matches ? 'ArrowDown' : 'ArrowRight']: index === last ? 0 : index + 1,
			Home: 0,
			End: last,
			' ': index,
		}[event.key];
		if (!Number.isInteger(next)) return;
		event.preventDefault();
		tabs[next].link.focus();
		activate(tabs[next]);
	});
}

window.addEventListener('popstate', selectFromLocation);
selectFromLocation();

const filter = document.querySelector('[data-roster-filter]');
if (filter) {
	const input = filter.querySelector('input');
	const count = filter.querySelector('[data-filter-count]');
	const normalize = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
	const rows = [...document.querySelectorAll('.roster-entry')].map((row) => ({
		row,
		name: normalize(row.querySelector('.row-name').textContent),
		account: normalize(row.querySelector('.account-name')?.textContent ?? ''),
	}));
	function filterRoster() {
		const query = normalize(input.value.trim());
		let visible = 0;
		for (const { row, name, account } of rows) {
			row.hidden = !name.includes(query) && !account.includes(query);
			if (!row.hidden) visible++;
		}
		count.textContent = query ? (visible ? `${visible} of ${rows.length} shown` : 'No matching students') : '';
	}
	filter.hidden = false;
	input.addEventListener('input', filterRoster);
	filterRoster();
}

const copyButton = document.querySelector('[data-copy-registration]');
if (copyButton && navigator.clipboard?.writeText) {
	copyButton.hidden = false;
	copyButton.addEventListener('click', async () => {
		const feedback = document.querySelector('[data-copy-feedback]');
		try {
			await navigator.clipboard.writeText(document.querySelector('[data-registration-url]').href);
			feedback.textContent = 'Link copied';
		} catch {
			feedback.textContent = 'Use the registration link to copy its address.';
		}
	});
}

for (const form of document.querySelectorAll('[data-native-assignment]')) {
	const slug = form.elements.namedItem('slug');
	const preview = form.querySelector('[data-preview-slug]');
	slug.addEventListener('input', () => {
		preview.textContent = slug.value || 'assignment';
	});
}
