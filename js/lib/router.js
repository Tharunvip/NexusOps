/**
 * Hash-based client router for the static application.
 *
 * Hash routing is deliberate: it works on any static host (including opening
 * the build from S3/Netlify/GitHub Pages) without server rewrite rules, while
 * still providing guarded, parameterised routes.
 */

let activeRouter = null;

export function getRouter() {
  return activeRouter;
}

export function navigate(path, { replace = false, query } = {}) {
  if (!activeRouter) {
    window.location.hash = `#${path}`;
    return;
  }
  activeRouter.navigate(path, { replace, query });
}

export function currentPath() {
  return activeRouter?.current?.path || '/';
}

export function buildUrl(path, query = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== '' && value != null) params.set(key, value);
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

function parseHash() {
  const raw = window.location.hash.replace(/^#/, '') || '/dashboard';
  const [pathPart, queryPart] = raw.split('?');
  const path = pathPart.startsWith('/') ? pathPart : `/${pathPart}`;
  const query = Object.fromEntries(new URLSearchParams(queryPart || ''));
  return { path, query };
}

function matchRoute(routes, path) {
  for (const route of routes) {
    const routeParts = route.path.split('/').filter(Boolean);
    const pathParts = path.split('/').filter(Boolean);
    if (routeParts.length !== pathParts.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < routeParts.length; i += 1) {
      const rp = routeParts[i];
      const pp = pathParts[i];
      if (rp.startsWith(':')) params[rp.slice(1)] = decodeURIComponent(pp);
      else if (rp !== pp) { ok = false; break; }
    }
    if (ok) return { route, params };
  }
  return null;
}

const LOADING_HTML = `
  <div class="page" aria-busy="true">
    <div class="skeleton skeleton-text" style="width:180px;height:18px"></div>
    <div class="skeleton skeleton-text" style="width:320px;margin-top:12px"></div>
    <div class="grid grid-4" style="margin-top:28px">
      ${'<div class="skeleton skeleton-card"></div>'.repeat(4)}
    </div>
    <div class="skeleton skeleton-card" style="margin-top:16px;height:280px"></div>
  </div>`;

export function createRouter({ routes, outlet, guard, onRoute, onError, fallback }) {
  let cleanup = null;
  let renderToken = 0;
  let started = false;

  const router = {
    current: null,
    isNavigating: false,

    navigate(path, { replace = false, query } = {}) {
      const target = `#${buildUrl(path, query)}`;
      if (window.location.hash === target) {
        this.render();
        return;
      }
      if (replace) {
        const url = new URL(window.location.href);
        url.hash = target;
        window.history.replaceState(null, '', url);
        this.render();
      } else {
        window.location.hash = target;
      }
    },

    async render() {
      const token = ++renderToken;
      const { path, query } = parseHash();
      const matched = matchRoute(routes, path);
      const route = matched?.route || fallback;
      const params = matched?.params || {};

      this.isNavigating = true;
      this.current = { path, query, params, route: route?.name || 'not-found' };

      if (typeof cleanup === 'function') {
        try { cleanup(); } catch (error) { console.warn('[router] cleanup failed', error); }
        cleanup = null;
      }

      let context = { path, query, params, route, router: this };
      try {
        if (guard) {
          const decision = await guard(route, context);
          if (token !== renderToken) return;
          if (decision?.redirect) {
            this.navigate(decision.redirect, { replace: true, query: decision.query });
            return;
          }
          if (decision?.context) context = { ...context, ...decision.context };
        }
      } catch (error) {
        console.error('[router] guard failed', error);
        if (token === renderToken) {
          outlet.innerHTML = errorPanel('We could not verify your session', error?.message);
        }
        return;
      }

      if (token !== renderToken) return;

      // Only show a loading shell when a render takes longer than a frame.
      const loadingTimer = setTimeout(() => {
        if (token === renderToken) outlet.innerHTML = LOADING_HTML;
      }, 90);

      try {
        const result = await route.render({ ...context, outlet });
        if (token !== renderToken) return;
        clearTimeout(loadingTimer);
        if (typeof result === 'function') cleanup = result;
        const title = typeof route.title === 'function' ? route.title(context) : route.title;
        document.title = title ? `${title} · NexusOps` : 'NexusOps';
        if (onRoute) onRoute(context);
        window.scrollTo({ top: 0, behavior: 'auto' });
      } catch (error) {
        clearTimeout(loadingTimer);
        console.error('[router] render failed', error);
        if (onError) onError(error, context);
        if (token === renderToken) {
          outlet.innerHTML = errorPanel('This page could not be loaded', error?.message, path);
        }
      } finally {
        this.isNavigating = false;
      }
    },

    start() {
      if (started) return;
      started = true;
      window.addEventListener('hashchange', () => this.render());
      if (!window.location.hash) {
        window.history.replaceState(null, '', `${window.location.pathname}#/dashboard`);
      }
      this.render();
    },

    refresh() {
      return this.render();
    }
  };

  activeRouter = router;
  return router;
}

function errorPanel(title, message, path = '') {
  return `
    <div class="page">
      <div class="card" style="max-width:640px;margin:8vh auto">
        <div class="empty-state">
          <div class="empty-icon" style="color:var(--danger-600);background:var(--danger-50);border-color:var(--danger-100)">
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/></svg>
          </div>
          <h2 class="empty-title">${title}</h2>
          <p class="empty-desc">${message ? escape(message) : 'An unexpected error occurred. Your data has not been changed.'}</p>
          ${path ? `<p class="text-xs mono text-subtle" style="margin-top:8px">${escape(path)}</p>` : ''}
          <div class="empty-actions">
            <button class="btn btn-primary" onclick="window.location.reload()">Reload page</button>
            <a class="btn" href="#/dashboard">Back to dashboard</a>
          </div>
        </div>
      </div>
    </div>`;
}

function escape(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}
