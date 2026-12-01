import { useCallback, useEffect, useMemo, useState } from 'react';
import { HashRouter, Link, NavLink, Navigate, Outlet, Route, Routes, useNavigate } from 'react-router-dom';
import { publicRpc, rpc, signOut } from './api.js';
import { AppPages } from './pages.jsx';
import { AuthContext, useAuth } from './auth-context.jsx';
import { Alert, Loading } from './components.jsx';

function AuthProvider({ supabase, children }) {
  const [session, setSession] = useState(null);
  const [bootstrap, setBootstrap] = useState(null);
  const [bootError, setBootError] = useState('');
  const [ready, setReady] = useState(false);

  const refreshBootstrap = useCallback(async () => {
    const data = await rpc('bootstrap');
    setBootstrap(data);
    setBootError('');
    return data;
  }, []);

  useEffect(() => {
    let active = true;
    supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      if (error) setBootError(error.message);
      setSession(data?.session || null);
      setReady(true);
    }).catch((error) => {
      if (active) {
        setBootError(error.message || 'The session could not be loaded.');
        setReady(true);
      }
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      if (!nextSession) setBootstrap(null);
    });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [supabase]);

  useEffect(() => {
    if (!session) {
      setBootstrap(null);
      return;
    }
    let active = true;
    rpc('bootstrap').then((data) => {
      if (active) {
        setBootstrap(data);
        setBootError('');
      }
    }).catch((error) => {
      if (active) setBootError(error.message || 'Workspace access could not be loaded.');
    });
    return () => { active = false; };
  }, [session?.user?.id]);

  const value = useMemo(() => ({
    supabase, session, bootstrap, bootError, ready, refreshBootstrap
  }), [supabase, session, bootstrap, bootError, ready, refreshBootstrap]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
function AuthFrame({ title, subtitle, children }) {
  return (
    <main className="react-auth">
      <section className="react-auth-panel">
        <Link className="react-brand" to="/login" aria-label="NexusOps home">
          <span className="react-brand-mark">N</span><span>Nexus<span>Ops</span></span>
        </Link>
        <p className="page-eyebrow">Operations command centre</p>
        <h1>{title}</h1>
        <p className="react-muted">{subtitle}</p>
        {children}
      </section>
    </main>
  );
}

function LoginPage() {
  const { supabase, session } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (session) return <Navigate to="/dashboard" replace />;
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      const { error: authError } = await supabase.auth.signInWithPassword({
        email: String(form.get('email') || '').trim(),
        password: String(form.get('password') || '')
      });
      if (authError) throw authError;
      navigate('/dashboard');
    } catch (submitError) {
      setError(submitError.message || 'Unable to sign in.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthFrame title="Welcome back" subtitle="Sign in to your operations workspace.">
      <Alert>{error}</Alert>
      <form className="react-form" onSubmit={submit}>
        <label>Work email<input className="input" type="email" name="email" autoComplete="username" required /></label>
        <label>Password<input className="input" type="password" name="password" autoComplete="current-password" required /></label>
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
      <div className="react-auth-links"><Link to="/forgot-password">Forgot password?</Link><Link to="/register">Create a workspace</Link></div>
      <p className="react-fine-print">Access and permissions are enforced by Supabase Auth and PostgreSQL RLS.</p>
    </AuthFrame>
  );
}

function RegisterPage() {
  const { supabase, session } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  if (session) return <Navigate to="/dashboard" replace />;
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    const form = new FormData(event.currentTarget);
    const input = {
      organisationName: String(form.get('organisationName') || '').trim(),
      fullName: String(form.get('fullName') || '').trim(),
      email: String(form.get('email') || '').trim(),
      password: String(form.get('password') || '')
    };
    try {
      await publicRpc('preflight_registration', {
        email: input.email,
        organisation_name: input.organisationName,
        password_length: input.password.length
      });
      const { data, error: signUpError } = await supabase.auth.signUp({
        email: input.email,
        password: input.password,
        options: {
          emailRedirectTo: `${window.location.origin}${window.location.pathname}`,
          data: { full_name: input.fullName, organisation_name: input.organisationName }
        }
      });
      if (signUpError) throw signUpError;
      if (data.session) {
        await rpc('register_organisation', {
          organisation_name: input.organisationName,
          full_name: input.fullName,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
        });
        navigate('/dashboard');
      } else {
        setMessage('Check your email to confirm your account, then sign in.');
      }
    } catch (submitError) {
      setError(submitError.message || 'Unable to create the workspace.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthFrame title="Create your workspace" subtitle="Set up your organisation's operations workspace.">
      <Alert>{error}</Alert>
      {message && <Alert tone="success">{message}</Alert>}
      <form className="react-form" onSubmit={submit}>
        <label>Your name<input className="input" name="fullName" autoComplete="name" required /></label>
        <label>Work email<input className="input" type="email" name="email" autoComplete="email" required /></label>
        <label>Organisation<input className="input" name="organisationName" minLength="2" required /></label>
        <label>Password<input className="input" type="password" name="password" minLength="12" autoComplete="new-password" required /></label>
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Creating…' : 'Create workspace'}</button>
      </form>
      <p className="react-auth-links"><Link to="/login">Already have an account? Sign in</Link></p>
    </AuthFrame>
  );
}

function ForgotPasswordPage() {
  const { supabase } = useAuth();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    const email = String(new FormData(event.currentTarget).get('email') || '').trim();
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}${window.location.pathname}`
      });
      if (resetError && !/not found|invalid/i.test(resetError.message)) throw resetError;
      setMessage('If that email is registered, a password reset link is on its way.');
    } catch (submitError) {
      setError(submitError.message || 'Unable to request a password reset.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthFrame title="Reset your password" subtitle="We will email a secure reset link if the account exists.">
      <Alert>{error}</Alert>
      {message && <Alert tone="success">{message}</Alert>}
      <form className="react-form" onSubmit={submit}>
        <label>Work email<input className="input" type="email" name="email" autoComplete="email" required /></label>
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'}</button>
      </form>
      <p className="react-auth-links"><Link to="/login">Back to sign in</Link></p>
    </AuthFrame>
  );
}

function ResetPasswordPage() {
  const { supabase } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const password = String(new FormData(event.currentTarget).get('password') || '');
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) throw updateError;
      navigate('/dashboard');
    } catch (submitError) {
      setError(submitError.message || 'Unable to update the password.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthFrame title="Choose a new password" subtitle="Use at least 12 characters.">
      <Alert>{error}</Alert>
      <form className="react-form" onSubmit={submit}>
        <label>New password<input className="input" type="password" name="password" minLength="12" autoComplete="new-password" required /></label>
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Updating…' : 'Update password'}</button>
      </form>
    </AuthFrame>
  );
}

function PrivateRoute() {
  const { session, bootstrap, bootError, ready } = useAuth();
  if (!ready) return <Loading />;
  if (!session) return <Navigate to="/login" replace />;
  if (bootError && !bootstrap) return <main className="react-error-page"><h1>Workspace unavailable</h1><Alert>{bootError}</Alert><p>Check the API and Supabase connection, then reload.</p></main>;
  if (!bootstrap) return <Loading message="Loading your permissions…" />;
  if (bootstrap.workspace_blocked) {
    async function blockedSignOut() {
      try {
        await signOut();
        window.location.hash = '#/login';
      } catch (error) {
        window.alert(error.message || 'Sign out failed.');
      }
    }
    return (
      <main className="react-error-page">
        <h1>No workspace is linked to this account</h1>
        <p>Ask your organisation administrator to complete your invitation, or sign out and use the correct account.</p>
        <button className="btn" onClick={blockedSignOut}>Sign out</button>
      </main>
    );
  }
  return <Outlet />;
}

function AccessDeniedPage() {
  return <main className="react-error-page"><h1>You do not have access to this area</h1><p>Ask your workspace administrator to review your role and permissions.</p><Link className="btn btn-primary" to="/dashboard">Back to dashboard</Link></main>;
}

const navGroups = [
  { title: 'Workspace', links: [['/dashboard', 'Overview'], ['/tickets', 'Tickets'], ['/tickets/new', 'New ticket'], ['/approvals', 'Approvals']] },
  { title: 'Resources', links: [['/assets', 'Assets'], ['/knowledge', 'Knowledge'], ['/analytics', 'Analytics'], ['/notifications', 'Notifications'], ['/audit', 'Audit log']] },
  { title: 'Administration', links: [['/admin/users', 'People'], ['/admin/departments', 'Departments'], ['/admin/teams', 'Teams'], ['/admin/categories', 'Categories'], ['/admin/sla', 'SLA policies'], ['/admin/organisation', 'Organisation']] },
  { title: 'Platform', links: [['/platform/organisations', 'Organisations'], ['/platform/subscriptions', 'Subscriptions'], ['/platform/audit', 'Platform audit'], ['/platform/health', 'Platform health']] }
];

function WorkspaceLayout() {
  const { bootstrap, session, refreshBootstrap } = useAuth();
  const navigate = useNavigate();
  const [workspaceError, setWorkspaceError] = useState('');
  const role = bootstrap?.active_role || '';
  const isPlatform = role === 'PLATFORM_SUPER_ADMIN';
  const isEmployee = role === 'EMPLOYEE';
  const allowedGroups = navGroups.map((group) => ({
    ...group,
    links: group.links.filter(([path]) => {
      if (path.startsWith('/platform/')) return isPlatform;
      if (path.startsWith('/admin/')) return !isEmployee && !isPlatform;
      if (path === '/approvals' || path === '/assets' || path === '/analytics' || path === '/audit') return !isEmployee;
      return true;
    })
  })).filter((group) => group.links.length);
  const userName = bootstrap?.profile?.full_name || session?.user?.email || 'User';
  const workspaces = bootstrap?.available_roles || [];
  const activeWorkspace = workspaces.find((choice) =>
    choice.code === bootstrap?.active_role && choice.organisation_id === bootstrap?.active_organisation_id
  )?.key || '';
  async function switchWorkspace(event) {
    const key = event.target.value;
    if (!key || key === activeWorkspace) return;
    setWorkspaceError('');
    try {
      await rpc('switch_workspace', { key });
      await refreshBootstrap();
      navigate('/dashboard');
    } catch (error) {
      setWorkspaceError(error.message || 'Workspace could not be changed.');
    }
  }
  async function logout() {
    try {
      await signOut();
      navigate('/login');
    } catch (error) {
      window.alert(error.message || 'Sign out failed.');
    }
  }
  return (
    <div className="react-app-shell">
      <aside className="react-sidebar">
        <Link className="react-brand" to="/dashboard"><span className="react-brand-mark">N</span><span>Nexus<span>Ops</span></span></Link>
        <div className="react-workspace-label">{bootstrap?.organisation?.name || 'Platform workspace'}</div>
        <nav aria-label="Main navigation">
          {allowedGroups.map((group) => (
            <section className="react-nav-group" key={group.title}>
              <h2>{group.title}</h2>
              {group.links.map(([to, label]) => <NavLink key={to} to={to} end={to === '/dashboard'} className={({ isActive }) => `react-nav-link${isActive ? ' active' : ''}`}>{label}</NavLink>)}
            </section>
          ))}
        </nav>
        <div className="react-sidebar-bottom"><NavLink className="react-nav-link" to="/settings">Settings</NavLink></div>
      </aside>
      <div className="react-main-column">
        <header className="react-topbar">
          <div className="react-topbar-role">{(role || 'workspace').replaceAll('_', ' ')}</div>
          <div className="react-user-menu">
            {workspaces.length > 1 && <select className="select react-workspace-select" value={activeWorkspace} onChange={switchWorkspace} aria-label="Active workspace">{workspaces.map((choice) => <option key={choice.key} value={choice.key}>{choice.organisation_name} · {choice.label}</option>)}</select>}
            <span>{userName}</span><button className="btn btn-sm" onClick={logout}>Sign out</button>
          </div>
        </header>
        {workspaceError && <div className="react-content"><Alert>{workspaceError}</Alert></div>}
        <main className="react-content"><Outlet /></main>
      </div>
    </div>
  );
}

export function App({ supabase }) {
  return (
    <AuthProvider supabase={supabase}>
      <HashRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/forbidden" element={<AccessDeniedPage />} />
          <Route element={<PrivateRoute />}>
            <Route element={<WorkspaceLayout />}>
              <Route index element={<Navigate to="/dashboard" replace />} />
              {AppPages}
            </Route>
          </Route>
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </HashRouter>
    </AuthProvider>
  );
}
