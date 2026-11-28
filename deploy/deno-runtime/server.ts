/**
 * Runtime de edge functions para InsForge autoalojado con soporte ESM.
 *
 * El runtime oficial (deploy/Dockerfile.deno del repo de InsForge) ejecuta el
 * cÃ³digo con `new Function(...)`, asÃ­ que solo acepta CommonJS
 * (`module.exports`). Las funciones de este proyecto estÃ¡n escritas para Deno
 * Deploy (`import` + `export default`) y fallan con
 * "Cannot use import statement outside a module".
 *
 * Este runtime lee el cÃ³digo de `functions.definitions`, lo escribe en un
 * archivo temporal y lo importa como mÃ³dulo ESM. Para que `Deno.env.get(k)`
 * siga devolviendo los secretos del proyecto (comportamiento del worker
 * oficial), antepone una declaraciÃ³n `const Deno = ...` que sombrea el global
 * con un shim por request.
 */

import { Client } from 'https://deno.land/x/postgres@v0.17.0/mod.ts';
import { toFileUrl } from 'https://deno.land/std@0.224.0/path/mod.ts';

const rawPort = Deno.env.get('PORT');
const port = rawPort && /^\d+$/.test(rawPort) ? Number(rawPort) : 7133;
const hostname = Deno.env.get('HOST') ?? '::';
const WORKER_TIMEOUT_MS = parseInt(Deno.env.get('WORKER_TIMEOUT_MS') ?? '60000');

console.log(`InsForge ESM function runtime on ${hostname}:${port}`);

const dbConfig = {
  user: Deno.env.get('POSTGRES_USER') || 'postgres',
  password: Deno.env.get('POSTGRES_PASSWORD') || 'postgres',
  database: Deno.env.get('POSTGRES_DB') || 'insforge',
  hostname: Deno.env.get('POSTGRES_HOST') || 'postgres',
  port: parseInt(Deno.env.get('POSTGRES_PORT') || '5432', 10),
};

async function getFunctionCode(slug: string): Promise<string | null> {
  const client = new Client(dbConfig);
  try {
    await client.connect();
    const result = await client.queryObject<{ code: string }>`
      SELECT code FROM functions.definitions
      WHERE slug = ${slug} AND status = 'active'
    `;
    return result.rows.length ? result.rows[0].code : null;
  } finally {
    await client.end();
  }
}

async function decryptSecret(ciphertext: string, key: string): Promise<string> {
  const parts = ciphertext.split(':');
  if (parts.length !== 3) throw new Error('Invalid ciphertext format');
  const keyData = new TextEncoder().encode(key);
  const hashBuffer = await crypto.subtle.digest('SHA-256', keyData);
  const cryptoKey = await crypto.subtle.importKey('raw', hashBuffer, { name: 'AES-GCM' }, false, ['decrypt']);
  const fromHex = (hex: string) => Uint8Array.from(hex.match(/.{2}/g)!.map((b) => parseInt(b, 16)));
  const iv = fromHex(parts[0]);
  const tag = fromHex(parts[1]);
  const data = fromHex(parts[2]);
  const cipher = new Uint8Array(data.length + tag.length);
  cipher.set(data);
  cipher.set(tag, data.length);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, cipher);
  return new TextDecoder().decode(plain);
}

async function getFunctionSecrets(): Promise<Record<string, string>> {
  const encryptionKey = Deno.env.get('ENCRYPTION_KEY') || Deno.env.get('JWT_SECRET');
  if (!encryptionKey) return {};
  const client = new Client(dbConfig);
  try {
    await client.connect();
    const result = await client.queryObject<{ key: string; value_ciphertext: string }>`
      SELECT key, value_ciphertext FROM system.secrets
      WHERE is_active = true AND (expires_at IS NULL OR expires_at > NOW())
    `;
    const secrets: Record<string, string> = {};
    for (const row of result.rows) {
      try {
        secrets[row.key] = await decryptSecret(row.value_ciphertext, encryptionKey);
      } catch (error) {
        console.error(`Failed to decrypt secret ${row.key}:`, error);
      }
    }
    return secrets;
  } finally {
    await client.end();
  }
}

type Handler = (req: Request) => Promise<Response> | Response;

async function importAsModule(code: string, secrets: Record<string, string>): Promise<Handler> {
  const token = crypto.randomUUID().replace(/-/g, '');
  const globalKey = `__INSFORGE_DENO_ENV_${token}`;
  (globalThis as unknown as Record<string, unknown>)[globalKey] = {
    env: {
      get: (key: string) => secrets[key],
      has: (key: string) => key in secrets,
      set: (key: string, value: string) => {
        secrets[key] = value;
      },
      delete: (key: string) => {
        delete secrets[key];
      },
      toObject: () => ({ ...secrets }),
    },
  };

  const source = `const Deno = globalThis.${globalKey};\n${code}`;
  const file = await Deno.makeTempFile({ suffix: '.ts' });
  try {
    await Deno.writeTextFile(file, source);
    // ?v=token evita reutilizar un mÃ³dulo ya cacheado con otro shim de secretos.
    const mod = (await import(`${toFileUrl(file).href}?v=${token}`)) as {
      default?: Handler;
      handler?: Handler;
    };
    const handler = mod.default ?? mod.handler;
    if (typeof handler !== 'function') {
      throw new Error('No function exported. Expected: export default async function (req) {...}');
    }
    return handler;
  } finally {
    delete (globalThis as unknown as Record<string, unknown>)[globalKey];
    await Deno.remove(file).catch(() => {});
  }
}

async function execute(code: string, request: Request): Promise<Response> {
  const secrets = await getFunctionSecrets();
  const handler = await importAsModule(code, secrets);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Response>((resolve) => {
    timer = setTimeout(
      () => resolve(new Response(JSON.stringify({ error: 'Function timeout' }), { status: 504, headers: { 'Content-Type': 'application/json' } })),
      WORKER_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([Promise.resolve(handler(request)), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

Deno.serve({ hostname, port }, async (req: Request) => {
  const pathname = new URL(req.url).pathname;

  if (pathname === '/health') {
    return new Response(
      JSON.stringify({ status: 'ok', runtime: 'deno-esm', version: Deno.version.deno }),
      { headers: { 'Content-Type': 'application/json' } },
    );
  }

  if (pathname === '/info') {
    return new Response(
      JSON.stringify({
        runtime: 'deno-esm',
        version: Deno.version,
        env: Deno.env.get('DENO_ENV') || 'production',
        database: { host: dbConfig.hostname, database: dbConfig.database },
      }),
      { headers: { 'Content-Type': 'application/json' } },
    );
  }

  const match = pathname.match(/^\/([a-zA-Z0-9_-]+)$/);
  if (!match) return new Response('Not Found', { status: 404 });

  const slug = match[1];
  const started = Date.now();
  try {
    const code = await getFunctionCode(slug);
    if (!code) {
      return new Response(JSON.stringify({ error: 'Function not found or not active' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const response = await execute(code, req);
    console.log(JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'info',
      slug,
      method: req.method,
      status: response.status,
      duration: `${Date.now() - started}ms`,
    }));
    return response;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'error',
      slug,
      error: message,
      duration: `${Date.now() - started}ms`,
    }));
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
});

