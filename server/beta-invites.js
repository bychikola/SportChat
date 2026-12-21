import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const DAY = 86_400_000;
const digest = value => createHash('sha256').update(value).digest('hex');
const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

export function createInviteStore(file, now = Date.now) {
  function read() {
    try {
      const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(rows)) throw new TypeError('Invalid beta invites store');
      return rows;
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e; // A missing file is empty. A broken file must not reset used links.
    }
  }
  function save(rows) {
    fs.mkdirSync(path.dirname(file), { recursive:true, mode:0o700 });
    fs.writeFileSync(file + '.tmp', JSON.stringify(rows), { mode:0o600 });
    fs.renameSync(file + '.tmp', file);
  }
  function state(row) {
    if (row.usedAt != null) return 'used';
    if (row.revokedAt != null) return 'revoked';
    if (row.expiresAt <= now()) return 'expired';
    return row.reservedAt != null ? 'reserved' : 'active';
  }
  const visible = row => ({
    id:row.id, label:row.label, createdAt:row.createdAt, expiresAt:row.expiresAt,
    userId:row.usedBy || null, status:state(row),
  });
  const locate = (rows, token) => validToken(token) ? rows.find(r => r.digest === digest(token)) : null;
  return {
    create(label, days = 7) {
      const rows = read().filter(row => row.expiresAt > now() - 90 * DAY);
      if (rows.filter(r => ['active','reserved'].includes(state(r))).length >= 100 || rows.length >= 1000) return null;
      const token = randomBytes(32).toString('base64url');
      const row = {
        id:randomUUID(), label, digest:digest(token), createdAt:now(), expiresAt:now() + days * DAY,
      };
      save([row, ...rows]);
      return { invite:visible(row), token };
    },
    list: () => read().map(visible),
    check(token) {
      const row = locate(read(), token);
      return !!row && state(row) === 'active';
    },
    reserve(token) {
      const rows = read(), row = locate(rows, token);
      // Synchronous persistence prevents two requests in this server from registering with one URL.
      if (!row || state(row) !== 'active') return null;
      row.reservedAt = now();
      save(rows);
      return row.id;
    },
    consume(id, userId) {
      const rows = read(), row = rows.find(r => r.id === id);
      if (!row || row.reservedAt == null || row.usedAt != null) throw new Error('Invalid invite reservation');
      row.usedAt = now();
      row.usedBy = userId;
      save(rows);
    },
    revoke(id) {
      const rows = read(), row = rows.find(r => r.id === id);
      if (!row || state(row) !== 'active') return false;
      row.revokedAt = now();
      save(rows);
      return true;
    },
  };
}
