/** mulberry32: a small, well-mixed 32-bit generator, so a seed always gives the same numbers everywhere. */
export function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The same for a text: the same one always gives the same numbers, and one that differs a little gives others. */
export function generatorFor(text: string): () => number {
  // FNV-1a, and the last step of MurmurHash3 because texts that look alike get seeds that do.
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return generator(hash ^ (hash >>> 16));
}
