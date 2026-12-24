export interface AuthStatusState {
  configured: boolean;
  authenticated: boolean;
  isAndroidNative: boolean;
  expiresAt?: number | null;
}

interface AndroidAuthBridge {
  getStatusJson: () => string;
  unlock: (passcode: string) => string;
  lock: () => boolean;
}

declare global {
  interface Window {
    AndroidAuth?: AndroidAuthBridge;
  }
}

let inMemoryBearerToken: string | null = null;

function getAndroidAuthBridge(): AndroidAuthBridge | null {
  if (typeof window === 'undefined') return null;
  return window.AndroidAuth && typeof window.AndroidAuth.unlock === 'function'
    ? window.AndroidAuth
    : null;
}

export function setSessionToken(token: string | null): void {
  inMemoryBearerToken = token || null;
}

export function getSessionToken(): string | null {
  return inMemoryBearerToken;
}

export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {});
  if (inMemoryBearerToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryBearerToken}`);
  }
  return fetch(input, {
    ...init,
    headers,
    credentials: 'same-origin',
  });
}

export async function fetchAuthStatus(): Promise<AuthStatusState> {
  const androidAuth = getAndroidAuthBridge();
  if (androidAuth) {
    try {
      const parsed = JSON.parse(androidAuth.getStatusJson()) as {
        configured?: boolean;
        authenticated?: boolean;
        expiresAt?: number | null;
      };
      return {
        configured: Boolean(parsed.configured),
        authenticated: Boolean(parsed.authenticated),
        isAndroidNative: true,
        expiresAt: parsed.expiresAt || null,
      };
    } catch {
      return {
        configured: false,
        authenticated: false,
        isAndroidNative: true,
      };
    }
  }

  const res = await authFetch('/api/auth/status', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error('Unable to check lock status.');
  }
  const data = (await res.json()) as {
    configured?: boolean;
    authenticated?: boolean;
    expiresAt?: number | null;
  };
  return {
    configured: Boolean(data.configured),
    authenticated: Boolean(data.authenticated),
    isAndroidNative: false,
    expiresAt: data.expiresAt || null,
  };
}

export async function submitPasscodeUnlock(passcode: string): Promise<{ ok: boolean; error?: string }> {
  const androidAuth = getAndroidAuthBridge();
  if (androidAuth) {
    try {
      const parsed = JSON.parse(androidAuth.unlock(passcode)) as { ok?: boolean; error?: string };
      return { ok: Boolean(parsed.ok), error: parsed.error };
    } catch {
      return { ok: false, error: 'Unable to verify password.' };
    }
  }

  const res = await authFetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    token?: string;
    error?: string;
  };
  if (!res.ok || !data.ok) {
    return { ok: false, error: data.error || 'Incorrect password.' };
  }
  if (data.token) setSessionToken(data.token);
  return { ok: true };
}

export async function lockPrivateApp(): Promise<void> {
  const androidAuth = getAndroidAuthBridge();
  if (androidAuth) {
    try {
      androidAuth.lock();
    } catch {
      // ignore
    }
    return;
  }

  setSessionToken(null);
  await authFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
}
