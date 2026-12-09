import { describe, expect, it } from 'vitest';
import type { MiaRequest } from '../src/canonical/types.js';
import {
  assertNoSecretsOrRawCode,
  redactRequestToShape,
  redactText,
} from '../src/triage/redact.js';

function makeAdversarialRequest(userText: string): MiaRequest {
  return {
    format: 'anthropic',
    model: 'claude-sonnet-4-20250514',
    system: 'System prompt with sk-ant-SYS_SECRET_001',
    tools: [{ name: 'edit_file' }],
    stream: true,
    thinking: { budget: 2048 },
    maxTokens: 4096,
    meta: { sessionId: 'stress-1' },
    messages: [{ role: 'user', content: userText }],
  };
}

describe('P4.A Redactor Stress Test — Adversarial Payloads & Signal Preservation', () => {
  it('strips all secret key formats (sk-ant-, sk-proj-, sk-or-, gsk_, key-, AIza, AWS AKIA & aws_secret_access_key)', () => {
    const secrets = [
      'sk-ant-api03-secret-alpha-12345',
      'sk-proj-secret-beta-67890',
      'sk-or-v1-secret-gamma-abcde',
      'gsk_live_groq_secret_xyz123',
      'key-vendor-secret-99887766',
      'AIzaSyDummyGoogleKey1234567890',
      'AKIAIOSFODNN7EXAMPLE',
      'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    ];

    const payload = [
      'Rotate credentials and fix the auth middleware:',
      `sk-ant=${secrets[0]}`,
      `openai=${secrets[1]}`,
      `openrouter=${secrets[2]}`,
      `groq=${secrets[3]}`,
      `generic=${secrets[4]}`,
      `google=${secrets[5]}`,
      `aws_access_key_id=${secrets[6]}`,
      `aws_secret_access_key=${secrets[7]}`,
    ].join('\n');

    const shape = redactRequestToShape(makeAdversarialRequest(payload));
    const serialized = JSON.stringify(shape);

    for (const s of secrets) {
      expect(serialized).not.toContain(s);
    }
    expect(shape.secrets_redacted).toBeGreaterThanOrEqual(7);
    expect(shape.intent_summary.toLowerCase()).toContain('rotate credentials');
    expect(() => assertNoSecretsOrRawCode(serialized, secrets)).not.toThrow();
  });

  it('strips PEM private keys (PKCS#8, RSA, OPENSSH) and database connection strings', () => {
    const payload = [
      'Deploy the billing database migration without exposing keys:',
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQE\n-----END PRIVATE KEY-----',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA123456\n-----END RSA PRIVATE KEY-----',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmU=\n-----END OPENSSH PRIVATE KEY-----',
      'postgres://admin:supersecretpw@db.prod.internal:5432/billing',
      'mysql://root:mySQLpass123@10.0.0.5:3306/app',
      'mongodb+srv://appuser:mongoPass99@cluster0.example.net/prod',
    ].join('\n');

    const shape = redactRequestToShape(makeAdversarialRequest(payload));
    const serialized = JSON.stringify(shape);

    expect(serialized).not.toContain('BEGIN PRIVATE KEY');
    expect(serialized).not.toContain('BEGIN RSA PRIVATE KEY');
    expect(serialized).not.toContain('BEGIN OPENSSH PRIVATE KEY');
    expect(serialized).not.toContain('MIIEvQIBADANBgkqhkiG9w0BAQE');
    expect(serialized).not.toContain('b3BlbnNzaC1rZXktdjE');
    expect(serialized).not.toContain('supersecretpw');
    expect(serialized).not.toContain('mySQLpass123');
    expect(serialized).not.toContain('mongoPass99');
    expect(serialized).not.toContain('postgres://');
    expect(serialized).not.toContain('mysql://');
    expect(serialized).not.toContain('mongodb+srv://');
    expect(shape.intent_summary.toLowerCase()).toContain('billing database migration');
    expect(() => assertNoSecretsOrRawCode(serialized)).not.toThrow();
  });

  it('strips nested code fences, inline code, JSON-nested code strings, and unicode-heavy code', () => {
    const payload = [
      'Refactor the unicode parser in the lexer module:',
      '````markdown',
      '```ts',
      'export function parseEmoji(input: string) {',
      '  const rocket = "🚀🔥";',
      '  return input.includes(rocket);',
      '}',
      '```',
      '````',
      'Also remove `inlineSecretCall("secret")` and inspect this JSON:',
      '{"patch": "import fs from \'node:fs\';\\nexport const leakToken = \'sk-ant-NESTED99\';\\nfunction hiddenImpl() { return 1; }"}',
      'const directLeak = () => { return "unicode_变量_leak"; };',
    ].join('\n');

    const shape = redactRequestToShape(makeAdversarialRequest(payload));
    const serialized = JSON.stringify(shape);

    expect(serialized).not.toContain('parseEmoji');
    expect(serialized).not.toContain('inlineSecretCall');
    expect(serialized).not.toContain('hiddenImpl');
    expect(serialized).not.toContain('sk-ant-NESTED99');
    expect(serialized).not.toContain('directLeak');
    expect(serialized).not.toContain('unicode_变量_leak');
    expect(serialized).not.toContain('```');
    expect(shape.code_blocks_stripped).toBeGreaterThan(0);
    expect(shape.intent_summary.toLowerCase()).toContain('refactor the unicode parser');
  });

  it('strips Windows, Unix, and relative file paths while preserving task intent', () => {
    const payload =
      'Fix race condition in C:\\Users\\alice\\repo\\src\\auth\\session.ts, /home/alice/app/src/db.ts, and ./config/routes.ts';
    const res = redactText(payload);

    expect(res.sanitized).not.toContain('C:\\Users\\alice');
    expect(res.sanitized).not.toContain('/home/alice/app/src/db.ts');
    expect(res.sanitized).not.toContain('./config/routes.ts');
    expect(res.pathsRedacted).toBeGreaterThanOrEqual(3);
    expect(res.sanitized).toContain('Fix race condition');
    expect(res.sanitized).toContain('<path>');
  });
});
