import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Reads the signed_request Meta posts to the deauthorize and data deletion callbacks: "<signature>.<payload>", both
 * base64url, the signature being HMAC-SHA256 of the payload with the app secret. Null when it is not genuine.
 */
export function parseSignedRequest(raw: string, appSecret: string): { userId: string } | null {
  const [sig, payload] = raw.split('.');
  if (!sig || !payload) return null;
  const expected = createHmac('sha256', appSecret).update(payload).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { algorithm?: string; user_id?: string | number };
    if (data.algorithm?.toUpperCase() !== 'HMAC-SHA256' || data.user_id === undefined) return null;
    return { userId: String(data.user_id) };
  } catch {
    return null;
  }
}

/** Confirmation code for a data deletion request; stateless, so no table is needed to answer Meta. */
export function deletionCode(appSecret: string, userId: string, day: string): string {
  return createHmac('sha256', appSecret).update(`${userId}:${day}`).digest('hex').slice(0, 16);
}
