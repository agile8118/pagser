/**
 * Applies the SQL files in ./migrations (in name order) that haven't been applied yet.
 * Each file runs in its own transaction and is recorded in the schema_migrations table.
 *
 *   yarn migrate
 */
import fs from "fs";
import path from "path";
import { pool } from "./index.js";

const migrationsDir = new URL("./migrations/", import.meta.url).pathname;

async function migrate() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
    )
  `);

  const applied = new Set(
    (await pool.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name),
  );
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();

  for (const file of files) {
    if (applied.has(file)) continue;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // If a table is busy (e.g. dbvault's pg_dump is reading it), give up after 10s instead of
      // queueing every app query behind this migration. Nothing is applied; just run it again.
      await client.query("SET LOCAL lock_timeout = '10s'");
      await client.query(fs.readFileSync(path.join(migrationsDir, file), "utf8"));
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
      await client.query("COMMIT");
      console.log(`[migrate] applied ${file}`);
    } catch (e) {
      await client.query("ROLLBACK");
      console.error(`[migrate] ${file} failed, nothing from it was applied:\n`, e);
      process.exitCode = 1;
      return;
    } finally {
      client.release();
    }
  }
  console.log("[migrate] database is up to date");
}

await migrate();
await pool.end();
