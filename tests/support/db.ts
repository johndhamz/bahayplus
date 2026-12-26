import pg from "pg";

/**
 * Direct Postgres access for TEST SETUP ONLY (e.g. clearing simulated job-run keys).
 * Uses the local Supabase DB URL; never used by application code.
 */
export async function withDb<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    connectionString: process.env.SUPABASE_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54722/postgres",
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Forget simulated daily job runs so a test can exercise them deterministically. */
export async function clearJobRuns(runKeys: string[]): Promise<void> {
  await withDb((c) =>
    c.query("delete from private.job_runs where job_name = 'daily_bills' and run_key = any($1)", [runKeys]),
  );
}

/**
 * Pauses a pg_cron job for the duration of a test file and returns a function that resumes it.
 *
 * The local database runs the same scheduled jobs as production. A test that drives a job's work
 * by hand (enqueue, deliver, cancel) races the scheduled run whenever the two overlap, so such a
 * file pauses the job in `beforeAll` and resumes it in `afterAll`. Calling the job's function
 * directly still works while it is paused.
 */
export async function pauseScheduledJob(jobName: string): Promise<() => Promise<void>> {
  const setActive = (active: boolean) =>
    withDb(async (c) => {
      const { rowCount } = await c.query(
        "select cron.alter_job(jobid, active := $2) from cron.job where jobname = $1",
        [jobName, active],
      );
      if (rowCount !== 1) throw new Error(`Scheduled job not found: ${jobName}`);
    });
  await setActive(false);
  return () => setActive(true);
}
