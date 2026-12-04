interface AppLogoProps {
  size?: number;
  className?: string;
}

/**
 * Monochrome geometric notebook/typographic mark for Wren.
 */
export function AppLogo({ size = 24, className = "" }: AppLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-label="Wren"
      className={className}
    >
      <rect
        x="2"
        y="2"
        width="28"
        height="28"
        rx="6"
        stroke="currentColor"
        strokeWidth="1.75"
      />
      <path
        d="M8.5 10.5L11.75 21.5L16 12.5L20.25 21.5L23.5 10.5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
