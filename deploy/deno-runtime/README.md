# Edge functions en InsForge autoalojado

Este proyecto escribe las edge functions para **Deno Deploy** (`import` + `export default`),
pero el runtime de funciones del InsForge autoalojado ejecuta el código con
`new Function(...)` y solo acepta **CommonJS** (`module.exports`). Sin adaptación, cada
invocación falla con:

```
Cannot use import statement outside a module
```

## Solución aplicada (recomendada)

`wrap-functions.mjs` guarda en `functions.definitions.code` un wrapper CommonJS que:

1. deja el `Deno` mock que inyecta el worker (con los secretos del vault) en
   `globalThis.__INSFORGE_DENO__`;
2. importa el TypeScript original desde un `data:application/typescript;base64,...`
   (Deno lo soporta, incluidos los `import ... from 'npm:@insforge/sdk'`);
3. delega la request en el `export default` original.

```bash
node deploy/deno-runtime/wrap-functions.mjs            # todas las funciones
node deploy/deno-runtime/wrap-functions.mjs keepalive  # solo una
```

> Ejecútalo **después de cada** `insforge functions deploy` (el CLI vuelve a guardar el
> ESM original). Toma `oss_host` y `api_key` de `.insforge/project.json`, o de
> `INSFORGE_BASE_URL` / `INSFORGE_API_KEY`.

Verificación:

```bash
npx -y @insforge/cli functions invoke keepalive --method GET
npx -y @insforge/cli functions invoke towers --method POST \
  --data '{"schema_name":"condo_condominio_mollles"}'
```

## Alternativa: runtime ESM propio

`server.ts` + `Dockerfile` implementan un host Deno que lee el código de
`functions.definitions` y lo importa como módulo ESM (sin wrapper). Sirve si en el futuro
se quiere dejar de depender del worker oficial.

Para desplegarlo en Railway como servicio aparte:

1. Crear un servicio con este directorio como contexto (Railway sube el repo completo, por
   eso el Dockerfile usa `COPY deploy/deno-runtime/...`).
2. Variables: `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DB`, `POSTGRES_USER`,
   `POSTGRES_PASSWORD`, `POSTGREST_BASE_URL`, `ENCRYPTION_KEY` y `JWT_SECRET`.
3. En el servicio `insforge`, apuntar `DENO_RUNTIME_URL` al nuevo servicio
   (`http://<servicio>.railway.internal:7133`) y redesplegar.
