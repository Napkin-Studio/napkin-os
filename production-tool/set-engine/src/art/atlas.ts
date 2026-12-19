import type { Json } from '../types'
export interface Atlas { issues: Json[]; text(id: string, w: number, h: number, spec: Json): Json; image(id: string, src: Json, w: number, h: number, opts: Json): Json }
