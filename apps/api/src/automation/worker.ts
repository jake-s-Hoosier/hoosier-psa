import type pg from "pg";
import type { PollLog } from "../mail/poller.js";
import { processEvents, runDueSteps } from "./engine.js";
import { runDueEnrollments } from "./sequences.js";

/**
 * Runs the automation engine on a timer: plan runs for new events, then run the steps that are due.
 * Only started when AUTOMATION_WORKER_ENABLED is set; what a workflow may really do is still decided by its
 * own switches (disabled by default, dry run by default, external actions always blocked).
 */
export function startAutomationWorker(pool: pg.Pool, intervalMs: number, log: PollLog): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const planned = await processEvents(pool);
      const executed = await runDueSteps(pool, {});
      const sequences = await runDueEnrollments(pool);
      if (
        planned.runsCreated ||
        Object.values(executed).some((n) => n > 0) ||
        sequences.handed ||
        sequences.completed
      ) {
        log.info({ planned, executed, sequences }, "automation tick");
      }
    } catch (err) {
      log.error(
        { err: err instanceof Error ? err.message : String(err) },
        "automation tick failed",
      );
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  void tick();
  return () => clearInterval(timer);
}
