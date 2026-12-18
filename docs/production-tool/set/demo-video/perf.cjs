const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
  await p.goto('http://127.0.0.1:8765/set2perf.html'); await p.waitForFunction(() => window.ready === true, null, { timeout: 60000 });
  for (const t of [20, 49.5, 58]) {
    await p.evaluate((t) => window.frame('room', t), t);
    const r = await p.evaluate(() => {
      const R = window.__r, S = window.__s; R.info.autoReset = true
      let meshes = 0, inst = 0, instCount = 0, tris = 0, mats = new Set(), texs = new Set(), texBytes = 0
      S.traverse((o) => { if (!o.isMesh || !o.visible) return; meshes++; const g = o.geometry; const tri = (g.index ? g.index.count : g.attributes.position.count) / 3
        if (o.isInstancedMesh) { inst++; instCount += o.count; tris += tri * o.count } else tris += tri
        const ms = Array.isArray(o.material) ? o.material : [o.material]; ms.forEach((m) => { mats.add(m.uuid); ['map', 'emissiveMap'].forEach((k) => { const tx = m[k]; if (tx && !texs.has(tx.uuid)) { texs.add(tx.uuid); const im = tx.image || tx.userData?.canvas; if (im) texBytes += im.width * im.height * 4 * 1.33 } }) }) })
      const t0 = performance.now(); R.render(S, window.__cam); 
      return { meshes, instanced: inst, instances: instCount, tris: Math.round(tris), materials: mats.size, textures: texs.size, texMB: +(texBytes / 1048576).toFixed(1), calls: R.info.render.calls, rTris: R.info.render.triangles, gpuTex: R.info.memory.textures, gpuGeo: R.info.memory.geometries, people: window.__people.count }
    })
    console.log(t, JSON.stringify(r))
  }
  await b.close();
})();
