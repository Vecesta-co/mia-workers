import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export interface EventRow {
  request_id: string;
  ts: string;
  session_key: string | null;
  turn_key: string | null;
  client: string | null;
  mode: string | null;
  tier: string | null;
  escalations: number;
  thinker_model: string | null;
  coder_model: string | null;
  tok_in: number;
  tok_out: number;
  tok_cache_read: number;
  tok_cache_write: number;
  tok_thinking: number;
  cost_usd: number | null;
  would_have_cost?: number | null;
  latency_ms: number;
  triage_confidence: number | null;
  outcome: string;
  error: string | null;
}

export interface BenchRunRow {
  run_id: string;
  mode: 'baseline' | 'mia';
  driver: 'fixture' | 'live';
  repo_count: number;
  task_count: number;
  passed_count: number;
  total_cost_usd: number;
  wall_clock_ms: number;
  created_at: string;
}

export interface BenchTaskRow {
  id?: number;
  run_id: string;
  task_id: string;
  repo: string;
  mode: 'baseline' | 'mia';
  tier: string;
  model: string;
  passed: number;
  cost_usd: number;
  duration_ms: number;
  tok_in: number;
  tok_out: number;
  tok_cache_read: number;
  tok_cache_write: number;
  tok_thinking: number;
  escalations: number;
  error: string | null;
}

export class MeasurementLedger {
  private readonly db: Database.Database;
  private readonly stmtInsert: Database.Statement<
    [
      string,
      string,
      string | null,
      string | null,
      string | null,
      string | null,
      string | null,
      number,
      string | null,
      string | null,
      number,
      number,
      number,
      number,
      number,
      number | null,
      number | null,
      number,
      number | null,
      string,
      string | null,
    ]
  >;
  private readonly stmtUpdateShadowTriage: Database.Statement<
    [string | null, string | null, number | null, number | null, string]
  >;
  private readonly stmtSelectAll: Database.Statement<[], EventRow>;
  private readonly stmtInsertBenchRun: Database.Statement<
    [string, string, string, number, number, number, number, number, string]
  >;
  private readonly stmtInsertBenchTask: Database.Statement<
    [
      string,
      string,
      string,
      string,
      string,
      string,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      string | null,
    ]
  >;
  private readonly stmtSelectBenchRuns: Database.Statement<[], BenchRunRow>;
  private readonly stmtSelectBenchTasksAll: Database.Statement<[], BenchTaskRow>;
  private readonly stmtSelectBenchTasksByRun: Database.Statement<[string], BenchTaskRow>;

  constructor(dbPath = './data/mia-measurement.db') {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }

    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('busy_timeout = 5000');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        request_id TEXT PRIMARY KEY,
        ts TEXT NOT NULL,
        session_key TEXT,
        turn_key TEXT,
        client TEXT,
        mode TEXT,
        tier TEXT,
        escalations INTEGER NOT NULL,
        thinker_model TEXT,
        coder_model TEXT,
        tok_in INTEGER NOT NULL,
        tok_out INTEGER NOT NULL,
        tok_cache_read INTEGER NOT NULL,
        tok_cache_write INTEGER NOT NULL,
        tok_thinking INTEGER NOT NULL,
        cost_usd REAL,
        would_have_cost REAL,
        latency_ms INTEGER NOT NULL,
        triage_confidence REAL,
        outcome TEXT NOT NULL,
        error TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
      CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_key);

      CREATE TABLE IF NOT EXISTS bench_runs (
        run_id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        driver TEXT NOT NULL,
        repo_count INTEGER NOT NULL,
        task_count INTEGER NOT NULL,
        passed_count INTEGER NOT NULL,
        total_cost_usd REAL NOT NULL,
        wall_clock_ms INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bench_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        repo TEXT NOT NULL,
        mode TEXT NOT NULL,
        tier TEXT NOT NULL,
        model TEXT NOT NULL,
        passed INTEGER NOT NULL,
        cost_usd REAL NOT NULL,
        duration_ms INTEGER NOT NULL,
        tok_in INTEGER NOT NULL,
        tok_out INTEGER NOT NULL,
        tok_cache_read INTEGER NOT NULL,
        tok_cache_write INTEGER NOT NULL,
        tok_thinking INTEGER NOT NULL,
        escalations INTEGER NOT NULL,
        error TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_bench_runs_mode ON bench_runs(mode, created_at);
      CREATE INDEX IF NOT EXISTS idx_bench_tasks_run ON bench_tasks(run_id);
    `);

    const cols = this.db
      .prepare('PRAGMA table_info(events)')
      .all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'would_have_cost')) {
      this.db.exec('ALTER TABLE events ADD COLUMN would_have_cost REAL');
    }

    this.stmtInsert = this.db.prepare(`
      INSERT OR REPLACE INTO events (
        request_id, ts, session_key, turn_key, client, mode, tier, escalations,
        thinker_model, coder_model, tok_in, tok_out, tok_cache_read, tok_cache_write,
        tok_thinking, cost_usd, would_have_cost, latency_ms, triage_confidence, outcome, error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.stmtUpdateShadowTriage = this.db.prepare(`
      UPDATE events
      SET tier = ?, thinker_model = ?, would_have_cost = ?, triage_confidence = ?
      WHERE request_id = ?
    `);

    this.stmtSelectAll = this.db.prepare('SELECT * FROM events ORDER BY rowid DESC');

    this.stmtInsertBenchRun = this.db.prepare(`
      INSERT OR REPLACE INTO bench_runs (
        run_id, mode, driver, repo_count, task_count, passed_count,
        total_cost_usd, wall_clock_ms, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.stmtInsertBenchTask = this.db.prepare(`
      INSERT INTO bench_tasks (
        run_id, task_id, repo, mode, tier, model, passed, cost_usd, duration_ms,
        tok_in, tok_out, tok_cache_read, tok_cache_write, tok_thinking, escalations, error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.stmtSelectBenchRuns = this.db.prepare(
      'SELECT * FROM bench_runs ORDER BY rowid DESC',
    );
    this.stmtSelectBenchTasksAll = this.db.prepare(
      'SELECT * FROM bench_tasks ORDER BY id ASC',
    );
    this.stmtSelectBenchTasksByRun = this.db.prepare(
      'SELECT * FROM bench_tasks WHERE run_id = ? ORDER BY id ASC',
    );
  }

  recordEvent(event: EventRow): void {
    this.stmtInsert.run(
      event.request_id,
      event.ts,
      event.session_key ?? null,
      event.turn_key ?? null,
      event.client ?? null,
      event.mode ?? null,
      event.tier ?? null,
      event.escalations ?? 0,
      event.thinker_model ?? null,
      event.coder_model ?? null,
      event.tok_in ?? 0,
      event.tok_out ?? 0,
      event.tok_cache_read ?? 0,
      event.tok_cache_write ?? 0,
      event.tok_thinking ?? 0,
      event.cost_usd ?? null,
      event.would_have_cost ?? null,
      event.latency_ms ?? 0,
      event.triage_confidence ?? null,
      event.outcome ?? 'unknown',
      event.error ?? null,
    );
  }

  updateShadowTriage(
    requestId: string,
    tier: string | null,
    thinkerModel: string | null,
    wouldHaveCost: number | null,
    triageConfidence: number | null,
  ): void {
    this.stmtUpdateShadowTriage.run(
      tier,
      thinkerModel,
      wouldHaveCost,
      triageConfidence,
      requestId,
    );
  }

  getEvents(): EventRow[] {
    return this.stmtSelectAll.all();
  }

  getSpendTotals(sessionKey?: string | null, turnKey?: string | null): {
    turn: number;
    session: number;
    day: number;
  } {
    const dayPrefix = new Date().toISOString().slice(0, 10);
    const dayRow = this.db
      .prepare("SELECT COALESCE(SUM(cost_usd), 0) AS total FROM events WHERE ts LIKE ? || '%'")
      .get(dayPrefix) as { total: number };
    const sessionRow = sessionKey
      ? (this.db
          .prepare('SELECT COALESCE(SUM(cost_usd), 0) AS total FROM events WHERE session_key = ?')
          .get(sessionKey) as { total: number })
      : { total: 0 };
    const turnRow = turnKey
      ? (this.db
          .prepare('SELECT COALESCE(SUM(cost_usd), 0) AS total FROM events WHERE turn_key = ?')
          .get(turnKey) as { total: number })
      : { total: 0 };
    return {
      turn: Number(turnRow.total ?? 0),
      session: Number(sessionRow.total ?? 0),
      day: Number(dayRow.total ?? 0),
    };
  }

  recordBenchRun(run: BenchRunRow): void {
    this.stmtInsertBenchRun.run(
      run.run_id,
      run.mode,
      run.driver,
      run.repo_count,
      run.task_count,
      run.passed_count,
      run.total_cost_usd,
      run.wall_clock_ms,
      run.created_at,
    );
  }

  recordBenchTask(task: BenchTaskRow): void {
    this.stmtInsertBenchTask.run(
      task.run_id,
      task.task_id,
      task.repo,
      task.mode,
      task.tier,
      task.model,
      task.passed,
      task.cost_usd,
      task.duration_ms,
      task.tok_in,
      task.tok_out,
      task.tok_cache_read,
      task.tok_cache_write,
      task.tok_thinking,
      task.escalations,
      task.error ?? null,
    );
  }

  getBenchRuns(): BenchRunRow[] {
    return this.stmtSelectBenchRuns.all();
  }

  getBenchTasks(runId?: string): BenchTaskRow[] {
    if (runId) {
      return this.stmtSelectBenchTasksByRun.all(runId);
    }
    return this.stmtSelectBenchTasksAll.all();
  }

  close(): void {
    this.db.close();
  }
}
