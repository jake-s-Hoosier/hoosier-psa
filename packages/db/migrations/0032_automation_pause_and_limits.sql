-- 0032: an admin "pause all" for automation and an optional per-workflow daily run limit.
--
-- paused: while true the engine plans nothing, runs nothing and hands out no sequence steps. Events keep
--   waiting (they are not marked processed) and due steps stay due, so un-pausing picks up where it left off.
-- max_runs_per_day: when set, a workflow starts at most this many runs in any rolling 24 hours; events that
--   arrive over the limit are marked processed without a run and counted in the tick result.

ALTER TABLE automation.setting ADD COLUMN paused boolean NOT NULL DEFAULT false;

ALTER TABLE automation.workflow
  ADD COLUMN max_runs_per_day int CHECK (max_runs_per_day IS NULL OR max_runs_per_day BETWEEN 1 AND 100000);
