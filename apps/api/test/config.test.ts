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
      publicUrl: null,
      playerHost: undefined,
      mail: null,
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
      minFreeDiskMb: 1024, uploadsPerHour: 10, publicUrl: null, playerHost: undefined, mail: null, instagram: null,
    });
  });

  it('reads PLAYER_HOST as a lowercase host name', () => {
    expect(loadConfig({ PLAYER_HOST: 'Play.Example.com' }).playerHost).toBe('play.example.com');
    expect(() => loadConfig({ PLAYER_HOST: 'https://play.example.com' })).toThrow(/PLAYER_HOST/);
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
  describe('mail', () => {
    const base = { PUBLIC_URL: 'https://ads.example.com/', MAIL_FROM: 'Kraken <nao-responda@example.com>' };

    it('is off without SMTP_HOST or MAIL_LOG', () => {
      expect(loadConfig({}).mail).toBeNull();
      expect(loadConfig({ PUBLIC_URL: 'https://ads.example.com' }).publicUrl).toBe('https://ads.example.com');
      // PUBLIC_URL alone does not count as a half-done Instagram setup.
      expect(loadConfig({ PUBLIC_URL: 'https://ads.example.com' }).instagram).toBeNull();
    });

    it('reads the SMTP server, with TLS from the start on 465 and STARTTLS otherwise', () => {
      expect(loadConfig({ ...base, SMTP_HOST: 'smtp.example.com', SMTP_USER: 'u', SMTP_PASSWORD: 'p' }).mail).toEqual({
        transport: 'smtp', from: base.MAIL_FROM, host: 'smtp.example.com', port: 587, secure: false, user: 'u', password: 'p',
      });
      expect(loadConfig({ ...base, SMTP_HOST: 'h', SMTP_PORT: '465' }).mail).toMatchObject({ port: 465, secure: true });
      expect(loadConfig({ ...base, SMTP_HOST: 'h', SMTP_PORT: '2525', SMTP_SECURE: 'true' }).mail).toMatchObject({ secure: true });
    });

    it('MAIL_LOG=true only writes messages to the log', () => {
      expect(loadConfig({ ...base, MAIL_LOG: 'true' }).mail).toEqual({ transport: 'log', from: base.MAIL_FROM });
    });

    it('refuses an incomplete setup', () => {
      expect(() => loadConfig({ SMTP_HOST: 'h', MAIL_FROM: 'a@b.com' })).toThrow(/PUBLIC_URL/);
      expect(() => loadConfig({ SMTP_HOST: 'h', PUBLIC_URL: 'https://x.com' })).toThrow(/MAIL_FROM/);
      expect(() => loadConfig({ ...base, SMTP_HOST: 'h', SMTP_USER: 'u' })).toThrow(/SMTP_PASSWORD/);
      expect(() => loadConfig({ ...base, SMTP_HOST: 'h', SMTP_PORT: '99999' })).toThrow(/SMTP_PORT/);
      expect(() => loadConfig({ PUBLIC_URL: 'ftp://x.com' })).toThrow(/PUBLIC_URL/);
    });
  });
});
