// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Guided tours: what the shell and Production import (features/guided-tours.clan).
//
//   <TourHost here mayStart tours store? onEvent? />   mounted once, anywhere in the page
//   setTourFrame(iframe | null)                        the open tool's frame, set on every load and cleared on unmount

export { TourHost, TourHost as default } from './TourHost'
export { setTourFrame } from './probe'
export { serverSeenStore, memorySeenStore } from './seen'
export { TOOL_TOURS } from './types'
export type { TourHostProps, TourId, ToolTourId, SeenStore } from './types'
