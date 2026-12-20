/**
 * The player name from the raw URL, decoded exactly once. The router has already applied decodeURI,
 * so decoding its value again would break names containing "%".
 */
export function statsName(pathname = location.pathname): string | null {
  const raw = pathname.split("/")[4];
  if (raw === undefined) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}
