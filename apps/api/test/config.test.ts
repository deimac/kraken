import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';

describe('loadConfig', () => {
  it('uses defaults', () => {
    expect(loadConfig({})).toEqual({
      port: 3000,
      host: '0.0.0.0',
      webDir: undefined,
      playerDir: undefined,
      version: 'dev',
      logLevel: 'info',
      databaseUrl: undefined,
      cookieSecure: true,
      adminEmail: undefined,
      adminPassword: undefined,
      adminResetPassword: false,
      mediaDir: './data/media',
      maxImageMb: 10,
      maxVideoMb: 200,
      minFreeDiskMb: 2048,
      uploadsPerHour: 30,
      instagram: null,
    });
  });

  it('reads env values', () => {
    const c = loadConfig({
      PORT: '8080', HOST: '127.0.0.1', WEB_DIR: '/w', PLAYER_DIR: '/p',
      APP_VERSION: '1.2.3', LOG_LEVEL: 'debug', DATABASE_URL: 'postgres://x',
      COOKIE_SECURE: 'true', ADMIN_EMAIL: 'a@b.com', ADMIN_PASSWORD: 'secret-pass-123', ADMIN_RESET_PASSWORD: 'true',
      MEDIA_DIR: '/data/media', MAX_IMAGE_MB: '5', MAX_VIDEO_MB: '100',
      MIN_FREE_DISK_MB: '1024', UPLOADS_PER_HOUR: '10',
    });
    expect(c).toEqual({
      port: 8080, host: '127.0.0.1', webDir: '/w', playerDir: '/p',
      version: '1.2.3', logLevel: 'debug', databaseUrl: 'postgres://x',
      cookieSecure: true, adminEmail: 'a@b.com', adminPassword: 'secret-pass-123', adminResetPassword: true,
      mediaDir: '/data/media', maxImageMb: 5, maxVideoMb: 100,
      minFreeDiskMb: 1024, uploadsPerHour: 10, instagram: null,
    });
  });

  it('only disables secure cookies when COOKIE_SECURE is exactly false', () => {
    expect(loadConfig({ COOKIE_SECURE: 'false' }).cookieSecure).toBe(false);
    expect(loadConfig({ COOKIE_SECURE: 'no' }).cookieSecure).toBe(true);
  });

  it('rejects invalid upload limits', () => {
    expect(() => loadConfig({ MAX_VIDEO_MB: '0' })).toThrow('Invalid MAX_VIDEO_MB: 0');
    expect(() => loadConfig({ MAX_IMAGE_MB: 'x' })).toThrow('Invalid MAX_IMAGE_MB: x');
  });

  it('falls back to SOURCE_COMMIT for version', () => {
    expect(loadConfig({ SOURCE_COMMIT: 'abc123' }).version).toBe('abc123');
  });

  it.each(['abc', '0', '70000', '3000.5'])('rejects invalid PORT %s', (port) => {
    expect(() => loadConfig({ PORT: port })).toThrow(`Invalid PORT: ${port}`);
  });

  describe('instagram', () => {
    const key = Buffer.alloc(32, 7).toString('base64');
    const full = { PUBLIC_URL: 'https://ads.example.com/', INSTAGRAM_APP_ID: '123', INSTAGRAM_APP_SECRET: 's', INSTAGRAM_TOKEN_KEY: key };

    it('instagram is null when none of the four variables is set', () => {
      expect(loadConfig({}).instagram).toBeNull();
    });

    it('instagram is configured when all four are set', () => {
      const ig = loadConfig(full).instagram!;
      expect(ig.appId).toBe('123');
      expect(ig.appSecret).toBe('s');
      expect(ig.publicUrl).toBe('https://ads.example.com');
      expect(ig.redirectUri).toBe('https://ads.example.com/api/partner/instagram/callback');
      expect(ig.tokenKey.length).toBe(32);
    });

    it('partial instagram configuration throws', () => {
      expect(() => loadConfig({ INSTAGRAM_APP_ID: '123' })).toThrow(/Instagram/);
    });

    it('token key must decode to 32 bytes', () => {
      expect(() => loadConfig({ ...full, INSTAGRAM_TOKEN_KEY: Buffer.alloc(16).toString('base64') })).toThrow(/INSTAGRAM_TOKEN_KEY/);
    });

    it('public url must be a valid url', () => {
      expect(() => loadConfig({ ...full, PUBLIC_URL: 'not a url' })).toThrow(/PUBLIC_URL/);
    });
  });
});
