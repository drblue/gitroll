const navigation = document.querySelector('[data-class-tabs]');
const tabs = [...navigation.querySelectorAll('a[data-tab]')].map((link) => ({
	link,
	panel: document.getElementById(link.dataset.tab + '-panel'),
}));

navigation.setAttribute('role', 'tablist');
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
			ArrowLeft: index === 0 ? last : index - 1,
			ArrowRight: index === last ? 0 : index + 1,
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
