// Festival v1 and v2 in the build-list form (the prototype's plans.js, verbatim below this line): the acceptance
// rounds import them beside the page. test/fixtures/festival-v*.json hold the same festivals in the document form.
// Festival plans in the plan language. v1 replays the first stress test's layout as it was (hand-placed shops
// across the main path); v2 is the same festival said the way the plan language wants it said.
const RED = '#E41E2B'
const STALLS = ['Tacos', 'Burgers', 'Noodles', 'Pizza', 'Falafel', 'Bao', 'Fries', 'Curry', 'Waffles', 'Ice cream', 'Gyros', 'Sushi', 'Hot dogs', 'Dumplings', 'Arepas', 'Ramen', 'BBQ', 'Crêpes', 'Poke', 'Churros', 'Kebab', 'Donuts', 'Salads', 'Coffee']
const SHOPS = ['Vinyl', 'Merch', 'Sunnies', 'Hats', 'Glitter', 'Tees', 'Records', 'Posters', 'Bands', 'Badges', 'Totes', 'Prints', 'Phone charge', 'Lockers', 'Info', 'First aid', 'Water', 'Ponchos', 'Snacks', 'Lost & found']
const SITE_EDGE = [[-150, -110], [150, -110], [150, 110], [-150, 110]]
const stageArt = { led: { text: 'Coca-Cola', sub: 'SUMMER SOUND · MAIN STAGE', bg: RED }, tower: { text: 'SUMMER SOUND', sub: 'COCA-COLA', bg: RED } }

export const v2 = {
  name: 'Festival v2 (plan language)',
  site: { w: 300, d: 220 },
  items: [
    { id: 'main_path', kind: 'path', points: [[0, 110], [0, 70], [0, 30], [0, -12]], width: 12 },
    { id: 'street', kind: 'path', points: [[-6, 70], [-50, 62], [-95, 50], [-128, 28]], width: 10, curve: true },
    { id: 'food_path', kind: 'path', points: [[6, 40], [50, 32], [95, 18], [128, 10]], width: 8, curve: true },
    { id: 'west_path', kind: 'path', points: [[-6, 12], [-45, 8], [-70, 6]], width: 8, curve: true },
    { id: 'main', kind: 'stage', at: [0, -90], w: 26, d: 15, h: 14, face: 'south', pinned: true, art: stageArt },
    { id: 'second', kind: 'stage', at: [-120, -22], w: 16, d: 10, h: 9, face: { toward: [-80, -10] }, art: { led: { text: 'ZERO', sub: 'SECOND STAGE', bg: '#111111' }, tower: { text: 'ZERO SUGAR', bg: '#111111' } } },
    { id: 'gate', kind: 'arch', at: [0, 106], span: 18, h: 9, face: 'south', entrance: true, art: { banner: { text: 'WELCOME TO SUMMER SOUND', bg: RED } } },
    { id: 'wheel', kind: 'wheel', at: [122, 74], r: 14, gondolas: 12 },
    { id: 'bar', kind: 'tent', at: [55, 82], w: 18, d: 10, h: 6, face: { path: 'main_path' } },
    { id: 'toilets', kind: 'toilet_block', at: [-118, 94], n: 10, face: 'north' },
    { id: 'shops', kind: 'shop_row', along: 'street', from: 12, to: -4, n: 20, size: [7, 6], storeys: 2, setback: 1.5, flags: true, names: SHOPS, sign: { sub: 'SUMMER SOUND', bg: RED }, colors: [0xd9d4cb, 0xc9c2b6, 0xe4ddd0, 0xbfc5cc] },
    { id: 'food', kind: 'stall_grid', at: [92, -24], rows: 4, cols: 6, stall: [4, 3], pitch: 6, aisle: 7, flags: true, names: STALLS, sign: { sub: 'with Coca-Cola', bg: RED } },
    { id: 'fence', kind: 'fence', points: SITE_EDGE, loop: true, gaps: [{ item: 'gate' }], wrap: { text: 'SUMMER SOUND', bg: RED } },
    { id: 'lights_main', kind: 'pole_row', along: 'main_path', every: 12, offset: 1.5, side: 'both', flag: { w: 1.3, h: 0.8, colors: [0xE41E2B, 0xffffff] } },
    { id: 'bunting_street', kind: 'bunting', along: 'street', from_row: 'shops', every: 7, h: 6, sag: 0.7 },
    { id: 'bunting_food0', kind: 'bunting', along: 'food:aisle0', every: 6, h: 4.9, sag: 0.4 },
    { id: 'bunting_food1', kind: 'bunting', along: 'food:aisle1', every: 6, h: 4.9, sag: 0.4 },
    { id: 'can', kind: 'giant_can', at: [24, 94], r: 1.8, h: 7, face: { toward: [9, 79] }, art: { label: { text: 'Coca-Cola', sub: 'SUMMER SOUND', bg: RED } } },
    { id: 'lights_street', kind: 'pole_row', along: 'street', every: 14, offset: 0.6, side: 'both' },
    { id: 'tables', kind: 'table_rule', zone: { at: [92, 2], w: 40, d: 12 }, per_m2: 15, max: 40, keep_clear: 1.5, seats: 4 },
    { id: 'trees_out', kind: 'tree_scatter', n: 170, ring: [0, 0, 175, 270], squash: 0.75 },
    { id: 'trees_in', kind: 'tree_scatter', n: 30, zone: { poly: [[-145, 60], [-60, 100], [-145, 105]] } },
    { id: 'crowd_main', kind: 'crowd_zone', zone: { at: [0, -50], w: 80, d: 54 }, n: 7000, face: 'main', mood: 'fan' },
    { id: 'crowd_second', kind: 'crowd_zone', zone: { at: [-86, -16], w: 34, d: 30 }, n: 2000, face: 'second', mood: 'fan' },
    { id: 'queues', kind: 'queue', for: 'food', len: [3, 9] },
    { id: 'diners', kind: 'seated' },
    { id: 'walk_main', kind: 'walk', along: 'main_path', n: 600 },
    { id: 'walk_street', kind: 'walk', along: 'street', n: 700 },
    { id: 'walk_food', kind: 'walk', along: 'food_path', n: 300 },
  ],
  cameras: [
    { name: 'aerial', pos: [-210, 150, 230], look: [0, 0, -5], fov: 34 },
    { name: 'gate', pos: [0, 1.7, 135], look: [0, 5, 60], fov: 48 },
    { name: 'street', pos: [-34, 1.7, 66], look: [-110, 3, 40], fov: 50 },
    { name: 'food', pos: [70, 2.2, 14], look: [95, 1.5, -20], fov: 52 },
    { name: 'main', pos: [-18, 4, -12], look: [0, 8, -90], fov: 44 },
    { name: 'wheel', pos: [86, 10, 104], look: [122, 14, 74], fov: 46 },
    { name: 'can', pos: [9, 2.2, 79], look: [24, 4.2, 94], fov: 50 },
    { name: 'plan', plan: true },
  ],
}

// v1: the first test's layout, placed by hand as it was
const v1shops = []
for (let i = 0; i < 20; i++) { const side = i % 2 ? 1 : -1, k = Math.floor(i / 2); v1shops.push({ id: `shop${i}`, kind: 'shop', at: [-10 + (k - 4.5) * 8.5, 62 + side * 10], face: { toward: [-10 + (k - 4.5) * 8.5, 62] }, w: 7, d: 6, storeys: 2, art: { fascia: { text: `POP-UP ${String(i + 1).padStart(2, '0')}`, sub: 'SUMMER SOUND', bg: RED } } }) }
export const v1 = {
  name: 'Festival v1 (first test, replayed)',
  site: { w: 300, d: 220 },
  items: [
    { id: 'p_main', kind: 'path', points: [[0, 110], [0, 10]], width: 12 },
    { id: 'p_street', kind: 'path', points: [[-105, 62], [85, 62]], width: 10 },
    { id: 'p_food', kind: 'path', points: [[50, -5], [120, -5]], width: 8 },
    { id: 'p_cross', kind: 'path', points: [[-15, 20], [95, 20]], width: 8 },
    { id: 'main', kind: 'stage', at: [0, -80], w: 26, d: 15, h: 14, face: 'south', art: stageArt },
    { id: 'second', kind: 'stage', at: [-105, 10], w: 15.6, d: 9, h: 8.4, yaw: 90, art: { led: { text: 'ZERO', sub: 'SECOND STAGE', bg: '#111111' } } },
    { id: 'gate', kind: 'arch', at: [0, 108], span: 18, h: 9, face: 'south', entrance: true, art: { banner: { text: 'WELCOME TO SUMMER SOUND', bg: RED } } },
    { id: 'wheel', kind: 'wheel', at: [110, 70], r: 14 },
    { id: 'food', kind: 'stall_grid', at: [85, -5], rows: 4, cols: 6, stall: [4, 3], pitch: 9, aisle: 8, names: STALLS, sign: { sub: 'with Coca-Cola', bg: RED } },
    ...v1shops,
    { id: 'toilets', kind: 'toilet_block', at: [-121, 88], n: 10 },
    { id: 'fence', kind: 'fence', points: [[-150, -110], [150, -110], [150, 110], [12, 110]], gaps: [], wrap: { text: 'SUMMER SOUND', bg: RED } },
    { id: 'fence2', kind: 'fence', points: [[-12, 110], [-150, 110], [-150, -110]], wrap: { text: 'SUMMER SOUND', bg: RED } },
    { id: 'tables', kind: 'table_rule', zone: { at: [85, 32], w: 60, d: 18 }, per_m2: 13.5, max: 80 },
    { id: 'trees', kind: 'tree_scatter', n: 200, ring: [0, 0, 170, 260], squash: 0.75 },
    { id: 'crowd_main', kind: 'crowd_zone', zone: { at: [0, -46], w: 70, d: 50 }, n: 7000, face: 'main', mood: 'fan' },
    { id: 'crowd_second', kind: 'crowd_zone', zone: { at: [-80, 10], w: 30, d: 40 }, n: 2000, face: 'second' },
    { id: 'queues', kind: 'queue', for: 'food', len: [3, 10] },
    { id: 'crowd_street', kind: 'crowd_zone', zone: { at: [-10, 62], w: 170, d: 8 }, n: 1500 },
  ],
  cameras: [
    { name: 'aerial', pos: [-210, 150, 230], look: [0, 0, -5], fov: 34 },
    { name: 'food', pos: [62, 2.2, 30], look: [95, 2, -10], fov: 55 },
    { name: 'street', pos: [-70, 1.7, 62], look: [40, 3, 62], fov: 50 },
    { name: 'gate', pos: [0, 1.7, 140], look: [0, 6, 60], fov: 48 },
    { name: 'main', pos: [-20, 6, 10], look: [0, 8, -80], fov: 42 },
    { name: 'plan', plan: true },
  ],
}
