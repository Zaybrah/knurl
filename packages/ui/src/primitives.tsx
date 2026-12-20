import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary: the one main action (brass). secondary: everyday actions. ghost: alternatives. danger: destructive. */
  variant?: "primary" | "secondary" | "ghost" | "danger";
  /** md is 48 px high, lg 56 px. */
  size?: "md" | "lg";
  block?: boolean;
}

export function Button({
  variant = "secondary",
  size = "md",
  block = false,
  className,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        "k-btn",
        variant !== "secondary" && `k-btn--${variant}`,
        size === "lg" && "k-btn--lg",
        block && "k-btn--block",
        className,
      )}
      {...rest}
    />
  );
}

export interface ScoreProps {
  /** A number, or a short target such as "D7" or "Bull". */
  value: number | string;
  /** phone: the remote. tv-l: the thrower on the TV. tv-m: other players. tv-s: compact rows (4 to 6 players). */
  size: "phone" | "tv-l" | "tv-m" | "tv-s";
  /** Accessible text; defaults to "81 left". */
  label?: string;
  className?: string;
}

/** The big number: a remaining score, points, or a practice target. */
export function Score({ value, size, label, className }: ScoreProps) {
  return (
    <span className={cx("k-score", `k-score--${size}`, className)} role="img" aria-label={label ?? `${value} left`}>
      {value}
    </span>
  );
}

export interface LegsProps {
  won: number;
  /** Legs needed to win the match. */
  of: number;
  className?: string;
}

/** One dot per leg needed; filled dots are legs won. Size it with font-size (the dot is 1em). */
export function Legs({ won, of, className }: LegsProps) {
  return (
    <span className={cx("k-legs", className)} role="img" aria-label={`${won} of ${of} legs`}>
      {Array.from({ length: of }, (_, i) => (
        <i key={i} className={i < won ? "is-won" : undefined} />
      ))}
    </span>
  );
}

export interface BannerProps {
  /** info: neutral notice. ok: something works again. bad: something is broken or lost. */
  tone?: "info" | "ok" | "bad";
  children: ReactNode;
  action?: { label: string; onClick: () => void };
  className?: string;
}

/** A status line for connection and error states. "bad" banners are announced at once. */
export function Banner({ tone = "info", children, action, className }: BannerProps) {
  return (
    <div
      className={cx("k-banner", tone !== "info" && `k-banner--${tone}`, className)}
      role={tone === "bad" ? "alert" : "status"}
    >
      <span className="k-banner__dot" aria-hidden="true" />
      <span>{children}</span>
      {action && (
        <button type="button" className="k-banner__action" onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}
