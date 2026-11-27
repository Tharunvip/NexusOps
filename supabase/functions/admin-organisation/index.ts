// NexusOps Edge Function: admin-organisation
//
// Approving, rejecting, suspending and reactivating a tenant needs platform
// authority. The caller's platform role is derived by the database through
// api_call('bootstrap'); nothing in the body is trusted. The state transition is
// then applied by the service-only RPCs in migration 0015, which re-check the
// actor's platform permission before touching data.

import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { callerContext, requirePermission, requirePlatform, serviceClient } from '../_shared/context.ts';
import { errorResponse, fail, json, preflight, readJson } from '../_shared/http.ts';

type AdminBody = {
  action?: string;
  id?: string;
  decision?: string;
  reason?: string;
  plan_id?: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

serve(async (request) => {
  const options = preflight(request);
  if (options) return options;
  if (request.method !== 'POST') {
    return json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.', status: 405 } }, 405);
  }

  try {
    const body = await readJson<AdminBody>(request);
    const context = await callerContext(request);
    requirePlatform(context);
    requirePermission(context, 'ORG_APPROVE');

    const action = String(body.action || '').trim().toLowerCase();
    const organisationId = String(body.id || '').trim();
    if (!UUID.test(organisationId)) fail('VALIDATION', 'Choose an organisation.', 400);

    const service = serviceClient();
    const actor = context.user.id;

    if (action === 'decide') {
      const decision = String(body.decision || '').trim().toUpperCase();
      if (!['APPROVED', 'REJECTED'].includes(decision)) fail('VALIDATION', 'Choose approve or reject.', 400);
      const planId = body.plan_id ? String(body.plan_id) : null;
      if (planId && !UUID.test(planId)) fail('VALIDATION', 'Choose an active plan.', 400);

      const { data, error } = await service.rpc('service_decide_organisation', {
        p_actor: actor,
        p_org: organisationId,
        p_decision: decision,
        p_reason: String(body.reason || '').trim(),
        p_plan_id: planId
      });
      if (error) throw new Error(error.message);
      return json(data);
    }

    if (action === 'suspend') {
      const { data, error } = await service.rpc('service_suspend_organisation', {
        p_actor: actor,
        p_org: organisationId,
        p_reason: String(body.reason || '').trim()
      });
      if (error) throw new Error(error.message);
      return json(data);
    }

    if (action === 'reactivate') {
      const { data, error } = await service.rpc('service_reactivate_organisation', {
        p_actor: actor,
        p_org: organisationId
      });
      if (error) throw new Error(error.message);
      return json(data);
    }

    fail('VALIDATION', 'Unknown organisation action.', 400);
  } catch (error) {
    return errorResponse(error);
  }
});
