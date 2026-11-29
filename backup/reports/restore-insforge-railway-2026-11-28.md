# Restauración en InsForge autoalojado (Railway) — 2026-11-28

Restauración de la salva `backup/dumps/*` del 2026-11-24 en la copia personal de
InsForge desplegada en Railway.

| Dato | Valor |
|---|---|
| Backend destino | `https://insforge-production-2de493a9.up.railway.app` |
| Versión del backend | 2.3.0 (OSS, autoalojado) |
| Origen de los datos | `backup/dumps/full-system-2026-11-24_1050.sql` (estructura) + `backup/dumps/all-schemas-2026-11-24_1051.sql` (datos) |
| Corte de los datos | 2026-11-24 10:50 |

## Qué se restauró

1. **Estructura** de `public` y de los 12 esquemas `condo_*` extraída del `pg_dump`
   (tablas, índices, constraints, RLS, políticas, funciones, triggers y grants).
   El dump completo se filtró para no recrear los esquemas internos de InsForge
   (`auth`, `storage`, `system`, `payments`, …), que el backend destino ya gestiona.
2. **Datos** con el export portable multi-esquema (INSERT, sin `COPY`), cargados como
   `postgres` con `session_replication_role = replica` para no disparar triggers ni FKs
   durante la carga.
3. **Edge functions**: las 26 funciones de `functions/` desplegadas al proyecto destino.

## Verificación (tolerancia 0)

| Objeto | Esperado (2026-11-24) | Restaurado |
|---|---:|---:|
| Esquemas `condo_*` | 12 | 12 |
| Tablas (`public` + `condo_*`) | 135 | 135 |
| Filas `public` | 1.293 | 1.293 |
| Filas `auth` | 458 | 458 |
| Filas `condo_*` | 3.329 | 3.329 |
| **Total filas** | **5.080** | **5.080** |
| Columnas | 1.120 | 1.120 |
| Índices | 382 | 382 |
| Constraints | 512 | 512 (513 incluye el dominio `public.content_type` propio del backend 2.3.0) |
| Políticas RLS | 267 | 267 |
| Funciones | 201 | 201 |
| Triggers | 15 | 15 |
| Vistas | 1 | 1 |
| Edge functions | 26 | 26 |

## Secretos de la app (recuperados del proyecto cloud)

Se copiaron desde el proyecto anterior (`5vvsyy6z.us-east.insforge.app`) al vault del
proyecto de Railway:

| Secreto | Estado |
|---|---|
| `SMTP_PASSWORD` | copiado (16 chars) |
| `TURNSTILE_SECRET_KEY` | copiado |
| `TURNSTILE_HOSTNAMES` | copiado |
| `VERCEL_WEBHOOK_SECRET` | copiado |
| `INSFORGE_API_KEY` | creado con la API key del proyecto nuevo (lo leen las edge functions) |

`GOOGLE_VISION_API_KEY` (OCR de placas) **no existe en el proyecto de origen**: `plate-ocr`
ya venía sin esa clave.

## Resuelto en Railway (2026-11-28)

1. **JWT de PostgREST (resuelto).** Causa raíz: el proxy del backend no reenvía el token
   del cliente; genera **tokens HS256 propios con `JWT_SECRET`**
   (`generatePostgrestAdminToken` / `AnonToken` / `UserToken`). Ese secreto tenía **10
   caracteres** y PostgREST exige **32 como mínimo**, así que rechazaba todo con
   `401 PGRST301 JWSError JWSInvalidSignature` aunque el valor coincidiera.
   - Poner el JWKS en `PGRST_JWT_SECRET` **no** sirve: hace funcionar las llamadas
     directas con el token RS256 de login, pero rompe las del proxy (HS256).
   - Solución aplicada: `JWT_SECRET` de 64 caracteres en `insforge` y el mismo valor en
     `PGRST_JWT_SECRET` de `postgrest`, con redespliegue de ambos. `ENCRYPTION_KEY` quedó
     intacta para no invalidar el vault.
   - Verificado: `/api/database/records/tenants` → 200 con el token de login.
2. **Esquemas multi-tenant en PostgREST (resuelto).** `PGRST_DB_SCHEMAS` del entorno se
   ignoraba porque el rol `postgres` tiene `pgrst.db_schemas='public'` **en la base**
   (config in-database pisa el env) y `ALTER ROLE` está bloqueado en la API.
   Solución: `select system.sync_postgrest_exposed_schemas();` (función del propio
   backend), que deja `public` + los 12 `condo_*` y hace `NOTIFY pgrst 'reload
   config'/'reload schema'`.
3. **Permisos de esquema (resuelto).** El dump filtrado no incluía los `GRANT USAGE ON
   SCHEMA`, lo que daba `403 permission denied for schema condo_x`. Se re-otorgaron
   `USAGE` y `SELECT/INSERT/UPDATE/DELETE` a `anon`, `authenticated` y `project_admin` en
   los 12 esquemas.
4. **Registro público (deshabilitado).** `disable_signup = true` en `insforge.toml` y
   aplicado al backend; el botón "Crear cuenta" se eliminó del login. Los usuarios se
   crean desde administración (la API admin sigue funcionando).

5. **Edge functions (resuelto).** El servicio `deno` ya existía y estaba sano
   (`DENO_RUNTIME_URL=http://deno.railway.internal:7133`), pero su worker ejecuta el
   código con `new Function(...)` y espera CommonJS, mientras que las 26 funciones están
   escritas para Deno Deploy (`import` + `export default`).
   Solución aplicada sin reescribir las funciones: se guarda en `functions.definitions`
   un wrapper CommonJS que expone el `Deno` mock del worker en `globalThis` e importa el
   TypeScript original desde un `data:application/typescript;base64,...` (Deno lo soporta,
   incluidos los `npm:`), delegando en el `export default`. Script reproducible:
   `deploy/deno-runtime/wrap-functions.mjs` — **hay que ejecutarlo después de cada
   `functions deploy`**. Verificado: `keepalive` responde 200 y `towers` devuelve las
   torres reales de `condo_condominio_molles`.

6. **Historial de migraciones (sincronizado).** `system.custom_migrations` estaba vacío en
   Railway: un `db migrations up --all` habría intentado reaplicar las 42 migraciones
   sobre un esquema ya existente. Se copiaron las 42 filas del proyecto cloud (versiones
   `20260901223224` … `20261110153500`) y `db migrations list` ya las reporta como
   aplicadas.

## Pendientes

1. **SMTP**: los secretos están en el vault y la configuración se aplicó, pero Railway
   **no tiene salida SMTP**: `smtp.gmail.com:465/587` falla con
   `connect ENETUNREACH 2607:f8b0:...` y el puerto 25 da timeout. Opciones: relay SMTP con
   IPv4 (Brevo/SendGrid/Mailgun/Resend) o habilitar la salida en Railway.
2. **OAuth**: `auth.oauth_configs` se restauró con `use_shared_key = true`, que solo
   funciona en la nube de InsForge. Hay que crear apps propias de Google/GitHub y
   registrar los callbacks del dominio nuevo.
3. **Turnstile**: secretos copiados; falta probarlos en un flujo real de login/registro
   con `verify-turnstile`.
4. **RLS preexistente**: `tenant_users` devuelve `42P17 infinite recursion` al consultarlo
   con rol `authenticated` (la política se consulta a sí misma). Ya venía así en el origen;
   las pantallas lo evitan usando funciones con cliente admin.

## Frontend

`frontend/src/lib/insforge.ts` y `frontend/.env.example` ahora apuntan al backend de
Railway (URL + anon key del proyecto nuevo). `frontend/.env` local se actualizó igual
(archivo ignorado por git).
