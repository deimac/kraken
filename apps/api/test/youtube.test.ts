import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { playlistIdFrom } from '../src/youtube/playlist';
import { createTestApp, seed } from './helpers/app';
import { loginTv } from './helpers/fixtures';

let t: Awaited<ReturnType<typeof createTestApp>>;
let s: Awaited<ReturnType<typeof seed>>;
let tv: string;

const req = (method: 'GET' | 'PATCH' | 'PUT', url: string, cookie?: string, payload?: unknown) =>
  t.app.inject({ method, url, headers: cookie ? { cookie } : {}, payload: payload as object });

const LIST_A = 'PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG';
const LIST_B = 'PL4fGSI1pDJn5kI81J1fYWK5eZRl1zJ5kM';

beforeAll(async () => {
  t = await createTestApp();
  s = await seed(t.app, t.db);
  await req('PUT', '/api/partner/player-account', s.gerenteA, { password: 'senha-tv-123' });
  tv = await loginTv(t.app, 'tv@parceiro-a', 'senha-tv-123');
});
afterAll(() => t.close());

describe('playlistIdFrom', () => {
  it('takes the list from a YouTube address or a bare id', () => {
    expect(playlistIdFrom(`https://www.youtube.com/playlist?list=${LIST_A}`)).toBe(LIST_A);
    expect(playlistIdFrom(`youtube.com/watch?v=dQw4w9WgXcQ&list=${LIST_A}&index=3`)).toBe(LIST_A);
    expect(playlistIdFrom(`https://music.youtube.com/playlist?list=${LIST_A}`)).toBe(LIST_A);
    expect(playlistIdFrom(` ${LIST_A} `)).toBe(LIST_A);
  });

  it('refuses other sites, addresses without a list and generated mixes', () => {
    expect(playlistIdFrom(`https://evil.example/playlist?list=${LIST_A}`)).toBeNull();
    expect(playlistIdFrom('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(playlistIdFrom('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ')).toBeNull();
    expect(playlistIdFrom('nada')).toBeNull();
  });
});

describe('YouTube mode', () => {
  it('needs the terms accepted before it can be turned on', async () => {
    const refused = await req('PATCH', '/api/partner/settings', s.gerenteA, { youtubeEnabled: true });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toEqual({ error: 'youtube_terms_required' });

    const on = await req('PATCH', '/api/partner/settings', s.gerenteA, { youtubeEnabled: true, youtubeTermsAccepted: true, breakEveryVideos: 4, breakMaxItems: 1 });
    expect(on.json().partner).toMatchObject({ youtubeEnabled: true, breakEveryVideos: 4, breakMaxItems: 1 });
    expect(on.json().partner.youtubeTermsAcceptedAt).toBeTruthy();
    // Accepted once: turning it off and on again needs no new acceptance.
    await req('PATCH', '/api/partner/settings', s.gerenteA, { youtubeEnabled: false });
    expect((await req('PATCH', '/api/partner/settings', s.gerenteA, { youtubeEnabled: true })).statusCode).toBe(200);
    expect((await req('PATCH', '/api/partner/settings', s.gerenteA, { breakEveryVideos: 0 })).statusCode).toBe(400);
  });

  it('keeps the playlists in order, per partner', async () => {
    const put = await req('PUT', '/api/partner/youtube-playlists', s.gerenteA, {
      playlists: [{ url: `https://www.youtube.com/playlist?list=${LIST_B}`, title: 'Treino' }, { url: LIST_A }],
    });
    expect(put.statusCode).toBe(200);
    expect((await req('GET', '/api/partner/youtube-playlists', s.gerenteA)).json().playlists).toEqual([
      { playlistId: LIST_B, title: 'Treino' },
      { playlistId: LIST_A, title: '' },
    ]);
    expect((await req('GET', '/api/partner/youtube-playlists', s.gerenteB)).json().playlists).toEqual([]);
  });

  it('refuses invalid and repeated playlists without touching the saved list', async () => {
    const bad = await req('PUT', '/api/partner/youtube-playlists', s.gerenteA, { playlists: [{ url: LIST_A }, { url: 'https://youtube.com/watch?v=x' }] });
    expect(bad.json()).toEqual({ error: 'invalid_playlist', index: 1 });
    const dup = await req('PUT', '/api/partner/youtube-playlists', s.gerenteA, { playlists: [{ url: LIST_A }, { url: `youtube.com/playlist?list=${LIST_A}` }] });
    expect(dup.json()).toEqual({ error: 'duplicate_playlist', index: 1 });
    expect((await req('GET', '/api/partner/youtube-playlists', s.gerenteA)).json().playlists).toHaveLength(2);
  });

  it('sends the playlists to the TV only while the mode is on', async () => {
    expect((await req('GET', '/api/player/manifest', tv)).json().youtube).toEqual({ playlists: [LIST_B, LIST_A], breakEveryVideos: 4, breakMaxItems: 1 });
    await req('PATCH', '/api/partner/settings', s.gerenteA, { youtubeEnabled: false });
    expect((await req('GET', '/api/player/manifest', tv)).json().youtube).toBeUndefined();
    await req('PATCH', '/api/partner/settings', s.gerenteA, { youtubeEnabled: true });
    await req('PUT', '/api/partner/youtube-playlists', s.gerenteA, { playlists: [] });
    expect((await req('GET', '/api/player/manifest', tv)).json().youtube).toBeUndefined();
  });
});
