import type { MiaRequest } from '../canonical/types.js';

export class RedactionGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RedactionGuardError';
  }
}

export interface TriageWorkShape {
  format: 'anthropic' | 'openai';
  message_count: number;
  user_turns: number;
  assistant_turns: number;
  tool_count: number;
  has_tools: boolean;
  thinking_budget: number;
  estimated_chars: number;
  code_blocks_stripped: number;
  secrets_redacted: number;
  paths_redacted: number;
  intent_summary: string;
}

const FENCED_4_RE = /`{4,}[\s\S]*?`{4,}|~{4,}[\s\S]*?~{4,}/g;
const FENCED_CODE_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
const UNCLOSED_FENCE_RE = /(?:```|~~~)[\s\S]*$/g;
const XML_CODE_BLOCK_RE =
  /<(file|code|diff|tool_result|patch|source|context)[^>]*>[\s\S]*?<\/\1>/gi;
const INLINE_CODE_RE = /`[^`\n]+`/g;
const PEM_BLOCK_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;
const CONN_STRING_RE =
  /\b(?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|mssql):\/\/[^\s"']+/gi;
const SECRET_TOKEN_RE =
  /\b(?:sk-ant-[A-Za-z0-9_-]+|sk-proj-[A-Za-z0-9_-]+|sk-or-[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]{8,}|key-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{10,}|ghp_[A-Za-z0-9]{10,}|gsk_[A-Za-z0-9_-]{8,}|nvapi-[A-Za-z0-9_-]{8,}|xox[baprs]-[A-Za-z0-9-]+|AKIA[0-9A-Z]{16})\b/g;
const AUTH_KV_RE =
  /(?:Bearer\s+[A-Za-z0-9._-]+|(?:aws_secret_access_key|api[_-]?key|secret|password|token)\s*[:=]\s*[^\s,;]+)/gi;
const UNIX_PATH_RE = /(?:^|[\s(])((?:\/[A-Za-z0-9_.-]+)+\/?|[A-Za-z0-9_.-]+\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+)/g;
const WIN_PATH_RE = /[A-Za-z]:\\(?:[^\s\\/:*?"<>|]+\\)*[^\s\\/:*?"<>|]*/g;
const CODE_STATEMENT_LINE_RE =
  /^(\s{4,}|\t)|(^\s*(import|export|const|let|var|function|class|interface|type|def|async|return|SELECT|INSERT|UPDATE|DELETE|CREATE|FROM|WHERE)\b)|[{};]|=>/i;
const DIFF_LINE_RE = /^(diff --git|@@ .* @@|\+\+\+ |--- )/;

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  const parts: string[] = [];
  for (const block of content) {
    if (
      block &&
      typeof block === 'object' &&
      (block as { type?: unknown }).type === 'text' &&
      typeof (block as { text?: unknown }).text === 'string'
    ) {
      parts.push((block as { text: string }).text);
    }
  }
  return parts.join('\n');
}

function isToolResultOnlyContent(content: unknown): boolean {
  if (!Array.isArray(content) || content.length === 0) {
    return false;
  }
  return content.every(
    (b) =>
      b !== null &&
      typeof b === 'object' &&
      (b as { type?: unknown }).type === 'tool_result',
  );
}

export function redactText(raw: string): {
  sanitized: string;
  codeBlocksStripped: number;
  secretsRedacted: number;
  pathsRedacted: number;
} {
  let codeBlocksStripped = 0;
  let secretsRedacted = 0;
  let pathsRedacted = 0;

  let text = raw.replace(PEM_BLOCK_RE, () => {
    secretsRedacted += 1;
    return ' [REDACTED_PEM] ';
  });

  text = text.replace(CONN_STRING_RE, () => {
    secretsRedacted += 1;
    return ' [REDACTED_CONN] ';
  });

  text = text.replace(FENCED_4_RE, () => {
    codeBlocksStripped += 1;
    return ' ';
  });

  text = text.replace(FENCED_CODE_RE, () => {
    codeBlocksStripped += 1;
    return ' ';
  });

  text = text.replace(UNCLOSED_FENCE_RE, () => {
    codeBlocksStripped += 1;
    return ' ';
  });

  // Expand escaped newlines in JSON-embedded code strings so line-level code stripping catches them
  text = text.replace(/\\n/g, '\n');

  text = text.replace(XML_CODE_BLOCK_RE, () => {
    codeBlocksStripped += 1;
    return ' ';
  });

  text = text.replace(INLINE_CODE_RE, () => {
    codeBlocksStripped += 1;
    return ' ';
  });

  text = text.replace(SECRET_TOKEN_RE, () => {
    secretsRedacted += 1;
    return ' [REDACTED_SECRET] ';
  });

  text = text.replace(AUTH_KV_RE, () => {
    secretsRedacted += 1;
    return ' [REDACTED_AUTH] ';
  });

  text = text.replace(WIN_PATH_RE, () => {
    pathsRedacted += 1;
    return '<path>';
  });

  text = text.replace(UNIX_PATH_RE, (full, p1: string) => {
    pathsRedacted += 1;
    return full.replace(p1, '<path>');
  });

  const cleanLines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (DIFF_LINE_RE.test(line) || CODE_STATEMENT_LINE_RE.test(line)) {
      codeBlocksStripped += 1;
      continue;
    }
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      cleanLines.push(trimmed);
    }
  }

  return {
    sanitized: cleanLines.join(' ').replace(/\s+/g, ' ').trim().slice(0, 240),
    codeBlocksStripped,
    secretsRedacted,
    pathsRedacted,
  };
}

/**
 * MANDATORY before any outbound Stage 1 call (Invariant I5).
 * Extracts only the structural shape of work; strips all code, secrets, and file paths.
 */
export function redactRequestToShape(req: MiaRequest): TriageWorkShape {
  let userTurns = 0;
  let assistantTurns = 0;
  let lastHumanText = '';
  let totalChars = 0;
  let totalCodeStripped = 0;
  let totalSecretsRedacted = 0;
  let totalPathsRedacted = 0;

  if (typeof req.system === 'string') {
    totalChars += req.system.length;
  } else if (Array.isArray(req.system)) {
    totalChars += JSON.stringify(req.system).length;
  }

  for (const msg of req.messages) {
    const txt = extractMessageText(msg.content);
    totalChars += txt.length;

    if (msg.role === 'assistant') {
      assistantTurns += 1;
    } else if (msg.role === 'user' && !isToolResultOnlyContent(msg.content)) {
      userTurns += 1;
      if (txt.trim().length > 0) {
        lastHumanText = txt;
      }
      const scan = redactText(txt);
      totalCodeStripped += scan.codeBlocksStripped;
      totalSecretsRedacted += scan.secretsRedacted;
      totalPathsRedacted += scan.pathsRedacted;
    }
  }

  const finalScan = redactText(lastHumanText);

  return {
    format: req.format,
    message_count: req.messages.length,
    user_turns: userTurns,
    assistant_turns: assistantTurns,
    tool_count: req.tools.length,
    has_tools: req.tools.length > 0,
    thinking_budget: req.thinking.budget,
    estimated_chars: totalChars,
    code_blocks_stripped: totalCodeStripped,
    secrets_redacted: totalSecretsRedacted,
    paths_redacted: totalPathsRedacted,
    intent_summary: finalScan.sanitized,
  };
}

export function assertNoSecretsOrRawCode(
  serializedOutboundPayload: string,
  paidSecrets: Array<string | undefined> = [],
): void {
  for (const secret of paidSecrets) {
    if (secret && secret.trim().length > 0 && serializedOutboundPayload.includes(secret)) {
      throw new RedactionGuardError(
        'Paid credential detected in outbound Stage 1 triage payload',
      );
    }
  }

  if (
    serializedOutboundPayload.includes('```') ||
    serializedOutboundPayload.includes('~~~') ||
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(serializedOutboundPayload) ||
    serializedOutboundPayload.includes('diff --git')
  ) {
    throw new RedactionGuardError(
      'Raw source code or PEM marker detected in outbound Stage 1 triage payload',
    );
  }

  if (
    /\b(?:sk-ant-|sk-proj-|sk-or-|key-[A-Za-z0-9_-]{8,}|gsk_|nvapi-|AIza[0-9A-Za-z_-]{10,}|ghp_[A-Za-z0-9]{10,}|AKIA[0-9A-Z]{16})/.test(
      serializedOutboundPayload,
    ) ||
    /aws_secret_access_key\s*[:=]/i.test(serializedOutboundPayload) ||
    CONN_STRING_RE.test(serializedOutboundPayload)
  ) {
    CONN_STRING_RE.lastIndex = 0;
    throw new RedactionGuardError(
      'Secret token or connection string detected in outbound Stage 1 triage payload',
    );
  }
  CONN_STRING_RE.lastIndex = 0;
}
