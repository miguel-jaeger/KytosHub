-- Elimina la funcionalidad keep-alive: historial de pings y vista de estado.
DROP VIEW IF EXISTS public.keepalive_status;
DROP TABLE IF EXISTS public.keepalive_runs;
