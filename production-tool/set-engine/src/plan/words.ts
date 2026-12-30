import { quote } from '../text/clean'

/** Plan text in a message: always quoted (an id, a name, a field), so it can't read as part of the sentence. */
export const Q = (s: unknown, _max?: number): string => quote(s)   // (the prototype's Q took no length: always 80)
/** The first n, quoted, and how many more. */
export const QL = (L: readonly unknown[], n = 3): string => L.slice(0, n).map(Q).join(', ') + (L.length > n ? ` and ${L.length - n} more` : '')
