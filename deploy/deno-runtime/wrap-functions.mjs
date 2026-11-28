#!/usr/bin/env node
/**
 * Adapta las edge functions (ESM, escritas para Deno Deploy) al runtime de
 * funciones del InsForge autoalojado, que ejecuta el código con
 * `new Function(...)` y por tanto solo acepta CommonJS.
 *
 * En lugar de reescribir cada función, se guarda en `functions.definitions` un
 * wrapper CommonJS que:
 *   1. expone el `Deno` mock que inyecta el worker (secretos del vault) en
 *      `globalThis.__INSFORGE_DENO__`,
 *   2. importa el código TypeScript original desde un `data:` URL (soportado
 *      por Deno), con un `const Deno = globalThis.__INSFORGE_DENO__;` al inicio,
 *   3. delega la request en el `export default` original.
 *
 * Úsalo DESPUÉS de cada `insforge functions deploy`:
 *
 *   node deploy/deno-runtime/wrap-functions.mjs            # todas
 *   node deploy/deno-runtime/wrap-functions.mjs keepalive  # una
 *
 * Configuración: lee `.insforge/project.json` (oss_host + api_key) o usa
 * INSFORGE_BASE_URL / INSFORGE_API_KEY.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const FUNCS = path.join(ROOT, 'functions');

function readConfig() {
  if (process.env.INSFORGE_BASE_URL && process.env.INSFORGE_API_KEY) {
    return { baseUrl: process.env.INSFORGE_BASE_URL.replace(/\/$/, ''), apiKey: process.env.INSFORGE_API_KEY };
  }
  const file = path.join(ROOT, '.insforge/project.json');
  if (!fs.existsSync(file)) throw new Error('Falta .insforge/project.json o INSFORGE_BASE_URL/INSFORGE_API_KEY');
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { baseUrl: cfg.oss_host.replace(/\/$/, ''), apiKey: cfg.api_key };
}

export function wrapFunction(tsSource) {
  const source = `const Deno = globalThis.__INSFORGE_DENO__;\n${tsSource}`;
  const b64 = Buffer.from(source, 'utf8').toString('base64');
  return `module.exports = async function (req) {
  globalThis.__INSFORGE_DENO__ = Deno;
  const mod = await import('data:application/typescript;base64,${b64}');
  const handler = mod.default || mod.handler;
  if (typeof handler !== 'function') throw new Error('No function exported (expected export default)');
  return await handler(req);
};
`;
}

async function updateCode({ baseUrl, apiKey }, slug, code) {
  const res = await fetch(`${baseUrl}/api/database/advance/rawsql/unrestricted`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      query: `update functions.definitions set code = $wrap$${code}$wrap$, deployed_at = now() where slug = '${slug}' returning slug`,
    }),
  });
  if (!res.ok) throw new Error(`${slug}: ${res.status} ${(await res.text()).slice(0, 200)}`);
}

const only = process.argv[2];
const config = readConfig();
const files = fs
  .readdirSync(FUNCS)
  .filter((f) => f.endsWith('.ts'))
  .filter((f) => !only || f === `${only}.ts`);

if (!files.length) {
  console.error(only ? `No existe functions/${only}.ts` : 'No hay funciones en functions/');
  process.exit(1);
}

for (const file of files) {
  const slug = path.basename(file, '.ts');
  const wrapped = wrapFunction(fs.readFileSync(path.join(FUNCS, file), 'utf8'));
  await updateCode(config, slug, wrapped);
  console.log(`ok ${slug} (${wrapped.length} bytes)`);
}
console.log(`\n${files.length} función(es) adaptadas en ${config.baseUrl}`);
