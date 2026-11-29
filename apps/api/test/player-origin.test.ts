import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, seed } from './helpers/app';

let withHost: Awaited<ReturnType<typeof createTestApp>>;
let withoutHost: Awaited<ReturnType<typeof createTestApp>>;
beforeAll(async () => {
  [withHost, withoutHost] = await Promise.all([createTestApp({ playerHost: 'play.example.com' }), createTestApp()]);
}, 60_000);
afterAll(() => Promise.all([withHost.close(), withoutHost.close()]));

async function partnerResponse(t: Awaited<ReturnType<typeof createTestApp>>) {
  const s = await seed(t.app, t.db);
  return (await t.app.inject({ method: 'GET', url: '/api/partner', headers: { cookie: s.gerenteA } })).json();
}

describe('TV address shown in the panel', () => {
  it('is the PLAYER_HOST over https when set', async () => {
    expect((await partnerResponse(withHost)).playerOrigin).toBe('https://play.example.com');
  });

  it('is null without PLAYER_HOST (the panel then uses its own address)', async () => {
    expect((await partnerResponse(withoutHost)).playerOrigin).toBeNull();
  });
});
