export interface InstagramConfig {
  appId: string;
  appSecret: string;
  /** AES-256-GCM key for the partners' Instagram tokens (32 bytes). */
  tokenKey: Buffer;
  /** Public address of Kraken, without a trailing slash. */
  publicUrl: string;
  redirectUri: string;
}

/** Outgoing e-mail (mail/). `smtp` sends through a server; `log` only writes each message to the log (development). */
export type MailConfig =
  | { transport: 'smtp'; from: string; host: string; port: number; secure: boolean; user?: string; password?: string }
  | { transport: 'log'; from: string };

export interface Config {
  port: number;
  host: string;
  webDir?: string;
  playerDir?: string;
  version: string;
  logLevel: string;
  databaseUrl?: string;
  cookieSecure: boolean;
  adminEmail?: string;
  adminPassword?: string;
  /** ADMIN_RESET_PASSWORD=true: sets the existing admin's password to ADMIN_PASSWORD at start. */
  adminResetPassword: boolean;
  mediaDir: string;
  maxImageMb: number;
  maxVideoMb: number;
  minFreeDiskMb: number;
  uploadsPerHour: number;
  /** Public address of Kraken (PUBLIC_URL), without a trailing slash: links in e-mails and OAuth callbacks. */
  publicUrl: string | null;
  /** Host name of the TV address (PLAYER_HOST, e.g. play.krakenads.com.br): there, everything but /api and /player goes to /player/. */
  playerHost?: string;
  /** Outgoing e-mail: null when SMTP_HOST and MAIL_LOG are not set (password recovery is then unavailable). */
  mail: MailConfig | null;
  /** Instagram integration: null when none of its variables is set. */
  instagram: InstagramConfig | null;
}

function positiveNumber(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`Invalid ${name}: ${raw}`);
  return n;
}

function loadPublicUrl(env: NodeJS.ProcessEnv): string | null {
  if (!env.PUBLIC_URL) return null;
  let url: URL;
  try {
    url = new URL(env.PUBLIC_URL);
  } catch {
    throw new Error(`Invalid PUBLIC_URL: ${env.PUBLIC_URL}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`Invalid PUBLIC_URL: ${env.PUBLIC_URL}`);
  return url.href.replace(/\/+$/, '');
}

function loadPlayerHost(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env.PLAYER_HOST;
  if (!raw) return undefined;
  // A bare host name: a scheme, port or path would never match the request host.
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(raw)) throw new Error(`Invalid PLAYER_HOST (host name only, e.g. play.example.com): ${raw}`);
  return raw.toLowerCase();
}

// SMTP_HOST turns sending on; MAIL_LOG=true (development) writes the messages to the log instead.
function loadMail(env: NodeJS.ProcessEnv, publicUrl: string | null): MailConfig | null {
  const smtp = Boolean(env.SMTP_HOST);
  const log = env.MAIL_LOG === 'true';
  if (!smtp && !log) return null;
  if (!publicUrl) throw new Error('PUBLIC_URL is required to send e-mail (the links in the messages use it)');
  const from = env.MAIL_FROM;
  if (!from) throw new Error('MAIL_FROM is required to send e-mail, e.g. "Kraken Ads <nao-responda@seudominio.com.br>"');
  if (!smtp) return { transport: 'log', from };
  const port = positiveNumber(env, 'SMTP_PORT', 587);
  if (!Number.isInteger(port) || port > 65535) throw new Error(`Invalid SMTP_PORT: ${env.SMTP_PORT}`);
  if (Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASSWORD)) throw new Error('SMTP_USER and SMTP_PASSWORD go together');
  return {
    transport: 'smtp',
    from,
    host: env.SMTP_HOST!,
    port,
    // 465 is TLS from the start; 587/25 upgrade with STARTTLS.
    secure: env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : port === 465,
    user: env.SMTP_USER || undefined,
    password: env.SMTP_PASSWORD || undefined,
  };
}

const INSTAGRAM_VARS = ['INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET', 'INSTAGRAM_TOKEN_KEY'] as const;

// All three variables (plus PUBLIC_URL) turn the integration on and none turns it off; a partial setup is a deploy
// mistake. PUBLIC_URL alone is also used by e-mail, so it does not count as an Instagram setup.
function loadInstagram(env: NodeJS.ProcessEnv, publicUrl: string | null): InstagramConfig | null {
  const missing: string[] = INSTAGRAM_VARS.filter((name) => !env[name]);
  if (missing.length === INSTAGRAM_VARS.length) return null;
  if (!publicUrl) missing.unshift('PUBLIC_URL');
  if (missing.length > 0 || !publicUrl) throw new Error(`Instagram integration is partially configured; missing ${missing.join(', ')}`);
  const tokenKey = Buffer.from(env.INSTAGRAM_TOKEN_KEY!, 'base64');
  if (tokenKey.length !== 32) throw new Error('INSTAGRAM_TOKEN_KEY must be 32 bytes in base64');
  return {
    appId: env.INSTAGRAM_APP_ID!,
    appSecret: env.INSTAGRAM_APP_SECRET!,
    tokenKey,
    publicUrl,
    redirectUri: `${publicUrl}/api/partner/instagram/callback`,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const rawPort = env.PORT ?? '3000';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT: ${rawPort}`);
  }
  const publicUrl = loadPublicUrl(env);
  return {
    port,
    host: env.HOST ?? '0.0.0.0',
    webDir: env.WEB_DIR || undefined,
    playerDir: env.PLAYER_DIR || undefined,
    version: env.APP_VERSION ?? env.SOURCE_COMMIT ?? 'dev',
    logLevel: env.LOG_LEVEL ?? 'info',
    databaseUrl: env.DATABASE_URL || undefined,
    cookieSecure: env.COOKIE_SECURE !== 'false',
    adminEmail: env.ADMIN_EMAIL || undefined,
    adminPassword: env.ADMIN_PASSWORD || undefined,
    adminResetPassword: env.ADMIN_RESET_PASSWORD === 'true',
    mediaDir: env.MEDIA_DIR || './data/media',
    maxImageMb: positiveNumber(env, 'MAX_IMAGE_MB', 10),
    maxVideoMb: positiveNumber(env, 'MAX_VIDEO_MB', 200),
    minFreeDiskMb: positiveNumber(env, 'MIN_FREE_DISK_MB', 2048),
    uploadsPerHour: positiveNumber(env, 'UPLOADS_PER_HOUR', 30),
    publicUrl,
    playerHost: loadPlayerHost(env),
    mail: loadMail(env, publicUrl),
    instagram: loadInstagram(env, publicUrl),
  };
}
