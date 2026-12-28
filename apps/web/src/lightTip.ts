const KEY = "knurl.lightTip";

/** Whether this phone may say that the board looks pale. Somebody can put that away: a worn board is just as pale. */
export function savedLightTip(): boolean {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

export function saveLightTip(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "off");
  } catch {
    // Private mode: the choice lasts until the page is closed.
  }
}
