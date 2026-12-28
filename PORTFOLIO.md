> **DRAFT — personalize before publishing.**

# Do AI Coding Assistants Waste Money on Easy Tasks?

Every time you ask an AI coding assistant to do a job, it does not make one LLM call. It makes dozens. It reads a file, checks a test, applies a tiny edit, runs the suite, and repeats. Most of those calls are mechanical. Yet by default, you pay frontier-model prices for all of them.

I built **MIA (Model Intelligence Arbitrage)** to test a simple hypothesis: if a free model scores the complexity of a new task once, and a deterministic router sends easy work to cheaper settings while saving deep reasoning for hard work, you should cut cost without losing correctness.

I did not expect the answer I actually got.

## Building the Router, Then Building the Instruments

MIA is a local routing proxy (`127.0.0.1:8787`) written in TypeScript with Hono and SQLite. Every coding CLI points at it instead of calling a provider directly. The architecture has two strict boundaries:

- **Data plane (hot path):** byte-faithful passthrough. It tees a copy for metadata and forwards the original upstream bytes without reserializing JSON, so tool-call IDs, fragmented JSON deltas, and prompt caches stay intact.
- **Control plane (cold path, new turns only):** redacts secrets and raw source code before calling a free triage model, which outputs six complexity scores (`0–5`)—never a tier. A pure, zero-I/O policy engine turns those scores into a tier, model slot, and reasoning budget.

Along the way I wrote conformance tests for byte fidelity, a 10,000-session LRU stress test, an adversarial redactor suite, a static zero-I/O gate on the policy engine, and a 1,000-turn chaos suite for escalation monotonicity. All 186 local tests passed.

None of that proved the thesis. Local tests only prove the code agrees with itself.

## The Discovery: Measurement Broke My Story Three Times

When I finally pointed MIA at live Groq traffic (`openai/gpt-oss-120b` and `openai/gpt-oss-20b`), my first benchmark numbers looked amazing—**62.7% savings**—and they were completely wrong.

1. **First-attempt vs. cost-to-completion:** That 62.7% figure ignored failures (`11/15` vs `15/15`). Once I added multi-turn escalation and summed *every* attempt, the savings shrank.
2. **Invalid control arm:** My baseline hit `max_tokens` during reasoning and triggered a diagnostic fallback patch on `15/15` tasks. A bug in my runner also skipped cost accounting when verification threw, cutting baseline's reported bill in half. I fixed both, split `format_ok` from `verify_ok`, and added strict grading so patched outputs could never masquerade as passes.
3. **Context confound:** Without repo context, baseline failed tasks it should have solved. Giving both arms equal context and tightening the output format instruction immediately brought baseline to `6/6` format-valid and `5/6 (83.3%)` strict pass—with zero `413`s, zero truncations, and zero fallback patches.

Only then did I have a valid control arm.

## The Honest Result — and the 15x Insight

At equal strict pass rate (`5/6 = 83.3%` on both arms, `n=6`, Groq `openai/gpt-oss-120b`), MIA **cost more** than just running the baseline at high effort:

- **Baseline:** `$0.03098`, `35.1s` (excl. throttle), `0` escalations
- **MIA (context on `big`/`biggest` only):** `$0.03604` (`+16.3%`), `42.5s` (`+21.0%`), `5` escalations

Breaking the bill apart explained why. Routing cut **initial execution cost by 70.4%** (`$0.00917` vs `$0.03098`), and triage was tiny (`$0.00105`). The killer was **escalation**: `$0.02582` (`71.6%` of MIA's entire spend). Withholding ~1,024 tokens of repo context (`$0.00034`) saved pennies upfront and triggered retries costing `~$0.00516` each—a **15× penalty**.

Calibration told a similarly grounded story. Across 88 checkpointed items on `openai/gpt-oss-20b`, model-judged exact agreement was `60.0%` (below the `80%` gate), even though within-one agreement was `90.9%` and zero `big`/`biggest` tasks were misclassified as `smallest`. Redaction held cleanly (`88/88`, zero leaks).

## Testing the Hypothesis

I tested the 15× context hypothesis directly by running the exact same 6 tasks once more with **one change**: attach repo context on every tier at execution time (still redacted from Stage 1 triage), keeping the effort ladder untouched.

Escalations dropped from `5` → `2` (all 5 passing tasks succeeded on attempt 1 with `0` escalations). Total `cost_to_completion` at equal `strict_pass=5/6` dropped from `$0.03604` to **`$0.01379`**—**55.5% lower cost than baseline (`$0.03098`)** and **48.2% faster upstream (`18.2s` vs `35.1s`)**, even with triage conservatively running on `120b`.

## What I Learned

A single-model `reasoning_effort` ladder on 6 tasks is not a universal proof across every repo and provider. What *was* proven is harder and more useful:

- **Instrument before optimizing.** Every time I trusted a convenient number, reality punished it.
- **The lever matters more than the label.** The real swing factor was never the triage model's bill—it was whether the first execution attempt had enough context to avoid escalating.
- **Honest defaults matter.** Because calibration exact agreement is `60.0%` and sample size is `n=6`, `shadow` mode remains the default—an evidence-based engineering decision, not a guess.
