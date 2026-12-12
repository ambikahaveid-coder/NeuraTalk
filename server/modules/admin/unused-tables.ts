/**
 * Four tables were created by early designs and never used by any code
 * (billing_anomalies, messaging_read_states, rate_limit_buckets, signaling_sessions).
 * They were removed from shared/schema.ts on 2026-12-12. At startup each one is dropped
 * ONLY if it is empty; if it has rows it is left alone and logged, so nothing is lost.
 */
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { logger } from "../../observability";

export const UNUSED_TABLES = ["billing_anomalies", "messaging_read_states", "rate_limit_buckets", "signaling_sessions"] as const;

export async function dropUnusedEmptyTables(): Promise<{ dropped: string[]; kept: string[] }> {
  const dropped: string[] = [], kept: string[] = [];
  for (const t of UNUSED_TABLES) {
    try {
      const exists = (await db.execute(sql`SELECT to_regclass(${`public.${t}`}) IS NOT NULL AS e`)) as unknown as { rows: Array<{ e: boolean }> };
      if (!exists.rows[0]?.e) continue;
      const any = (await db.execute(sql.raw(`SELECT 1 FROM "${t}" LIMIT 1`))) as unknown as { rows: unknown[] };
      if (any.rows.length) { kept.push(t); logger.warn("Schema", `unused table ${t} has rows: kept (check before dropping by hand)`); continue; }
      await db.execute(sql.raw(`DROP TABLE IF EXISTS "${t}"`));
      dropped.push(t);
    } catch (error) {
      logger.warn("Schema", `unused table ${t} not dropped: ${String(error)}`);
    }
  }
  if (dropped.length) logger.info("Schema", `dropped unused empty tables: ${dropped.join(", ")}`);
  return { dropped, kept };
}
