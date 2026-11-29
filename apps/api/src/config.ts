export interface InstagramConfig {
  appId: string;
  appSecret: string;
  /** AES-256-GCM key for the partners' Instagram tokens (32 bytes). */
  tokenKey: Buffer;
  /** Public address of Kraken, without a trailing slash. */
  publicUrl: string;
  redirectUri: string;
}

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

const INSTAGRAM_VARS = ['PUBLIC_URL', 'INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET', 'INSTAGRAM_TOKEN_KEY'] as const;

// All four variables turn the integration on and none turns it off; a partial setup is a deploy mistake.
function loadInstagram(env: NodeJS.ProcessEnv): InstagramConfig | null {
  const missing = INSTAGRAM_VARS.filter((name) => !env[name]);
  if (missing.length === INSTAGRAM_VARS.length) return null;
  if (missing.length > 0) throw new Error(`Instagram integration is partially configured; missing ${missing.join(', ')}`);
  let url: URL;
  try {
    url = new URL(env.PUBLIC_URL!);
  } catch {
    throw new Error(`Invalid PUBLIC_URL: ${env.PUBLIC_URL}`);
  }
  const tokenKey = Buffer.from(env.INSTAGRAM_TOKEN_KEY!, 'base64');
  if (tokenKey.length !== 32) throw new Error('INSTAGRAM_TOKEN_KEY must be 32 bytes in base64');
  const publicUrl = url.href.replace(/\/+$/, '');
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
    instagram: loadInstagram(env),
  };
}
