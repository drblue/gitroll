import type { IncomingMessage, ServerResponse } from 'node:http';

export class HttpError extends Error {
	status: number;

	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

export function escapeHtml(value: string | number): string {
	return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export function page(
	response: ServerResponse, status: number, title: string, content: string,
	workspace?: { account: string; csrf: string; back?: string; action?: string },
) {
	response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
	response.end(`<!doctype html>
<html lang="en" data-type="software">
<head>
	<meta charset="utf-8">
	<meta name="color-scheme" content="light dark">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<meta name="page-type" content="software">
	<meta name="site-kind" content="software">
	<meta name="description" content="Class registration and coursework on GitHub.">
	<title>${escapeHtml(title === 'Git Rolling' ? title : title + ' – Git Rolling')}</title>
	<link rel="icon" type="image/png" href="/logo.png">
	<link rel="stylesheet" href="/style.css">
	${workspace ? '<script type="module" src="/teacher-dialogs.js"></script>' : ''}
</head>
<body class="${workspace ? 'workspace' : 'student'}">
	<a class="skip-link" href="#main">Skip to content</a>
	<header class="site-header"><div class="shell"><a class="brand" href="${workspace ? '/teacher' : '/'}"><img class="brand-mark" src="/logo.png" alt="" width="28" height="28">Git Rolling</a>
		${workspace ? `<div class="session-tools"><span class="account-name">@${escapeHtml(workspace.account)}</span>
			<form method="post" action="/auth/logout">${csrfInput(workspace.csrf)}<button class="sign-out">Sign out</button></form></div>` : ''}
	</div></header>
	<main id="main" class="shell" tabindex="-1">${workspace?.back ?? ''}<div class="page-heading"><h1>${escapeHtml(title)}</h1>${workspace?.action ?? ''}</div>${content}</main>
</body>
</html>`);
}

export function redirect(response: ServerResponse, location: string, status = 303) {
	response.writeHead(status, { location });
	response.end();
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request.iterator({ destroyOnReturn: false })) {
		size += chunk.length;
		if (size > 256 * 1024) {
			request.resume();
			throw new HttpError(413, 'The form is too large.');
		}
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

export function expiredForm() {
	return new HttpError(403, 'The form has expired. Reload the page.');
}

function validateCsrf<T extends URLSearchParams | FormData>(form: T, csrf: string): T {
	if (form.get('csrf') !== csrf) throw expiredForm();
	return form;
}

export async function readForm(request: IncomingMessage, csrf: string): Promise<URLSearchParams> {
	if (request.headers['content-type']?.split(';', 1)[0] !== 'application/x-www-form-urlencoded') {
		throw new HttpError(415, 'We could not read the form.');
	}
	return validateCsrf(new URLSearchParams((await readBody(request)).toString('utf8')), csrf);
}

export async function readMultipartForm(request: IncomingMessage, csrf: string): Promise<FormData> {
	const contentType = request.headers['content-type'];
	if (contentType?.split(';', 1)[0] !== 'multipart/form-data') {
		throw new HttpError(415, 'We could not read the form.');
	}
	const body = await readBody(request);
	let form: FormData;
	try {
		form = await new Response(Uint8Array.from(body), { headers: { 'Content-Type': contentType } }).formData();
	} catch {
		throw new HttpError(400, 'We could not read the form.');
	}
	return validateCsrf(form, csrf);
}

export function csrfInput(csrf: string): string {
	return `<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">`;
}

export function positiveId(value: string | null): number {
	const id = Number(value);
	if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1) throw new HttpError(400, 'Invalid ID.');
	return id;
}
