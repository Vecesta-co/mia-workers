import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const results = [];

function check(id, name, fn) {
  try {
    const detail = fn();
    results.push({ id, name, pass: true, detail: detail || 'ok' });
    console.log(`[PASS] #${id} ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ id, name, pass: false, detail: msg });
    console.error(`[FAIL] #${id} ${name} — ${msg}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function walkTsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

check(1, 'package.json identity', () => {
  assert(pkg.name === 'mia-router', `expected name "mia-router", got "${pkg.name}"`);
  assert(pkg.bin?.mia === './dist/cli/index.js', `expected bin.mia "./dist/cli/index.js", got "${pkg.bin?.mia}"`);
  return 'name=mia-router, bin.mia=./dist/cli/index.js';
});

check(2, 'No out-of-stack dependencies', () => {
  const forbidden = [
    'react', 'react-dom', '@types/react', '@types/react-dom',
    'express', '@types/express', 'vite', '@vitejs/plugin-react',
    'tailwindcss', '@tailwindcss/vite', 'lucide-react', 'motion', '@google/genai',
  ];
  const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const found = forbidden.filter((d) => d in allDeps);
  assert(found.length === 0, `forbidden deps present: ${found.join(', ')}`);
  return '0 forbidden deps';
});

check(3, 'AI Studio template files absent', () => {
  const absent = [
    'server.ts', 'index.html', 'vite.config.ts', 'metadata.json',
    'bun.lock', 'src/App.tsx', 'src/main.tsx', 'src/index.css',
  ];
  const present = absent.filter((f) => fs.existsSync(path.join(root, f)));
  assert(present.length === 0, `template files still exist: ${present.join(', ')}`);
  return '8/8 template files removed';
});

check(4, 'Required repo files present', () => {
  const required = [
    'AGENTS.md', 'LICENSE', 'SECURITY.md', 'CONTRIBUTING.md',
    'CHANGELOG.md', 'STATUS.md', '.env.example',
  ];
  const missing = required.filter((f) => !fs.existsSync(path.join(root, f)));
  assert(missing.length === 0, `missing files: ${missing.join(', ')}`);
  const license = fs.readFileSync(path.join(root, 'LICENSE'), 'utf8');
  assert(license.includes('MIT License'), 'LICENSE is not MIT');
  return '7/7 required files present (MIT)';
});

check(5, '.env.example clean and aligned', () => {
  const envEx = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  assert(envEx.includes('8787'), 'missing port 8787');
  assert(envEx.includes('127.0.0.1'), 'missing host 127.0.0.1');
  assert(envEx.includes('1500'), 'missing triage timeout 1500');
  assert(!/LOW_MODEL|MID_MODEL|HIGH_MODEL/i.test(envEx), 'stale LOW/MID/HIGH vars present');
  return 'port=8787, host=127.0.0.1, timeout=1500, no LOW/MID/HIGH';
});

check(6, 'Cross-platform package.json scripts', () => {
  const scripts = pkg.scripts || {};
  for (const [k, v] of Object.entries(scripts)) {
    assert(!/\brm\s+-/.test(v), `script "${k}" contains "rm -"`);
    assert(!/\bexport\s+/.test(v), `script "${k}" contains "export "`);
  }
  assert(scripts.dev?.includes('src/cli/index.ts'), 'dev script must point to src/cli/index.ts');
  assert(scripts.start?.includes('dist/cli/index.js'), 'start script must point to dist/cli/index.js');
  assert(scripts.clean?.includes('rmSync'), 'clean script must use node fs.rmSync');
  return 'all scripts cross-platform';
});

check(7, 'tsconfig.json free of vite/client and DOM', () => {
  const tsc = JSON.parse(fs.readFileSync(path.join(root, 'tsconfig.json'), 'utf8'));
  const types = tsc.compilerOptions?.types || [];
  const lib = tsc.compilerOptions?.lib || [];
  assert(!types.includes('vite/client'), 'tsconfig types still includes vite/client');
  assert(!lib.some((l) => /^DOM/i.test(l)), 'tsconfig lib still includes DOM');
  return `types=[${types.join(',')}], lib=[${lib.join(',')}]`;
});

check(8, 'pricing.yaml covers all mia.config.example.yaml models', () => {
  const cfgYaml = fs.readFileSync(path.join(root, 'mia.config.example.yaml'), 'utf8');
  const pricingYaml = fs.readFileSync(path.join(root, 'pricing.yaml'), 'utf8');
  const modelMatches = [...cfgYaml.matchAll(/^[^\S\r\n]+(?:small|avg|big|trace|light|standard|deep|max):[^\S\r\n]+([A-Za-z0-9._:/-]+)/gm)]
    .map((m) => m[1])
    .filter((m) => !['small', 'avg', 'big', 'trace', 'light', 'standard', 'deep', 'max'].includes(m));
  const defMatch = cfgYaml.match(/^default_model:[^\S\r\n]+([A-Za-z0-9._:/-]+)/m);
  if (defMatch) modelMatches.push(defMatch[1]);
  const uniqueModels = [...new Set(modelMatches)];
  const missing = uniqueModels.filter((m) => !new RegExp(`^\\s+${m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:`, 'm').test(pricingYaml));
  assert(missing.length === 0, `missing from pricing.yaml: ${missing.join(', ')}`);
  return `${uniqueModels.length}/${uniqueModels.length} models covered`;
});

check(9, 'src/triage/ contains zero tier-band logic', () => {
  const triageFiles = walkTsFiles(path.join(root, 'src', 'triage'));
  for (const file of triageFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert(!/mapScoresToTier/.test(content), `mapScoresToTier found in ${path.relative(root, file)}`);
    assert(!/weighted\s*<\s*[0-9.]+/.test(content), `tier band threshold found in ${path.relative(root, file)}`);
    assert(!/'smallest'|'biggest'/.test(content), `tier name literal found in ${path.relative(root, file)}`);
  }
  return `${triageFiles.length} triage files clean`;
});

check(10, 'Ingress enforces loopback 127.0.0.1:8787', () => {
  const srv = fs.readFileSync(path.join(root, 'src', 'ingress', 'server.ts'), 'utf8');
  assert(srv.includes("INGRESS_HOST = '127.0.0.1'"), 'INGRESS_HOST not 127.0.0.1');
  assert(srv.includes('INGRESS_PORT = 8787'), 'INGRESS_PORT not 8787');
  assert(srv.includes('assertLoopbackHost'), 'missing assertLoopbackHost guard');
  return '127.0.0.1:8787 + assertLoopbackHost';
});

check(11, 'No unsanitized error/header/body logging in src/', () => {
  const srcFiles = walkTsFiles(path.join(root, 'src'));
  for (const file of srcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert(
      !/console\.\w+\([^)]*,\s*(?:err|error|asyncErr|ctxErr|ledgerErr)\s*\)/.test(content),
      `unsanitized error logged in ${path.relative(root, file)}`,
    );
  }
  return `${srcFiles.length} src files clean`;
});

check(12, 'Zero percentage-savings claims in docs', () => {
  const mdFiles = fs.readdirSync(root).filter((f) => f.endsWith('.md'));
  for (const f of mdFiles) {
    const content = fs.readFileSync(path.join(root, f), 'utf8');
    assert(!/56\.4%|%\s*saved|savings:\s*\d+/i.test(content), `unverified savings claim in ${f}`);
  }
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  const hasHonestNotice =
    /cost savings:\*{0,2}\s*not yet measured\./i.test(readme) ||
    /SOURCE:\s*live\s*\|\s*provider:/i.test(readme);
  assert(hasHonestNotice, 'README missing honest savings notice or SOURCE: live provenance banner');
  return `${mdFiles.length} root markdown files clean`;
});

check(13, 'tests/security.test.ts present with A4 assertions', () => {
  const secPath = path.join(root, 'tests', 'security.test.ts');
  assert(fs.existsSync(secPath), 'tests/security.test.ts missing');
  const sec = fs.readFileSync(secPath, 'utf8');
  assert(sec.includes('sk-ant-FAKE123'), 'missing sk-ant-FAKE123 test case');
  assert(sec.includes('authorization'), 'missing authorization header test case');
  return 'tests/security.test.ts verified';
});

check(14, 'pnpm-workspace.yaml allowBuilds includes better-sqlite3 and esbuild', () => {
  const wsPath = path.join(root, 'pnpm-workspace.yaml');
  assert(fs.existsSync(wsPath), 'pnpm-workspace.yaml missing');
  const ws = fs.readFileSync(wsPath, 'utf8');
  assert(/allowBuilds:\s*[\s\S]*better-sqlite3:\s*true/.test(ws), 'better-sqlite3: true missing in allowBuilds');
  assert(/allowBuilds:\s*[\s\S]*esbuild:\s*true/.test(ws), 'esbuild: true missing in allowBuilds');
  return 'allowBuilds covers better-sqlite3 and esbuild';
});

const failed = results.filter((r) => !r.pass);
console.log(`\nSummary: ${results.length - failed.length}/${results.length} checks passed.`);
if (failed.length > 0) {
  process.exit(1);
}
