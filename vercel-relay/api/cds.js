import { createHash, timingSafeEqual } from 'node:crypto';

const UPSTREAM_BASE = 'https://api_cds.hcmict.io/api/';
const REQUEST_TIMEOUT_MS = 15000;
const FORWARDED_HEADERS = ['authorization', 'content-type', 'x-api-key', 'x-request-timestamp'];

function sha256(value) {
  return createHash('sha256').update(String(value)).digest();
}

function verifyKey(provided, expected) {
  if (!expected || !provided) return false;
  return timingSafeEqual(sha256(provided), sha256(expected));
}

function resolveTargetPath(url) {
  const queryPath = url.searchParams.get('__path');
  const raw = queryPath !== null ? queryPath : url.pathname.replace(/^\/api\/cds\/?/, '');
  const clean = String(raw || '').replace(/^\/+/, '').trim();
  if (!clean) return null;
  if (clean.includes('..') || clean.includes('://') || clean.includes('\\')) return null;
  return clean;
}

async function handleProxy(request) {
  const expectedKey = process.env.RELAY_KEY || process.env.SYNC_KEY || '';
  if (!expectedKey) {
    console.error(JSON.stringify({ level: 'error', message: 'missing RELAY_KEY env var' }));
    return Response.json({ ok: false, error: 'Relay chưa cấu hình RELAY_KEY' }, { status: 500 });
  }

  const providedKey = request.headers.get('x-relay-key') || '';
  if (!verifyKey(providedKey, expectedKey)) {
    return Response.json({ ok: false, error: 'Sai relay key' }, { status: 401 });
  }

  const url = new URL(request.url);
  const cleanPath = resolveTargetPath(url);
  if (!cleanPath) {
    return Response.json({ ok: false, error: 'Đường dẫn CDS API không hợp lệ' }, { status: 400 });
  }

  const forwardedParams = new URLSearchParams(url.searchParams);
  forwardedParams.delete('__path');
  const qs = forwardedParams.toString();
  const targetUrl = `${UPSTREAM_BASE}${cleanPath}${qs ? `?${qs}` : ''}`;

  const headers = new Headers();
  for (const name of FORWARDED_HEADERS) {
    const val = request.headers.get(name);
    if (val !== null) headers.set(name, val);
  }

  const method = request.method.toUpperCase();
  const init = {
    method,
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  };
  if (method !== 'GET' && method !== 'HEAD') {
    init.body = await request.text();
  }

  try {
    const upstream = await fetch(targetUrl, init);
    const responseHeaders = new Headers();
    const contentType = upstream.headers.get('content-type');
    if (contentType) responseHeaders.set('content-type', contentType);
    responseHeaders.set('cache-control', 'no-store');
    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ level: 'error', message: 'upstream relay error', path: cleanPath, error: msg }));
    return Response.json({ ok: false, error: 'Lỗi kết nối api_cds: ' + msg }, { status: 502 });
  }
}

export async function GET(request) {
  return handleProxy(request);
}

export async function POST(request) {
  return handleProxy(request);
}
