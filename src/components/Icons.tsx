import type { ReactNode, SVGProps } from "react";

export type IconProps = Omit<SVGProps<SVGSVGElement>, "children"> & {
  size?: number;
};

function StrokeIcon({
  size = 18,
  strokeWidth = 1.8,
  children,
  ...rest
}: IconProps & { children: ReactNode }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export function BookIcon({ size = 24, strokeWidth = 2, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={strokeWidth} {...rest}>
      <path d="M12 7v14" />
      <path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />
    </StrokeIcon>
  );
}

export function LinkIcon({ size = 18, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={1.9} {...rest}>
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </StrokeIcon>
  );
}

export function SearchIcon({ size = 18, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={1.9} {...rest}>
      <circle cx="11" cy="11" r="7" />
      <path d="m16.6 16.6 4.4 4.4" />
    </StrokeIcon>
  );
}

export function LockIcon({ size = 16, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={1.7} {...rest}>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
    </StrokeIcon>
  );
}

export function MoreIcon({ size = 20, ...rest }: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      <circle cx="5" cy="12" r="1.7" />
      <circle cx="12" cy="12" r="1.7" />
      <circle cx="19" cy="12" r="1.7" />
    </svg>
  );
}

export function CheckIcon({ size = 16, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={2.4} {...rest}>
      <path d="m4.5 12.5 5 5 10-11" />
    </StrokeIcon>
  );
}

export function CloseIcon({ size = 18, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={1.9} {...rest}>
      <path d="M6 6l12 12M18 6 6 18" />
    </StrokeIcon>
  );
}

export function RetryIcon({ size = 16, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={1.9} {...rest}>
      <path d="M21 4v6h-6" />
      <path d="M19.2 14.5a8 8 0 1 1-1.9-8.3L21 10" />
    </StrokeIcon>
  );
}

export function TrashIcon({ size = 17, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={1.7} {...rest}>
      <path d="M3.5 6.5h17" />
      <path d="M8.5 6.5V4.8a1.3 1.3 0 0 1 1.3-1.3h4.4a1.3 1.3 0 0 1 1.3 1.3v1.7" />
      <path d="M6 6.5l.9 12.3a2 2 0 0 0 2 1.7h6.2a2 2 0 0 0 2-1.7L18 6.5" />
      <path d="M10 10.5v5.5M14 10.5v5.5" />
    </StrokeIcon>
  );
}

export function EditIcon({ size = 17, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={1.7} {...rest}>
      <path d="M12 20h8" />
      <path d="M16.4 3.6a2.1 2.1 0 0 1 3 3L8.5 17.5l-4 1 1-4L16.4 3.6Z" />
    </StrokeIcon>
  );
}

export function ExternalIcon({ size = 16, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={1.8} {...rest}>
      <path d="M14 4h6v6" />
      <path d="M20 4l-9 9" />
      <path d="M18 13.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4.5" />
    </StrokeIcon>
  );
}

export function LogOutIcon({ size = 17, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={1.8} {...rest}>
      <path d="M9 20H5.5A1.5 1.5 0 0 1 4 18.5v-13A1.5 1.5 0 0 1 5.5 4H9" />
      <path d="M15.5 16.5 20 12l-4.5-4.5" />
      <path d="M20 12H9" />
    </StrokeIcon>
  );
}

export function AlertIcon({ size = 16, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={1.8} {...rest}>
      <path d="M12 3.8 2.8 19.2a1 1 0 0 0 .9 1.5h16.6a1 1 0 0 0 .9-1.5L12 3.8Z" />
      <path d="M12 9.5v4.5" />
      <circle cx="12" cy="17.2" r="0.6" fill="currentColor" stroke="none" />
    </StrokeIcon>
  );
}

export function EyeIcon({ size = 18, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={1.7} {...rest}>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
    </StrokeIcon>
  );
}

export function EyeOffIcon({ size = 18, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={1.7} {...rest}>
      <path d="M9.9 5.8A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.7 3.6" />
      <path d="M6.2 7.3A16.8 16.8 0 0 0 2.5 12S6 18.5 12 18.5c1.4 0 2.7-.3 3.9-.9" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
      <path d="m4 4 16 16" />
    </StrokeIcon>
  );
}

export function DocIcon({ size = 22, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={1.8} {...rest}>
      <rect x="5" y="3.5" width="14" height="17" rx="2.6" />
      <path d="M8.8 8.5h6.4M8.8 12h6.4M8.8 15.5h4" />
    </StrokeIcon>
  );
}

export function XLogoIcon({ size = 16, ...rest }: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24h-6.657l-5.214-6.817-5.966 6.817H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.45-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117l11.966 15.644Z" />
    </svg>
  );
}

export function RedditIcon({ size = 22, ...rest }: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      <circle cx="12" cy="14" r="6.2" fill="currentColor" />
      <circle cx="5.4" cy="11.2" r="2.1" fill="currentColor" />
      <circle cx="18.6" cy="11.2" r="2.1" fill="currentColor" />
      <path
        d="M12 8.2c.2-2 .9-3.2 2.6-3.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <circle cx="15.4" cy="4.4" r="1.6" fill="currentColor" />
      <circle cx="9.6" cy="13.2" r="1.25" style={{ fill: "var(--glyph-cut, #ff4500)" }} />
      <circle cx="14.4" cy="13.2" r="1.25" style={{ fill: "var(--glyph-cut, #ff4500)" }} />
      <path
        d="M9.3 16.2c.8.8 1.7 1.15 2.7 1.15s1.9-.35 2.7-1.15"
        fill="none"
        stroke="var(--glyph-cut, #ff4500)"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function PlayIcon({ size = 24, ...rest }: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      <rect x="1.8" y="5.5" width="20.4" height="13" rx="3.6" fill="currentColor" />
      <path d="M10 9v6l5.2-3L10 9Z" style={{ fill: "var(--glyph-cut, #fdebe6)" }} />
    </svg>
  );
}

export function SparkleIcon({ size = 18, ...rest }: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      <path d="M10.2 3.2c.2-.5.9-.5 1.1 0l1.62 4.5a.6.6 0 0 0 .36.36l4.5 1.62c.5.2.5.9 0 1.1l-4.5 1.62a.6.6 0 0 0-.36.36l-1.62 4.5c-.2.5-.9.5-1.1 0l-1.62-4.5a.6.6 0 0 0-.36-.36l-4.5-1.62c-.5-.2-.5-.9 0-1.1l4.5-1.62a.6.6 0 0 0 .36-.36l1.62-4.5Z" />
      <path d="M18.4 15.1c.15-.36.66-.36.8 0l.74 1.96 1.96.74c.36.14.36.65 0 .8l-1.96.74-.74 1.96c-.14.36-.65.36-.8 0l-.74-1.96-1.96-.74c-.36-.15-.36-.66 0-.8l1.96-.74.74-1.96Z" />
    </svg>
  );
}

export function ArrowUpIcon({ size = 18, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={2.1} {...rest}>
      <path d="M12 19V5.5" />
      <path d="M6 11.5 12 5.5l6 6" />
    </StrokeIcon>
  );
}

export function PlusIcon({ size = 18, ...rest }: IconProps) {
  return (
    <StrokeIcon size={size} strokeWidth={1.9} {...rest}>
      <path d="M12 5v14M5 12h14" />
    </StrokeIcon>
  );
}
