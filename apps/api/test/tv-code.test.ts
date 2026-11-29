import { describe, expect, it } from 'vitest';
import { freeTvCode, generateTvCode, hashTvCode } from '../src/player/code';

describe('TV access code format', () => {
  it('is 4 lowercase letters and digits, without the look-alikes 0/o and 1/i/l', () => {
    for (let i = 0; i < 200; i++) expect(generateTvCode()).toMatch(/^[a-hjkmnp-z2-9]{4}$/);
  });

  it('skips codes another partner already holds', async () => {
    const taken = new Set([hashTvCode('AAAA'), hashTvCode('BBBB')]);
    const tries = ['AAAA', 'BBBB', 'CCCC'];
    const code = await freeTvCode(async (hash) => taken.has(hash), () => tries.shift()!);
    expect(code).toBe('CCCC');
  });

  it('gives up instead of looping forever when every try is taken', async () => {
    await expect(freeTvCode(async () => true, () => 'AAAA')).rejects.toThrow(/TV access code/);
  });
});
