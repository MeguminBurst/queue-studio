PRAGMA busy_timeout=5000;
PRAGMA foreign_keys=ON;
PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;

CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  concurrency INTEGER NOT NULL CHECK(concurrency BETWEEN 1 AND 8),
  paused INTEGER NOT NULL CHECK(paused IN (0,1)),
  seeded INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO settings(id,concurrency,paused) VALUES(1,3,0);

CREATE TABLE IF NOT EXISTS flows (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
  version INTEGER NOT NULL, updated INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
  steps INTEGER NOT NULL, rows INTEGER NOT NULL, types TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS revisions (
  flowId INTEGER NOT NULL REFERENCES flows(id), version INTEGER NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(flowId,version)
);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY, flowId INTEGER NOT NULL, version INTEGER NOT NULL, name TEXT NOT NULL,
  origin TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('queued','running','paused','succeeded','failed','cancelled')),
  priority INTEGER NOT NULL, created INTEGER NOT NULL, due INTEGER NOT NULL, started INTEGER, ended INTEGER,
  requestKey TEXT UNIQUE, fingerprint TEXT NOT NULL, total INTEGER NOT NULL,
  FOREIGN KEY(flowId,version) REFERENCES revisions(flowId,version)
);
CREATE TABLE IF NOT EXISTS jobs (
  runId INTEGER NOT NULL REFERENCES runs(id), id TEXT NOT NULL, position INTEGER NOT NULL, spec TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('waiting','ready','running','retry','succeeded','failed','skipped','cancelled')),
  attempt INTEGER NOT NULL DEFAULT 0, cycle INTEGER NOT NULL DEFAULT 1,
  available INTEGER NOT NULL, started INTEGER, ended INTEGER, worker TEXT, token TEXT,
  lease INTEGER, deadline INTEGER, error TEXT, count INTEGER, bypass INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(runId,id)
);
CREATE TABLE IF NOT EXISTS results (
  runId INTEGER NOT NULL, step TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(runId,step), FOREIGN KEY(runId,step) REFERENCES jobs(runId,id)
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, runId INTEGER REFERENCES runs(id),
  step TEXT, kind TEXT NOT NULL, message TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workers (
  name TEXT PRIMARY KEY, seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  flowId INTEGER NOT NULL, version INTEGER NOT NULL, name TEXT NOT NULL,
  seconds INTEGER NOT NULL, priority INTEGER NOT NULL, nextAt INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1, lastRun INTEGER REFERENCES runs(id), lastAt INTEGER,
  FOREIGN KEY(flowId,version) REFERENCES revisions(flowId,version)
);
CREATE INDEX IF NOT EXISTS due_schedules ON schedules(enabled,nextAt);
CREATE INDEX IF NOT EXISTS ready_jobs ON jobs(status,available,runId);
CREATE INDEX IF NOT EXISTS stale_jobs ON jobs(lease) WHERE status='running';
CREATE INDEX IF NOT EXISTS run_events ON events(runId,id);
CREATE INDEX IF NOT EXISTS run_states ON runs(status,id);
CREATE INDEX IF NOT EXISTS flow_runs ON runs(flowId,status,id);
CREATE UNIQUE INDEX IF NOT EXISTS job_tokens ON jobs(token) WHERE token IS NOT NULL;
PRAGMA user_version=1;
