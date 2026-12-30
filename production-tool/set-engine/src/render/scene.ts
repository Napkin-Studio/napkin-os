// The Set's renderer: build a compiled plan into a scene, keep the sun's shadow fitted to what the camera sees,
// switch between Orbit (perspective, fog) and Plan (orthographic, no fog, flat), and report what a frame costs.
// Ported from the prototype's scene.js (globalThis.__loadProf is now opts.prof).
import * as THREE from 'three'
import { buildSteps, makeMaterials, poseBatches } from './batch'
import type { Built } from './batch'
import { zonePoly } from '../plan/geom'
import { waterAt, type WaterRec } from '../plan/ground'
import { quote } from '../text/clean'
import type { Atlas } from '../art/atlas'
import type { Compiled } from '../plan/compile'
import type { Json } from '../types'

/** What loadAsync takes: the mode, the images (as textures), the crowd maker and its options, stale() (a newer build
 *  started) and prof (a list the load's step times are pushed to). */
export interface LoadOptions {
  mode?: string; images?: Record<string, Json>; crowdFactory?: Json; crowdOpts?: Json; stale?: () => boolean; prof?: [string, number][]
}

export function createScene(canvas: HTMLCanvasElement | OffscreenCanvas, W: number, H: number) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
  renderer.setSize(W, H, false); renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.outputColorSpace = THREE.SRGBColorSpace
  const props = (o: Json): Json => renderer.properties.get(o)
  renderer.info.autoReset = false   // reset by hand before each frame, so the shadow pass is counted too
  const scene = new THREE.Scene(), sky = new THREE.Color(0xe9b88a)
  scene.background = sky; scene.fog = new THREE.Fog(sky, 140, 400)   // always some fog, so shaders compiled before the first swap are the ones it draws with
  const persp = new THREE.PerspectiveCamera(40, W / H, 0.3, 4000)
  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 2000)
  scene.add(new THREE.HemisphereLight(0xffe3c4, 0x3a4a2a, 0.9))
  const sun = new THREE.DirectionalLight(0xffc48a, 2.6); sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03
  scene.add(sun, sun.target)
  const SUN_DIR = new THREE.Vector3(-120, 140, 90).normalize()
  let world: Json = null, crowd: Json = null, view = 'orbit', site = { w: 300, d: 220 }, fogBase: Json = null

  /** Fit the one shadow map to the ground the camera is looking at: tight (cm texels) up close, wide from the air. */
  function fitShadow(cam: Json) {
    const dir = new THREE.Vector3(); cam.getWorldDirection(dir)
    const c = cam.position.clone()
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
  function* loadSteps(compiled: Compiled, atlas: Atlas | null, { mode = 'full', images = {}, crowdFactory, crowdOpts = {} }: LoadOptions = {}): Generator<void, Json, void> {
    const site1 = compiled.site, w = new THREE.Group(); w.userData.atlas = atlas
    const M = makeMaterials(atlas, images)
    // ground
    const g = new THREE.Mesh(new THREE.PlaneGeometry(Math.max(site1.w, site1.d) * 6, Math.max(site1.w, site1.d) * 6), new THREE.MeshStandardMaterial({ color: mode === 'full' ? 0x5f7f45 : 0xc9cdb8, roughness: 1 }))
    g.rotation.x = -Math.PI / 2; g.receiveShadow = true; w.add(g)
    yield
    w.add(yield* pathMeshSteps(compiled.paths, mode, compiled.waters))
    yield
    const S = yield* buildSteps(compiled.parts, M, { override: mode === 'full' ? null : (p) => (p.prim === 'plane' ? null : p.mat === 'flat' ? 'flat' : 'matte') })
    w.add(S.group)
    if (mode !== 'full') w.add(zoneMesh(compiled))
    yield
    let c = null
    if (mode === 'full' && compiled.spots.length && crowdFactory) { const co = { seed: 7, ...crowdOpts }; c = crowdFactory.steps ? yield* crowdFactory.steps(compiled.spots, co) : crowdFactory(compiled.spots, co); w.add(c.group) }
    w.userData.unused = Object.values(M)   // materials no mesh took still hold their maps
    w.userData.batches = S.batches   // for pose(): a preview moves their instances
    return { group: w, crowd: c, site: site1, batches: S.batches.length, update: S.update }
  }
  /** Free everything a built set holds on the GPU. */
  function freeSet(w: Json) {
    if (!w) return
    const mats = new Set([...(w.userData.unused || []), ...(w.userData.warm || [])])
    w.traverse((o: Json) => { o.geometry?.dispose?.(); for (const m of ([] as Json[]).concat(o.material || [], o.customDepthMaterial || [], o.customDistanceMaterial || [])) mats.add(m); if (o.isInstancedMesh) o.dispose?.() })
    for (const m of mats) { for (const v of Object.values(m) as Json[]) if (v?.isTexture) v.dispose(); m.dispose() }
    w.userData.atlas?.dispose?.()
  }
  /** Swap a built set in (synchronous: nothing can run between taking the old one out and putting the new one in). */
  function swapIn(B: Json) {
    if (world) { scene.remove(world); freeSet(world) }
    world = B.group; crowd = B.crowd; site = B.site
    const fogFar = Math.max(400, Math.max(site.w, site.d) * 2.6); persp.far = Math.max(4000, Math.max(site.w, site.d) * 3); persp.updateProjectionMatrix(); scene.fog = new THREE.Fog(sky, fogFar * 0.35, fogFar); fogBase = [fogFar * 0.35, fogFar]
    scene.add(world)
    return { batches: B.batches, update: B.update }
  }
  function load(compiled: Compiled, atlas: Atlas | null, opts?: LoadOptions) { const it = loadSteps(compiled, atlas, opts); for (;;) { const r = it.next(); if (r.done) return swapIn(r.value) } }
  const tick = () => new Promise<void>((res) => { const ch = new MessageChannel(); ch.port1.onmessage = () => res(); ch.port2.postMessage(0) })
  /** load() in steps, then the GPU uploads one texture page per slice (each 2048² page is its own short task) and
   *  the shaders compile ahead of the first frame, so opening a big set never blocks the page for long.
   *  stale(): true once a newer build has started; this one then stops at its next step, frees what it made and
   *  returns null.
   *  The GPU part (uploads, shader compile, the swap) runs for one build at a time (gpuLock), and the new set's
   *  shaders are compiled BEFORE it is swapped in, on the new set alone: so a newer build can never free materials
   *  an older build is still compiling, and an overtaken build always settles (null), never hangs. A shader compile
   *  that doesn't finish in 10 s is left to the first frame. */
  let gpuLock = Promise.resolve()
  const withGpu = (fn: Json) => { const run = gpuLock.then(fn, fn); gpuLock = run.then(() => {}, () => {}); return run }
  const BAND = 256
  /** One redrawn cell of an uploaded page, sent in bands of rows (with its padding), each after the GPU took the last;
   *  then the page's mip levels are made again. Runs under the GPU lock, after any build's own uploads. */
  const cellJobs = new Set<Json>()   // cell uploads not finished: a shot taken meanwhile sends just those cells first
  /** Before a frame: the redrawn cells whose band upload hasn't finished are sent now, each as one block of its own
   *  rows (read from the page canvas, a few ms for a big cell), then the page's mip levels are made again. Never the
   *  whole 2048² page (a whole page re-sent in one frame blocks the page for 50+ ms). A page that can't take a cell
   *  (not uploaded yet, or anything odd) is uploaded whole, as before. */
  function flushArt() {
    if (!cellJobs.size) return
    const gl = (renderer.getContext() as Json), mips = new Set<Json>()
    for (const j of cellJobs) { j.off = true; if (cellNow(gl, j)) mips.add(j.tx); else j.tx.needsUpdate = true }
    cellJobs.clear()
    for (const tx of mips) {
      const glTex = props(tx).__webglTexture; if (!glTex) continue
      renderer.state.bindTexture(gl.TEXTURE_2D, glTex); if (tx.generateMipmaps) gl.generateMipmap(gl.TEXTURE_2D)
      props(tx.source).__version = tx.source.version
    }
  }
  function cellNow(gl: Json, { tx, cv, cell }: Json) {
    const glTex = props(tx).__webglTexture; if (!glTex || tx.image !== cv || !renderer.capabilities.isWebGL2) return false
    try {
      const H = cv.height, x0 = Math.max(0, cell.x - cell.pad), y0 = Math.max(0, cell.y - cell.pad)
      const x1 = Math.min(cv.width, cell.x + cell.w + cell.pad), y1 = Math.min(H, cell.y + cell.h + cell.pad), W = x1 - x0, h = y1 - y0
      const d = cv.getContext('2d').getImageData(x0, y0, W, h).data, row = W * 4, out = new Uint8Array(d.length)
      // canvas row y is texture row H - 1 - y (the page is shown the right way up, as flipY would)
      for (let y = 0; y < h; y++) out.set(d.subarray(y * row, (y + 1) * row), (h - 1 - y) * row)
      renderer.state.bindTexture(gl.TEXTURE_2D, glTex)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0); gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0); gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, H - y1, W, h, gl.RGBA, gl.UNSIGNED_BYTE, out)
      return true
    } catch { return false }
  }
  function uploadCell(tx: Json, cv: Json, cell: Json) {
    const job = { tx, cv, cell, off: false }; cellJobs.add(job)
    return withGpu(async () => {
      if (job.off) return; try { await cellBands(tx, cv, cell, job) } finally { cellJobs.delete(job) }
    })
  }
  async function cellBands(tx: Json, cv: Json, cell: Json, job: Json) {
    {
      const gl = (renderer.getContext() as Json), glTex = props(tx).__webglTexture; if (!glTex || tx.image !== cv) { tx.needsUpdate = true; return }
      const H = cv.height, x0 = Math.max(0, cell.x - cell.pad), y0 = Math.max(0, cell.y - cell.pad)
      const x1 = Math.min(cv.width, cell.x + cell.w + cell.pad), y1 = Math.min(H, cell.y + cell.h + cell.pad), W = x1 - x0
      try {
        let fence = null
        for (let y = y0; y < y1; y += BAND) {
          const h = Math.min(BAND, y1 - y)
          const bm = await createImageBitmap(cv, x0, y, W, h, { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
          if (fence) { for (let k = 0; k < 200 && gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED; k++) await tick(); gl.deleteSync(fence); fence = null }
          if (job.off || !props(tx).__webglTexture) { bm.close?.(); return }   // a shot sent it whole, or the set was freed
          renderer.state.bindTexture(gl.TEXTURE_2D, glTex)
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
          gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, H - y - h, W, h, gl.RGBA, gl.UNSIGNED_BYTE, bm); bm.close?.()
          fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); await tick()
        }
        if (fence) gl.deleteSync(fence)
        if (job.off || !props(tx).__webglTexture) return
        renderer.state.bindTexture(gl.TEXTURE_2D, glTex); if (tx.generateMipmaps) gl.generateMipmap(gl.TEXTURE_2D)
        props(tx.source).__version = tx.source.version
      } catch { tx.needsUpdate = true }   // anything odd: the whole page at the next frame
    }
  }
  async function uploadBands(tx: Json, cv: Json, stale: Json) {
    if (typeof createImageBitmap !== 'function' || !renderer.capabilities.isWebGL2) return false
    const gl = (renderer.getContext() as Json), W = cv.width, H = cv.height
    try {
      // allocate only: the texture's image says the size; no pixels are sent
      tx.image = { width: W, height: H }; tx.flipY = false; tx.source.dataReady = false; tx.needsUpdate = true
      renderer.initTexture(tx)
      const glTex = props(tx).__webglTexture; if (!glTex) return false
      let fence = null
      for (let y = 0; y < H; y += BAND) {
        const h = Math.min(BAND, H - y)
        const bm = await createImageBitmap(cv, 0, y, W, h, { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
        await tick(); if (stale()) { bm.close?.(); return false }
        // the GPU must have taken the last band before the next goes in: a full command buffer makes the main thread
        // wait (a 64 ms task on a busy machine); the fence is polled between tasks, so the wait is spread out
        if (fence) { for (let k = 0; k < 200 && gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED; k++) { await tick(); if (stale()) { gl.deleteSync(fence); bm.close?.(); return false } } gl.deleteSync(fence); fence = null }
        renderer.state.bindTexture(gl.TEXTURE_2D, glTex)
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
        // canvas row y is texture row H - y - h (the page is shown the right way up, as flipY would)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, H - y - h, W, h, gl.RGBA, gl.UNSIGNED_BYTE, bm); bm.close?.(); fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush()
      }
      await tick(); if (fence) gl.deleteSync(fence); if (stale()) return false
      renderer.state.bindTexture(gl.TEXTURE_2D, glTex)
      if (tx.generateMipmaps) gl.generateMipmap(gl.TEXTURE_2D)
      tx.source.dataReady = true
      // later redraws of this page (a replaced artwork) upload the canvas as usual
      tx.image = cv; tx.flipY = true; tx.__bandUploaded = true
      props(tx.source).__version = tx.source.version   // the pixels sent are the canvas as it is now
      return true
    } catch { return false }
  }
  async function loadAsync(compiled: Compiled, atlas: Atlas | null, opts: LoadOptions = {}) {
    const stale = opts.stale || (() => false)
    const prof = opts.prof; let t = performance.now(); const mark = (k: Json) => { if (prof) { const n = performance.now(); prof.push([k, Math.round(n - t)]); t = n } }
    const it: Json = loadSteps(compiled, atlas, opts); let B: Json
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
        const tx: Json = atlas!.pages[i], cv = atlas!.canvases[i]
        if (!(await uploadBands(tx, cv, stale))) { if (stale()) { freeSet(B.group); return null }; tx.image = cv; tx.flipY = true; tx.source.dataReady = true; tx.needsUpdate = true; renderer.initTexture(tx) }
        mark('page')
      }
      if (atlas) atlas.onLive = (p: Json, cell: Json) => { const tx = atlas.pages[p]; uploadCell(tx, atlas.canvases[p], cell) }
      await tick()
      if (stale()) { freeSet(B.group); return null }
      // the new set's programs, compiled with the scene's lights, before anyone can see it (see warmPrograms)
      t = performance.now()
      let ok = true; try { ok = await warmPrograms(B.group, compiled, stale) } catch { /* left to the first frame */ }
      if (!ok) { freeSet(B.group); return null }
      mark('shaders')
      if (stale()) { freeSet(B.group); return null }
      return swapIn(B)
    })
  }
  /** Every program the set's first frame would use, made and linked before it, so the frame makes none: the set's
   *  own materials, the shadow pass's depth programs (one link is 60-100 ms with a software GPU, and the shadow pass
   *  is drawn first in a frame), and, when the plan has a plan view, every material without fog. Each is made as the
   *  frame would make it (three keys programs by their parameters, so the frame finds them). A program is linked by
   *  the driver in the background, but its first use (its link log and uniforms) waits for that, and a software GPU
   *  says "linked" before it is: so the programs are made one at a time, each used at once, a task each (~5-10 ms),
   *  never a set's worth in one frame. The depth materials made here are kept with the set (they hold their
   *  programs until the frame takes them) and freed with it. Returns false if a newer build started. */
  const SHADOW_SIDE = { [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide }
  let warmRT = null
  async function warmPrograms(group: Json, compiled: Json, stale: Json) {
    const todo: Json[] = []   // [object, material, how]
    group.traverse((o: Json) => { if (o.isMesh || o.isPoints || o.isLine || o.isSprite) for (const m of ([] as Json[]).concat(o.material || [])) if (m) todo.push([o, m, 'main']) })
    if (renderer.shadowMap.enabled && renderer.shadowMap.type !== THREE.VSMShadowMap) {
      // what WebGLShadowMap.getDepthMaterial does for each caster (a directional light: depth, not distance), for
      // every mesh that casts or may later (a crowd level is hidden until it has people)
      const seen = new Map(), keep = group.userData.warm ||= []
      group.traverse((o: Json) => {
        if (!o.isMesh || !o.castShadow) return
        for (const m of ([] as Json[]).concat(o.material || [])) {
          if (!m || !m.visible) continue
          let d = o.customDepthMaterial
          if (!d) {
            const sig = [o.isInstancedMesh, !!o.instanceColor, o.isSkinnedMesh, !!o.morphTargetInfluences, Object.keys(o.geometry.attributes).sort().join(), Object.keys(o.geometry.morphAttributes || {}).join(), m.side, m.shadowSide, m.map?.uuid, m.alphaMap?.uuid, m.alphaTest, m.alphaToCoverage, m.displacementMap?.uuid, m.wireframe, m.clipShadows].join('|')
            if (seen.has(sig)) continue
            d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }); seen.set(sig, d); keep.push(d)
          }
          d.visible = m.visible; d.wireframe = m.wireframe; d.side = m.shadowSide !== null && m.shadowSide !== undefined ? m.shadowSide : (SHADOW_SIDE as Json)[m.side]
          d.alphaMap = m.alphaMap; d.alphaTest = m.alphaToCoverage === true ? 0.5 : m.alphaTest; d.map = m.map
          d.clipShadows = m.clipShadows; d.clippingPlanes = m.clippingPlanes; d.clipIntersection = m.clipIntersection
          d.displacementMap = m.displacementMap; d.displacementScale = m.displacementScale; d.displacementBias = m.displacementBias
          d.wireframeLinewidth = m.wireframeLinewidth; d.linewidth = m.linewidth
          todo.push([o, d, 'depth'])
        }
      })
    }
    // a plan view is drawn without fog: its programs too
    if (compiled?.cams?.some((c: Json) => c.plan)) for (const [o, m, how] of todo.slice()) if (how === 'main') todo.push([o, m, 'nofog'])
    const used = new Set(); let n = 0
    for (const [o, m, how] of todo) {
      const px = Object.create(o); px.material = m   // the object as it is, drawn with this material
      const one = { traverse: (f: Json) => f(px), traverseVisible() {} }
      const was = renderer.getRenderTarget(), fog = scene.fog
      // the shadow pass draws into a render target (no tone mapping, linear output) with no scene (no fog), and the
      // scene's lights: so its programs are made that way
      if (how === 'depth') { warmRT ||= new THREE.WebGLRenderTarget(1, 1); renderer.setRenderTarget(warmRT) }
      if (how !== 'main') scene.fog = null
      try { renderer.compile(one as Json, how === 'depth' ? sun.shadow.camera : how === 'nofog' ? ortho : persp, scene) } finally { scene.fog = fog; renderer.setRenderTarget(was) }
      let fresh = false
      for (const pr of props(m).programs?.values() || []) if (!used.has(pr)) { used.add(pr); fresh = true; pr.getUniforms() }
      if (fresh || (++n & 31) === 0) { await tick(); if (stale()) return false }
    }
    return true
  }
  async function budgetAsync(cams: Json, B: Json, stale = () => false) { const out = []; for (const c of cams) { await tick(); if (stale()) return null; out.push(...budget([c], B)) } return out }
  function budget(cams: Json, B: Json) {
    if (!world) return []
    const out = [], fr = new THREE.Frustum(), m = new THREE.Matrix4(), crowdSet = new Set(); crowd?.group.traverse((o: Json) => crowdSet.add(o))
    const triOf = (g: Json) => (g.index ? g.index.count : g.attributes.position.count) / 3
    for (const c of cams) {
      if (!c.plan && !(c.pos && c.look)) continue   // an attached camera is budgeted where it rides (run.js resolves it)
      const cam = setCamera(c); cam.updateMatrixWorld(); fr.setFromProjectionMatrix(m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse))
      fitShadow(cam); const sc = sun.shadow.camera; sc.updateMatrixWorld(); sun.updateMatrixWorld(); sc.matrixWorldInverse.copy(sc.matrixWorld).invert()
      const sfr = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(sc.projectionMatrix, sc.matrixWorldInverse))
      let calls = 0, tris = 0
      world.traverse((o: Json) => {
        if (!o.isMesh || !o.visible || crowdSet.has(o)) return
        const n = triOf(o.geometry) * (o.isInstancedMesh ? o.count : 1)
        if (!o.frustumCulled || fr.intersectsObject(o)) { calls++; tris += n }
        if (o.castShadow && (!o.frustumCulled || sfr.intersectsObject(o))) { calls++; tris += n }
      })
      if (crowd) { crowd.update(10, 0.6, cam, { fresh: true }); const st = crowd.stats(); calls += st.drawCalls + st.shadowDrawCalls; tris += st.triangles + st.shadowTriangles }
      if (c.measureOnly) { out.push({ name: c.name, calls, tris }); continue }
      if (calls > B.calls) out.push({ check: 'budget_calls', id: c.name, level: 'warn', calls, msg: `Camera ${quote(c.name)} will need about ${calls} draw calls (budget ${B.calls})`, fix: 'Fewer kinds of thing in view, or fewer art pages' })
      if (tris > B.tris) out.push({ check: 'budget_tris', id: c.name, level: 'warn', tris: Math.round(tris), msg: `Camera ${quote(c.name)} will draw about ${(tris / 1e6).toFixed(2)} M triangles (budget ${B.tris / 1e6} M)`, fix: 'Fewer detailed structures in view (wheels, rides), or move the camera' })
    }
    return out
  }

  /** The path ribbon, a step at a time (a GPS track has thousands of points). Each segment is its own quad (so a
   *  tight bend can't fold the ribbon inside out); each joint that turns gets a wedge on both sides, as many slices as
   *  the turn needs (a 1° turn is one sliver, not a 20-slice disc); the ends are round. Every face looks up. */
  function* pathMeshSteps(paths: Json, mode: Json, waters?: WaterRec[]) {
    // (a path is not drawn over water: a bridge carries it there, or the water_crossing check says it is missing)
    const dry = waters?.length ? (x: number, z: number) => !waterAt(waters, x, z) : null
    const pos: Json[] = [], col: Json[] = [], idx: Json[] = []; const c = new THREE.Color()
    let layer = 0, work = 0
    for (const p of paths.values()) {
      c.set(p.it.aisle ? 0xc7b48f : mode === 'full' ? 0xb8a88a : 0xc9a46a); const y = 0.02 + (layer++ % 4) * 0.004
      const S = p.S, hw = p.width / 2
      const vert = (x: Json, z: Json) => { pos.push(x, y, z); col.push(c.r, c.g, c.b); return pos.length / 3 - 1 }
      const tri = (a: Json, b: Json, d: Json) => { const ux = pos[b * 3] - pos[a * 3], uz = pos[b * 3 + 2] - pos[a * 3 + 2], vx = pos[d * 3] - pos[a * 3], vz = pos[d * 3 + 2] - pos[a * 3 + 2]; if (uz * vx - ux * vz < 0) idx.push(a, d, b); else idx.push(a, b, d) }
      for (let i = 0; i < S.length - 1; i++) {
        const a = S[i], b = S[i + 1], dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz); if (L < 1e-6) continue
        if (dry && !dry((a.x + b.x) / 2, (a.z + b.z) / 2)) continue
        const nx = -dz / L * hw, nz = dx / L * hw
        const v0 = vert(a.x + nx, a.z + nz), v1 = vert(a.x - nx, a.z - nz), v2 = vert(b.x + nx, b.z + nz), v3 = vert(b.x - nx, b.z - nz)
        tri(v0, v2, v1); tri(v1, v2, v3)
        if ((++work & 1023) === 0) yield
      }
      // a fan of slices around s from angle a0 to a1 (radians, the short way)
      const fan = (s: Json, a0: Json, a1: Json) => { let d = a1 - a0; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; const n = Math.max(1, Math.ceil(Math.abs(d) / 0.3)), o = vert(s.x, s.z); let prev = vert(s.x + Math.cos(a0) * hw, s.z + Math.sin(a0) * hw); for (let k = 1; k <= n; k++) { const t = a0 + d * k / n, v = vert(s.x + Math.cos(t) * hw, s.z + Math.sin(t) * hw); tri(o, prev, v); prev = v } }
      for (let i = 1; i < S.length - 1; i++) {
        const a = S[i - 1], b = S[i], d = S[i + 1]; const t1 = Math.atan2(b.z - a.z, b.x - a.x), t2 = Math.atan2(d.z - b.z, d.x - b.x); let dt = Math.abs(t2 - t1); if (dt > Math.PI) dt = 2 * Math.PI - dt
        if (dt > 0.01 && (!dry || dry(b.x, b.z))) { fan(b, t1 + Math.PI / 2, t2 + Math.PI / 2); fan(b, t1 - Math.PI / 2, t2 - Math.PI / 2) }
        if ((++work & 1023) === 0) yield
      }
      if (S.length > 1) { const a = S[0], b = S[1], t = Math.atan2(b.z - a.z, b.x - a.x); fan(a, t + Math.PI / 2, t + Math.PI); fan(a, t + Math.PI, t + 1.5 * Math.PI); const e = S[S.length - 1], f = S[S.length - 2], u = Math.atan2(e.z - f.z, e.x - f.x); fan(e, u - Math.PI / 2, u); fan(e, u, u + Math.PI / 2) }
    }
    yield
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
    const nrm = new Float32Array(pos.length); for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1; geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3)); geo.setIndex(idx)
    const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })); m.receiveShadow = true; return m
  }
  function zoneMesh(compiled: Json) {
    const grp = new THREE.Group(), mat = new THREE.MeshBasicMaterial({ color: 0x7f9bd1, transparent: true, opacity: 0.35, depthWrite: false })
    for (const r of compiled.items.values()) if (r.kind === 'crowd_zone') {
      const poly = zonePoly(r.it.zone)
      const sh = new THREE.Shape(poly.map(([x, zz]) => new THREE.Vector2(x, -zz))); const m = new THREE.Mesh(new THREE.ShapeGeometry(sh), mat); m.rotation.x = -Math.PI / 2; m.position.y = 0.06; grp.add(m)
    }
    return grp
  }

  /** Orbit / eye cameras: pos, look, fov. Plan: straight down, orthographic, no fog. */
  function setCamera(c: Json) {
    if (c.plan) {
      view = 'plan'; const asp = W / H, half = c.half || Math.max(site.d / 2, site.w / 2 / asp) * 1.04   // fit the whole site, letterboxed
      Object.assign(ortho, { left: -half * asp, right: half * asp, top: half, bottom: -half }); ortho.far = Math.max(2000, Math.max(site.w, site.d) * 2); ortho.position.set(c.at?.[0] ?? 0, 500, c.at?.[1] ?? 0); ortho.up.set(0, 0, -1); ortho.lookAt(c.at?.[0] ?? 0, 0, c.at?.[1] ?? 0); ortho.updateProjectionMatrix()
      return ortho
    }
    view = 'orbit'; const away = Math.hypot(c.pos[0], c.pos[2]); persp.far = Math.max(4000, away + Math.max(site.w, site.d) * 3); persp.position.set(c.pos[0], c.pos[1], c.pos[2]); persp.fov = c.fov || 45; persp.aspect = c.aspect || W / H; persp.updateProjectionMatrix()
    // straight up or down: lookAt's up vector is parallel to the view, so pick another (no NaN in the matrix)
    const d = new THREE.Vector3(c.look[0], c.look[1], c.look[2]).sub(persp.position).normalize(); if (Math.abs(d.y) > 0.999) persp.up.set(0, 0, -1); else persp.up.set(0, 1, 0)
    persp.lookAt(new THREE.Vector3(...c.look)); return persp
  }
  function render(c: Json, t = 10, hype = 0) {
    flushArt()
    const cam = setCamera(c); const fogKeep = scene.fog; if (view === 'plan') scene.fog = null
    // fog is measured from the site, not the camera: a camera far outside still sees the site, small
    const away = Math.hypot(cam.position.x, cam.position.z), base = fogBase; const fog0 = scene.fog as THREE.Fog | null; if (fog0 && base) { fog0.near = Math.max(base[0], away - Math.max(site.w, site.d)); fog0.far = Math.max(base[1], away + Math.max(site.w, site.d) * 2) }
    const sh = fitShadow(cam)
    const t0 = performance.now(); crowd?.update(t, hype, cam, { fresh: true }); const crowdMs = performance.now() - t0
    // a camera with its own aspect (9:16 for Reels) is drawn pillarboxed: exactly its frame, centred, black around it
    const asp = view === 'plan' ? W / H : (c.aspect || W / H), vw = Math.min(W, H * asp), vh = vw / asp
    renderer.info.reset()
    if (Math.abs(asp - W / H) > 1e-3) { renderer.setScissorTest(false); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.setViewport((W - vw) / 2, (H - vh) / 2, vw, vh); renderer.setScissor((W - vw) / 2, (H - vh) / 2, vw, vh); renderer.setScissorTest(true) }
    renderer.render(scene, cam); scene.fog = fogKeep
    renderer.setScissorTest(false); renderer.setViewport(0, 0, W, H)
    return { calls: renderer.info.render.calls, tris: renderer.info.render.triangles, crowdMs: +crowdMs.toFixed(2), shadowTexelCm: +sh.texelCm.toFixed(1), crowd: crowd?.stats?.() }
  }
  /** Where a world point lands on screen (for labels). */
  function project(x: Json, y: Json, z: Json, c: Json) { const cam = setCamera(c); const v = new THREE.Vector3(x, y, z).project(cam); return [Math.round((v.x + 1) / 2 * W), Math.round((1 - v.y) / 2 * H), v.z < 1] }
  function census() {
    let meshes = 0, instances = 0; const mats = new Set(), texs = new Set()
    scene.traverse((o: Json) => { if (!o.isMesh) return; meshes++; if (o.isInstancedMesh) instances += o.count; (Array.isArray(o.material) ? o.material : [o.material]).forEach((m: Json) => { mats.add(m.uuid); if (m.map) texs.add(m.map.uuid) }) })
    return { meshes, instances, materials: mats.size, textures: texs.size, heapMB: (performance as Json).memory ? Math.round((performance as Json).memory.usedJSHeapSize / 1048576) : null }
  }
  /** Draw at a new size (CSS-free: the canvas's own pixels). The cameras' aspect follows. */
  function resize(w: number, h: number) { W = Math.max(1, Math.round(w)); H = Math.max(1, Math.round(h)); renderer.setSize(W, H, false); persp.aspect = W / H; persp.updateProjectionMatrix() }
  /** A preview of the set on screen, no rebuild: parts by sid moved by a world matrix, or hidden (null); null puts
   *  every part back (render/batch.ts poseBatches). */
  function pose(by: ReadonlyMap<string, THREE.Matrix4 | null> | null) { return poseBatches(world?.userData.batches ?? [], by) }
  return { renderer, scene, load, loadAsync, freeSet, budget, budgetAsync, render, project, census, setCamera, resize, pose, get size() { return { W, H } }, get world() { return world }, get crowd() { return crowd } }
}

export type Scene = ReturnType<typeof createScene>
export type { Built }
