import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Db } from '../server/db/db.js';
import { ApiKeyStore, consoleKeySettings } from '../server/auth/apiKeys.js';
import { LoginSessionStore } from '../server/auth/loginSessions.js';
import { TrustedBrowserStore } from '../server/auth/trustedBrowsers.js';

// Independent security regression: browser credentials outlive ordinary login rows.
// Revoke-all must not rely on a login row still existing after housekeeping.
describe('trusted-browser revoke-all after session housekeeping', () => {
  let root: string; let db: Db; let logins: LoginSessionStore; let browsers: TrustedBrowserStore; let keyId: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-trust-revoke-'));
    db = new Db(path.join(root, 'test.db'));
    const pepper = crypto.randomBytes(32);
    const keys = new ApiKeyStore(db, pepper);
    keyId = keys.create(consoleKeySettings('revocation test'), 'api/revocation').key.id;
    logins = new LoginSessionStore(db, pepper, { idleMs: 3600000, maxMs: 86400000, adminIdleMs: 900000 });
    browsers = new TrustedBrowserStore(db, pepper, logins);
  });
  afterEach(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  it('revokes a trusted credential even if its old ordinary session was purged', () => {
    const old = browsers.create(keyId, true, '127.0.0.1', 'test');
    const login = logins.create(keyId, '127.0.0.1', 'test');
    browsers.attach(login.row.id, old.row.id);
    db.run('DELETE FROM login_sessions WHERE id = ?', login.row.id);
    expect(browsers.validate(old.secret)).not.toBeNull();
    logins.revokeAll(null);
    expect(browsers.validate(old.secret)).toBeNull();
  });
  it('keeps only the current browser while revoking another dormant credential', () => {
    const current = browsers.create(keyId, true, '127.0.0.1', 'current');
    const login = logins.create(keyId, '127.0.0.1', 'current');
    browsers.attach(login.row.id, current.row.id);
    const dormant = browsers.create(keyId, true, '127.0.0.1', 'dormant');
    logins.revokeAll(login.row.id);
    expect(browsers.validate(current.secret)).not.toBeNull();
    expect(browsers.validate(dormant.secret)).toBeNull();
  });
});
