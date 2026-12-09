import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const FORBIDDEN_IMPORTS = [
  'fs',
  'node:fs',
  'net',
  'node:net',
  'http',
  'node:http',
  'https',
  'node:https',
  'child_process',
  'node:child_process',
  'better-sqlite3',
  'hono',
];

const FORBIDDEN_CALLS: Array<{ label: string; regex: RegExp }> = [
  { label: 'Date.now', regex: /\bDate\.now\b/ },
  { label: 'performance.now', regex: /\bperformance\.now\b/ },
  { label: 'new Date', regex: /\bnew\s+Date\b/ },
  { label: 'Math.random', regex: /\bMath\.random\b/ },
  { label: 'fetch(', regex: /\bfetch\s*\(/ },
  { label: 'setTimeout', regex: /\bsetTimeout\b/ },
  { label: 'setInterval', regex: /\bsetInterval\b/ },
  { label: 'process.env', regex: /\bprocess\.env\b/ },
];

function listPolicyFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listPolicyFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('P5.B Invariant I7 Zero-I/O Static Gate (src/policy/)', () => {
  it('fails with file path and offending line if any file under src/policy/ uses I/O, network, clock, randomness, or process.env', () => {
    const policyDir = path.resolve(process.cwd(), 'src', 'policy');
    const files = listPolicyFiles(policyDir);
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];

    for (const file of files) {
      const rel = path.relative(process.cwd(), file);
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);

      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const lineNum = i + 1;

        for (const mod of FORBIDDEN_IMPORTS) {
          const escaped = mod.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const importRe = new RegExp(`(?:from\\s+['"]${escaped}['"]|require\\(\\s*['"]${escaped}['"]\\s*\\))`);
          if (importRe.test(line)) {
            violations.push(`${rel}:${lineNum} imports forbidden module "${mod}": ${line.trim()}`);
          }
        }

        for (const { label, regex } of FORBIDDEN_CALLS) {
          if (regex.test(line)) {
            violations.push(`${rel}:${lineNum} uses forbidden "${label}": ${line.trim()}`);
          }
        }
      }
    }

    expect(violations, violations.join('\n')).toEqual([]);
  });
});
