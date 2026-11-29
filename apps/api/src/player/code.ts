import { createHash, randomInt } from 'node:crypto';

// Lowercase, without the look-alikes 0/o and 1/i/l: easy to read on a TV and type with a remote. 4 characters:
// about 900 thousand codes, so the code-login rate limit and the 24-hour expiry are what keep guessing out.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const LENGTH = 4;

/** A TV access code such as "k7qm". */
export function generateTvCode(): string {
  return Array.from({ length: LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
}

/** A code no other partner holds (codes sign in by themselves, so they must be unique). */
export async function freeTvCode(isTaken: (hash: string) => Promise<boolean>, generate = generateTvCode): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const code = generate();
    if (!(await isTaken(hashTvCode(code)))) return code;
  }
  throw new Error('Could not find a free TV access code');
}

/** Accepts the code as typed: any case, with or without dashes or spaces (the hash is of the uppercase form). */
export const normalizeTvCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Only the hash is stored, like session tokens. */
export const hashTvCode = (code: string) => createHash('sha256').update(normalizeTvCode(code)).digest('hex');
