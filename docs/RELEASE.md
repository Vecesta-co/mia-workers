# Mia Workers v1.0.0-measured

**Model Intelligence Arbitrage — The right model for the right task. Measured honestly.**

First public release of **Mia Workers** (distributed via npm as `mia-router`). This release is documentation- and package-oriented (no binary installer assets).

## What Is Included

- Two-stage local routing proxy (`127.0.0.1:8787`) for Anthropic and OpenAI wire formats with byte-faithful passthrough (Invariant I2).
- Stage 1 free triage (`Groq` / `OpenRouter` / `NVIDIA NIM`) with mandatory redaction and `assertNoSecretsOrRawCode` guard (Invariant I5).
- Pure zero-I/O Stage 2 policy engine (`src/policy/resolve.ts`, Invariant I7).
- Session stickiness (10k LRU + 30-min TTL, Invariants I3/I4), monotonic watchdog escalation (max 2/turn, Invariant I8), hard USD budgets (`I6` over `I1`).
- Context providers (builtin regex/BM25-like + Graphify plugin fallback contract) with MIA-owned token recounting and `UNTRUSTED DATA` wrapping.
- SQLite ledger (WAL mode), `mia report`, `mia bench`, `mia calibrate` (94-item dataset, JSONL checkpointing, `--resume`), `mia init`, and `mia doctor`.

## Measured Results (Honest)

On Groq `openai/gpt-oss-120b`, `n=6`, `1` repo (`v1.0.0-measured`, context on `big`/`biggest` only):
- `baseline`: `5/6 (83.3%)` strict pass, `$0.03098`, `35.1s` (excl. throttle)
- `mia`: `5/6 (83.3%)` strict pass, `$0.03604` (**+16.3% cost**), `42.5s` (**+21.0% latency**), `5` escalations (`$0.02582`)
- Initial execution cost dropped **70.4%** (`$0.00917` vs `$0.03098`), but withholding `$0.00034` of repo context triggered `$0.00516` escalations — a **15× bad trade**.
- Follow-up `--context-all-tiers` run (`FINAL_EVIDENCE.md`): `5/6` strict pass, `$0.01379`, `18.2s`, `2` escalations.
- Calibration (`openai/gpt-oss-20b`, `n=88/94` checkpointed): `60.0%` model-judged exact (`n=50`), `90.9%` within-one, `21.6%` fallback, `88/88` I5 clean.

**Enforce mode is experimental; `shadow` is the default.**

## Quick Start

```bash
npx mia-router init
mia doctor
mia start
```

- **Live site & documentation:** https://Vecesta-co.github.io/mia-workers/
- **Full evidence:** [CLOSE_EVIDENCE.md](https://github.com/Vecesta-co/mia-workers/blob/main/CLOSE_EVIDENCE.md) and [FINAL_EVIDENCE.md](https://github.com/Vecesta-co/mia-workers/blob/main/FINAL_EVIDENCE.md)
- **Known limitations:** [STATUS.md](https://github.com/Vecesta-co/mia-workers/blob/main/STATUS.md)

*By Vansh Dhawan · Founder, Vecesta.co · MIT License*
