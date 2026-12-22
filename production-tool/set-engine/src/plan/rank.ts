// A rank for something a proposal adds (an item, a camera, a phase): after the last one, in byte order.

/** A rank after `last` (byte order), for the k-th thing added. */
export function rankAfter(last: string | null, k: number): string {
  const tail = 'V' + k.toString(36).padStart(4, '0'), base = last ?? 'a'
  return base.length + tail.length <= 64 ? base + tail : base.slice(0, 64 - tail.length - 1) + String.fromCharCode(Math.min(122, base.charCodeAt(64 - tail.length - 1) + 1)) + tail
}
