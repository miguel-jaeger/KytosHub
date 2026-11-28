# Runtime de edge functions (ESM) para InsForge autoalojado.
#
# Sustituye al host oficial (deploy/Dockerfile.deno del repo de InsForge), cuyo
# worker usa `new Function(...)` y solo acepta CommonJS. Este host importa el
# codigo de `functions.definitions` como modulo ESM, asi que las funciones
# escritas para Deno Deploy funcionan sin cambios.
FROM denoland/deno:alpine-2.0.6

WORKDIR /app

# Contexto de build: la raíz del repo (Railway sube el repositorio completo),
# por eso las rutas COPY incluyen deploy/deno-runtime.
COPY deploy/deno-runtime/server.ts deploy/deno-runtime/deno.json ./

ENV DENO_DIR=/deno-dir \
    PORT=7133

RUN mkdir -p /deno-dir && chown -R deno:deno /deno-dir /app

USER deno

EXPOSE 7133

# --allow-read/write: el codigo de cada funcion se escribe e importa desde un
# archivo temporal. --allow-env/net: secretos, Postgres y PostgREST.
CMD ["deno", "run", "--allow-net", "--allow-env", "--allow-read", "--allow-write", "/app/server.ts"]
