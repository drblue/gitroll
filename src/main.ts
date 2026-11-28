import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createApp } from './app.ts';

function required(name: string): string {
	const value = process.env[name]?.trim();
	if (!value) throw new Error(`Set ${name} in .env before starting Git Rolling.`);
	return value;
}

function numericId(name: string, value: string): number {
	const id = Number(value);
	if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1) {
		throw new Error(`${name} must contain positive numeric IDs.`);
	}
	return id;
}

function start() {
	const port = Number(process.env.GITROLL_PORT ?? '3000');
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Set GITROLL_PORT to a valid TCP port.');

	const host = process.env.GITROLL_HOST ?? '127.0.0.1';
	const origin = URL.parse(process.env.GITROLL_ORIGIN ?? `http://localhost:${port}`);
	if (!origin || !['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password
		|| origin.pathname !== '/' || origin.search || origin.hash) {
		throw new Error('Set GITROLL_ORIGIN to the external HTTP(S) origin, without a path.');
	}
	const teacherIds = new Set(required('TEACHER_GITHUB_IDS').split(',').map((id) => numericId('TEACHER_GITHUB_IDS', id.trim())));
	const organization = required('GITHUB_ORGANIZATION');
	if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(organization)) throw new Error('Set GITHUB_ORGANIZATION to the organization login.');
	const appId = required('GITHUB_APP_ID');
	const installationId = required('GITHUB_INSTALLATION_ID');
	numericId('GITHUB_APP_ID', appId);
	numericId('GITHUB_INSTALLATION_ID', installationId);
	const databasePath = resolve(process.env.GITROLL_DATABASE ?? 'data/gitroll.sqlite');
	const clientId = required('GITHUB_OAUTH_CLIENT_ID');
	const clientSecret = required('GITHUB_OAUTH_CLIENT_SECRET');
	const keyPath = required('GITHUB_PRIVATE_KEY_PATH');
	let privateKey: string;
	try {
		privateKey = readFileSync(keyPath, 'utf8');
	} catch {
		throw new Error('Could not read the GitHub App private key from GITHUB_PRIVATE_KEY_PATH.');
	}

	mkdirSync(dirname(databasePath), { recursive: true });
	const server = createApp({
		origin: origin.origin, databasePath, teacherIds,
		historyDir: process.env.GITROLL_HISTORY_DIR || undefined,
		webhookSecret: process.env.GITROLL_WEBHOOK_SECRET || undefined,
		github: { organization, appId, installationId, clientId, clientSecret, privateKey },
	});
	server.on('error', (error) => {
		console.error(`Could not start Git Rolling: ${error.message}`);
		process.exitCode = 1;
	});
	server.listen(port, host, () => console.log(`Git Rolling is listening at ${origin.origin}.`));
	for (const signal of ['SIGTERM', 'SIGINT'] as const) {
		process.once(signal, () => server.close());
	}
}

try {
	start();
} catch (error) {
	console.error(error instanceof Error ? error.message : 'Could not start Git Rolling.');
	process.exitCode = 1;
}
