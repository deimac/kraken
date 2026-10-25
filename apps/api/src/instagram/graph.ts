import type { InstagramConfig } from '../config';

/** Instagram API with Instagram Login (Business Login): https://developers.facebook.com/docs/instagram-platform */
export const GRAPH_VERSION = 'v26.0';
export const SCOPES = ['instagram_business_basic', 'instagram_business_content_publish'] as const;

export type Fetch = typeof fetch;

/**
 * A failed call to Meta. "terminal": the token is invalid, expired or revoked (code 190) and only the partner can fix it
 * by reconnecting; "retry": anything else (network, 5xx, rate limits, unknown). The message never carries the URL or the token.
 */
export class MetaError extends Error {
  constructor(
    readonly kind: 'terminal' | 'retry',
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'MetaError';
  }
}

interface MetaErrorBody {
  code?: number;
  error?: { code?: number };
}

async function call(operation: string, f: Fetch, url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await f(url, init);
  } catch {
    throw new MetaError('retry', `Instagram ${operation} falhou (sem resposta)`);
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) return body;
  const code = (body as MetaErrorBody).error?.code ?? (body as MetaErrorBody).code;
  const terminal = [400, 401, 403].includes(res.status) && code === 190;
  throw new MetaError(terminal ? 'terminal' : 'retry', `Instagram ${operation} falhou (HTTP ${res.status}, código ${code ?? '-'})`, code);
}

export function authorizeUrl(cfg: InstagramConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: cfg.appId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    scope: SCOPES.join(','),
    state,
  });
  return `https://www.instagram.com/oauth/authorize?${params}`;
}

/** Meta appends "#_" to the authorization code; it is not part of it. */
export function cleanCode(raw: string): string {
  return raw.replace(/#_$/, '');
}

/** Code → short-lived token (1h). */
export async function exchangeCode(
  cfg: InstagramConfig,
  code: string,
  f: Fetch,
): Promise<{ accessToken: string; userId: string; permissions: string[] }> {
  const body = await call('troca do código', f, 'https://api.instagram.com/oauth/access_token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: cfg.appId,
      client_secret: cfg.appSecret,
      grant_type: 'authorization_code',
      redirect_uri: cfg.redirectUri,
      code,
    }).toString(),
  });
  const data = (Array.isArray(body.data) ? body.data[0] : body) as { access_token?: string; user_id?: string | number; permissions?: string | string[] };
  if (!data?.access_token || data.user_id === undefined) throw new MetaError('retry', 'Instagram troca do código falhou (resposta incompleta)');
  const permissions = Array.isArray(data.permissions) ? data.permissions : (data.permissions ?? '').split(',').filter(Boolean);
  return { accessToken: data.access_token, userId: String(data.user_id), permissions };
}

function lifetime(operation: string, body: Record<string, unknown>): { accessToken: string; expiresIn: number } {
  if (typeof body.access_token !== 'string' || typeof body.expires_in !== 'number') {
    throw new MetaError('retry', `Instagram ${operation} falhou (resposta incompleta)`);
  }
  return { accessToken: body.access_token, expiresIn: body.expires_in };
}

/** Short-lived token → long-lived token (~60 days). Server side only: it carries the app secret. */
export async function exchangeLongLived(cfg: InstagramConfig, shortToken: string, f: Fetch): Promise<{ accessToken: string; expiresIn: number }> {
  const params = new URLSearchParams({ grant_type: 'ig_exchange_token', client_secret: cfg.appSecret, access_token: shortToken });
  return lifetime('troca por token longo', await call('troca por token longo', f, `https://graph.instagram.com/access_token?${params}`));
}

export async function getProfile(token: string, f: Fetch): Promise<{ userId: string; username: string; accountType: string }> {
  const params = new URLSearchParams({ fields: 'user_id,username,account_type', access_token: token });
  const body = await call('leitura do perfil', f, `https://graph.instagram.com/${GRAPH_VERSION}/me?${params}`);
  if (body.user_id === undefined || typeof body.username !== 'string') throw new MetaError('retry', 'Instagram leitura do perfil falhou (resposta incompleta)');
  return { userId: String(body.user_id), username: body.username, accountType: String(body.account_type ?? '') };
}

/** Extends a long-lived token by another ~60 days; it must be at least 24h old and not expired. */
export async function refreshLongLived(token: string, f: Fetch): Promise<{ accessToken: string; expiresIn: number }> {
  const params = new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: token });
  return lifetime('renovação do token', await call('renovação do token', f, `https://graph.instagram.com/refresh_access_token?${params}`));
}
