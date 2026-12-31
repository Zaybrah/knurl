import { useRef, type KeyboardEvent } from "react";

/**
 * A segmented choice with radiogroup semantics and the radio keyboard model: one tab stop, arrow
 * keys move the choice.
 */
export function Seg<T extends string | number>({
  label,
  value,
  options,
  onChange,
  hideLabel = false,
}: {
  label: string;
  /** Keeps the label for screen readers only, where the choice explains itself. */
  hideLabel?: boolean;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  const group = useRef<HTMLDivElement>(null);
  // A space would make it two ids.
  const id = `seg-${label.replaceAll(" ", "-")}`;
  const index = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = (index + step + options.length) % options.length;
    onChange(options[next]!.value);
    group.current?.querySelectorAll<HTMLButtonElement>("[role=radio]")[next]?.focus();
  };
  return (
    <div className="stack" style={{ gap: "var(--k-space-2)" }}>
      <span className={hideLabel ? "k-sr" : "label"} id={id}>
        {label}
      </span>
      <div className="k-seg" role="radiogroup" aria-labelledby={id} ref={group} onKeyDown={onKeyDown}>
        {options.map((o, i) => (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={i === index}
            tabIndex={i === index ? 0 : -1}
            className={i === index ? "is-on" : undefined}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}
