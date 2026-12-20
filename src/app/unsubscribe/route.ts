import type { NextRequest } from 'next/server';

/**
 * Public address used in certificate emails. The Flask API owns the page, the
 * token check and the suppression list; this only forwards to it.
 */
async function forward(request: NextRequest): Promise<Response> {
  const target = new URL('/api/unsubscribe', request.nextUrl.origin);
  target.searchParams.set('token', request.nextUrl.searchParams.get('token') ?? '');

  const upstream = await fetch(target, { method: request.method, cache: 'no-store' });
  return new Response(await upstream.text(), {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('Content-Type') ?? 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex',
    },
  });
}

export { forward as GET, forward as POST };
