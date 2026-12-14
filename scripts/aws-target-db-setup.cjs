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
  } finally {
    await pool.end();
  }
}

setupApplicationRole().catch((error) => {
  console.error("Failed to provision the least-privilege application database role:", error);
  process.exitCode = 1;
});
