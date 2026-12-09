/**
 * Inline SVG icon sprite ported from design/tamwin-ui.html.
 * The mockup hard-coded fill="#fff" on every path (invisible on white);
 * here the paths inherit fill/stroke from the <svg> so currentColor works
 * exactly as the mockup's CSS classes intended. Same shapes, same ids.
 */
export function IconSprite() {
  return (
    <svg
      style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <symbol id="icon-home" viewBox="0 0 24 24">
        <path d="M10 20v-6h4v6h5v-8h3L12 3 2 12h3z" />
      </symbol>
      <symbol id="icon-layout-dashboard" viewBox="0 0 24 24">
        <rect x="3" y="3" width="7" height="7" />
        <rect x="14" y="3" width="7" height="7" />
        <rect x="14" y="14" width="7" height="7" />
        <rect x="3" y="14" width="7" height="7" />
      </symbol>
      <symbol id="icon-package" viewBox="0 0 24 24">
        <rect x="5" y="6.5" width="14" height="13.5" rx="2" strokeWidth="2.25" />
        <path d="M5 11h14M12 6.5V11" strokeWidth="2.25" />
      </symbol>
      <symbol id="icon-truck" viewBox="0 0 24 24">
        <path d="M1 19h3l1.5-10h9.5l1.5 10H23m-10-8h6m-6 8H4m15 3h2m-4-2h-6m11-11h-3l-2-3H5l-2 3H2m14-2h-3l1-3 1-3" />
      </symbol>
      <symbol id="icon-printer" viewBox="0 0 24 24">
        <polyline points="6 9 6 2 18 2 18 9" />
        <path d="M2 15h20a2 2 0 0 0 2-2v-5a2 2 0 0 0-2-2H2a2 2 0 0 0-2 2v5a2 2 0 0 0 2 2z" />
      </symbol>
      <symbol id="icon-user-check" viewBox="0 0 24 24">
        <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
        <circle cx="8.5" cy="7" r="4" />
        <polyline points="17 21 17 14 15 11 10 16 11 10 15 16" />
      </symbol>
      <symbol id="icon-alert-triangle" viewBox="0 0 24 24">
        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </symbol>
      <symbol id="icon-sync" viewBox="0 0 24 24">
        <path d="M5 8.5h10.5" strokeWidth="2.25" />
        <path d="m15.5 5 4 3.5-4 3.5" strokeWidth="2.25" />
        <path d="M19 15.5H8.5" strokeWidth="2.25" />
        <path d="m8.5 12-4 3.5 4 3.5" strokeWidth="2.25" />
      </symbol>
      <symbol id="icon-wifi-off" viewBox="0 0 24 24">
        <line x1="1" y1="1" x2="23" y2="23" />
        <path d="M21 14a8.91 8.91 0 0 0-3.07 1.23M13.17 3a10.21 10.21 0 0 1 5.66 5.66M1.73 18.27a10.21 10.21 0 0 1 5.66-5.66M22.27 11a10.21 10.21 0 0 1-5.66-5.66" />
      </symbol>
      <symbol id="icon-search" viewBox="0 0 24 24">
        <circle cx="11" cy="11" r="8" />
        <line x1="21" y1="21" x2="16.65" y2="16.65" />
      </symbol>
      <symbol id="icon-x" viewBox="0 0 24 24">
        <line x1="18" y1="6" x2="6" y2="18" />
        <line x1="6" y1="6" x2="18" y2="18" />
      </symbol>
      <symbol id="icon-scan" viewBox="0 0 24 24">
        <path d="M3 7V5a2 2 0 0 1 2-2h2" />
        <path d="M17 3h2a2 2 0 0 1 2 2v2" />
        <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
        <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
        <line x1="7" y1="12" x2="17" y2="12" />
      </symbol>
      <symbol id="icon-import" viewBox="0 0 24 24">
        <path d="M12 3v12" />
        <polyline points="7 10 12 15 17 10" />
        <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
      </symbol>
      <symbol id="icon-export" viewBox="0 0 24 24">
        <path d="M12 15V3" />
        <polyline points="7 8 12 3 17 8" />
        <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
      </symbol>
      <symbol id="icon-route" viewBox="0 0 24 24">
        <circle cx="6" cy="19" r="3" />
        <path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15" />
        <circle cx="18" cy="5" r="3" />
      </symbol>
      <symbol id="icon-check" viewBox="0 0 24 24">
        <polyline points="3 12.5 9.5 19 21 6" />
      </symbol>
    </svg>
  );
}

interface IconProps {
  id: string;
  variant?: 'fill' | 'stroke';
  size?: 'sm' | 'md' | 'lg';
  style?: React.CSSProperties;
}

export function Icon({ id, variant = 'fill', size = 'md', style }: IconProps) {
  const cls = size === 'sm' ? 'icon icon-sm' : size === 'lg' ? 'icon icon-lg' : 'icon';
  if (variant === 'stroke') {
    return (
      <svg
        className={cls}
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={style}
      >
        <use href={`#${id}`} />
      </svg>
    );
  }
  return (
    <svg className={cls} aria-hidden="true" fill="currentColor" style={style}>
      <use href={`#${id}`} />
    </svg>
  );
}
