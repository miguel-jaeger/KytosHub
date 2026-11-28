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

## Pendientes en el despliegue de Railway

Estos puntos **no** son datos ni código del repo: son configuración de servicios del
proyecto en Railway.

1. **PostgREST no valida los JWT del backend.** El servicio de auth firma tokens RS256
   con la clave `JWT_PUBLIC_KEY`, pero PostgREST responde
   `PGRST301 JWSError JWSInvalidSignature` a un token de login válido. Hay que darle a
   PostgREST la clave pública del proyecto:
   - `PGRST_JWT_SECRET` = valor de `JWT_PUBLIC_KEY` (secreto reservado del proyecto).
   - Debe ser **el mismo** `JWT_SECRET`/`ENCRYPTION_KEY` en todos los servicios
     (`insforge`, `auth`, `postgrest`, `deno`) para que los secretos del vault se
     descifren igual en todas partes.
2. **Falta el runtime de funciones (Deno).** El backend reporta `isDenoConfigured: false`
   y las invocaciones fallan con `Cannot use import statement outside a module`.
   Hace falta el servicio `deno` del stack oficial y `DENO_RUNTIME_URL=http://<deno>:7133`
   en el servicio `insforge`.
   Además, el runtime autoalojado ejecuta el código con `new Function(...)`
   (`module.exports`), mientras que las 26 funciones del repo están escritas para Deno
   Deploy (`import` + `export default`): al habilitar el runtime habrá que adaptar el
   contrato de las funciones o usar una imagen de InsForge que soporte ESM.
3. **SMTP sin configurar** (`smtpConfig.enabled = false`). Recrear el secreto
   `SMTP_PASSWORD` (app password de Gmail) y aplicar `insforge.toml`.
4. **OAuth**: `auth.oauth_configs` se restauró con `use_shared_key = true`, que solo
   funciona en la nube de InsForge. Hay que crear apps propias de Google/GitHub y
   registrar los callbacks.
5. **Turnstile**: faltan `TURNSTILE_SECRET_KEY` y `TURNSTILE_HOSTNAMES`.

## Frontend

`frontend/src/lib/insforge.ts` y `frontend/.env.example` ahora apuntan al backend de
Railway (URL + anon key del proyecto nuevo). `frontend/.env` local se actualizó igual
(archivo ignorado por git).
