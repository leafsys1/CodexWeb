import type { Db } from '../db/db.js';
import { hmacHex, randomId, randomToken } from '../lib/crypto.js';
import type { LoginSessionStore } from './loginSessions.js';

export const TRUST_COOKIE = '__Host-cctrust';
export const TRUST_COOKIE_SECONDS = 400 * 86_400;
export const TRUST_RENEW_MS = 30 * 86_400_000;
export const trustCookieOptions = { path: '/', httpOnly: true, secure: true, sameSite: 'strict' as const, maxAge: TRUST_COOKIE_SECONDS };

export interface TrustedBrowserRow {
  id: string;
  token_hash: string;
  api_key_id: string;
  key_hash: string;
  console_access: string;
  admin_granted_at: number | null;
  created_at: number;
  last_used_at: number;
  cookie_renewed_at: number;
  user_agent: string | null;
  ip: string | null;
  revoked_at: number | null;
}

/** A bearer secret is the credential. UA and IP are display metadata, never identity. */
export class TrustedBrowserStore {
  constructor(private readonly db: Db, private readonly pepper: Buffer, private readonly logins: LoginSessionStore) {}

  get(id: string): TrustedBrowserRow | undefined {
    return this.db.get<TrustedBrowserRow>('SELECT * FROM trusted_browsers WHERE id = ?', id);
  }

  validate(secret: string): TrustedBrowserRow | null {
    if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) return null;
    const row = this.db.get<TrustedBrowserRow>('SELECT * FROM trusted_browsers WHERE token_hash = ?', hmacHex(this.pepper, secret));
    return row && this.isLive(row) ? row : null;
  }

  isLive(row: TrustedBrowserRow): boolean {
    return row.revoked_at === null && Boolean(this.db.get(`SELECT id FROM api_keys WHERE id = ? AND secret_hash = ? AND console_access = ?
      AND console_access != 'none' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`, row.api_key_id, row.key_hash, row.console_access, Date.now()));
  }

  create(apiKeyId: string, admin: boolean, ip: string, ua?: string, now = Date.now()) {
    const key = this.db.get<{ secret_hash: string; console_access: string }>('SELECT secret_hash, console_access FROM api_keys WHERE id = ?', apiKeyId)!;
    const id = randomId('tb');
    const secret = randomToken(32);
    this.db.run(`INSERT INTO trusted_browsers (id, token_hash, api_key_id, key_hash, console_access, admin_granted_at,
      created_at, last_used_at, cookie_renewed_at, user_agent, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, hmacHex(this.pepper, secret), apiKeyId, key.secret_hash, key.console_access, admin ? now : null, now, now, now, ua?.slice(0, 300) ?? null, ip);
    return { row: this.get(id)!, secret };
  }

  attach(sessionId: string, id: string): void {
    this.db.run('UPDATE login_sessions SET trusted_browser_id = ? WHERE id = ?', id, sessionId);
  }

  touch(row: TrustedBrowserRow, ip: string, now = Date.now()): boolean {
    const renew = now - row.cookie_renewed_at >= TRUST_RENEW_MS;
    if (renew || now - row.last_used_at >= 60_000 || row.ip !== ip) {
      this.db.run('UPDATE trusted_browsers SET last_used_at = ?, ip = ?, cookie_renewed_at = ? WHERE id = ?', now, ip, renew ? now : row.cookie_renewed_at, row.id);
    }
    return renew;
  }

  list(): TrustedBrowserRow[] {
    return this.db.all<TrustedBrowserRow>('SELECT * FROM trusted_browsers WHERE revoked_at IS NULL ORDER BY last_used_at DESC');
  }

  revoke(id: string, now = Date.now()): boolean {
    const changed = this.db.tx(() => {
      const n = this.db.run('UPDATE trusted_browsers SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', now, id).changes;
      this.db.run('UPDATE login_sessions SET revoked_at = ? WHERE trusted_browser_id = ? AND revoked_at IS NULL', now, id);
      return n > 0;
    });
    this.logins.changes.emit('changed');
    return changed;
  }

  dropAdmin(id: string): void {
    this.db.tx(() => {
      this.db.run('UPDATE trusted_browsers SET admin_granted_at = NULL WHERE id = ?', id);
      this.db.run('UPDATE login_sessions SET admin_verified_at = NULL, admin_seen_at = NULL, mfa_verified_at = NULL WHERE trusted_browser_id = ?', id);
    });
    this.logins.changes.emit('changed');
  }
}
