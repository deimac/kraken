const ID = /^[A-Za-z0-9_-]{10,64}$/;
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);

/**
 * The playlist id from what the partner pasted: a YouTube address with `list=` or the bare id. Null when it is
 * neither. "Mix" lists (RD…) are generated per viewer and cannot be embedded, so they are refused too.
 */
export function playlistIdFrom(input: string): string | null {
  const text = input.trim();
  let id: string | null = text;
  if (!ID.test(text)) {
    try {
      const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
      id = HOSTS.has(url.hostname.toLowerCase()) ? url.searchParams.get('list') : null;
    } catch {
      return null;
    }
  }
  return id && ID.test(id) && !id.startsWith('RD') ? id : null;
}
