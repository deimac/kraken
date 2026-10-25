import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openToken, sealToken } from '../src/instagram/crypto';

const key = randomBytes(32);

describe('Instagram token encryption', () => {
  it('round-trips', () => {
    expect(openToken(key, sealToken(key, 'IGAA-secret'))).toBe('IGAA-secret');
  });

  it('uses a fresh iv', () => {
    expect(sealToken(key, 'IGAA-secret')).not.toBe(sealToken(key, 'IGAA-secret'));
  });

  it('does not contain the plain token', () => {
    const sealed = sealToken(key, 'IGAA-secret');
    expect(sealed.startsWith('v1:')).toBe(true);
    expect(sealed).not.toContain('IGAA-secret');
  });

  it('rejects tampering', () => {
    const [v, iv, tag, data = ''] = sealToken(key, 'IGAA-secret').split(':');
    const flipped = (data[0] === 'A' ? 'B' : 'A') + data.slice(1);
    expect(() => openToken(key, [v, iv, tag, flipped].join(':'))).toThrow();
  });

  it('rejects a wrong key or version', () => {
    const sealed = sealToken(key, 'IGAA-secret');
    expect(() => openToken(randomBytes(32), sealed)).toThrow();
    expect(() => openToken(key, sealed.replace(/^v1:/, 'v2:'))).toThrow();
  });
});
