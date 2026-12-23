// A Kit tile dragged onto the viewport (features/set-node.clan): the kind travels in the drag's data as KIT_TYPE, and
// here too, because a dragover may not read the data (only its types) and the viewport outlines where it would land.

export const KIT_TYPE = 'application/x-napkin-set-kind'

export const kitDrag: { kind: string | null } = { kind: null }
