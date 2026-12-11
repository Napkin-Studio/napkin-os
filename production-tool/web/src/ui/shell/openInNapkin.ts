// A document Napkin holds, opened from the Production Tool in a tab of its own (features/pt-upstream-node-open.clan): as a node's
// "Open in … ↗" link does (target _blank, rel noreferrer). In this tab the OS takes the launch link's history entry and one of its
// own, so Back needed two presses to come home to the canvas; a tab of its own closes back onto it. A browser that refuses the
// tab still gets there, in this one. (window.open with "noopener" always answers null, so the opener is cut by hand.)

export function openInNapkin(url: string, win: Window = window): void {
  const tab = win.open(url, '_blank')
  if (tab) tab.opener = null
  else win.location.assign(url)
}
