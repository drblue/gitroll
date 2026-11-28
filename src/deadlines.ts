import { escapeHtml, HttpError } from './http.ts';

const localClock = new Intl.DateTimeFormat('sv-SE', {
	timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit',
	hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function deadlineInput(iso: string | null) {
	return iso ? localClock.format(new Date(iso)).replace(' ', 'T') : '';
}

export function formatDeadline(iso: string) {
	return new Intl.DateTimeFormat('en-GB', {
		timeZone: 'Europe/Stockholm', year: 'numeric', month: 'short', day: 'numeric',
		hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'shortOffset',
	}).format(new Date(iso));
}

const deadlineOffsets = [
	{ zone: '+02:00', label: 'Summer time (UTC+02:00)' },
	{ zone: '+01:00', label: 'Standard time (UTC+01:00)' },
];

function deadlineCandidates(local: string) {
	return deadlineOffsets.flatMap(({ zone }) => {
		const time = Date.parse(local + zone);
		if (!Number.isFinite(time)) return [];
		const iso = new Date(time).toISOString();
		return deadlineInput(iso) === local ? [{ iso, zone }] : [];
	});
}

export function deadlineFields(iso: string | null, required = false) {
	const local = deadlineInput(iso);
	const candidates = local ? deadlineCandidates(local) : [];
	const savedOffset = iso && candidates.length === 2
		? candidates.find((candidate) => Date.parse(candidate.iso) === Math.floor(Date.parse(iso) / 60_000) * 60_000)?.zone
		: undefined;
	const options = deadlineOffsets.map(({ zone, label }) =>
		`<option value="${zone}"${zone === savedOffset ? ' selected' : ''}>${label}</option>`).join('');
	return `<label>Deadline in Stockholm${required ? '' : ' (optional)'}<input type="datetime-local" name="deadline" value="${escapeHtml(local)}"${required ? ' required' : ''}></label>
		<label data-deadline-offset>UTC offset for a repeated autumn hour<select name="offset"><option value="">Select if the hour repeats</option>${options}</select></label>`;
}

export function parseDeadline(local: string, offset?: string): string | null {
	if (!local) return null;
	if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local)) throw new HttpError(400, 'Enter a Stockholm date and time.');
	const candidates = deadlineCandidates(local);
	if (!candidates.length) throw new HttpError(400, 'That local time does not exist in Stockholm.');
	if (candidates.length === 1) return candidates[0].iso;
	const selected = candidates.find((item) => item.zone === offset);
	if (!selected) throw new HttpError(400, 'That hour occurs twice. Select the intended UTC offset.');
	return selected.iso;
}
