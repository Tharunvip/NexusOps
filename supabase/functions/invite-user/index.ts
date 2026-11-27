// NexusOps Edge Function: invite-user
//
// Invitations need the Auth admin API, which is why this runs server-side with
// the service role. The caller's identity, tenant and permission set are still
// derived by the database (api_call('bootstrap')); the request body never
// supplies an organisation id or role claim. The final database work is done by
// public.service_register_invite, which re-checks every invariant.

import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { callerContext, hasPermission, requirePermission, requireTenant, serviceClient } from '../_shared/context.ts';
import { appUrl } from '../_shared/context.ts';
import { errorResponse, fail, json, preflight, readJson } from '../_shared/http.ts';

type InviteBody = {
  email?: string;
  full_name?: string;
  role_code?: string;
  department_id?: string | null;
  job_title?: string;
  send_invite?: boolean;
  resend?: boolean;
  membership_id?: string;
};

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

serve(async (request) => {
  const options = preflight(request);
  if (options) return options;
  if (request.method !== 'POST') return json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.', status: 405 } }, 405);

  try {
    const body = await readJson<InviteBody>(request);
    const context = await callerContext(request);
    const organisationId = requireTenant(context);
    requirePermission(context, 'USER_MANAGE');

    const service = serviceClient();

    if (body.resend) {
      if (!body.membership_id) fail('VALIDATION', 'A membership is required.', 400);
      const { data, error } = await service.rpc('service_resend_invite', {
        p_actor: context.user.id,
        p_membership_id: body.membership_id
      });
      if (error) throw new Error(error.message);

      const email = String(data?.email || '');
      if (email) {
        const redirectTo = `${appUrl()}/login.html`;
        const invite = await service.auth.admin.inviteUserByEmail(email, { redirectTo });
        if (invite.error) {
          // The account may already be confirmed; send a recovery link instead
          // of pretending the invitation was delivered.
          await service.auth.resetPasswordForEmail(email, { redirectTo: `${appUrl()}/reset-password.html` });
        }
      }
      return json({ ok: true, resent: true, email });
    }

    const email = String(body.email || '').trim().toLowerCase();
    const fullName = String(body.full_name || '').trim();
    const roleCode = String(body.role_code || 'EMPLOYEE').trim().toUpperCase();
    const jobTitle = String(body.job_title || '').trim();
    const departmentId = body.department_id ? String(body.department_id) : null;
    const sendInvite = body.send_invite !== false;

    if (!EMAIL.test(email)) fail('VALIDATION', 'Enter a valid email address.', 400);
    if (fullName.length < 2) fail('VALIDATION', "Enter the person's full name.", 400);
    if (roleCode !== 'EMPLOYEE' && !hasPermission(context, 'ROLE_MANAGE')) {
      fail('FORBIDDEN', 'Only administrators who can manage roles may invite privileged users.', 403);
    }

    const { data: existingProfile, error: profileError } = await service
      .from('profiles')
      .select('id, email, full_name, title')
      .eq('email', email)
      .maybeSingle();
    if (profileError) throw new Error(profileError.message);

    let userId: string | null = existingProfile?.id ? String(existingProfile.id) : null;
    let createdAuthUser = false;
    const redirectTo = `${appUrl()}/login.html`;

    if (!userId) {
      if (sendInvite) {
        const { data: invited, error: inviteError } = await service.auth.admin.inviteUserByEmail(email, {
          data: { full_name: fullName },
          redirectTo
        });
        if (inviteError) {
          const message = /already/i.test(inviteError.message)
            ? 'That email already has an account. Ask the person to sign in, or contact platform support.'
            : inviteError.message;
          fail('INVITE_FAILED', message, 409);
        }
        userId = invited?.user?.id || null;
      } else {
        const { data: created, error: createError } = await service.auth.admin.createUser({
          email,
          email_confirm: true,
          password: crypto.randomUUID() + 'Aa1!',
          user_metadata: { full_name: fullName }
        });
        if (createError) fail('INVITE_FAILED', createError.message, 409);
        userId = created?.user?.id || null;
      }
      createdAuthUser = true;
    }

    if (!userId) fail('PROFILE_REQUIRED', 'The invited account could not be prepared. Try again.', 409);

    // The auth trigger creates the profile synchronously, but allow for a very
    // short visibility delay before giving up.
    let profileId = existingProfile?.id || null;
    for (let attempt = 0; attempt < 3 && !profileId; attempt += 1) {
      const { data: profile } = await service.from('profiles').select('id').eq('id', userId).maybeSingle();
      profileId = profile?.id || null;
      if (!profileId) await new Promise((resolve) => setTimeout(resolve, 150));
    }
    if (!profileId) fail('PROFILE_REQUIRED', 'The invited account could not be prepared. Try again.', 409);

    const { data, error } = await service.rpc('service_register_invite', {
      p_actor: context.user.id,
      p_org: organisationId,
      p_user: userId,
      p_email: email,
      p_role_code: roleCode,
      p_department_id: departmentId,
      p_job_title: jobTitle,
      p_send_invite: sendInvite
    });

    if (error) {
      if (createdAuthUser) await service.auth.admin.deleteUser(userId).catch(() => null);
      throw new Error(error.message);
    }

    return json({ ok: true, ...data });
  } catch (error) {
    return errorResponse(error);
  }
});
