-- Call language, kept separate from the chat language (users.preferred_language).
-- Nullable, no default, no backfill: existing rows stay exactly as they are.
-- NULL means "use the chat language when it is voice-ready" (server/call-language.ts).
-- The server also runs this statement at startup (server/index.ts, schema migrations).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "call_language" text;

-- Rollback (run only AFTER the previous app version is back in service;
-- older code never reads this column, so leaving it in place is also safe):
--   ALTER TABLE "users" DROP COLUMN IF EXISTS "call_language";
