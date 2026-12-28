import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TIERS } from '../src/canonical/types.js';
import { loadReviewedDataset, runCalibrateCli } from '../src/cli/calibrate.js';

describe('L2 Calibration Harness & Draft Dataset Gate', () => {
  const tempDirs: string[] = [];

  function makeTmp(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-calib-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('prompts.draft.json has 90 balanced items (18 per tier, 54 dev / 36 holdout)', () => {
    const draftPath = path.resolve(process.cwd(), 'calibration/prompts.draft.json');
    const draft = JSON.parse(fs.readFileSync(draftPath, 'utf8')) as {
      items: Array<{ id: string; split: string; expected_tier: string; rationale: string }>;
    };
    expect(draft.items).toHaveLength(90);
    expect(draft.items.filter((i) => i.split === 'dev')).toHaveLength(54);
    expect(draft.items.filter((i) => i.split === 'holdout')).toHaveLength(36);
    for (const tier of TIERS) {
      expect(draft.items.filter((i) => i.expected_tier === tier)).toHaveLength(18);
    }
  });

  it('refuses to run without calibration/labels.reviewed.json or without reviewed_by/reviewed_at', async () => {
    const tmp = makeTmp();
    const missing = loadReviewedDataset(path.join(tmp, 'does-not-exist.json'));
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error).toContain('Human review is required');
    }

    const unreviewed = path.join(tmp, 'unreviewed.json');
    fs.writeFileSync(unreviewed, JSON.stringify({ items: [{ id: '1', split: 'dev', prompt: 'hi', expected_tier: 'smallest', rationale: 'r', risk_flags: [], needs_repo_context: false }] }));
    const res = loadReviewedDataset(unreviewed);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('reviewed_by');
    }
  });

  it('computes confusion matrix and metrics cleanly with mocked fetch', async () => {
    const tmp = makeTmp();
    const input = path.join(tmp, 'labels.reviewed.json');
    const output = path.join(tmp, 'results.json');
    fs.writeFileSync(
      input,
      JSON.stringify({
        reviewed_by: 'pm-test',
        reviewed_at: '2026-12-18T10:00:00Z',
        items: [
          { id: 't1', split: 'dev', prompt: 'Fix typo in README', expected_tier: 'smallest', rationale: 'tiny', risk_flags: [], needs_repo_context: false },
          { id: 't2', split: 'holdout', prompt: 'Add JWT auth middleware', expected_tier: 'big', rationale: 'auth', risk_flags: ['auth'], needs_repo_context: true },
        ],
      }),
    );

    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await runCalibrateCli(
      {
        input,
        output,
        delayMs: 0,
        fetchFn: async (_url, init) => {
          const body = String(init?.body ?? '');
          const isAuth = body.toLowerCase().includes('jwt');
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      elaboration: isAuth ? 'Auth middleware' : 'Typo fix',
                      scores: isAuth
                        ? { scope: 3, novelty: 3, reasoning_depth: 3, risk: 4, ambiguity: 1, context_dependency: 3 }
                        : { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
                      risk_flags: isAuth ? ['auth'] : [],
                      confidence: 0.95,
                      needs_repo_context: isAuth,
                    }),
                  },
                },
              ],
            }),
            { status: 200 },
          );
        },
      },
      { stdout: (l) => stdout.push(l), stderr: (l) => stderr.push(l) },
    );

    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout.join('\n')).toContain('## Confusion Matrix');
    expect(stdout.join('\n')).toContain('**Overall Agreement (n=2)**: 100.0%');
    expect(stdout.join('\n')).toContain('Override-Fired Subset');
    expect(stdout.join('\n')).toContain('Model-Judged Subset');
    expect(fs.existsSync(output)).toBe(true);
  });

  it('persists JSONL checkpoints per item in finally and --resume skips completed items', async () => {
    const tmp = makeTmp();
    const input = path.join(tmp, 'labels.reviewed.json');
    const output = path.join(tmp, 'results.json');
    const jsonl = path.join(tmp, 'results.jsonl');
    fs.writeFileSync(
      input,
      JSON.stringify({
        reviewed_by: 'pm-test',
        reviewed_at: '2026-12-28T10:00:00Z',
        items: [
          { id: 'c1', split: 'dev', prompt: 'Fix typo', expected_tier: 'smallest', rationale: 'tiny', risk_flags: [], needs_repo_context: false },
          { id: 'c2', split: 'dev', prompt: 'Add JWT auth', expected_tier: 'big', rationale: 'auth', risk_flags: ['auth'], needs_repo_context: true },
          { id: 'c3', split: 'dev', prompt: 'Rename variable', expected_tier: 'smallest', rationale: 'tiny', risk_flags: [], needs_repo_context: false },
        ],
      }),
    );

    const makeOk = (isAuth: boolean) =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  elaboration: isAuth ? 'Auth' : 'Tiny',
                  scores: isAuth
                    ? { scope: 3, novelty: 3, reasoning_depth: 3, risk: 4, ambiguity: 1, context_dependency: 3 }
                    : { scope: 0, novelty: 0, reasoning_depth: 0, risk: 0, ambiguity: 0, context_dependency: 0 },
                  risk_flags: isAuth ? ['auth'] : [],
                  confidence: 0.95,
                  needs_repo_context: isAuth,
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );

    // Run 1: fail mid-item on c2 (simulating sudden abort after c1 persisted)
    let callsRun1 = 0;
    const origAppend = fs.appendFileSync;
    const mockAppend: typeof fs.appendFileSync = (p, data, enc) => {
      origAppend(p, data, enc);
      if (String(data).includes('"id":"c1"')) {
        throw new Error('simulated crash after c1');
      }
    };
    const spy = vi.spyOn(fs, 'appendFileSync').mockImplementation(mockAppend);
    try {
      await expect(
        runCalibrateCli(
          {
            input,
            output,
            jsonlPath: jsonl,
            delayMs: 0,
            fetchFn: async (_url, init) => {
              callsRun1 += 1;
              return makeOk(String(init?.body ?? '').toLowerCase().includes('jwt'));
            },
          },
          { stdout: () => {}, stderr: () => {} },
        ),
      ).rejects.toThrow('simulated crash after c1');
    } finally {
      spy.mockRestore();
    }

    // c1 MUST survive on disk in JSONL even though the run crashed in finally
    expect(callsRun1).toBe(1);
    const savedLines = fs.readFileSync(jsonl, 'utf8').trim().split('\n');
    expect(savedLines).toHaveLength(1);
    expect(JSON.parse(savedLines[0]).id).toBe('c1');

    // Run 2: --resume skips c1 and completes c2 + c3 only (2 fetch calls)
    let callsRun2 = 0;
    const code2 = await runCalibrateCli(
      {
        input,
        output,
        jsonlPath: jsonl,
        resume: true,
        delayMs: 0,
        fetchFn: async (_url, init) => {
          callsRun2 += 1;
          return makeOk(String(init?.body ?? '').toLowerCase().includes('jwt'));
        },
      },
      { stdout: () => {}, stderr: () => {} },
    );
    expect(code2).toBe(0);
    expect(callsRun2).toBe(2);
    const finalJson = JSON.parse(fs.readFileSync(output, 'utf8')) as { results: Array<{ id: string }> };
    expect(finalJson.results.map((r) => r.id)).toEqual(['c1', 'c2', 'c3']);
  });
});
