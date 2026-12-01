export function Loading({ message = 'Loading workspace…' }) {
  return <main className="react-loading" aria-live="polite"><span className="react-spinner" />{message}</main>;
}

export function Alert({ children, tone = 'danger' }) {
  if (!children) return null;
  return <div className={`react-alert ${tone}`} role="alert">{children}</div>;
}
