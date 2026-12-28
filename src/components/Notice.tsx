import type { ReactNode } from "react";
import { AlertIcon } from "./Icons";

export function Notice({
  children,
  tone = "warn",
  className,
}: {
  children: ReactNode;
  tone?: "warn" | "error";
  className?: string;
}) {
  return (
    <div
      className={`notice notice--${tone}${className ? ` ${className}` : ""}`}
      role="status"
    >
      <AlertIcon size={16} />
      <span>{children}</span>
    </div>
  );
}
