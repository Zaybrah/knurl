import { Volume2, VolumeX } from "lucide-react";
import type { CallerSettings } from "../caller/useCaller";

/**
 * The caller's switch in the TV bar, and whether it also calls finishes. Without a voice on this device
 * it stays off and says why, rather than using an online voice.
 */
export function CallerToggle({
  settings,
  unavailable = false,
  onChange,
}: {
  settings: CallerSettings;
  unavailable?: boolean;
  onChange: (next: CallerSettings) => void;
}) {
  if (unavailable) {
    return (
      <span className="tv-caller row">
        <button
          type="button"
          className="tv-caller__switch"
          aria-pressed={false}
          aria-describedby="caller-note"
          disabled
        >
          <VolumeX aria-hidden="true" /> Caller off
        </button>
        <span id="caller-note" className="tv-caller__option">
          No voice on this device
        </span>
      </span>
    );
  }
  return (
    <span className="tv-caller row">
      <button
        type="button"
        className="tv-caller__switch"
        aria-pressed={settings.enabled}
        onClick={() => onChange({ ...settings, enabled: !settings.enabled })}
      >
        {settings.enabled ? <Volume2 aria-hidden="true" /> : <VolumeX aria-hidden="true" />}
        Caller {settings.enabled ? "on" : "off"}
      </button>
      {settings.enabled && (
        <label className="tv-caller__option">
          <input
            type="checkbox"
            checked={settings.finishes}
            onChange={(e) => onChange({ ...settings, finishes: e.currentTarget.checked })}
          />
          Call finishes
        </label>
      )}
    </span>
  );
}
