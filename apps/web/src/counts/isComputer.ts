type Browser = Pick<Navigator, "userAgent" | "maxTouchPoints"> & { gpu?: { requestAdapter: () => Promise<unknown> } };

/** Not a TV, a stick or a box below one, a phone or a tablet. An iPad says that it's a Mac, and no Mac has a touch screen. */
export function isComputer({ userAgent: ua, maxTouchPoints }: Browser = navigator): boolean {
  if (/Android|Mobile|TV|Tizen|Web0S|webOS|PlayStation|Xbox/i.test(ua) || / AFT|CrKey/.test(ua)) return false;
  if (ua.includes("Macintosh")) return maxTouchPoints <= 1;
  return /Windows NT|X11|CrOS/.test(ua);
}

/** Whether this computer may be fast enough to look at the pictures of a phone. Only trying it says whether it is. */
export async function mayCount(browser: Browser = navigator): Promise<boolean> {
  if (!isComputer(browser)) return false;
  return !!(await browser.gpu?.requestAdapter().catch(() => null));
}
