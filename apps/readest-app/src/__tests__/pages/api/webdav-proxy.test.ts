// @vitest-environment node
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NextApiRequest, NextApiResponse } from 'next';
import handler, { validateWebDAVTargetUrl } from '@/pages/api/webdav-proxy';
import {
  WEBDAV_PROXY_PATH,
  prepareWebDAVRequest,
  shouldUseWebDAVProxy,
} from '@/services/sync/providers/webdav/client';

const publicFetchMock = vi.hoisted(() => vi.fn());

vi.mock('@/utils/publicFetch', () => ({
  publicFetch: (...args: unknown[]) => publicFetchMock(...args),
}));

afterEach(() => {
  publicFetchMock.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const makeReq = (options: {
  method?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  body?: string | Buffer;
}): NextApiRequest => {
  const stream = Readable.from(options.body !== undefined ? [Buffer.from(options.body)] : []);
  return Object.assign(stream, {
    method: options.method ?? 'POST',
    headers: options.headers ?? {},
    query: options.query ?? {},
  }) as unknown as NextApiRequest;
};

const makeRes = () => {
  const headers: Record<string, string> = {};
  const res = {
    statusCode: 200,
    headers,
    status: vi.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    setHeader: vi.fn((name: string, value: string) => {
      headers[name.toLowerCase()] = value;
      return res;
    }),
    json: vi.fn(),
    send: vi.fn(),
    end: vi.fn(),
  };
  return res;
};

describe('validateWebDAVTargetUrl (SSRF guard)', () => {
  it('accepts valid public https WebDAV URLs', () => {
    const res = validateWebDAVTargetUrl('https://dav.jianguoyun.com/dav/Readest/library.json');
    expect(res.ok).toBe(true);
  });

  it.each([
    '',
    'not-a-url',
    'http://dav.example.com/dav',
    'file:///etc/passwd',
    'ftp://dav.example.com/dav',
    'https://user:pass@dav.example.com/dav',
  ])('rejects non-https, malformed, or credentialed URL: %s', (url) => {
    const res = validateWebDAVTargetUrl(url);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(400);
  });

  it.each([
    'https://localhost/dav',
    'https://sub.localhost/dav',
    'https://127.0.0.1/dav',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.1/dav',
    'https://192.168.1.10/dav',
    'https://172.16.0.5/dav',
    'https://[::1]/dav',
    'https://[fc00::1]/dav',
    'https://[fe80::1]/dav',
    'https://nas.local/dav',
    'https://metadata.internal/dav',
    'https://intranet/dav',
  ])('blocks private/loopback/link-local/internal URL: %s', (url) => {
    const res = validateWebDAVTargetUrl(url);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(403);
  });
});

describe('/api/webdav-proxy handler', () => {
  it('rejects disallowed methods with 405', async () => {
    const req = makeReq({
      method: 'POST',
      headers: {
        'x-webdav-target-url': 'https://dav.example.com/dav/',
        'x-webdav-method': 'TRACE',
      },
    });
    const res = makeRes();

    await handler(req, res as unknown as NextApiResponse);

    expect(res.status).toHaveBeenCalledWith(405);
    expect(publicFetchMock).not.toHaveBeenCalled();
  });

  it('rejects SSRF target URLs before calling publicFetch', async () => {
    const req = makeReq({
      method: 'POST',
      headers: {
        'x-webdav-target-url': 'https://169.254.169.254/latest/meta-data',
        'x-webdav-method': 'GET',
      },
    });
    const res = makeRes();

    await handler(req, res as unknown as NextApiResponse);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(publicFetchMock).not.toHaveBeenCalled();
  });

  it('proxies PROPFIND with Basic Auth, Depth, and XML body', async () => {
    publicFetchMock.mockResolvedValueOnce(
      new Response('<D:multistatus xmlns:D="DAV:"/>', {
        status: 207,
        headers: { 'content-type': 'application/xml; charset=utf-8' },
      }),
    );

    const req = makeReq({
      method: 'POST',
      headers: {
        'x-webdav-target-url': 'https://dav.jianguoyun.com/dav/Readest',
        'x-webdav-method': 'PROPFIND',
        authorization: 'Basic dXNlcjpwYXNz',
        depth: '1',
        'content-type': 'application/xml; charset=utf-8',
        cookie: 'should-not-forward=1',
      },
      body: '<D:propfind xmlns:D="DAV:"/>',
    });
    const res = makeRes();

    await handler(req, res as unknown as NextApiResponse);

    expect(publicFetchMock).toHaveBeenCalledTimes(1);
    const [targetUrl, init] = publicFetchMock.mock.calls[0]!;
    expect(targetUrl).toBe('https://dav.jianguoyun.com/dav/Readest');
    expect(init.method).toBe('PROPFIND');
    expect(init.headers).toEqual({
      authorization: 'Basic dXNlcjpwYXNz',
      depth: '1',
      'content-type': 'application/xml; charset=utf-8',
    });
    expect(Buffer.isBuffer(init.body)).toBe(true);
    expect(init.body.toString('utf8')).toBe('<D:propfind xmlns:D="DAV:"/>');

    expect(res.status).toHaveBeenCalledWith(207);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-type']).toBe('application/xml; charset=utf-8');
    expect(res.send).toHaveBeenCalledWith(Buffer.from('<D:multistatus xmlns:D="DAV:"/>'));
  });

  it('blocks redirect-based SSRF to loopback/private addresses', async () => {
    publicFetchMock.mockResolvedValueOnce(
      new Response(null, {
        status: 307,
        headers: { location: 'https://127.0.0.1/secret' },
      }),
    );

    const req = makeReq({
      method: 'POST',
      headers: {
        'x-webdav-target-url': 'https://dav.example.com/dav/file',
        'x-webdav-method': 'GET',
      },
    });
    const res = makeRes();

    await handler(req, res as unknown as NextApiResponse);

    expect(publicFetchMock).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.send).not.toHaveBeenCalled();
  });

  it('strips Authorization header on cross-origin HTTPS redirect', async () => {
    publicFetchMock
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'https://cdn.other-host.example/book.epub' },
        }),
      )
      .mockResolvedValueOnce(
        new Response('epub-bytes', {
          status: 200,
          headers: { 'content-type': 'application/epub+zip' },
        }),
      );

    const req = makeReq({
      method: 'POST',
      headers: {
        'x-webdav-target-url': 'https://dav.example.com/dav/book.epub',
        'x-webdav-method': 'GET',
        authorization: 'Basic c2VjcmV0',
      },
    });
    const res = makeRes();

    await handler(req, res as unknown as NextApiResponse);

    expect(publicFetchMock).toHaveBeenCalledTimes(2);
    expect(publicFetchMock.mock.calls[0]![1].headers.authorization).toBe('Basic c2VjcmV0');
    expect(publicFetchMock.mock.calls[1]![1].headers.authorization).toBeUndefined();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith(Buffer.from('epub-bytes'));
  });

  it('rejects private Destination header on MOVE/COPY', async () => {
    const req = makeReq({
      method: 'POST',
      headers: {
        'x-webdav-target-url': 'https://dav.example.com/dav/a.txt',
        'x-webdav-method': 'MOVE',
        destination: 'https://192.168.1.2/dav/b.txt',
      },
    });
    const res = makeRes();

    await handler(req, res as unknown as NextApiResponse);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(publicFetchMock).not.toHaveBeenCalled();
  });

  it('sets content-length from decompressed buffer instead of stale compressed upstream header', async () => {
    const decompressedXml =
      '<D:multistatus><D:response>中文书名测试内容</D:response></D:multistatus>';
    publicFetchMock.mockResolvedValueOnce(
      new Response(decompressedXml, {
        status: 207,
        headers: {
          'content-type': 'application/xml; charset=utf-8',
          'content-encoding': 'gzip',
          'content-length': '12',
        },
      }),
    );

    const req = makeReq({
      method: 'POST',
      headers: {
        'x-webdav-target-url': 'https://dav.jianguoyun.com/dav/Readest/',
        'x-webdav-method': 'PROPFIND',
        depth: '1',
      },
    });
    const res = makeRes();

    await handler(req, res as unknown as NextApiResponse);

    expect(res.status).toHaveBeenCalledWith(207);
    expect(res.headers['content-length']).toBe(String(Buffer.byteLength(decompressedXml)));
    const sent = res.send.mock.calls[0]?.[0] as Buffer | undefined;
    expect(sent?.toString('utf-8')).toBe(decompressedXml);
  });

  it('preserves upstream content-length on HEAD requests', async () => {
    publicFetchMock.mockResolvedValueOnce(
      new Response(null, {
        status: 200,
        headers: {
          'content-length': '204800',
          etag: '"book-etag"',
        },
      }),
    );

    const req = makeReq({
      method: 'POST',
      headers: {
        'x-webdav-target-url': 'https://dav.jianguoyun.com/dav/Readest/book.epub',
        'x-webdav-method': 'HEAD',
      },
    });
    const res = makeRes();

    await handler(req, res as unknown as NextApiResponse);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.headers['content-length']).toBe('204800');
    expect(res.headers['etag']).toBe('"book-etag"');
    expect(res.end).toHaveBeenCalled();
  });
});

describe('WebDAV client proxy routing', () => {
  it('routes external HTTPS WebDAV requests through /api/webdav-proxy on web platform', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'web');
    vi.stubGlobal('window', {
      location: { protocol: 'https:', origin: 'https://my-reader.vercel.app' },
    });

    expect(shouldUseWebDAVProxy('https://dav.jianguoyun.com/dav/Readest')).toBe(true);
    expect(shouldUseWebDAVProxy('https://my-reader.vercel.app/dav')).toBe(false);
    expect(shouldUseWebDAVProxy('http://192.168.1.5/dav')).toBe(false);

    const prepared = prepareWebDAVRequest('https://dav.jianguoyun.com/dav/Readest', {
      method: 'PROPFIND',
      headers: {
        Authorization: 'Basic dXNlcjpwYXNz',
        Depth: '1',
      },
      body: '<D:propfind/>',
    });

    expect(prepared.url).toBe(WEBDAV_PROXY_PATH);
    expect(prepared.init.method).toBe('POST');
    const headers = new Headers(prepared.init.headers);
    expect(headers.get('x-webdav-target-url')).toBe('https://dav.jianguoyun.com/dav/Readest');
    expect(headers.get('x-webdav-method')).toBe('PROPFIND');
    expect(headers.get('authorization')).toBe('Basic dXNlcjpwYXNz');
    expect(headers.get('depth')).toBe('1');
  });

  it('keeps direct requests on Tauri platform', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri');
    vi.stubGlobal('window', {
      location: { protocol: 'https:', origin: 'https://tauri.localhost' },
    });

    expect(shouldUseWebDAVProxy('https://dav.jianguoyun.com/dav/Readest')).toBe(false);
    const prepared = prepareWebDAVRequest('https://dav.jianguoyun.com/dav/Readest', {
      method: 'PROPFIND',
    });
    expect(prepared.url).toBe('https://dav.jianguoyun.com/dav/Readest');
    expect(prepared.init.method).toBe('PROPFIND');
  });
});
