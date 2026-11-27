// NexusOps Edge Function: sla-sweep
//
// Evaluates every open ticket's SLA timers, raises warning notifications,
// records breaches and writes scheduler-health audit entries. The database
// function service_run_sla_sweep does the work in one transaction.
//
// Two callers are accepted:
//   1. a scheduled job presenting the service-role key as its bearer token
//      (for example pg_cron + pg_net, or an external scheduler), or
//   2. a signed-in platform administrator pressing "Run SLA sweep".
// Anything else is rejected.

import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { callerContext, requirePermission, requirePlatform, serviceClient } from '../_shared/context.ts';
import { errorResponse, json, preflight } from '../_shared/http.ts';

function bearer(request: Request): string {
  const header = request.headers.get('Authorization') || '';
  return /^bearer\s+/i.test(header) ? header.replace(/^bearer\s+/i, '').trim() : '';
}

serve(async (request) => {
  const options = preflight(request);
  if (options) return options;
  if (request.method !== 'POST') {
    return json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.', status: 405 } }, 405);
  }

  try {
    const service = serviceClient();
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    const token = bearer(request);

    // Scheduled invocation: the caller must present the service-role key.
    const scheduled = Boolean(serviceKey) && token === serviceKey;

    if (!scheduled) {
      const context = await callerContext(request);
      requirePlatform(context);
      requirePermission(context, 'PLATFORM_MANAGE');
    }

    const { data, error } = await service.rpc('service_run_sla_sweep');
    if (error) throw new Error(error.message);

    return json({
      ok: true,
      trigger: scheduled ? 'scheduler' : 'platform-admin',
      checked: Number(data?.checked || 0),
      warnings: Number(data?.warnings || 0),
      breached: Number(data?.breached || 0)
    });
  } catch (error) {
    return errorResponse(error);
  }
});
