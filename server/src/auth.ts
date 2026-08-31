import crypto from 'node:crypto';
import type { Express, Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { baseUrl, config, googleConfigured } from './config.js';
import type { Store, StoredUser } from './store.js';

const COOKIE = 'rk_session';
const SESSION_DAYS = 30;
const STATE_COOKIE = 'rk_oauth_state';

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  picture: string | null;
}

function redirectUri(): string {
  return `${baseUrl()}/auth/google/callback`;
}

export function signSession(user: SessionUser): string {
  return jwt.sign(user, config.sessionSecret, { expiresIn: `${SESSION_DAYS}d` });
}

export function verifySession(token: string | undefined): SessionUser | null {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, config.sessionSecret) as jwt.JwtPayload & SessionUser;
    if (!payload?.id) return null;
    return { id: payload.id, name: payload.name, email: payload.email, picture: payload.picture ?? null };
  } catch {
    return null;
  }
}

function setSessionCookie(res: Response, user: SessionUser): void {
  res.cookie(COOKIE, signSession(user), {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProduction,
    maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
  });
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: SessionUser;
    }
  }
}

export function attachUser(req: Request, _res: Response, next: NextFunction): void {
  req.user = verifySession(req.cookies?.[COOKIE]) ?? undefined;
  next();
}

export function requireUser(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Not signed in' });
    return;
  }
  next();
}

/** The id_token comes straight from Google's TLS token endpoint, so we can read it without re-verifying the signature. */
function decodeIdToken(idToken: string): Record<string, any> {
  const payload = idToken.split('.')[1];
  if (!payload) throw new Error('Malformed id_token');
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

export function registerAuthRoutes(app: Express, store: Store): void {
  app.get('/api/auth/config', (_req, res) => {
    res.json({ google: googleConfigured(), devLogin: config.allowDevLogin });
  });

  app.get('/api/me', (req, res) => {
    res.json({ user: req.user ?? null });
  });

  app.post('/auth/logout', (_req, res) => {
    res.clearCookie(COOKIE);
    res.json({ ok: true });
  });

  app.get('/auth/google', (req, res) => {
    if (!googleConfigured()) {
      res.status(503).send('Google sign-in is not configured on this server.');
      return;
    }
    const state = crypto.randomBytes(16).toString('hex');
    res.cookie(STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.isProduction,
      maxAge: 10 * 60 * 1000,
    });

    const params = new URLSearchParams({
      client_id: config.google.clientId,
      redirect_uri: redirectUri(),
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
    });
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
  });

  app.get('/auth/google/callback', async (req, res) => {
    try {
      const { code, state } = req.query as { code?: string; state?: string };
      const expected = req.cookies?.[STATE_COOKIE];
      res.clearCookie(STATE_COOKIE);

      if (!code || !state || !expected || state !== expected) {
        res.status(400).send('Sign-in failed: bad OAuth state. Please try again.');
        return;
      }

      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: config.google.clientId,
          client_secret: config.google.clientSecret,
          redirect_uri: redirectUri(),
          grant_type: 'authorization_code',
        }),
      });

      if (!tokenResponse.ok) {
        console.error('[auth] token exchange failed', await tokenResponse.text());
        res.status(502).send('Sign-in failed while talking to Google.');
        return;
      }

      const tokens = (await tokenResponse.json()) as { id_token?: string };
      if (!tokens.id_token) {
        res.status(502).send('Google did not return an identity token.');
        return;
      }

      const claims = decodeIdToken(tokens.id_token);
      if (!claims.sub || claims.email_verified === false) {
        res.status(403).send('Your Google account could not be verified.');
        return;
      }

      const user = await store.upsertUser({
        googleSub: String(claims.sub),
        email: String(claims.email ?? ''),
        name: String(claims.name || claims.email || 'Player'),
        picture: claims.picture ? String(claims.picture) : null,
      });

      setSessionCookie(res, toSessionUser(user));
      res.redirect('/');
    } catch (error) {
      console.error('[auth] callback error', error);
      res.status(500).send('Sign-in failed.');
    }
  });

  // Local convenience only: lets you play on your laptop before wiring up Google.
  if (config.allowDevLogin) {
    app.post('/auth/dev', async (req, res) => {
      const name = String(req.body?.name ?? '').trim() || 'Dev Player';
      const user = await store.upsertUser({
        googleSub: `dev:${name.toLowerCase()}`,
        email: `${name.toLowerCase().replace(/\s+/g, '.')}@example.test`,
        name,
        picture: null,
      });
      setSessionCookie(res, toSessionUser(user));
      res.json({ user: toSessionUser(user) });
    });
  }
}

export function toSessionUser(user: StoredUser): SessionUser {
  return { id: user.id, name: user.name, email: user.email, picture: user.picture };
}

export { COOKIE as SESSION_COOKIE };
