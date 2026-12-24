import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const SESSION_COOKIE_NAME = 'ldbd_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours session duration per device
const MAX_FAILED_ATTEMPTS = 8;
const RATE_WINDOW_MS = 15 * 60 * 1000;

interface SessionPayload {
  jti: string;
  iat: number;
  exp: number;
  sub: 'owner';
}

const sessionSecret: string =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const revokedJtis = new Map<string, number>(); // jti -> exp timestamp
const failedAttempts = new Map<string, { count: number; resetAt: number }>();

function getConfiguredPasscode(): string {
  return (process.env.APP_ACCESS_PASSCODE || '').trim();
}

export function isAuthConfigured(): boolean {
  return getConfiguredPasscode().length > 0;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

function verifyPasscode(candidate: string): boolean {
  if (!candidate || typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (!trimmed) return false;

  const envPasscode = getConfiguredPasscode();
  if (!envPasscode) return false;
  return timingSafeEqualStr(trimmed, envPasscode);
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

function signToken(payload: SessionPayload): string {
  const body = base64UrlEncode(JSON.stringify(payload));
  const sig = base64UrlEncode(
    crypto.createHmac('sha256', sessionSecret).update(body).digest()
  );
  return `${body}.${sig}`;
}

function verifyToken(token: string | null | undefined): SessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const body = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!body || !sig) return null;

  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', sessionSecret).update(body).digest()
  );
  if (!timingSafeEqualStr(sig, expectedSig)) return null;

  try {
    const payload = JSON.parse(base64UrlDecode(body)) as SessionPayload;
    if (!payload || !payload.jti || !payload.exp || payload.sub !== 'owner') return null;
    const now = Date.now();
    if (payload.exp <= now) return null;
    cleanupRevoked(now);
    if (revokedJtis.has(payload.jti)) return null;
    return payload;
  } catch {
    return null;
  }
}

function cleanupRevoked(now: number): void {
  if (revokedJtis.size > 500) {
    for (const [jti, exp] of revokedJtis.entries()) {
      if (exp <= now) revokedJtis.delete(jti);
    }
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

function extractTokenFromRequest(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME] || null;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https') {
    return true;
  }
  return false;
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
    `Expires=${new Date(Date.now() + SESSION_TTL_MS).toUTCString()}`,
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function getClientKey(req: Request): string {
  return (req.ip || req.socket.remoteAddress || 'unknown').slice(0, 80);
}

function isRateLimited(req: Request): boolean {
  const key = getClientKey(req);
  const now = Date.now();
  const entry = failedAttempts.get(key);
  if (!entry) return false;
  if (now > entry.resetAt) {
    failedAttempts.delete(key);
    return false;
  }
  return entry.count >= MAX_FAILED_ATTEMPTS;
}

function recordFailedAttempt(req: Request): void {
  const key = getClientKey(req);
  const now = Date.now();
  const entry = failedAttempts.get(key);
  if (!entry || now > entry.resetAt) {
    failedAttempts.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function clearFailedAttempts(req: Request): void {
  failedAttempts.delete(getClientKey(req));
}

function isSameOriginAllowed(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const reqHost = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim().toLowerCase();
    if (!reqHost) return true;
    return originHost === reqHost;
  } catch {
    return false;
  }
}

function issueNewSession(req: Request, res: Response): { token: string; expiresAt: number } {
  const now = Date.now();
  const payload: SessionPayload = {
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + SESSION_TTL_MS,
    sub: 'owner',
  };
  const token = signToken(payload);
  setSessionCookie(req, res, token);
  return { token, expiresAt: payload.exp };
}

export function handleAuthStatus(req: Request, res: Response): void {
  const configured = isAuthConfigured();
  const token = extractTokenFromRequest(req);
  const payload = verifyToken(token);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    configured,
    authenticated: Boolean(payload),
    persistentSecret: Boolean(process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16),
    expiresAt: payload?.exp || null,
  });
}

export function handleAuthLogin(req: Request, res: Response): void {
  if (!isSameOriginAllowed(req)) {
    res.status(403).json({ error: 'Cross-origin login request blocked.' });
    return;
  }
  if (!isAuthConfigured()) {
    res.status(503).json({
      error: 'Password is not set yet. Add APP_ACCESS_PASSCODE in AI Studio Settings → Secrets.',
    });
    return;
  }
  if (isRateLimited(req)) {
    res.status(429).json({ error: 'Too many failed attempts. Please wait 15 minutes and try again.' });
    return;
  }

  const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
  if (!verifyPasscode(passcode)) {
    recordFailedAttempt(req);
    res.status(401).json({ error: 'Incorrect password. Access denied.' });
    return;
  }

  clearFailedAttempts(req);
  const session = issueNewSession(req, res);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    authenticated: true,
    token: session.token,
    expiresAt: session.expiresAt,
  });
}

export function handleAuthLogout(req: Request, res: Response): void {
  if (!isSameOriginAllowed(req)) {
    res.status(403).json({ error: 'Cross-origin logout request blocked.' });
    return;
  }
  const token = extractTokenFromRequest(req);
  const payload = verifyToken(token);
  if (payload) {
    revokedJtis.set(payload.jti, payload.exp);
  }
  clearSessionCookie(req, res);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, authenticated: false });
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractTokenFromRequest(req);
  const payload = verifyToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Private app is locked. Please unlock with your passcode.' });
    return;
  }
  next();
}
