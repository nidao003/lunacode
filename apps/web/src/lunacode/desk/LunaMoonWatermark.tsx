/** Static geometric crescent moon and subtle starlight orbital watermark for LunaCode Desk. */
export function LunaMoonWatermark({
  className = "",
  variant = "trackpad",
}: {
  readonly className?: string;
  readonly variant?: "trackpad" | "voice" | "emblem" | "hero";
}) {
  if (variant === "emblem") {
    return (
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className={className}>
        <path d="M15.8 3.2A8.8 8.8 0 1 0 20.8 14.5 7.2 7.2 0 0 1 15.8 3.2Z" fill="currentColor" />
        <path
          d="M17.8 4.4l.75 1.85 1.85.75-1.85.75-.75 1.85-.75-1.85-1.85-.75 1.85-.75.75-1.85Z"
          fill="currentColor"
          opacity="0.85"
        />
        <circle cx="19.6" cy="10.4" r="0.7" fill="currentColor" opacity="0.55" />
      </svg>
    );
  }

  const isHero = variant === "hero";
  const isVoice = variant === "voice";
  const outerR = isHero ? 68 : isVoice ? 62 : 52;
  const innerR = isHero ? 50 : isVoice ? 46 : 38;
  const moonPath = isHero
    ? "M148 22a58 58 0 1 0 38 90 48 48 0 0 1-38-90Z"
    : isVoice
      ? "M148 28a52 52 0 1 0 34 81 44 44 0 0 1-34-81Z"
      : "M143 38a42 42 0 1 0 28 65 35 35 0 0 1-28-65Z";

  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 240 160"
      fill="none"
      className={`pointer-events-none select-none ${className}`}
    >
      <circle
        cx="120"
        cy="80"
        r={outerR}
        stroke="currentColor"
        strokeOpacity="0.2"
        strokeWidth="1"
        strokeDasharray="3 6"
      />
      <circle
        cx="120"
        cy="80"
        r={innerR}
        stroke="currentColor"
        strokeOpacity="0.12"
        strokeWidth="0.9"
        strokeDasharray="2 5"
      />
      <path d={moonPath} fill="currentColor" fillOpacity={isHero ? "0.42" : "0.52"} />
      <path d={moonPath} stroke="currentColor" strokeOpacity="0.75" strokeWidth="1.2" fill="none" />
      <path
        d="M174 34l2 5.4 5.4 2-5.4 2-2 5.4-2-5.4-5.4-2 5.4-2 2-5.4Z"
        fill="currentColor"
        fillOpacity="0.88"
      />
      <path
        d="M196 76l1.3 3.4 3.4 1.3-3.4 1.3-1.3 3.4-1.3-3.4-3.4-1.3 3.4-1.3 1.3-3.4Z"
        fill="currentColor"
        fillOpacity="0.62"
      />
      <path
        d="M62 46l1 2.8 2.8 1-2.8 1-1 2.8-1-2.8-2.8-1 2.8-1 1-2.8Z"
        fill="currentColor"
        fillOpacity="0.45"
      />
      <circle cx="62" cy="112" r="2.4" fill="currentColor" fillOpacity="0.48" />
      <circle cx="78" cy="36" r="1.8" fill="currentColor" fillOpacity="0.4" />
      <circle cx="186" cy="114" r="1.8" fill="currentColor" fillOpacity="0.4" />
      <circle cx="50" cy="70" r="1.4" fill="currentColor" fillOpacity="0.32" />
    </svg>
  );
}
