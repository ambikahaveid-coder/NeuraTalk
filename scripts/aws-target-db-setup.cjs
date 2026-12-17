const { Pool } = require("pg");

const databaseUrl = process.env.DATABASE_URL;
const appUser = process.env.APP_DATABASE_USER;
const appPassword = process.env.APP_DATABASE_PASSWORD;

if (!databaseUrl || !appUser || !appPassword) {
  throw new Error("DATABASE_URL, APP_DATABASE_USER and APP_DATABASE_PASSWORD are required for database setup.");
}
if (!/^[a-z][a-z0-9_]{0,62}$/.test(appUser)) {
  throw new Error("APP_DATABASE_USER contains unsupported characters.");
}
if (!/^[A-Za-z0-9]{32,64}$/.test(appPassword)) {
  throw new Error("APP_DATABASE_PASSWORD must be a generated 32-64 character alphanumeric secret.");
}

const adminUser = new URL(databaseUrl).username;
if (!/^[a-z][a-z0-9_]{0,62}$/.test(adminUser)) {
  throw new Error("The migration DATABASE_URL has an unsupported database username.");
}

const pool = new Pool({ connectionString: databaseUrl });

// `--is-fresh`: exit 0 when the database has no schema yet (so `drizzle-kit
// push` should create it), 3 otherwise. After the first deploy the server
// itself adds tables/columns at startup; running drizzle-kit push again would
// try to drop those runtime-created tables, so it must only run once.
if (process.argv.includes("--is-fresh")) {
  pool
    .query("SELECT to_regclass('public.users') IS NOT NULL AS has_schema")
    .then(({ rows }) => {
      console.log(rows[0].has_schema ? "Schema exists: skipping drizzle-kit push." : "Fresh database: running drizzle-kit push.");
      process.exitCode = rows[0].has_schema ? 3 : 0;
    })
    .catch((error) => {
      console.error("Fresh-database check failed:", error);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
  return;
}

async function setupApplicationRole() {
  try {
    const role = await pool.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [appUser]);
    if (role.rowCount === 0) {
      await pool.query(`CREATE ROLE "${appUser}" LOGIN PASSWORD '${appPassword}'`);
    } else {
      await pool.query(`ALTER ROLE "${appUser}" LOGIN PASSWORD '${appPassword}'`);
    }

    await pool.query(`GRANT CONNECT ON DATABASE neuratalk TO "${appUser}"`);
    await pool.query(`GRANT USAGE ON SCHEMA public TO "${appUser}"`);
    await pool.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${appUser}"`,
    );
    await pool.query(
      `GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO "${appUser}"`,
    );
    await pool.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE "${adminUser}" IN SCHEMA public ` +
        `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${appUser}"`,
    );
    await pool.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE "${adminUser}" IN SCHEMA public ` +
        `GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO "${appUser}"`,
    );

    // The server creates ~75 feature tables and adds columns at startup
    // (CREATE TABLE IF NOT EXISTS / ALTER TABLE ... ADD COLUMN IF NOT EXISTS),
    // so the app role must be able to create objects and must own the
    // tables it alters. The admin role is made a member of the app role so
    // later schema migrations can still alter those tables.
    await pool.query(`GRANT "${appUser}" TO "${adminUser}"`).catch((error) => {
      if (!/already a member/i.test(String(error && error.message))) throw error;
    });
    await pool.query(`GRANT CREATE ON SCHEMA public TO "${appUser}"`);
    const owned = await pool.query(
      `SELECT format('ALTER %s %I.%I OWNER TO %I',
                     CASE c.relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'TABLE' END,
                     n.nspname, c.relname, $1::text) AS stmt
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m')
          AND pg_get_userbyid(c.relowner) <> $1`,
      [appUser],
    );
    for (const { stmt } of owned.rows) await pool.query(stmt);
    // Sequences owned by a table column follow the table; move the rest.
    const seqs = await pool.query(
      `SELECT format('ALTER SEQUENCE %I.%I OWNER TO %I', n.nspname, c.relname, $1::text) AS stmt
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'S' AND pg_get_userbyid(c.relowner) <> $1
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype IN ('a','i'))`,
      [appUser],
    );
    for (const { stmt } of seqs.rows) await pool.query(stmt);
    console.log(`App role owns ${owned.rowCount} relations and ${seqs.rowCount} standalone sequences.`);
  } finally {
    await pool.end();
  }
}

setupApplicationRole().catch((error) => {
  console.error("Failed to provision the least-privilege application database role:", error);
  process.exitCode = 1;
});
