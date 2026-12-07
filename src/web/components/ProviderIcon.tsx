import type { ProviderType } from '../../shared/types';

interface ProviderIconProps {
  provider: ProviderType;
  size?: number;
  className?: string;
}

export function ProviderIcon({ provider, size = 16, className = '' }: ProviderIconProps) {
  if (provider === 'github') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="currentColor"
        className={className}
        aria-hidden="true"
      >
        <path d="M12 .5C5.37.5 0 5.87 0 12.5c0 5.3 3.44 9.8 8.21 11.39.6.11.82-.26.82-.58v-2.04c-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.09-.74.08-.73.08-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.49.99.11-.78.42-1.31.76-1.61-2.66-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6.01 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.63-5.49 5.92.43.37.82 1.1.82 2.22v3.29c0 .32.22.7.82.58C20.56 22.3 24 17.8 24 12.5 24 5.87 18.63.5 12 .5z" />
      </svg>
    );
  }

  if (provider === 'tangled') {
    // Geometric knot mark for Tangled.org
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
      >
        <circle cx="7.5" cy="7.5" r="3.5" />
        <circle cx="16.5" cy="16.5" r="3.5" />
        <path d="M11 7.5h4a4 4 0 0 1 0 8h-1" />
        <path d="M13 16.5H9a4 4 0 0 1 0-8h1" />
      </svg>
    );
  }

  if (provider === 'gitlab') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
      >
        <path d="M12 21 3.5 14.5 6 4l3 7h6l3-7 2.5 10.5L12 21Z" />
      </svg>
    );
  }

  // Forgejo / Gitea
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="18" cy="6" r="2.5" />
      <circle cx="6" cy="18" r="2.5" />
      <path d="M6 8.5v7" />
      <path d="M18 8.5c0 4-3 5.5-12 5.5" />
    </svg>
  );
}

export function providerLabel(provider: ProviderType): string {
  switch (provider) {
    case 'github':
      return 'GitHub';
    case 'tangled':
      return 'Tangled';
    case 'gitea':
      return 'Forgejo / Gitea';
    case 'gitlab':
      return 'GitLab';
  }
}
