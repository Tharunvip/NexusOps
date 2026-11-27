// Shared HTTP helpers for NexusOps Edge Functions.

export const corsHeaders = {
  'Access-Control-Allow-Origin': Deno.env.get('APP_ORIGIN') || '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-nexusops-cron',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}

export class HttpError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = 'HttpError';
    this.code = code;
    this.status = status;
  }
}

export function fail(code: string, message: string, status = 400): never {
  throw new HttpError(code, message, status);
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) {
    return json({ error: { code: error.code, message: error.message, status: error.status } }, error.status);
  }
  const message = error instanceof Error ? error.message : 'Unexpected error.';
  // PostgREST raises `CODE: message` from public.raise_app_error.
  const match = /^([A-Z][A-Z0-9_]{2,}):\s*(.*)$/.exec(message);
  if (match) {
    const status = /UNAUTHENTICATED/.test(match[1]) ? 401 : /FORBIDDEN|READ_ONLY/.test(match[1]) ? 403 : 400;
    return json({ error: { code: match[1], message: match[2], status } }, status);
  }
  console.error('[edge] unhandled error', error);
  return json({ error: { code: 'EDGE_FUNCTION_FAILED', message: 'The request could not be completed.', status: 500 } }, 500);
}

export function preflight(request: Request): Response | null {
  if (request.method !== 'OPTIONS') return null;
  return new Response('ok', { headers: corsHeaders });
}

export async function readJson<T = Record<string, unknown>>(request: Request): Promise<T> {
  try {
    const body = await request.json();
    return (body || {}) as T;
  } catch {
    return {} as T;
  }
}
