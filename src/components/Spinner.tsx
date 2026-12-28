export function Spinner({
  size = "md",
  className,
}: {
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const sizeClass = size === "sm" ? " spinner--sm" : size === "lg" ? " spinner--lg" : "";
  return (
    <span
      className={`spinner${sizeClass}${className ? ` ${className}` : ""}`}
      aria-hidden="true"
    />
  );
}
