import { describe, expect, it } from 'vitest';
import type { InstagramConfig } from '../src/config';
import {
  MetaError, authorizeUrl, cleanCode, exchangeCode, exchangeLongLived, getProfile, refreshLongLived, type Fetch,
} from '../src/instagram/graph';
import { fakeFetch } from './helpers/meta';

const cfg: InstagramConfig = {
  appId: '123', appSecret: 'shh', tokenKey: Buffer.alloc(32), publicUrl: 'https://ads.example.com',
  redirectUri: 'https://ads.example.com/api/partner/instagram/callback',
};

const failing = async (p: Promise<unknown>) => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(MetaError);
  return err as MetaError;
};

describe('Instagram Login client', () => {
  it('authorizeUrl has the exact params', () => {
    const u = new URL(authorizeUrl(cfg, 'st4te'));
    expect(u.host).toBe('www.instagram.com');
    expect(u.pathname).toBe('/oauth/authorize');
    expect(u.searchParams.get('client_id')).toBe('123');
    expect(u.searchParams.get('redirect_uri')).toBe(cfg.redirectUri);
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('scope')).toBe('instagram_business_basic,instagram_business_content_publish');
    expect(u.searchParams.get('state')).toBe('st4te');
  });

  it('cleanCode strips the #_ suffix', () => {
    expect(cleanCode('abc#_')).toBe('abc');
    expect(cleanCode('abc')).toBe('abc');
  });

  it('exchangeCode posts the form and parses data[0]', async () => {
    const f = fakeFetch({
      'POST api.instagram.com/oauth/access_token': () => ({
        body: { data: [{ access_token: 'short', user_id: 111, permissions: 'instagram_business_basic,instagram_business_content_publish' }] },
      }),
    });
    expect(await exchangeCode(cfg, 'abc', f)).toEqual({
      accessToken: 'short', userId: '111', permissions: ['instagram_business_basic', 'instagram_business_content_publish'],
    });
    const sent = new URLSearchParams(f.calls[0]!.body);
    expect(sent.get('grant_type')).toBe('authorization_code');
    expect(sent.get('code')).toBe('abc');
    expect(sent.get('redirect_uri')).toBe(cfg.redirectUri);
    expect(sent.get('client_id')).toBe('123');
    expect(sent.get('client_secret')).toBe('shh');
  });

  it('exchangeCode also accepts a flat response', async () => {
    const f = fakeFetch({
      'POST api.instagram.com/oauth/access_token': () => ({ body: { access_token: 'short', user_id: '111', permissions: ['instagram_business_basic'] } }),
    });
    expect((await exchangeCode(cfg, 'abc', f)).permissions).toEqual(['instagram_business_basic']);
  });

  it('exchangeLongLived and refreshLongLived return the token and lifetime', async () => {
    const f = fakeFetch({
      'GET graph.instagram.com/access_token': (u) => ({
        body: { access_token: `long-${u.searchParams.get('grant_type')}-${u.searchParams.get('client_secret')}`, token_type: 'bearer', expires_in: 5184000 },
      }),
      'GET graph.instagram.com/refresh_access_token': (u) => ({
        body: { access_token: `new-${u.searchParams.get('grant_type')}`, token_type: 'bearer', expires_in: 5184000 },
      }),
    });
    expect(await exchangeLongLived(cfg, 'short', f)).toEqual({ accessToken: 'long-ig_exchange_token-shh', expiresIn: 5184000 });
    expect(await refreshLongLived('long', f)).toEqual({ accessToken: 'new-ig_refresh_token', expiresIn: 5184000 });
  });

  it('getProfile maps user_id, username, account_type', async () => {
    const f = fakeFetch({
      'GET graph.instagram.com/v26.0/me': (u) => {
        expect(u.searchParams.get('fields')).toBe('user_id,username,account_type');
        return { body: { id: 'app', user_id: '999', username: 'ironberg', account_type: 'BUSINESS' } };
      },
    });
    expect(await getProfile('tok', f)).toEqual({ userId: '999', username: 'ironberg', accountType: 'BUSINESS' });
  });

  it('classifies code 190 as terminal and others as retry', async () => {
    const answer = (status: number, body: unknown): Fetch =>
      fakeFetch({ 'GET graph.instagram.com/refresh_access_token': () => ({ status, body }) });
    expect((await failing(refreshLongLived('t', answer(400, { error: { code: 190, type: 'OAuthException' } })))).kind).toBe('terminal');
    expect((await failing(refreshLongLived('t', answer(401, { code: 190, error_type: 'OAuthException' })))).kind).toBe('terminal');
    expect((await failing(refreshLongLived('t', answer(400, { error: { code: 4 } })))).kind).toBe('retry');
    expect((await failing(refreshLongLived('t', answer(500, { error: { code: 190 } })))).kind).toBe('retry');
    const down: Fetch = async () => { throw new TypeError('fetch failed'); };
    expect((await failing(refreshLongLived('t', down))).kind).toBe('retry');
  });

  it('error messages never contain the token', async () => {
    const f = fakeFetch({ 'GET graph.instagram.com/refresh_access_token': () => ({ status: 400, body: { error: { code: 190, message: 'bad' } } }) });
    const err = await failing(refreshLongLived('IGAA-tok', f));
    expect(err.message).not.toContain('IGAA-tok');
    expect(err.message).not.toContain('graph.instagram.com');
    expect(String(err.stack)).not.toContain('IGAA-tok');
  });
});
