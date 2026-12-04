export function LunaSparkline({
  values,
  color = "var(--primary)",
  label = "趋势线",
}: {
  readonly values: readonly number[];
  readonly color?: string | undefined;
  readonly label?: string | undefined;
}) {
  if (values.length < 2) {
    return null;
  }

  const width = 96;
  const height = 22;
  const max = Math.max(...values, 1);
  const points = values
    .map((val, index) => {
      const x = (index / (values.length - 1)) * width;
      const y = height - 2 - (Math.max(0, val) / max) * (height - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-5 w-24 shrink-0 overflow-visible"
      role="img"
      aria-label={label}
    >
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
}
