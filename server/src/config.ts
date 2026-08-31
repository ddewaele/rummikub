function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 8080),
  isProduction: process.env.NODE_ENV === 'production',
  databaseUrl: process.env.DATABASE_URL ?? '',
  dataFile: process.env.DATA_FILE ?? '.data/rummikub.json',
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID ?? '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
  },
  sessionSecret: process.env.SESSION_SECRET ?? 'dev-only-insecure-secret-change-me',
  /** Absolute base URL of the deployment, used to build the OAuth redirect URI. */
  publicUrl: (process.env.PUBLIC_URL ?? process.env.RAILWAY_PUBLIC_DOMAIN_URL ?? '').replace(/\/$/, ''),
  railwayDomain: process.env.RAILWAY_PUBLIC_DOMAIN ?? '',
  /** Local escape hatch so you can play without setting up Google OAuth. Never enable in production. */
  allowDevLogin: process.env.ALLOW_DEV_LOGIN === 'true' && process.env.NODE_ENV !== 'production',
};

export function googleConfigured(): boolean {
  return Boolean(config.google.clientId && config.google.clientSecret);
}

export function baseUrl(): string {
  if (config.publicUrl) return config.publicUrl;
  if (config.railwayDomain) return `https://${config.railwayDomain}`;
  return `http://localhost:${config.port}`;
}

export { required };
