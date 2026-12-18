// The Set's renderer: build a compiled plan into a scene, keep the sun's shadow fitted to what the camera sees,
// switch between Orbit (perspective, fog) and Plan (orthographic, no fog, flat), and report what a frame costs.
import * as THREE from 'three'
import { build, buildSteps, makeMaterials } from './batch.js'
import { zonePoly } from './geom.js'
import { quote } from './text.js'

export function createScene(canvas, W, H) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
  renderer.setSize(W, H, false); renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.info.autoReset = false   // reset by hand before each frame, so the shadow pass is counted too
  const scene = new THREE.Scene(), sky = new THREE.Color(0xe9b88a)
  scene.background = sky; scene.fog = new THREE.Fog(sky, 140, 400)   // always some fog, so shaders compiled before the first swap are the ones it draws with
  const persp = new THREE.PerspectiveCamera(40, W / H, 0.3, 4000)
  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 2000)
  scene.add(new THREE.HemisphereLight(0xffe3c4, 0x3a4a2a, 0.9))
  const sun = new THREE.DirectionalLight(0xffc48a, 2.6); sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03
  scene.add(sun, sun.target)
  const SUN_DIR = new THREE.Vector3(-120, 140, 90).normalize()
  let world = null, crowd = null, view = 'orbit', site = { w: 300, d: 220 }, fogBase = null, atlasNow = null

  /** Fit the one shadow map to the ground the camera is looking at: tight (cm texels) up close, wide from the air. */
  function fitShadow(cam) {
    const dir = new THREE.Vector3(); cam.getWorldDirection(dir)
    let c = cam.position.clone()
    if (dir.y < -0.05) c.add(dir.clone().multiplyScalar(-cam.position.y / dir.y)); else c.add(dir.clone().setY(0).normalize().multiplyScalar(40))
    const d = cam.position.distanceTo(c), half = THREE.MathUtils.clamp(d * 0.8, 22, Math.max(site.w, site.d) * 0.6)
    if (cam.isOrthographicCamera) { c.set(cam.position.x, 0, cam.position.z) }
    // snap to texels so shadows don't crawl as the camera moves
    const texel = (2 * half) / 4096; c.x = Math.round(c.x / texel) * texel; c.z = Math.round(c.z / texel) * texel
    sun.target.position.copy(c); sun.position.copy(c).addScaledVector(SUN_DIR, 400)
    Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 900 }); sun.shadow.camera.updateProjectionMatrix()
    return { half, texelCm: texel * 100 }
  }

  /** Put a compiled plan in the scene. paths become one merged ribbon mesh; parts batch by kind.
   *  The new set is built on the side, off the scene, and swapped in at the end in one step: the old set (its
   *  geometry, materials, atlas pages and crowd textures) is freed then. Two builds can't mix, and a build that is
   *  overtaken by a newer one is dropped (its own pieces freed) without ever touching the scene. */
  function* loadSteps(compiled, atlas, { mode = 'full', images = {}, crowdFactory, crowdOpts = {} } = {}) {
    const site1 = compiled.site, w = new THREE.Group(); w.userData.atlas = atlas
    const M = makeMaterials(atlas, images)
    // ground
    const g = new THREE.Mesh(new THREE.PlaneGeometry(Math.max(site1.w, site1.d) * 6, Math.max(site1.w, site1.d) * 6), new THREE.MeshStandardMaterial({ color: mode === 'full' ? 0x5f7f45 : 0xc9cdb8, roughness: 1 }))
    g.rotation.x = -Math.PI / 2; g.receiveShadow = true; w.add(g)
    w.add(pathMesh(compiled.paths, mode))
    yield
    const S = yield* buildSteps(compiled.parts, M, { override: mode === 'full' ? null : (p) => (p.prim === 'plane' ? null : p.mat === 'flat' ? 'flat' : 'matte') })
    w.add(S.group)
    if (mode !== 'full') w.add(zoneMesh(compiled))
    yield
    let c = null
    if (mode === 'full' && compiled.spots.length && crowdFactory) { const co = { seed: 7, ...crowdOpts }; c = crowdFactory.steps ? yield* crowdFactory.steps(compiled.spots, co) : crowdFactory(compiled.spots, co); w.add(c.group) }
    w.userData.unused = Object.values(M)   // materials no mesh took still hold their maps
    return { group: w, crowd: c, site: site1, batches: S.batches.length, update: S.update }
  }
  /** Free everything a built set holds on the GPU. */
  function freeSet(w) {
    if (!w) return
    const mats = new Set(w.userData.unused || [])
    w.traverse((o) => { o.geometry?.dispose?.(); for (const m of [].concat(o.material || [], o.customDepthMaterial || [], o.customDistanceMaterial || [])) mats.add(m); if (o.isInstancedMesh) o.dispose?.() })
    for (const m of mats) { for (const v of Object.values(m)) if (v?.isTexture) v.dispose(); m.dispose() }
    w.userData.atlas?.dispose?.()
  }
  /** Swap a built set in (synchronous: nothing can run between taking the old one out and putting the new one in). */
  function swapIn(B) {
    if (world) { scene.remove(world); freeSet(world) }
    world = B.group; crowd = B.crowd; site = B.site; atlasNow = world.userData.atlas
    const fogFar = Math.max(400, Math.max(site.w, site.d) * 2.6); persp.far = Math.max(4000, Math.max(site.w, site.d) * 3); persp.updateProjectionMatrix(); scene.fog = new THREE.Fog(sky, fogFar * 0.35, fogFar); fogBase = [fogFar * 0.35, fogFar]
    scene.add(world)
    return { batches: B.batches, update: B.update }
  }
  function load(...a) { const it = loadSteps(...a); for (;;) { const r = it.next(); if (r.done) return swapIn(r.value) } }
  const tick = () => new Promise((res) => { const ch = new MessageChannel(); ch.port1.onmessage = () => res(); ch.port2.postMessage(0) })
  /** load() in steps, then the GPU uploads one texture page per slice (each 2048² page is its own short task) and
   *  the shaders compile ahead of the first frame, so opening a big set never blocks the page for long.
   *  stale(): true once a newer build has started; this one then stops at its next step, frees what it made and
   *  returns null.
   *  The GPU part (uploads, shader compile, the swap) runs for one build at a time (gpuLock), and the new set's
   *  shaders are compiled BEFORE it is swapped in, on the new set alone: so a newer build can never free materials
   *  an older build is still compiling, and an overtaken build always settles (null), never hangs. A shader compile
   *  that doesn't finish in 10 s is left to the first frame. */
  let gpuLock = Promise.resolve()
  const withGpu = (fn) => { const run = gpuLock.then(fn, fn); gpuLock = run.then(() => {}, () => {}); return run }
  const within = (p, ms) => Promise.race([p, new Promise((res) => setTimeout(res, ms))])
  const BAND = 256
  async function uploadBands(tx, cv, stale) {
    if (typeof createImageBitmap !== 'function' || !renderer.capabilities.isWebGL2) return false
    const gl = renderer.getContext(), W = cv.width, H = cv.height
    try {
      // allocate only: the texture's image says the size; no pixels are sent
      tx.image = { width: W, height: H }; tx.flipY = false; tx.source.dataReady = false; tx.needsUpdate = true
      renderer.initTexture(tx)
      const glTex = renderer.properties.get(tx).__webglTexture; if (!glTex) return false
      for (let y = 0; y < H; y += BAND) {
        const h = Math.min(BAND, H - y)
        const bm = await createImageBitmap(cv, 0, y, W, h, { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
        await tick(); if (stale()) { bm.close?.(); return false }
        renderer.state.bindTexture(gl.TEXTURE_2D, glTex)
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
        // canvas row y is texture row H - y - h (the page is shown the right way up, as flipY would)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, H - y - h, W, h, gl.RGBA, gl.UNSIGNED_BYTE, bm); bm.close?.()
      }
      await tick(); if (stale()) return false
      renderer.state.bindTexture(gl.TEXTURE_2D, glTex)
      if (tx.generateMipmaps) gl.generateMipmap(gl.TEXTURE_2D)
      tx.source.dataReady = true
      // later redraws of this page (a replaced artwork) upload the canvas as usual
      tx.image = cv; tx.flipY = true; tx.__bandUploaded = true
      renderer.properties.get(tx.source).__version = tx.source.version   // the pixels sent are the canvas as it is now
      return true
    } catch (e) { return false }
  }
  async function loadAsync(compiled, atlas, opts = {}) {
    const stale = opts.stale || (() => false)
    const prof = globalThis.__loadProf; let t = performance.now(); const mark = (k) => { if (prof) { const n = performance.now(); prof.push([k, Math.round(n - t)]); t = n } }
    const it = loadSteps(compiled, atlas, opts); let B
    for (;;) {
      const r = it.next(); mark('step'); if (r.done) { B = r.value; break }
      await tick(); t = performance.now()
      if (stale()) { it.return?.(); return null }
    }
    return withGpu(async () => {
      if (stale()) { freeSet(B.group); return null }
      // Each page goes up a band of rows at a time, one task per band: three allocates the page's storage with no
      // data (source.dataReady = false), then each band is cut from the canvas off the main thread (an ImageBitmap)
      // and copied in with texSubImage2D, and the mip levels are made at the end. One upload of a whole 2048² page
      // makes the main thread wait for the GPU process (30-60 ms on a busy machine), and a canvas upload converts
      // 4 M pixels on it.
      for (let i = 0; i < (atlas?.pages.length || 0); i++) {
        await tick()
        if (stale()) { freeSet(B.group); return null }
        const tx = atlas.pages[i], cv = atlas.canvases[i]
        if (!(await uploadBands(tx, cv, stale))) { if (stale()) { freeSet(B.group); return null }; tx.image = cv; tx.flipY = true; tx.source.dataReady = true; tx.needsUpdate = true; renderer.initTexture(tx) }
        mark('page')
      }
      await tick()
      if (stale()) { freeSet(B.group); return null }
      // the new set's shaders, compiled with the scene's lights, before anyone can see it
      t = performance.now()
      try { await within(renderer.compileAsync(B.group, persp, scene), 10000) } catch { /* left to the first frame */ }
      mark('shaders')
      if (stale()) { freeSet(B.group); return null }
      return swapIn(B)
    })
  }
  async function budgetAsync(cams, B, stale = () => false) { const out = []; for (const c of cams) { await tick(); if (stale()) return null; out.push(...budget([c], B)) } return out }
  function budget(cams, B) {
    if (!world) return []
    const out = [], fr = new THREE.Frustum(), m = new THREE.Matrix4(), crowdSet = new Set(); crowd?.group.traverse((o) => crowdSet.add(o))
    const triOf = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3
    for (const c of cams) {
      if (!c.plan && !(c.pos && c.look)) continue   // an attached camera is budgeted where it rides (run.js resolves it)
      const cam = setCamera(c); cam.updateMatrixWorld(); fr.setFromProjectionMatrix(m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse))
      fitShadow(cam); const sc = sun.shadow.camera; sc.updateMatrixWorld(); sun.updateMatrixWorld(); sc.matrixWorldInverse.copy(sc.matrixWorld).invert()
      const sfr = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(sc.projectionMatrix, sc.matrixWorldInverse))
      let calls = 0, tris = 0
      world.traverse((o) => {
        if (!o.isMesh || !o.visible || crowdSet.has(o)) return
        const n = triOf(o.geometry) * (o.isInstancedMesh ? o.count : 1)
        if (!o.frustumCulled || fr.intersectsObject(o)) { calls++; tris += n }
        if (o.castShadow && (!o.frustumCulled || sfr.intersectsObject(o))) { calls++; tris += n }
      })
      if (crowd) { crowd.update(10, 0.6, cam); const st = crowd.stats(); calls += st.drawCalls + st.shadowDrawCalls; tris += st.triangles + st.shadowTriangles }
      if (c.measureOnly) { out.push({ name: c.name, calls, tris }); continue }
      if (calls > B.calls) out.push({ check: 'budget_calls', id: c.name, level: 'warn', calls, msg: `Camera ${quote(c.name)} will need about ${calls} draw calls (budget ${B.calls})`, fix: 'Fewer kinds of thing in view, or fewer art pages' })
      if (tris > B.tris) out.push({ check: 'budget_tris', id: c.name, level: 'warn', tris: Math.round(tris), msg: `Camera ${quote(c.name)} will draw about ${(tris / 1e6).toFixed(2)} M triangles (budget ${B.tris / 1e6} M)`, fix: 'Fewer detailed structures in view (wheels, rides), or move the camera' })
    }
    return out
  }

  function pathMesh(paths, mode) {
    const pos = [], col = [], idx = []; const c = new THREE.Color()
    let layer = 0
    for (const p of paths.values()) {
      c.set(p.it.aisle ? 0xc7b48f : mode === 'full' ? 0xb8a88a : 0xc9a46a); const y = 0.02 + (layer++ % 4) * 0.004
      // each segment is its own quad (so a tight bend can't fold the ribbon inside out); a disc fills each joint that turns
      const S = p.S, hw = p.width / 2
      const quad = (a, b) => { const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz); if (L < 1e-6) return; const nx = -dz / L * hw, nz = dx / L * hw, i = pos.length / 3
        pos.push(a.x + nx, y, a.z + nz, a.x - nx, y, a.z - nz, b.x + nx, y, b.z + nz, b.x - nx, y, b.z - nz); for (let k = 0; k < 4; k++) col.push(c.r, c.g, c.b)
        idx.push(i, i + 2, i + 1, i + 1, i + 2, i + 3) }
      for (let i = 0; i < S.length - 1; i++) quad(S[i], S[i + 1])
      const disc = (s) => { const b0 = pos.length / 3; pos.push(s.x, y, s.z); col.push(c.r, c.g, c.b); for (let a = 0; a <= 20; a++) { const t = a / 20 * Math.PI * 2; pos.push(s.x + Math.cos(t) * hw, y, s.z + Math.sin(t) * hw); col.push(c.r, c.g, c.b); if (a) idx.push(b0, b0 + a + 1, b0 + a) } }
      for (let i = 1; i < S.length - 1; i++) { const a = S[i - 1], b = S[i], d = S[i + 1]; const t1 = Math.atan2(b.z - a.z, b.x - a.x), t2 = Math.atan2(d.z - b.z, d.x - b.x); let dt = Math.abs(t2 - t1); if (dt > Math.PI) dt = 2 * Math.PI - dt; if (dt > 0.01) disc(b) }
      disc(S[0]); disc(S[S.length - 1])
    }
    // every triangle faces up
    for (let i = 0; i < idx.length; i += 3) { const [a, b, d] = [idx[i], idx[i + 1], idx[i + 2]]; const ux = pos[b * 3] - pos[a * 3], uz = pos[b * 3 + 2] - pos[a * 3 + 2], vx = pos[d * 3] - pos[a * 3], vz = pos[d * 3 + 2] - pos[a * 3 + 2]; if (uz * vx - ux * vz < 0) { idx[i + 1] = d; idx[i + 2] = b } }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); geo.setIndex(idx); geo.computeVertexNormals()
    const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })); m.receiveShadow = true; return m
  }
  function zoneMesh(compiled) {
    const grp = new THREE.Group(), mat = new THREE.MeshBasicMaterial({ color: 0x7f9bd1, transparent: true, opacity: 0.35, depthWrite: false })
    for (const r of compiled.items.values()) if (r.kind === 'crowd_zone') {
      const poly = zonePoly(r.it.zone)
      const sh = new THREE.Shape(poly.map(([x, zz]) => new THREE.Vector2(x, -zz))); const m = new THREE.Mesh(new THREE.ShapeGeometry(sh), mat); m.rotation.x = -Math.PI / 2; m.position.y = 0.06; grp.add(m)
    }
    return grp
  }

  /** Orbit / eye cameras: pos, look, fov. Plan: straight down, orthographic, no fog. */
  function setCamera(c) {
    if (c.plan) {
      view = 'plan'; const asp = W / H, half = c.half || Math.max(site.d / 2, site.w / 2 / asp) * 1.04   // fit the whole site, letterboxed
      Object.assign(ortho, { left: -half * asp, right: half * asp, top: half, bottom: -half }); ortho.far = Math.max(2000, Math.max(site.w, site.d) * 2); ortho.position.set(c.at?.[0] ?? 0, 500, c.at?.[1] ?? 0); ortho.up.set(0, 0, -1); ortho.lookAt(c.at?.[0] ?? 0, 0, c.at?.[1] ?? 0); ortho.updateProjectionMatrix()
      return ortho
    }
    view = 'orbit'; const away = Math.hypot(c.pos[0], c.pos[2]); persp.far = Math.max(4000, away + Math.max(site.w, site.d) * 3); persp.position.set(...c.pos); persp.fov = c.fov || 45; persp.aspect = c.aspect || W / H; persp.updateProjectionMatrix()
    // straight up or down: lookAt's up vector is parallel to the view, so pick another (no NaN in the matrix)
    const d = new THREE.Vector3(...c.look).sub(persp.position).normalize(); persp.up.set(...(Math.abs(d.y) > 0.999 ? [0, 0, -1] : [0, 1, 0]))
    persp.lookAt(new THREE.Vector3(...c.look)); return persp
  }
  function render(c, t = 10, hype = 0) {
    const cam = setCamera(c); const fogKeep = scene.fog; if (view === 'plan') scene.fog = null
    // fog is measured from the site, not the camera: a camera far outside still sees the site, small
    const away = Math.hypot(cam.position.x, cam.position.z), base = fogBase; if (scene.fog && base) { scene.fog.near = Math.max(base[0], away - Math.max(site.w, site.d)); scene.fog.far = Math.max(base[1], away + Math.max(site.w, site.d) * 2) }
    const sh = fitShadow(cam)
    const t0 = performance.now(); crowd?.update(t, hype, cam); const crowdMs = performance.now() - t0
    // a camera with its own aspect (9:16 for Reels) is drawn pillarboxed: exactly its frame, centred, black around it
    const asp = view === 'plan' ? W / H : (c.aspect || W / H), vw = Math.min(W, H * asp), vh = vw / asp
    renderer.info.reset()
    if (Math.abs(asp - W / H) > 1e-3) { renderer.setScissorTest(false); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.setViewport((W - vw) / 2, (H - vh) / 2, vw, vh); renderer.setScissor((W - vw) / 2, (H - vh) / 2, vw, vh); renderer.setScissorTest(true) }
    renderer.render(scene, cam); scene.fog = fogKeep
    renderer.setScissorTest(false); renderer.setViewport(0, 0, W, H)
    return { calls: renderer.info.render.calls, tris: renderer.info.render.triangles, crowdMs: +crowdMs.toFixed(2), shadowTexelCm: +sh.texelCm.toFixed(1), crowd: crowd?.stats?.() }
  }
  /** Where a world point lands on screen (for labels). */
  function project(x, y, z, c) { const cam = setCamera(c); const v = new THREE.Vector3(x, y, z).project(cam); return [Math.round((v.x + 1) / 2 * W), Math.round((1 - v.y) / 2 * H), v.z < 1] }
  function census() {
    let meshes = 0, instances = 0; const mats = new Set(), texs = new Set()
    scene.traverse((o) => { if (!o.isMesh) return; meshes++; if (o.isInstancedMesh) instances += o.count; (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { mats.add(m.uuid); if (m.map) texs.add(m.map.uuid) }) })
    return { meshes, instances, materials: mats.size, textures: texs.size, heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null }
  }
  return { renderer, scene, load, loadAsync, freeSet, budget, budgetAsync, render, project, census, setCamera, get world() { return world }, get crowd() { return crowd } }
}
