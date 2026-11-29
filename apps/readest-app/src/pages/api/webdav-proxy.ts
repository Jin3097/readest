import type { NextApiRequest, NextApiResponse } from 'next';
import { isBlockedHost } from '@/utils/network';
import { publicFetch } from '@/utils/publicFetch';

export const config = {
  api: {
    bodyParser: false,
  },
};

export const ALLOWED_WEBDAV_METHODS = new Set([
  'OPTIONS',
  'GET',
  'HEAD',
  'PUT',
  'DELETE',
  'MKCOL',
  'PROPFIND',
  'MOVE',
  'COPY',
]);

const FORWARDED_REQUEST_HEADERS = [
  'authorization',
  'depth',
  'content-type',
  'if-match',
  'if-none-match',
  'destination',
  'overwrite',
  'range',
  'accept',
] as const;

const FORWARDED_RESPONSE_HEADERS = [
  'content-type',
  'content-length',
  'etag',
  'last-modified',
  'dav',
  'allow',
  'accept-ranges',
  'content-range',
] as const;

const MAX_REDIRECT_HOPS = 5;
const MAX_REQUEST_BODY_BYTES = 50 * 1024 * 1024; // 50 MB safety cap

export type WebDAVTargetValidation =
  | { ok: true; url: URL }
  | { ok: false; status: number; error: string };

/**
 * Validate a client-supplied WebDAV target URL against SSRF rules:
 * - must be a valid absolute URL
 * - must use `https:`
 * - must not embed credentials in the URL
 * - hostname must not be loopback, private, link-local, metadata, or internal
 */
export function validateWebDAVTargetUrl(rawUrl: string | undefined): WebDAVTargetValidation {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { ok: false, status: 400, error: 'Missing WebDAV target URL' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, status: 400, error: 'Invalid WebDAV target URL' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, status: 400, error: 'Only https WebDAV URLs are allowed' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, status: 400, error: 'Credentials in URL are not allowed' };
  }
  if (isBlockedHost(parsed.hostname)) {
    return {
      ok: false,
      status: 403,
      error: 'Requests to private or internal addresses are not allowed',
    };
  }
  return { ok: true, url: parsed };
}

const getSingleHeader = (headers: NextApiRequest['headers'], name: string): string | undefined => {
  const value = headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0];
  return typeof value === 'string' ? value : undefined;
};

const readRawBody = async (req: NextApiRequest): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > MAX_REQUEST_BODY_BYTES) {
      throw Object.assign(new Error('Request body exceeds maximum size'), { statusCode: 413 });
    }
    chunks.push(buf);
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : Buffer.alloc(0);
};

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const rawMethodHeader = getSingleHeader(req.headers, 'x-webdav-method');
  const effectiveMethod = (rawMethodHeader || req.method || '').trim().toUpperCase();

  if (!ALLOWED_WEBDAV_METHODS.has(effectiveMethod)) {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const rawTarget =
    getSingleHeader(req.headers, 'x-webdav-target-url') ||
    (typeof req.query['url'] === 'string' ? req.query['url'] : undefined);

  const validation = validateWebDAVTargetUrl(rawTarget);
  if (!validation.ok) {
    return res.status(validation.status).json({ error: validation.error });
  }

  // Validate Destination header too when MOVE / COPY is used.
  const rawDestination = getSingleHeader(req.headers, 'destination');
  if (rawDestination) {
    const destValidation = validateWebDAVTargetUrl(rawDestination);
    if (!destValidation.ok) {
      return res
        .status(destValidation.status)
        .json({ error: `Invalid Destination: ${destValidation.error}` });
    }
  }

  const upstreamHeaders: Record<string, string> = {};
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = getSingleHeader(req.headers, name);
    if (value !== undefined) {
      upstreamHeaders[name] = value;
    }
  }

  let body: Buffer | null = null;
  if (effectiveMethod !== 'GET' && effectiveMethod !== 'HEAD') {
    try {
      const raw = await readRawBody(req);
      body = raw.byteLength > 0 ? raw : null;
    } catch (err) {
      const statusCode =
        err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number'
          ? err.statusCode
          : 400;
      return res.status(statusCode).json({
        error: err instanceof Error ? err.message : 'Failed to read request body',
      });
    }
  }

  try {
    let targetUrl = validation.url.href;
    let requestMethod = effectiveMethod;
    let requestBody = body;
    let requestHeaders = { ...upstreamHeaders };
    let response: Response;

    for (let hop = 0; ; hop++) {
      response = await publicFetch(targetUrl, {
        method: requestMethod,
        headers: requestHeaders,
        body: requestBody,
      });

      const location = response.headers.get('location');
      if (![301, 302, 303, 307, 308].includes(response.status) || !location) {
        break;
      }

      const current = new URL(targetUrl);
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        await response.body?.cancel();
        return res.status(502).json({ error: 'Invalid redirect destination' });
      }

      await response.body?.cancel();

      if (hop >= MAX_REDIRECT_HOPS) {
        return res.status(502).json({ error: 'Too many redirects' });
      }

      const redirectCheck = validateWebDAVTargetUrl(next.href);
      if (!redirectCheck.ok) {
        return res
          .status(redirectCheck.status)
          .json({ error: 'Redirect destination is not allowed' });
      }

      // Never leak Basic Auth credentials across origins on redirect.
      if (next.origin !== current.origin) {
        const { authorization: _dropped, ...rest } = requestHeaders;
        requestHeaders = rest;
      }

      if (response.status === 303) {
        requestMethod = 'GET';
        requestBody = null;
      }

      targetUrl = next.href;
    }

    res.status(response.status);
    res.setHeader('Cache-Control', 'no-store');
    for (const name of FORWARDED_RESPONSE_HEADERS) {
      if (name === 'content-length' && effectiveMethod !== 'HEAD') {
        continue;
      }
      const value = response.headers.get(name);
      if (value !== null) {
        res.setHeader(name, value);
      }
    }

    if (effectiveMethod === 'HEAD' || [204, 205, 304].includes(response.status)) {
      await response.body?.cancel();
      return res.end();
    }

    const responseBuffer = Buffer.from(await response.arrayBuffer());
    res.setHeader('content-length', String(responseBuffer.byteLength));
    return res.send(responseBuffer);
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : undefined;
    if (code === 'EBLOCKEDADDRESS') {
      return res
        .status(403)
        .json({ error: 'Requests to private or internal addresses are not allowed' });
    }
    console.error('[WEBDAV PROXY] Error:', error);
    return res.status(502).json({
      error: 'WebDAV proxy request failed',
      details: error instanceof Error ? error.message : 'Unknown error',
    });
  }
}
