import { ok } from "./look";

export const get = async <T>(path: string, query: Record<string, string> = {}): Promise<T> =>
  (await (await ok(fetch(`${path}?${new URLSearchParams(query)}`))).json()) as T;

export const photoUrl = (sha256: string): string => `/picture/${sha256}`;
