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

export function page(response: ServerResponse, status: number, title: string, content: string) {
	response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
	response.end(`<!doctype html>
<html lang="sv">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<title>${escapeHtml(title)} – Gitroll</title>
	<link rel="stylesheet" href="/style.css">
</head>
<body>
	<header><a href="/">Gitroll</a></header>
	<main><h1>${escapeHtml(title)}</h1>${content}</main>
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
			throw new HttpError(413, 'Formuläret är för stort.');
		}
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

export function expiredForm() {
	return new HttpError(403, 'Formuläret har gått ut. Ladda om sidan.');
}

function validateCsrf<T extends URLSearchParams | FormData>(form: T, csrf: string): T {
	if (form.get('csrf') !== csrf) throw expiredForm();
	return form;
}

export async function readForm(request: IncomingMessage, csrf: string): Promise<URLSearchParams> {
	if (request.headers['content-type']?.split(';', 1)[0] !== 'application/x-www-form-urlencoded') {
		throw new HttpError(415, 'Formuläret kunde inte läsas.');
	}
	return validateCsrf(new URLSearchParams((await readBody(request)).toString('utf8')), csrf);
}

export async function readMultipartForm(request: IncomingMessage, csrf: string): Promise<FormData> {
	const contentType = request.headers['content-type'];
	if (contentType?.split(';', 1)[0] !== 'multipart/form-data') {
		throw new HttpError(415, 'Formuläret kunde inte läsas.');
	}
	const body = await readBody(request);
	let form: FormData;
	try {
		form = await new Response(Uint8Array.from(body), { headers: { 'Content-Type': contentType } }).formData();
	} catch {
		throw new HttpError(400, 'Formuläret kunde inte läsas.');
	}
	return validateCsrf(form, csrf);
}

export function csrfInput(csrf: string): string {
	return `<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">`;
}

export function positiveId(value: string | null): number {
	const id = Number(value);
	if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1) throw new HttpError(400, 'Ogiltigt ID.');
	return id;
}
