import crypto from 'node:crypto';
import type { MiaMessage, MiaRequest } from '../canonical/types.js';

export type TurnClassification = 'NEW_TURN' | 'CONTINUATION';

export interface SessionKeyInput {
  clientId: string;
  system?: string | unknown[];
  messages: MiaMessage[];
}

export interface DerivedKeys {
  session_key: string;
  turn_key: string;
  classification: TurnClassification;
}

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function canonicalSerialize(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value === undefined || value === null) {
    return '';
  }
  return JSON.stringify(value);
}

export function isToolResultOnlyMessage(msg: MiaMessage): boolean {
  if (msg.role === 'tool') {
    return true;
  }
  if (msg.role !== 'user') {
    return false;
  }
  if (typeof msg.content === 'string') {
    return msg.content.trim().length === 0;
  }
  if (!Array.isArray(msg.content)) {
    return true;
  }
  if (msg.content.length === 0) {
    return true;
  }
  return msg.content.every(
    (block) =>
      block !== null &&
      typeof block === 'object' &&
      (block as { type?: unknown }).type === 'tool_result',
  );
}

export function isGenuineUserMessage(msg: MiaMessage): boolean {
  return msg.role === 'user' && !isToolResultOnlyMessage(msg);
}

export function classifyTurn(messages: readonly MiaMessage[]): TurnClassification {
  if (messages.length === 0) {
    return 'CONTINUATION';
  }
  if (messages.every((m) => m.role === 'system')) {
    return 'NEW_TURN';
  }
  const tail = messages[messages.length - 1];
  if (isGenuineUserMessage(tail)) {
    return 'NEW_TURN';
  }
  return 'CONTINUATION';
}

export function computeSessionKey(input: SessionKeyInput): string {
  const systemHash = sha256Hex(canonicalSerialize(input.system));
  const firstUserMsg = input.messages.find(isGenuineUserMessage);
  const firstUserMsgHash = sha256Hex(
    firstUserMsg ? canonicalSerialize(firstUserMsg.content) : '',
  );

  return sha256Hex(`${input.clientId}:${systemHash}:${firstUserMsgHash}`);
}

export function computeTurnKey(
  sessionKey: string,
  messages: readonly MiaMessage[],
): string {
  let lastGenuineUser: MiaMessage | undefined;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (isGenuineUserMessage(messages[i])) {
      lastGenuineUser = messages[i];
      break;
    }
  }

  const lastUserMsgHash = sha256Hex(
    lastGenuineUser ? canonicalSerialize(lastGenuineUser.content) : '',
  );

  return sha256Hex(`${sessionKey}:${lastUserMsgHash}`);
}

export function deriveSessionAndTurnKeys(
  clientId: string,
  req: Pick<MiaRequest, 'system' | 'messages'>,
): DerivedKeys {
  const session_key = computeSessionKey({
    clientId,
    system: req.system,
    messages: req.messages,
  });
  const turn_key = computeTurnKey(session_key, req.messages);
  const classification = classifyTurn(req.messages);

  return {
    session_key,
    turn_key,
    classification,
  };
}
