#!/usr/bin/env node
import { createWriteStream } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { cloneWorkspace, DestinationMismatch } from '../src/clone-workspace.ts';
import type { CloneChoice, CloneManifest } from '../src/native-clone.ts';

const usage = `gitroll clone [--class SLUG] [--assignment SLUG] [--dest DIRECTORY] [--at latest|deadline] [--origin URL]

Missing selections are prompted in a terminal. Press Enter for Latest at the version prompt.
Set GITROLL_ORIGIN to the teacher site (default http://localhost:3000).
Create a token at /teacher/cli and set GITROLL_TOKEN for unattended runs.
Latest clones use your local GitHub credentials. Existing checkouts are preserved.`;

async function main() {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			class: { type: 'string' }, assignment: { type: 'string' }, dest: { type: 'string' },
			at: { type: 'string' }, origin: { type: 'string' },
			help: { type: 'boolean', short: 'h' },
		},
	});
	if (values.help) { console.log(usage); return; }
	if (positionals.length !== 1 || positionals[0] !== 'clone') throw new Error(usage);
	if (values.at !== undefined && values.at !== 'latest' && values.at !== 'deadline') throw new Error('--at must be latest or deadline.');
	const site = new URL(values.origin ?? process.env.GITROLL_ORIGIN ?? 'http://localhost:3000');
	const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(site.hostname);
	if (!(site.protocol === 'https:' || (site.protocol === 'http:' && loopback)) ||
		site.username || site.password || site.pathname !== '/' || site.search || site.hash) {
		throw new Error('Use an HTTPS origin, or HTTP on localhost.');
	}
	const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
	let hideInput = false;
	const output = new Writable({
		write(chunk, _encoding, callback) {
			if (!hideInput) process.stdout.write(chunk);
			callback();
		},
	});
	let prompts: ReturnType<typeof createInterface> | undefined;
	async function ask(label: string, flag: string, defaultValue?: string) {
		if (!interactive) throw new Error(`Supply ${flag} for a non-interactive run.`);
		prompts ??= createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
		const answer = (await prompts.question(label)).trim();
		if (answer) return answer;
		if (defaultValue !== undefined) return defaultValue;
		throw new Error(`A value is required for ${flag}.`);
	}
	async function choose(name: string, slug: string | undefined, choices: CloneChoice[]) {
		if (!choices.length) throw new Error(`No ${name} choices available.`);
		if (slug === undefined) {
			console.log(choices.map((choice, i) => `${i + 1}. ${choice.name} (${choice.slug})`).join('\n'));
			const selection = await ask(`Choose ${name} (number or slug): `, '--' + name);
			if (/^[1-9]\d*$/.test(selection) && choices[Number(selection) - 1]) return choices[Number(selection) - 1];
			slug = selection;
		}
		const choice = choices.find((entry) => entry.slug === slug);
		if (!choice) throw new Error(`Unknown ${name} "${slug}". Available: ${choices.map((entry) => entry.slug).join(', ')}`);
		return choice;
	}
	try {
		let token = process.env.GITROLL_TOKEN;
		if (!token) {
			if (!interactive) throw new Error(`Set GITROLL_TOKEN using ${site.origin}/teacher/cli.`);
			process.stdout.write(`Paste a teacher token from ${site.origin}/teacher/cli (hidden): `);
			hideInput = true;
			try { token = await ask('', 'GITROLL_TOKEN'); }
			finally { hideInput = false; process.stdout.write('\n'); }
		}
		async function request(path: string) {
			const response = await fetch(new URL(path, site), {
				headers: { authorization: 'Bearer ' + token }, redirect: 'error',
			});
			if (!response.ok) {
				const detail = await response.json().catch(() => null);
				throw new Error(detail && typeof detail === 'object' && 'error' in detail && typeof detail.error === 'string'
					? detail.error : `Git Rolling returned HTTP ${response.status}.`);
			}
			return response;
		}
		const classes = await (await request('/api/clone/classes')).json() as CloneChoice[];
		const selected = await choose('class', values.class, classes);
		const path = `/api/clone/classes/${selected.id}/assignments`;
		const assignments = await (await request(path)).json() as CloneChoice[];
		const assignment = await choose('assignment', values.assignment, assignments);
		let mode = values.at ?? 'latest';
		if (values.at === undefined && interactive && (!values.class || !values.assignment || !values.dest)) {
			mode = await ask('Version (latest or deadline) [latest]: ', '--at', 'latest');
			if (mode !== 'latest' && mode !== 'deadline') throw new Error('Choose latest or deadline.');
		}
		const assignmentPath = `${path}/${assignment.id}`;
		const manifest = await (await request(`${assignmentPath}?at=${mode}`)).json() as CloneManifest;
		if (manifest.mode !== mode || manifest.classId !== selected.id || manifest.assignmentId !== assignment.id || !Array.isArray(manifest.repositories)) {
			throw new Error('Server returned a mismatched assignment or mode.');
		}
		let dest = values.dest;
		while (true) {
			dest = dest || await ask('Destination directory: ', '--dest');
			// Let Git's credential helper read the terminal during a clone.
			prompts?.close();
			prompts = undefined;
			try {
				const results = await cloneWorkspace(dest, site.origin, manifest, {
					async latestUrl(repoId) {
						const data = await (await request(`${assignmentPath}/repositories/${repoId}`)).json();
						if (!data || typeof data !== 'object' || !('url' in data) || typeof data.url !== 'string') {
							throw new Error('Server returned an invalid repository URL.');
						}
						return data.url;
					},
					async download(assignmentId, repoId, sha, file) {
						const response = await request(`/api/clone/bundles/${assignmentId}/${repoId}/${sha}`);
						if (!response.body) throw new Error('Missing deadline bundle.');
						await pipeline(Readable.fromWeb(response.body), createWriteStream(file, { flags: 'wx', mode: 0o600 }));
					},
				}, (result) => console.log(`${result.category}\t${result.student}\t${result.detail}`));
				const totals = { cloned: 0, present: 0, unavailable: 0, failed: 0 };
				for (const result of results) totals[result.category]++;
				console.log(`${totals.cloned} cloned, ${totals.present} already present, ${totals.unavailable} unavailable, ${totals.failed} failed.`);
				if (totals.failed) process.exitCode = 1;
				break;
			} catch (error) {
				if (!(error instanceof DestinationMismatch) || !interactive) throw error;
				console.error(error.message);
				dest = undefined;
			}
		}
	} finally { prompts?.close(); }
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : 'Unable to clone assignment.');
	process.exitCode = 1;
});
