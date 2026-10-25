import type { Fetch } from '../../src/instagram/graph';

type Route = (url: URL, init?: RequestInit) => { status?: number; body: unknown };

/** A fetch that answers Meta calls from a table keyed "METHOD host/path", recording each call. Unknown routes throw. */
export function fakeFetch(routes: Record<string, Route>): Fetch & { calls: { url: string; body?: string }[] } {
  const calls: { url: string; body?: string }[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push({ url: url.href, body: init?.body === undefined ? undefined : String(init.body) });
    const route = routes[`${method} ${url.host}${url.pathname}`];
    if (!route) throw new Error(`fakeFetch: no route for ${method} ${url.host}${url.pathname}`);
    const { status = 200, body } = route(url, init);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return Object.assign(f as Fetch, { calls });
}
