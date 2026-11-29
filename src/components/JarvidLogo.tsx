import React from 'react';

interface JarvidLogoProps {
  className?: string;
  size?: number;
}

/**
 * Jarvid mark: talk to trade. A speech bubble with an up arrow inside: say what you want, and it
 * trades. Same design as the Even Hub app icon. Drawn in currentColor so it follows the
 * surrounding text colour.
 */
export const JarvidLogo: React.FC<JarvidLogoProps> = ({ className = '', size = 22 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={`shrink-0 ${className}`}
    aria-hidden="true"
  >
    <path
      d="M6 3H18A4 4 0 0 1 22 7V13A4 4 0 0 1 18 17H10.5L6.5 21V17H6A4 4 0 0 1 2 13V7A4 4 0 0 1 6 3Z"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
    />
    <path d="M12 6.5L16 10.5H13.25V14H10.75V10.5H8Z" fill="currentColor" />
  </svg>
);
