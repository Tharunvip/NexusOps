export function isPrivilegedSupabaseKey(value) {
  const key = String(value || '').trim();
  if (!key || key.length > 500 || key.startsWith('sb_secret_') || key.toLowerCase().includes('service_role')) {
    return true;
  }
  const parts = key.split('.');
  if (parts.length !== 3) return false;
  try {
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(payload));
    return claims.role === 'service_role';
  } catch {
    return true;
  }
}
