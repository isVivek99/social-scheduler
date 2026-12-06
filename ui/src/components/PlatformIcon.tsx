// Hand-drawn brand marks: lucide has no brand icons, and this avoids another dependency.
export function PlatformIcon({ platform: name, className = 'size-4' }: { platform: string; className?: string }) {
  const platform = name.replace(/2$/, '');
  const p = { viewBox: '0 0 24 24', className, role: 'img', 'aria-label': platform } as const;
  if (platform === 'facebook')
    return (
      <svg {...p}>
        <circle cx="12" cy="12" r="12" fill="#1877F2" />
        <path fill="#fff" d="M13.5 21v-7h2.3l.4-2.8h-2.7V9.5c0-.8.3-1.3 1.4-1.3h1.4V5.7c-.3 0-1.1-.1-2.1-.1-2.1 0-3.4 1.2-3.4 3.4v2.2H8.5V14h2.3v7h2.7z" />
      </svg>
    );
  if (platform === 'instagram')
    return (
      <svg {...p}>
        <defs>
          <linearGradient id="ig" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0" stopColor="#FEDA75" />
            <stop offset=".35" stopColor="#FA7E1E" />
            <stop offset=".6" stopColor="#D62976" />
            <stop offset="1" stopColor="#4F5BD5" />
          </linearGradient>
        </defs>
        <rect width="24" height="24" rx="6.5" fill="url(#ig)" />
        <rect x="5.5" y="5.5" width="13" height="13" rx="4" fill="none" stroke="#fff" strokeWidth="1.6" />
        <circle cx="12" cy="12" r="3.1" fill="none" stroke="#fff" strokeWidth="1.6" />
        <circle cx="16.1" cy="7.9" r="1" fill="#fff" />
      </svg>
    );
  return (
    <svg {...p}>
      <rect y="3.5" width="24" height="17" rx="5" fill="#FF0000" />
      <path fill="#fff" d="M9.8 8.7v6.6l5.6-3.3z" />
    </svg>
  );
}
