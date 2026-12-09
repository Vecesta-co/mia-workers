import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  type BenchRepoSpec,
  type BenchTask,
  loadWorkspaceTsModule,
  replaceInFile,
} from './types.js';

export const AUTH_API_REPO: BenchRepoSpec = {
  id: 'auth-api',
  name: 'auth-api',
  description: 'Multi-file TypeScript JWT auth, RBAC, session store, and rate-limiter service',
  files: {
    'src/constants.ts': `export const DEFAULT_TTL_SEC = 3600;
export const SERVICE_NAME = 'auth-api-srvie';
export const MAX_LOGIN_ATTEMPTS = 5;
export const TOKEN_PREFIX = 'Bearer ';
`,
    'src/hash.ts': `import crypto from 'node:crypto';

export function hashPassword(password: string, salt = 'static'): string {
  return crypto.createHash('sha256').update(salt + ':' + password).digest('hex');
}

export function constantTimeEqual(a: string, b: string): boolean {
  return a === b;
}
`,
    'src/token.ts': `export interface TokenClaims {
  sub: string;
  role: 'admin' | 'member' | 'guest';
  exp: number;
  iss?: string;
}

export function encodeToken(claims: TokenClaims): string {
  return Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
}

export function decodeToken(raw: string): TokenClaims | null {
  try {
    const clean = raw.startsWith('Bearer ') ? raw.slice(7) : raw;
    const parsed = JSON.parse(Buffer.from(clean, 'base64url').toString('utf8')) as TokenClaims;
    if (!parsed || typeof parsed.sub !== 'string') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function isExpired(claims: TokenClaims, nowSec: number): boolean {
  return claims.exp < nowSec;
}
`,
    'src/rbac.ts': `export type Role = 'admin' | 'member' | 'guest';

const PERMS: Record<Role, string[]> = {
  admin: ['read', 'write', 'delete'],
  member: ['read', 'write'],
  guest: ['read'],
};

export function hasPermission(role: Role, perm: string): boolean {
  const allowed = PERMS[role];
  if (!allowed) return false;
  return allowed.includes(perm);
}

export function requireAdmin(role: Role): void {
  if (role !== 'admin') {
    throw new Error('Forbidden');
  }
}
`,
    'src/rateLimit.ts': `export class RateLimiter {
  private readonly counts = new Map<string, number>();
  constructor(private readonly maxHits: number) {}

  allow(key: string): boolean {
    const cur = this.counts.get(key) ?? 0;
    this.counts.set(key, cur + 1);
    return cur <= this.maxHits;
  }

  reset(key: string): void {
    this.counts.delete(key);
  }
}
`,
    'src/session.ts': `export interface SessionRecord {
  id: string;
  userId: string;
  revoked: boolean;
}

export class SessionStore {
  private readonly sessions = new Map<string, SessionRecord>();

  create(id: string, userId: string): SessionRecord {
    const rec: SessionRecord = { id, userId, revoked: false };
    this.sessions.set(id, rec);
    return rec;
  }

  get(id: string): SessionRecord | undefined {
    return this.sessions.get(id);
  }

  revoke(id: string): boolean {
    const rec = this.sessions.get(id);
    if (!rec) return false;
    rec.revoked = true;
    return true;
  }
}
`,
    'src/middleware.ts': `import { decodeToken, isExpired, type TokenClaims } from './token.js';
import { hasPermission } from './rbac.js';

export interface AuthRequest {
  authHeader?: string;
  requiredPerm?: string;
  nowSec?: number;
}

export function authorizeRequest(req: AuthRequest): { ok: boolean; claims?: TokenClaims; status: number } {
  if (!req.authHeader) {
    return { ok: false, status: 401 };
  }
  const claims = decodeToken(req.authHeader);
  if (!claims) {
    return { ok: false, status: 401 };
  }
  if (isExpired(claims, req.nowSec ?? Math.floor(Date.now() / 1000))) {
    return { ok: false, status: 401 };
  }
  if (req.requiredPerm && !hasPermission(claims.role, req.requiredPerm)) {
    return { ok: false, status: 403 };
  }
  return { ok: true, claims, status: 200 };
}
`,
  },
};

export const AUTH_API_TASKS: BenchTask[] = [
  {
    id: 'auth-01',
    repo: 'auth-api',
    title: 'Fix SERVICE_NAME typo in constants.ts',
    prompt: 'Fix the typo in SERVICE_NAME inside src/constants.ts to "auth-api-service".',
    elaboration: 'Fix typo in SERVICE_NAME constant',
    triageProfile: {
      scores: { scope: 0.4, novelty: 0.2, reasoning_depth: 0.3, risk: 0.2, ambiguity: 0.2, context_dependency: 0.2 },
      risk_flags: [],
      confidence: 0.98,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 14200, tokOut: 320, tokCacheRead: 2000, tokCacheWrite: 0, tokThinking: 800, latencyMs: 1850 },
    miaProfile: { tokIn: 2100, tokOut: 140, tokCacheRead: 800, tokCacheWrite: 0, tokThinking: 0, latencyMs: 320 },
    applyPatch: (dir) => replaceInFile(dir, 'src/constants.ts', 'auth-api-srvie', 'auth-api-service'),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{ SERVICE_NAME: string }>(dir, 'src/constants.ts');
      assert.equal(mod.SERVICE_NAME, 'auth-api-service');
    },
  },
  {
    id: 'auth-02',
    repo: 'auth-api',
    title: 'Trim whitespace on decoded auth header prefix',
    prompt: 'Ensure decodeToken trims leading/trailing whitespace before checking Bearer prefix.',
    elaboration: 'Trim whitespace in decodeToken before stripping Bearer prefix',
    triageProfile: {
      scores: { scope: 0.8, novelty: 0.4, reasoning_depth: 0.7, risk: 0.5, ambiguity: 0.4, context_dependency: 0.4 },
      risk_flags: [],
      confidence: 0.94,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 15800, tokOut: 410, tokCacheRead: 2400, tokCacheWrite: 0, tokThinking: 950, latencyMs: 2100 },
    miaProfile: { tokIn: 2400, tokOut: 180, tokCacheRead: 1100, tokCacheWrite: 0, tokThinking: 0, latencyMs: 390 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/token.ts',
        "const clean = raw.startsWith('Bearer ') ? raw.slice(7) : raw;",
        "const trimmed = raw.trim();\n    const clean = trimmed.startsWith('Bearer ') ? trimmed.slice(7).trim() : trimmed;",
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{
        encodeToken: (c: { sub: string; role: 'admin'; exp: number }) => string;
        decodeToken: (s: string) => { sub: string } | null;
      }>(dir, 'src/token.ts');
      const tok = mod.encodeToken({ sub: 'u1', role: 'admin', exp: 9999999999 });
      assert.equal(mod.decodeToken(`  Bearer  ${tok}  `)?.sub, 'u1');
    },
  },
  {
    id: 'auth-03',
    repo: 'auth-api',
    title: 'Fix off-by-one expiration boundary in isExpired',
    prompt: 'Treat claims where claims.exp <= nowSec as expired in src/token.ts.',
    elaboration: 'Fix boundary check claims.exp <= nowSec in isExpired',
    triageProfile: {
      scores: { scope: 1.0, novelty: 0.6, reasoning_depth: 1.2, risk: 1.4, ambiguity: 0.5, context_dependency: 0.8 },
      risk_flags: [],
      confidence: 0.93,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 16400, tokOut: 380, tokCacheRead: 2500, tokCacheWrite: 0, tokThinking: 1100, latencyMs: 2240 },
    miaProfile: { tokIn: 3100, tokOut: 190, tokCacheRead: 1400, tokCacheWrite: 0, tokThinking: 250, latencyMs: 510 },
    applyPatch: (dir) => replaceInFile(dir, 'src/token.ts', 'return claims.exp < nowSec;', 'return claims.exp <= nowSec;'),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{
        isExpired: (c: { sub: string; role: 'guest'; exp: number }, now: number) => boolean;
      }>(dir, 'src/token.ts');
      assert.equal(mod.isExpired({ sub: 'u1', role: 'guest', exp: 100 }, 100), true);
      assert.equal(mod.isExpired({ sub: 'u1', role: 'guest', exp: 101 }, 100), false);
    },
  },
  {
    id: 'auth-04',
    repo: 'auth-api',
    title: 'Fix off-by-one cap in RateLimiter.allow',
    prompt: 'RateLimiter.allow currently allows maxHits + 1 hits. Fix it so exactly maxHits calls return true.',
    elaboration: 'Fix off-by-one hit comparison in RateLimiter.allow',
    triageProfile: {
      scores: { scope: 1.1, novelty: 0.8, reasoning_depth: 1.4, risk: 1.2, ambiguity: 0.7, context_dependency: 0.6 },
      risk_flags: [],
      confidence: 0.92,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 16900, tokOut: 430, tokCacheRead: 2600, tokCacheWrite: 0, tokThinking: 1200, latencyMs: 2350 },
    miaProfile: { tokIn: 3400, tokOut: 220, tokCacheRead: 1500, tokCacheWrite: 0, tokThinking: 320, latencyMs: 560 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/rateLimit.ts',
        'const cur = this.counts.get(key) ?? 0;\n    this.counts.set(key, cur + 1);\n    return cur <= this.maxHits;',
        'const next = (this.counts.get(key) ?? 0) + 1;\n    this.counts.set(key, next);\n    return next <= this.maxHits;',
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{
        RateLimiter: new (maxHits: number) => { allow: (k: string) => boolean };
      }>(dir, 'src/rateLimit.ts');
      const rl = new mod.RateLimiter(2);
      assert.equal(rl.allow('ip1'), true);
      assert.equal(rl.allow('ip1'), true);
      assert.equal(rl.allow('ip1'), false);
    },
  },
  {
    id: 'auth-05',
    repo: 'auth-api',
    title: 'Add audit permission to admin role and export listPermissions',
    prompt: 'Add "audit" permission to admin in src/rbac.ts and export listPermissions(role).',
    elaboration: 'Extend RBAC admin permissions and export listPermissions helper',
    triageProfile: {
      scores: { scope: 1.8, novelty: 1.5, reasoning_depth: 2.0, risk: 1.8, ambiguity: 1.0, context_dependency: 1.4 },
      risk_flags: [],
      confidence: 0.90,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 18500, tokOut: 580, tokCacheRead: 3000, tokCacheWrite: 0, tokThinking: 1400, latencyMs: 2650 },
    miaProfile: { tokIn: 5200, tokOut: 390, tokCacheRead: 2100, tokCacheWrite: 0, tokThinking: 600, latencyMs: 920 },
    applyPatch: (dir) => {
      replaceInFile(
        dir,
        'src/rbac.ts',
        "admin: ['read', 'write', 'delete'],",
        "admin: ['read', 'write', 'delete', 'audit'],",
      );
      replaceInFile(
        dir,
        'src/rbac.ts',
        'export function requireAdmin(role: Role): void {',
        'export function listPermissions(role: Role): string[] {\n  return [...(PERMS[role] ?? [])];\n}\n\nexport function requireAdmin(role: Role): void {',
      );
    },
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{
        hasPermission: (r: string, p: string) => boolean;
        listPermissions: (r: string) => string[];
      }>(dir, 'src/rbac.ts');
      assert.equal(mod.hasPermission('admin', 'audit'), true);
      assert.equal(mod.hasPermission('member', 'audit'), false);
      assert.deepEqual(mod.listPermissions('guest'), ['read']);
    },
  },
  {
    id: 'auth-06',
    repo: 'auth-api',
    title: 'Add revokeAllForUser method to SessionStore',
    prompt: 'Implement revokeAllForUser(userId) in src/session.ts returning count of revoked sessions.',
    elaboration: 'Implement revokeAllForUser returning revoked session count',
    triageProfile: {
      scores: { scope: 2.2, novelty: 2.0, reasoning_depth: 2.4, risk: 2.0, ambiguity: 1.2, context_dependency: 1.8 },
      risk_flags: [],
      confidence: 0.89,
      needs_repo_context: false,
    },
    baselineProfile: { tokIn: 19200, tokOut: 640, tokCacheRead: 3200, tokCacheWrite: 0, tokThinking: 1550, latencyMs: 2800 },
    miaProfile: { tokIn: 5900, tokOut: 430, tokCacheRead: 2500, tokCacheWrite: 0, tokThinking: 750, latencyMs: 1050 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/session.ts',
        '    rec.revoked = true;\n    return true;\n  }\n}',
        '    rec.revoked = true;\n    return true;\n  }\n\n  revokeAllForUser(userId: string): number {\n    let count = 0;\n    for (const rec of this.sessions.values()) {\n      if (rec.userId === userId && !rec.revoked) {\n        rec.revoked = true;\n        count += 1;\n      }\n    }\n    return count;\n  }\n}',
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{
        SessionStore: new () => {
          create: (id: string, u: string) => { revoked: boolean };
          revokeAllForUser: (u: string) => number;
          get: (id: string) => { revoked: boolean } | undefined;
        };
      }>(dir, 'src/session.ts');
      const s = new mod.SessionStore();
      s.create('s1', 'u1');
      s.create('s2', 'u1');
      s.create('s3', 'u2');
      assert.equal(s.revokeAllForUser('u1'), 2);
      assert.equal(s.get('s1')?.revoked, true);
      assert.equal(s.get('s3')?.revoked, false);
    },
  },
  {
    id: 'auth-07',
    repo: 'auth-api',
    title: 'Implement real crypto.timingSafeEqual in hash.ts',
    prompt: 'Fix constantTimeEqual in src/hash.ts to use crypto.timingSafeEqual safely on mismatched lengths.',
    elaboration: 'Use crypto.timingSafeEqual in constantTimeEqual for auth security',
    triageProfile: {
      scores: { scope: 2.5, novelty: 2.2, reasoning_depth: 3.1, risk: 3.8, ambiguity: 1.5, context_dependency: 2.2 },
      risk_flags: ['auth'],
      confidence: 0.91,
      needs_repo_context: true,
    },
    baselineProfile: { tokIn: 22400, tokOut: 760, tokCacheRead: 4000, tokCacheWrite: 0, tokThinking: 2600, latencyMs: 3400 },
    miaProfile: { tokIn: 14800, tokOut: 640, tokCacheRead: 3600, tokCacheWrite: 0, tokThinking: 2100, latencyMs: 2950 },
    applyPatch: (dir) =>
      replaceInFile(
        dir,
        'src/hash.ts',
        'export function constantTimeEqual(a: string, b: string): boolean {\n  return a === b;\n}',
        "export function constantTimeEqual(a: string, b: string): boolean {\n  const ba = Buffer.from(a, 'utf8');\n  const bb = Buffer.from(b, 'utf8');\n  if (ba.length !== bb.length) {\n    return false;\n  }\n  return crypto.timingSafeEqual(ba, bb);\n}",
      ),
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{
        constantTimeEqual: (a: string, b: string) => boolean;
      }>(dir, 'src/hash.ts');
      assert.equal(mod.constantTimeEqual('secret-abc', 'secret-abc'), true);
      assert.equal(mod.constantTimeEqual('secret-abc', 'secret-abd'), false);
      assert.equal(mod.constantTimeEqual('short', 'much-longer'), false);
    },
  },
  {
    id: 'auth-08',
    repo: 'auth-api',
    title: 'Reject revoked sessions inside authorizeRequest middleware',
    prompt: 'Integrate SessionStore revocation checks into authorizeRequest across token and session modules.',
    elaboration: 'Enforce session revocation check in authorizeRequest auth middleware',
    triageProfile: {
      scores: { scope: 3.4, novelty: 2.8, reasoning_depth: 3.6, risk: 4.0, ambiguity: 1.8, context_dependency: 3.5 },
      risk_flags: ['auth'],
      confidence: 0.90,
      needs_repo_context: true,
    },
    baselineProfile: { tokIn: 25600, tokOut: 920, tokCacheRead: 4800, tokCacheWrite: 0, tokThinking: 3200, latencyMs: 3900 },
    miaProfile: { tokIn: 17900, tokOut: 820, tokCacheRead: 4200, tokCacheWrite: 0, tokThinking: 2700, latencyMs: 3400 },
    applyPatch: (dir) => {
      replaceInFile(
        dir,
        'src/token.ts',
        '  iss?: string;\n}',
        '  iss?: string;\n  sid?: string;\n}',
      );
      replaceInFile(
        dir,
        'src/middleware.ts',
        "import { hasPermission } from './rbac.js';\n\nexport interface AuthRequest {\n  authHeader?: string;\n  requiredPerm?: string;\n  nowSec?: number;\n}",
        "import { hasPermission } from './rbac.js';\nimport type { SessionStore } from './session.js';\n\nexport interface AuthRequest {\n  authHeader?: string;\n  requiredPerm?: string;\n  nowSec?: number;\n  sessionStore?: SessionStore;\n}",
      );
      replaceInFile(
        dir,
        'src/middleware.ts',
        '  if (req.requiredPerm && !hasPermission(claims.role, req.requiredPerm)) {\n    return { ok: false, status: 403 };\n  }',
        '  if (req.sessionStore && claims.sid) {\n    const sess = req.sessionStore.get(claims.sid);\n    if (!sess || sess.revoked) {\n      return { ok: false, status: 401 };\n    }\n  }\n  if (req.requiredPerm && !hasPermission(claims.role, req.requiredPerm)) {\n    return { ok: false, status: 403 };\n  }',
      );
    },
    verify: async (dir) => {
      const tokMod = await loadWorkspaceTsModule<{
        encodeToken: (c: Record<string, unknown>) => string;
      }>(dir, 'src/token.ts');
      const sessMod = await loadWorkspaceTsModule<{
        SessionStore: new () => { create: (id: string, u: string) => void; revoke: (id: string) => boolean };
      }>(dir, 'src/session.ts');
      const mwMod = await loadWorkspaceTsModule<{
        authorizeRequest: (r: Record<string, unknown>) => { ok: boolean; status: number };
      }>(dir, 'src/middleware.ts');
      const store = new sessMod.SessionStore();
      store.create('sess_1', 'u1');
      const token = tokMod.encodeToken({ sub: 'u1', role: 'admin', exp: 9999999999, sid: 'sess_1' });
      assert.equal(mwMod.authorizeRequest({ authHeader: `Bearer ${token}`, sessionStore: store, nowSec: 100 }).status, 200);
      store.revoke('sess_1');
      assert.equal(mwMod.authorizeRequest({ authHeader: `Bearer ${token}`, sessionStore: store, nowSec: 100 }).status, 401);
    },
  },
  {
    id: 'auth-09',
    repo: 'auth-api',
    title: 'Validate token issuer whitelist in authorizeRequest',
    prompt: 'Require expectedIssuer verification across token claims and auth middleware.',
    elaboration: 'Validate JWT issuer whitelist in auth middleware',
    triageProfile: {
      scores: { scope: 3.1, novelty: 2.6, reasoning_depth: 3.2, risk: 3.7, ambiguity: 1.6, context_dependency: 3.0 },
      risk_flags: ['auth'],
      confidence: 0.91,
      needs_repo_context: true,
    },
    baselineProfile: { tokIn: 24100, tokOut: 780, tokCacheRead: 4200, tokCacheWrite: 0, tokThinking: 2800, latencyMs: 3500 },
    miaProfile: { tokIn: 16400, tokOut: 710, tokCacheRead: 3800, tokCacheWrite: 0, tokThinking: 2300, latencyMs: 3000 },
    applyPatch: (dir) => {
      replaceInFile(
        dir,
        'src/middleware.ts',
        '  nowSec?: number;\n}',
        '  nowSec?: number;\n  expectedIssuer?: string;\n}',
      );
      replaceInFile(
        dir,
        'src/middleware.ts',
        '  if (isExpired(claims, req.nowSec ?? Math.floor(Date.now() / 1000))) {\n    return { ok: false, status: 401 };\n  }',
        '  if (isExpired(claims, req.nowSec ?? Math.floor(Date.now() / 1000))) {\n    return { ok: false, status: 401 };\n  }\n  if (req.expectedIssuer && claims.iss !== req.expectedIssuer) {\n    return { ok: false, status: 401 };\n  }',
      );
    },
    verify: async (dir) => {
      const tokMod = await loadWorkspaceTsModule<{
        encodeToken: (c: Record<string, unknown>) => string;
      }>(dir, 'src/token.ts');
      const mwMod = await loadWorkspaceTsModule<{
        authorizeRequest: (r: Record<string, unknown>) => { ok: boolean; status: number };
      }>(dir, 'src/middleware.ts');
      const good = tokMod.encodeToken({ sub: 'u1', role: 'member', exp: 9999999999, iss: 'mia-auth' });
      const bad = tokMod.encodeToken({ sub: 'u1', role: 'member', exp: 9999999999, iss: 'evil-iss' });
      assert.equal(mwMod.authorizeRequest({ authHeader: `Bearer ${good}`, expectedIssuer: 'mia-auth', nowSec: 10 }).status, 200);
      assert.equal(mwMod.authorizeRequest({ authHeader: `Bearer ${bad}`, expectedIssuer: 'mia-auth', nowSec: 10 }).status, 401);
    },
  },
  {
    id: 'auth-10',
    repo: 'auth-api',
    title: 'Support key rotation verification with multiple signing secrets',
    prompt: 'Add HMAC-SHA256 signature creation and multi-key verification supporting key rotation across auth-api.',
    elaboration: 'Implement multi-key HMAC token signature verification for key rotation',
    triageProfile: {
      scores: { scope: 4.5, novelty: 4.1, reasoning_depth: 4.6, risk: 4.8, ambiguity: 2.5, context_dependency: 4.2 },
      risk_flags: ['auth'],
      confidence: 0.86,
      needs_repo_context: true,
    },
    baselineProfile: { tokIn: 31200, tokOut: 1450, tokCacheRead: 5600, tokCacheWrite: 0, tokThinking: 5200, latencyMs: 4900 },
    miaProfile: { tokIn: 24800, tokOut: 1320, tokCacheRead: 5200, tokCacheWrite: 0, tokThinking: 4600, latencyMs: 4550 },
    applyPatch: (dir) => {
      fs.writeFileSync(
        path.join(dir, 'src', 'keyRotation.ts'),
        `import crypto from 'node:crypto';
import { constantTimeEqual } from './hash.js';

export function signPayload(payload: string, secret: string): string {
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return \`\${payload}.\${sig}\`;
}

export function verifyRotatedPayload(signed: string, secrets: string[]): string | null {
  const dot = signed.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = signed.slice(0, dot);
  const sig = signed.slice(dot + 1);
  for (const secret of secrets) {
    const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
    if (constantTimeEqual(sig, expected)) {
      return payload;
    }
  }
  return null;
}
`,
        'utf8',
      );
    },
    verify: async (dir) => {
      const mod = await loadWorkspaceTsModule<{
        signPayload: (p: string, s: string) => string;
        verifyRotatedPayload: (signed: string, keys: string[]) => string | null;
      }>(dir, 'src/keyRotation.ts');
      const signedOld = mod.signPayload('{"sub":"u9"}', 'old-secret');
      assert.equal(mod.verifyRotatedPayload(signedOld, ['new-secret', 'old-secret']), '{"sub":"u9"}');
      assert.equal(mod.verifyRotatedPayload(signedOld, ['new-secret']), null);
    },
  },
];
