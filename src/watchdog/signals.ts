import type { MiaMessage } from '../canonical/types.js';

export interface TurnSignals {
  malformedToolCalls: number;
  sameFileEdits: number;
  consecutiveTestFailures: number;
  planComplete: boolean;
  isMechanical: boolean;
}

export function createInitialSignals(): TurnSignals {
  return {
    malformedToolCalls: 0,
    sameFileEdits: 0,
    consecutiveTestFailures: 0,
    planComplete: false,
    isMechanical: false,
  };
}

function extractMessageText(message: MiaMessage): string {
  if (typeof message.content === 'string') {
    return message.content;
  }
  if (Array.isArray(message.content)) {
    return message.content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const obj = part as { text?: unknown; content?: unknown };
          if (typeof obj.text === 'string') return obj.text;
          if (typeof obj.content === 'string') return obj.content;
          return JSON.stringify(part);
        }
        return '';
      })
      .join('\n');
  }
  return JSON.stringify(message.content ?? '');
}

export function detectMalformedToolCall(message: MiaMessage): boolean {
  if (message.role === 'assistant' && Array.isArray(message.content)) {
    for (const block of message.content) {
      if (
        block !== null &&
        typeof block === 'object' &&
        (block as { type?: string }).type === 'tool_use'
      ) {
        const toolUse = block as { name?: unknown; input?: unknown };
        if (!toolUse.name || typeof toolUse.name !== 'string') {
          return true;
        }
        if (toolUse.input === undefined || toolUse.input === null) {
          return true;
        }
        if (typeof toolUse.input === 'string') {
          if (toolUse.input.trim().length === 0) {
            return true;
          }
          try {
            const parsed = JSON.parse(toolUse.input);
            if (typeof parsed !== 'object' || parsed === null) {
              return true;
            }
          } catch {
            return true;
          }
        } else if (typeof toolUse.input !== 'object') {
          return true;
        }
      }
    }
  }

  if (message.role === 'tool' || message.role === 'user') {
    const lower = extractMessageText(message).toLowerCase();
    if (
      lower.includes('syntaxerror') ||
      lower.includes('malformed') ||
      lower.includes('invalid json') ||
      lower.includes('invalid arguments') ||
      lower.includes('tool_use_error')
    ) {
      return true;
    }
  }

  return false;
}

export function detectFileEditPath(message: MiaMessage): string | null {
  if (message.role === 'assistant' && Array.isArray(message.content)) {
    for (const block of message.content) {
      if (block !== null && typeof block === 'object') {
        const b = block as {
          name?: unknown;
          input?: Record<string, unknown>;
        };
        const name = typeof b.name === 'string' ? b.name.toLowerCase() : '';
        if (
          name.includes('edit') ||
          name.includes('write') ||
          name.includes('patch') ||
          name.includes('replace')
        ) {
          const inp = b.input;
          if (inp && typeof inp === 'object') {
            const candidate =
              inp.path ??
              inp.file_path ??
              inp.target_file ??
              inp.TargetFile ??
              inp.filename;
            if (typeof candidate === 'string' && candidate.trim() !== '') {
              return candidate.trim();
            }
          }
        }
      }
    }
  }
  return null;
}

export function detectTestFailure(message: MiaMessage): boolean {
  if (message.role === 'tool' || message.role === 'user') {
    const lower = extractMessageText(message).toLowerCase();
    if (
      lower.includes('test failed') ||
      lower.includes('vitest failed') ||
      lower.includes('jest failed') ||
      lower.includes('tests failed') ||
      lower.includes('exited with code 1') ||
      lower.includes('exit code 1') ||
      lower.includes('assertionerror')
    ) {
      return true;
    }
  }
  return false;
}

function detectTestPass(message: MiaMessage): boolean {
  if (message.role === 'tool' || message.role === 'user') {
    const lower = extractMessageText(message).toLowerCase();
    return (
      lower.includes('tests passed') ||
      lower.includes('test passed') ||
      lower.includes('0 failed') ||
      lower.includes('exited with code 0')
    );
  }
  return false;
}

export function extractTurnSignals(messages: readonly MiaMessage[]): TurnSignals {
  const signals = createInitialSignals();
  const fileEditCounts = new Map<string, number>();
  let consecutiveFailures = 0;

  for (const msg of messages) {
    if (detectMalformedToolCall(msg)) {
      signals.malformedToolCalls += 1;
    }

    const editPath = detectFileEditPath(msg);
    if (editPath) {
      const count = (fileEditCounts.get(editPath) ?? 0) + 1;
      fileEditCounts.set(editPath, count);
      if (count > signals.sameFileEdits) {
        signals.sameFileEdits = count;
      }
    }

    if (detectTestFailure(msg)) {
      consecutiveFailures += 1;
    } else if (detectTestPass(msg)) {
      consecutiveFailures = 0;
    }

    const lower = extractMessageText(msg).toLowerCase();
    if (lower.includes('plan_complete') || lower.includes('plan complete')) {
      signals.planComplete = true;
    }
    if (lower.includes('mechanical') || lower.includes('routine edit')) {
      signals.isMechanical = true;
    }
  }

  signals.consecutiveTestFailures = consecutiveFailures;
  return signals;
}
