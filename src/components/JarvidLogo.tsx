import React from 'react';

interface JarvidLogoProps {
  className?: string;
  size?: number;
}

/**
 * Jarvid "Astrolabe Crest" Brand Mark.
 * Precision circular optical lens ring framing a 4-point waveguide refraction star,
 * diagonal light spokes, and true even-odd transparent aperture cutout.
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
    <circle cx="12" cy="12" r="9.6" stroke="currentColor" strokeWidth="1.45" />
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M12 3.7C12.68 8.38 15.62 11.32 20.3 12C15.62 12.68 12.68 15.62 12 20.3C11.32 15.62 8.38 12.68 3.7 12C8.38 11.32 11.32 8.38 12 3.7ZM12 9.65C10.7 9.65 9.65 10.7 9.65 12C9.65 13.3 10.7 14.35 12 14.35C13.3 14.35 14.35 13.3 14.35 12C14.35 10.7 13.3 9.65 12 9.65Z"
      fill="currentColor"
    />
    <circle cx="12" cy="12" r="1.15" fill="currentColor" />
    <path
      d="M6.15 6.15L8.4 8.4M17.85 6.15L15.6 8.4M6.15 17.85L8.4 15.6M17.85 17.85L15.6 15.6"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
    />
  </svg>
);
