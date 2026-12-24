import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('the bar is the shell bar of the new UI (features/production-new-ui.clan)', () => {
  it('where no film is open (opening, signed out, not confirmed, not on for the agency) the bar is PlaceBar: no old header', () => {
    const shell = readFileSync(new URL('../shell/ShellBar.tsx', import.meta.url), 'utf8')
    const place = shell.slice(shell.indexOf('export function PlaceBar'), shell.indexOf('function ThemeButton'))
    expect(place).toContain('<BrandLead />')
    const root = readFileSync(new URL('../../Root.tsx', import.meta.url), 'utf8')
    expect(root).toContain('<PlaceBar')
    expect(root).not.toMatch(/hm-bar|hm-brand|MarkTile|BetaTag/)
  })
  it('the canvas bar and every editor bar are the ShellBar in the OS frame: the medallion and pill, the client, the film and the crumb centred, Portals, Share, ⋯, you', () => {
    const bars = readFileSync(new URL('./TopBars.tsx', import.meta.url), 'utf8')
    expect(bars.match(/<ShellBar /g)?.length).toBe(2)
    const shell = readFileSync(new URL('../shell/ShellBar.tsx', import.meta.url), 'utf8')
    const bar = shell.slice(shell.indexOf('export function ShellBar'), shell.indexOf('export function PlaceBar'))
    // The OS frame (owner, 2026-12-04, features/os-bar-portals.clan: "we build it for all of the tools"): the bar Production
    // shares with every tool. It supersedes the slim bar's "no Continue in / Share" (Shrey 2026-11-18/19): Continue in's rows
    // are Portals', the film's files and link are Share's.
    for (const part of ['<BrandLead />', '<ClientChip client={lib.client} />', '<DocName />', '<Crumbs crumb={crumb} />', '<FramePortals />', 'testid="share"', 'testid="doc-more"', '<Account />', 'className="tb tb-centred"']) expect(bar).toContain(part)
    // The save state, the agents' dot and Decisions are the bottom line's (ui/shell/FrameLine); still no theme button,
    // BETA, thumbs or page action in the bar.
    for (const gone of ['{job}', '<DecisionsButton', '<JobTray', '<ContinueIn', '<ThemeButton', 'BetaTag', 'Thumbs', 'primary', 'tools']) expect(bar).not.toContain(gone)
    expect(bars).not.toContain('BetaTag')
    expect(bars).not.toContain('<JobTray />')
    const line = readFileSync(new URL('../shell/FrameLine.tsx', import.meta.url), 'utf8')
    for (const part of ['<Plate tool="prod"', '<JobTray />', '<DecisionsTab', "aria-label={`Not saved: ${save.state.why}. Retry`}"]) expect(line).toContain(part)
    expect(readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8')).toContain('<FrameLine />')
    // The brand is the Deep O medallion over the agency pill, as Brief Maker and the shell wear it; the old
    // four-quarter mark is nowhere in a bar or the projects page (Shrey 2026-11-19).
    const lead = shell.slice(shell.indexOf('function Medallion'), shell.indexOf('/** The film\'s name, centred'))
    expect(lead).toContain('<DeepO size={54} state="awake" />')
    expect(lead).toContain('<span className="tb-lead"><Medallion /><AgencyPill /></span>')
    for (const f of ['../shell/ShellBar.tsx', '../../Root.tsx']) expect(readFileSync(new URL(f, import.meta.url), 'utf8')).not.toMatch(/StudioMark|MarkTile|HomeMark/)
  })
  it('the shell\'s pieces keep their look inside the tool: Portals is not reset to bare text, and its panel and the card are not cut at 360px', () => {
    // Found on the local stack (2026-12-04): .tb button reset Portals to 15px text, and .fmenu's 360px cut off New and Full history.
    const css = readFileSync(new URL('../shell/frameLine.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\.tb \.tb-right \.fr-pv \{[^}]*padding: 0 13px;[^}]*background: color-mix/)
    expect(css).toMatch(/\.float\.fmenu\.pt-portals, \.float\.fmenu\.pt-card \{[^}]*max-width: calc\(100vw - 32px\)/)
    expect(readFileSync(new URL('../shell/FramePortals.tsx', import.meta.url), 'utf8')).toContain('className="fr-pop pt-portals"')
    expect(readFileSync(new URL('../shell/FrameLine.tsx', import.meta.url), 'utf8')).toContain('className="fr-pop fr-pop-card pt-card"')
  })
})

// The bars' small fixed set and the one More (features/topbar-declutter.clan).

const src = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('the film\'s ⋯ and Share ▾ hold the film\'s actions; each page\'s actions are in its band', () => {
  const bars = src('./TopBars.tsx')
  const menu = src('./DocMenu.tsx')
  it('every row of the old ▾ menu has a home (os-bar-portals): ⋯, Share ▾, Portals, or the plate\'s card', () => {
    // ⋯: Open a file…, Rename, Duplicate, Save now, the page's rows, Data sharing, Move to Trash…; New and All projects too
    // where the plate's card cannot hold them (no library: standalone dev).
    const main = menu.slice(menu.indexOf('  return (\n    <>'))
    const order = ["'Open a file…'", '>Rename<', "'Duplicate'", "'Save now'", '>Data sharing<', '{TRASH_LABEL}</MenuItem>']
    const at = order.map((o) => main.indexOf(o))
    expect(at.every((i) => i >= 0)).toBe(true)
    expect([...at].sort((x, y) => x - y)).toEqual(at)
    expect(main).toContain('{!card && <MenuItem icon="+" hint="A blank canvas"')
    expect(main).toContain('{library && !card && <MenuItem')
    expect(menu).toContain('location.assign(libraryHref(')
    // Share ▾: the media first (D3: Production has no film PDF), a copy, the link, the formats not built yet.
    const share = menu.slice(menu.indexOf('function ShareRows'))
    const rows = ["'Download all media (zip)'", "'Download a copy'", '>Copy link<', '>Other formats<', '>Script as PDF<', '>Script as Fountain<', '>Storyboard as PDF<', '>Publish selected to team library<']
    const sat = rows.map((o) => share.indexOf(o))
    expect(sat.every((i) => i >= 0)).toBe(true)
    expect([...sat].sort((x, y) => x - y)).toEqual(sat)
    // Continue in's rows are Portals' (ui/shell/FramePortals); New and All projects are the plate's card's (FrameLine).
    const portals = src('../shell/FramePortals.tsx')
    expect(portals).toContain("linkNoun: 'brief'")
    expect(portals).toContain('panels.openAssets(\'napkin\')')
    expect(portals).toContain('newDeckFromProject(project.id)')
    const line = src('../shell/FrameLine.tsx')
    expect(line).toContain('onNew: () => { void shell.newProject() }')
    expect(line).toContain('location.assign(libraryHref(client.id)!)')
    expect(menu).not.toContain('ThemeRow')
    expect(menu).not.toContain('shell.goHome()')
  })
  it('the canvas and every editor use it; an editor adds its own rows under its title', () => {
    expect(bars).toContain('menu={(close, card) => <DocMenu close={close} card={card} />}')
    expect(bars).toContain('<DocMenu close={close} card={card} page={{ title, head: moreHead || undefined, rows: pageRows(close) }} />')
    expect(src('../../script/ScriptEditor.tsx')).toContain('<EditorBar className="se-top"')
    expect(src('../../script/ScriptEditor.tsx')).toMatch(/<MenuItem icon=\{<LinkIcon \/>\} onSelect=\{[^]*?\}>Copy link to this<\/MenuItem>/)
  })
  it('the band: ← Canvas first, the page\'s primary at its right; Escape goes back when nothing else takes it', () => {
    const editor = bars.slice(bars.indexOf('export function EditorBar'))
    expect(editor).toMatch(/<Band [^>]*>\s*<BandBack label=\{back\} onClick=\{onBack\} \/>/)
    expect(editor).toContain('{primary && <span className="band-primary">{primary}</span>}')
    expect(editor).toContain('useEscapeBack(onBack, escapeBack && !holdEscape)')
    expect(src('../../stages/Storyboard.tsx')).toContain('holdEscape={!!selected}')
    expect(src('../../rooms/Rooms.tsx')).toContain('escapeBack={false}')
  })
  it('Script\'s band: Page | Video · Audio, Format, the length, then Plan shots, then Ask', () => {
    const script = src('../../script/ScriptEditor.tsx')
    const band = script.slice(script.indexOf('afterView={!phone && ('))
    expect(band.indexOf('<ScriptLength')).toBeLessThan(band.indexOf('{!tight && planActs}'))
    expect(band.indexOf('{!tight && planActs}')).toBeLessThan(band.indexOf('se-ask'))
  })
  it('Assets is on the canvas\'s + menu', () => {
    expect(src('../../canvas/chrome/CanvasChrome.tsx')).toContain('Assets and characters…')
    expect(src('../../stages/Character.tsx')).toContain('onAssets={')
  })
  it('Storyboard does not repeat the project name, and every title carries its full text for the tooltip', () => {
    expect(src('../../stages/Storyboard.tsx')).not.toContain('<span className="pt-project">{projectName}</span>')
    expect(bars).toContain('<h1 className="pt-title sr-title" title={title}>{title}</h1>')
  })
  it('the Image editor\'s zoom is in the band, on its right (mock production-new-ui-v2 image)', () => {
    const image = src('../../stages/ImageEditor.tsx')
    const right = image.slice(image.indexOf('        right={('), image.indexOf('<Float anchor={versionsBtn}'))
    expect(right).toContain('<div className="ie-zoom" role="group" aria-label="Zoom">')
    expect(image.slice(image.indexOf('<div className="ie-stagewrap">'))).not.toContain('className="ie-zoom"')
  })
})

describe('Escape leaves an editor only when nothing else would take it', () => {
  it('not from text, nor while a menu, popover or dialog is open', async () => {
    const { escapeFree } = await import('./escapeBack')
    const doc = (html: string) => ({ querySelectorAll: (q: string) => (q.split(',').some((x) => html.includes(x.trim().replace(/^\./, 'class="').replace(/^\[role="(.*)"\]$/, 'role="$1"'))) ? [{}] : []) }) as unknown as Document
    const el = (closest: boolean) => ({ closest: () => (closest ? {} : null) }) as unknown as Element
    expect(escapeFree(el(false), doc('<div></div>'))).toBe(true)
    expect(escapeFree(el(true), doc('<div></div>'))).toBe(false)
    expect(escapeFree(el(false), doc('<div role="menu"></div>'))).toBe(false)
    expect(escapeFree(el(false), doc('<div role="dialog"></div>'))).toBe(false)
  })
  it('from a text field the first Escape leaves the text, the next goes back; an open menu takes it first', async () => {
    const { escapeStep } = await import('./escapeBack')
    const doc = (open: boolean) => ({ querySelectorAll: () => (open ? [{}] : []) }) as unknown as Document
    const el = (text: boolean) => ({ closest: () => (text ? {} : null) }) as unknown as Element
    expect(escapeStep(el(true), doc(false))).toBe('text')
    expect(escapeStep(el(false), doc(false))).toBe('back')
    expect(escapeStep(el(true), doc(true))).toBe('none')
    expect(escapeStep(el(false), doc(true))).toBe('none')
  })
})

describe('the name in the bar (re-test N-D)', () => {
  it('keeps the number or copy mark apart, so a narrow bar cuts the start, never " 2"', async () => {
    const { nameParts } = await import('../shell/nameParts')
    expect(nameParts('PW Lumo Gen Z cut-down brief 2')).toEqual(['PW Lumo Gen Z cut-down brief', ' 2'])
    expect(nameParts('Rain (copy 3)')).toEqual(['Rain', ' (copy 3)'])
    expect(nameParts('Lumo 2026 launch')).toEqual(['Lumo 2026 launch', ''])
  })
})

describe('the avatar menu and the film menu never repeat each other (Shrey 2026-11-19)', () => {
  it('the avatar menu is the person, the theme, Reduce motion and Sign out; no crew, no New or All projects', () => {
    const bar = src('./Bar.tsx')
    const account = bar.slice(bar.indexOf('export function Account'))
    for (const gone of ['The crew', 'CrewSheet', 'New project', 'All projects', 'newProject', 'goHome']) expect(account).not.toContain(gone)
    for (const kept of ['<ThemeChoices />', 'Reduce motion', 'Sign out', 'look.name']) expect(account).toContain(kept)
  })
})

describe('the crumb is always "› Canvas › this page", Canvas a link back (Shrey 2026-11-19, Sizes)', () => {
  it('editors, the rooms and the Art Director screen', () => {
    const bars = src('./TopBars.tsx')
    expect(bars).toContain("[{ label: 'Canvas', onClick: onBack }, { label: title }]")
    expect(bars).toContain("[{ label: 'Canvas', onClick: toCanvas }, { label: back, onClick: onBack }, { label: title }]")
    expect(bars).toContain("over ? [{ label: 'Canvas', onClick: over.close }, { label: over.label }] : [{ label: 'Canvas' }]")
    const sizes = src('../../campaign/ArtDirectorScreen.tsx')
    expect(sizes).toContain("useCanvasPage('Art Director', onClose)")
    expect(sizes).toContain('<BandBack label="Canvas" onClick={onClose} />')
    expect(src('../../rooms/Rooms.tsx')).toContain("title={sound ? 'Sound' : room === 'make' ? 'Make' : 'Edit'}")
  })
})
