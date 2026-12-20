/**
 * The short commit of a checkout from the files in its .git folder, for builds without the git command
 * (the Docker image): HEAD is a commit, or "ref: refs/heads/<branch>" whose commit is in that ref's own
 * file or in packed-refs (a shallow clone keeps it there). `read` returns a file under .git, or null.
 */
export function gitVersion(read: (path: string) => string | null): string | null {
  const head = read("HEAD")?.trim();
  if (!head) return null;
  const ref = /^ref:\s*(refs\/[\w./-]+)$/.exec(head)?.[1];
  if (head.startsWith("ref:") && (!ref || ref.includes(".."))) return null;
  const sha = ref ? (read(ref)?.trim() ?? packedRef(read("packed-refs"), ref)) : head;
  return sha && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha) ? sha.slice(0, 7) : null;
}

function packedRef(packed: string | null, ref: string): string | null {
  for (const line of packed?.split(/\r?\n/) ?? []) {
    // "# pack-refs ..." is a header and "^<sha>" peels the tag above it; neither names a ref.
    if (line.startsWith("#") || line.startsWith("^")) continue;
    const [sha, name] = line.trim().split(" ");
    if (name === ref && sha) return sha;
  }
  return null;
}
