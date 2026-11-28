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

## Pendientes en el despliegue de Railway

Estos puntos **no** son datos ni código del repo: son configuración de servicios del
proyecto en Railway.

1. **PostgREST no valida los JWT del backend.** El auth firma **RS256** (no HS256) y
   publica la clave en `/.well-known/jwks.json`; PostgREST responde
   `PGRST301 JWSError JWSInvalidSignature` a un token de login válido. Fix:
   - En el servicio **postgrest**, `PGRST_JWT_SECRET` = contenido completo (una línea) de
     `https://insforge-production-2de493a9.up.railway.app/.well-known/jwks.json`
     (formato JWKS: `{"keys":[{"kty":"RSA",...}]}`), y reiniciar el servicio.
   - Usar el mismo `JWT_SECRET` y `ENCRYPTION_KEY` en `insforge`, `auth`, `postgrest` y
     `deno`, para que el vault se descifre igual en todos los servicios.
   - Verificación: `GET /api/database/records/tenants?limit=1` con el `accessToken` de un
     login debe devolver 200 (hoy devuelve 401 `PGRST301`).
2. **Falta el runtime de funciones (Deno).** El backend reporta `isDenoConfigured: false`
   y las invocaciones fallan con `Cannot use import statement outside a module`.
   Hace falta el servicio `deno` del stack oficial (puerto 7133, imagen
   `denoland/deno:alpine-2.0.6`, carpeta `functions/` del repo de InsForge) y
   `DENO_RUNTIME_URL=http://<deno>:7133` en el servicio `insforge`.
   Además, el runtime autoalojado ejecuta el código con `new Function(...)`
   (`module.exports`), mientras que las 26 funciones del repo están escritas para Deno
   Deploy (`import` + `export default`): al habilitar el runtime habrá que portar las
   funciones a CommonJS o desplegar un runtime propio que soporte ESM.
3. **SMTP**: los secretos están en el vault y la configuración se intentó aplicar, pero
   Railway **no tiene salida SMTP**: `smtp.gmail.com:465/587` falla con
   `connect ENETUNREACH 2607:f8b0:...` (resuelve IPv6 sin ruta) y el puerto 25 da timeout.
   Opciones: usar un relay SMTP con IPv4 (Brevo/SendGrid/Mailgun/Resend) o habilitar la
   salida SMTP/IPv6 en Railway.
4. **OAuth**: `auth.oauth_configs` se restauró con `use_shared_key = true`, que solo
   funciona en la nube de InsForge. Hay que crear apps propias de Google/GitHub y
   registrar los callbacks del dominio nuevo.
5. **Turnstile**: secretos ya copiados; falta probarlos cuando exista el runtime de
   funciones (`verify-turnstile`).

## Frontend

`frontend/src/lib/insforge.ts` y `frontend/.env.example` ahora apuntan al backend de
Railway (URL + anon key del proyecto nuevo). `frontend/.env` local se actualizó igual
(archivo ignorado por git).
