import type { TriageWorkShape } from './redact.js';

export interface TriagePromptMessage {
  role: 'system' | 'user';
  content: string;
}

const STAGE1_SYSTEM_PROMPT = [
  'You are a task-complexity scorer for a coding proxy.',
  'You receive ONLY the structural shape of a task (no source code).',
  'Score the task across 6 dimensions from 0 to 5:',
  '- scope (0=single line/fact, 5=repo-wide architecture)',
  '- novelty (0=routine boilerplate, 5=novel algorithm/design)',
  '- reasoning_depth (0=trivial lookup, 5=deep multi-step deduction)',
  '- risk (0=read-only/safe, 5=security/data-loss/production critical)',
  '- ambiguity (0=fully specified, 5=underspecified/exploratory)',
  '- context_dependency (0=self-contained, 5=requires broad repository context)',
  'Do NOT output a tier.',
  'Return ONLY strict JSON matching:',
  '{"elaboration":"short rationale","scores":{"scope":0,"novelty":0,"reasoning_depth":0,"risk":0,"ambiguity":0,"context_dependency":0},"risk_flags":[],"confidence":0.85,"needs_repo_context":false}',
].join('\n');

export function buildTriageMessages(shape: TriageWorkShape): TriagePromptMessage[] {
  return [
    {
      role: 'system',
      content: STAGE1_SYSTEM_PROMPT,
    },
    {
      role: 'user',
      content: JSON.stringify(shape),
    },
  ];
}
