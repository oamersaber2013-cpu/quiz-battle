-- Supabase-hosted availability check for the live game. Times are UTC.
-- The leaderboard queries completed games in PostgreSQL. Its response is
-- inspected in memory. Cron stores only the outcome and timing of the check.
CREATE SCHEMA IF NOT EXISTS sword_monitor;
REVOKE ALL ON SCHEMA sword_monitor FROM PUBLIC, anon, authenticated;
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS http WITH SCHEMA sword_monitor;

CREATE OR REPLACE FUNCTION sword_monitor.check_game_database()
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, sword_monitor
AS $check$
DECLARE
  probe sword_monitor.http_request := (
    'GET',
    'https://saif-almaarifa-api.onrender.com/api/games/leaderboard/global',
    ARRAY[
      sword_monitor.http_header('Accept', 'application/json'),
      sword_monitor.http_header('Cache-Control', 'no-cache'),
      sword_monitor.http_header('User-Agent', 'SwordOfKnowledge-Availability/1.0')
    ], NULL, NULL
  )::sword_monitor.http_request;
  reply sword_monitor.http_response;
BEGIN
  -- Cron uses a dedicated connection for each execution.
  PERFORM sword_monitor.http_set_curlopt('CURLOPT_TIMEOUT_MS', '90000');
  FOR attempt IN 1..3 LOOP
    BEGIN
      SELECT * INTO STRICT reply FROM sword_monitor.http(probe);
      IF reply.status = 200 AND reply.content_type LIKE 'application/json%' THEN
        IF jsonb_typeof(reply.content::jsonb) = 'array' THEN
          RETURN;
        END IF;
      END IF;
      RAISE EXCEPTION 'Leaderboard readiness check failed (HTTP %)', reply.status;
    EXCEPTION WHEN OTHERS THEN
      IF attempt = 3 THEN RAISE; END IF;
    END;
    -- A sleeping free instance may initially return a temporary loading page.
    PERFORM pg_sleep(15 * attempt);
  END LOOP;
END;
$check$;

REVOKE ALL ON FUNCTION sword_monitor.check_game_database() FROM PUBLIC, anon, authenticated;

SELECT cron.schedule(
  'sword-game-database-readiness',
  '53 2,8,14,20 * * *',
  'SELECT sword_monitor.check_game_database();'
);
