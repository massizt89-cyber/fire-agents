/* FIRE AGENTS v10.2 — game strategi kebakaran hutan + angin (OpenGame Game Jam #1)
   v10.2 (17 Des 2026, QA): ajar-saat-butuh — layar mulai 2 baris; sekat
   diajarkan ±10 dtk pertama, ramalan saat pertama berubah, air/isi ulang
   saat tangki pertama <30%, kontrol di baris HUD, rumus skor di layar
   akhir. Hanya penyajian petunjuk; logika permainan tidak diubah.
   Dibangun baru 7 Des 2026. Three.js r128 (UMD, vendor lokal). Berkas statis, tanpa server.
   Struktur: util -> config -> state -> medan -> scene -> vegetasi -> desa -> kru ->
   angin -> simulasi api -> partikel -> logika kru -> input/kamera -> HUD -> menang/kalah -> loop */
(function () {
'use strict';

/* ================= 0. UTIL ================= */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function makeNoise2D(seed) {
  const rand = mulberry32(seed);
  const perm = new Uint8Array(512);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) { const j = (rand() * (i + 1)) | 0; const t = p[i]; p[i] = p[j]; p[j] = t; }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  function fade(t) { return t * t * t * (t * (t * 6 - 15) + 10); }
  function grad(h, x, y) {
    switch (h & 3) { case 0: return x + y; case 1: return -x + y; case 2: return x - y; default: return -x - y; }
  }
  return function (x, y) {
    const X = Math.floor(x), Y = Math.floor(y);
    const xf = x - X, yf = y - Y;
    const u = fade(xf), v = fade(yf);
    const aa = grad(perm[(perm[X & 255] + Y) & 255], xf, yf);
    const ba = grad(perm[(perm[(X + 1) & 255] + Y) & 255], xf - 1, yf);
    const ab = grad(perm[(perm[X & 255] + Y + 1) & 255], xf, yf - 1);
    const bb = grad(perm[(perm[(X + 1) & 255] + Y + 1) & 255], xf - 1, yf - 1);
    const x1 = aa + u * (ba - aa), x2 = ab + u * (bb - ab);
    return (x1 + v * (x2 - x1)) * 0.5 + 0.5; // 0..1
  };
}
const clamp = (v, a, b) => v < a ? a : (v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const TAU = Math.PI * 2;
function angLerp(a, b, t) {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU;
  return a + d * t;
}
function angDiff(a, b) { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; }
const DIRS_ID = ['East', 'North-East', 'North', 'North-West', 'West', 'South-West', 'South', 'South-East'];
function dirName(angleRad) { // angle: arah angin BERTIUP KE (0 = +x timur, -z utara)
  const deg = ((angleRad * 180 / Math.PI) % 360 + 360) % 360;
  return DIRS_ID[Math.round(deg / 45) % 8];
}
function fmtTime(s) { s = Math.floor(s); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); }
function fmtNum(n, d) { return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); }


/* ================= AUDIO (v10.3) =================
   Playtester OpenGame tidak mendengar suara sama sekali karena game
   memang belum punya audio. Semua suara prosedural WebAudio (tanpa aset
   luar): angin, derak api, semprotan air, alarm peringatan, kicau ambiens.
   AudioContext dibuat/dilanjutkan HANYA sesudah gestur pemain (klik
   tombol mulai / pointer / tombol) supaya lolos autoplay policy. */
const AU = { ctx: null, master: null, windGain: null, fireGain: null, sprayGain: null,
             muted: false, started: false, chirpAt: 0, crackleAt: 0 };
function initAudio() {
  if (AU.ctx) { if (AU.ctx.state === 'suspended') AU.ctx.resume(); return; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  const ctx = AU.ctx = new AC();
  AU.master = ctx.createGain(); AU.master.gain.value = AU.muted ? 0 : 0.9;
  AU.master.connect(ctx.destination);
  const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0); let last = 0;
  for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; last = (last + 0.02 * w) / 1.02; d[i] = w * 0.5 + last * 2.2; }
  AU.noiseBuf = buf;
  const mk = (type, freq, q, gain) => {
    const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); g.gain.value = gain;
    src.connect(f); f.connect(g); g.connect(AU.master); src.start();
    return g;
  };
  AU.windGain = mk('bandpass', 480, 0.6, 0.0);   // hembusan angin
  AU.fireGain = mk('lowpass', 320, 0.4, 0.0);    // gemuruh api
  AU.sprayGain = mk('highpass', 2600, 0.7, 0.0); // desis semprotan air
  AU.started = true;
  if (ctx.state === 'suspended') ctx.resume();
}
function playAlarm() {
  if (!AU.ctx || AU.muted) return;
  const ctx = AU.ctx, t = ctx.currentTime;
  for (let k = 0; k < 2; k++) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'square'; o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, t + k * 0.22);
    g.gain.exponentialRampToValueAtTime(0.06, t + k * 0.22 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + k * 0.22 + 0.18);
    o.connect(g); g.connect(AU.master); o.start(t + k * 0.22); o.stop(t + k * 0.22 + 0.2);
  }
}
function chirp() { // ambiens lingkungan: kicau burung jauh
  const ctx = AU.ctx, t = ctx.currentTime;
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(2400 + Math.random() * 800, t);
  o.frequency.exponentialRampToValueAtTime(3200 + Math.random() * 600, t + 0.09);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.015, t + 0.03);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
  o.connect(g); g.connect(AU.master); o.start(t); o.stop(t + 0.2);
}
function crackle(intensity) { // derak api sesekali
  const ctx = AU.ctx, t = ctx.currentTime;
  const src = ctx.createBufferSource(); src.buffer = AU.noiseBuf;
  src.playbackRate.value = 1.6 + Math.random();
  const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 900 + Math.random() * 1600; f.Q.value = 2;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.05 * intensity, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05 + Math.random() * 0.06);
  src.connect(f); f.connect(g); g.connect(AU.master);
  src.start(t, Math.random() * 1.5); src.stop(t + 0.15);
}
let auAcc = 0;
function updateAudio(dt) {
  if (!AU.ctx || AU.ctx.state !== 'running') return;
  auAcc += dt; if (auAcc < 0.2) return; auAcc = 0;
  const t = AU.ctx.currentTime, ramp = (g, v) => g.gain.setTargetAtTime(AU.muted ? 0 : v, t, 0.25);
  const burning = countBurning();
  ramp(AU.windGain, G.running && !G.paused ? 0.02 + Math.min(0.1, G.wind.speed * 0.012 + G.wind.gust * 0.05) : 0.008);
  ramp(AU.fireGain, Math.min(0.16, burning * 0.0016));
  const spraying = G.crews.some(c => !c.down && c.state === 'spray' && c.water > 0 &&
    c.sprayTarget && Math.hypot(c.sprayTarget.x - c.x, c.sprayTarget.z - c.z) <= 16);
  ramp(AU.sprayGain, spraying ? 0.11 : 0);
  if (G.running && !G.paused && !AU.muted) {
    if (burning > 0 && t >= AU.crackleAt) { crackle(Math.min(1, burning / 60)); AU.crackleAt = t + 0.08 + Math.random() * 0.35; }
    if (t >= AU.chirpAt) { chirp(); AU.chirpAt = t + 4 + Math.random() * 7; }
  }
}

/* ================= 1. KONFIG ================= */
const CFG = {
  GRID: 72, CELL: 4,            // peta 72x72 sel x 4 m = 288 m
  TICK: 0.25,                   // langkah simulasi api (detik sim)
  CREWS: 3, MEMBERS: 3,         // 3 regu x 3 orang
  TANK: 100,                    // air per regu
  SPRAY_DRAIN: 7,               // air/detik saat menyemprot
  SPRAY_RANGE: 15, SPRAY_HALF_ANGLE: 0.32, SPRAY_EXTINGUISH: 0.55,
  CUT_WIDTH: 5.0,               // lebar sekat (meter, radius dari jalur regu -> strip ~10 m)
  CUT_SPEED: 3.5,               // m/detik saat memotong
  WALK_SPEED: 3.4, RUN_SPEED: 5.6,
  CREW_HP: 100,
  HOUSES: 8, PEOPLE: 12,
  FIRE_PARTICLES: 2200, CORE_PARTICLES: 1200, SMOKE_PARTICLES: 800,
  EMBER_PARTICLES: 380, SPARK_PARTICLES: 900, JET_PARTICLES: 700,
  BEST_KEY: 'emberline_best_v1'
};
const MAP_HALF = CFG.GRID * CFG.CELL / 2; // 144

/* ================= 2. STATE ================= */
const G = {
  seed: 20261207,
  running: false, over: false, paused: false, started: false,
  simTime: 0, speed: 1, score: 0,
  grid: null,            // {fuel, moist, moistBase, state, burn, heat} Float32/Uint8 arrays
  heights: null,         // Float32Array (GRID+1)^2
  noise: null,
  wind: { angle: 0, speed: 3.4, baseAngle: 0, baseSpeed: 3.4, gust: 0,
          mode: 'calm', shiftAt: 0, shiftTo: 0, shiftSpeed: 7, holdUntil: 0, warned: false },
  crews: [], houses: [], people: [],
  stats: { burnedHa: 0, waterUsed: 0, housesSaved: CFG.HOUSES, peopleSaved: CFG.PEOPLE,
           crewsDown: 0, cutMeters: 0 },
  selected: 0, tool: 'move', // move | cut | spray
  cam: { tx: 8, tz: 0, dist: 125 },
  keys: {},
  fps: { frames: 0, acc: 0, value: 0, simMs: 0, jsMs: 0, renderMs: 0 },
  perf: { ticks: 0, simMs: 0 },
  dirtyCells: new Set(),
  cutSegments: [], // v8: segmen sekat yang dipesan (untuk penanda celah di minimap)
  result: null,
  // v10.2 ajar-saat-butuh: keadaan sekali-tampil petunjuk saja.
  // Tidak dibaca simulasi/api/angin/skor/regu mana pun.
  teach: { cut: false, forecast: false, water: false, queue: [], current: null }
};
const N = CFG.GRID, CELL = CFG.CELL;
const idx = (i, j) => j * N + i;
const inGrid = (i, j) => i >= 0 && j >= 0 && i < N && j < N;
function cellOf(x, z) { return { i: clamp(Math.floor(x / CELL + N / 2), 0, N - 1), j: clamp(Math.floor(z / CELL + N / 2), 0, N - 1) }; }
function cellCenter(i, j) { return { x: (i - N / 2 + 0.5) * CELL, z: (j - N / 2 + 0.5) * CELL }; }

/* ================= 3. MEDAN ================= */
function terrainHeight(x, z) {
  const n = G.noise;
  let h = 0;
  h += (n(x * 0.012 + 3.7, z * 0.012 + 9.1) - 0.5) * 7.0;
  h += (n(x * 0.035 + 11.2, z * 0.035 + 4.4) - 0.5) * 2.4;
  h += (n(x * 0.09 + 1.3, z * 0.09 + 7.7) - 0.5) * 0.7;
  // sungai di barat: lembah
  const riverD = x + 118; // jarak dari garis sungai x=-118
  if (riverD < 14) h = lerp(-1.6, h, clamp((riverD + 4) / 18, 0, 1));
  // dataran desa di timur: ratakan
  const dx = x - 104, dz = z - 0;
  const dv = Math.sqrt(dx * dx + dz * dz);
  if (dv < 34) h = lerp(1.1, h, clamp((dv - 12) / 22, 0, 1));
  return h;
}
function buildTerrainData(seed) {
  G.noise = makeNoise2D(seed);
  const rand = mulberry32(seed + 77);
  G.heights = new Float32Array((N + 1) * (N + 1));
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
    const x = (i - N / 2) * CELL, z = (j - N / 2) * CELL;
    G.heights[j * (N + 1) + i] = terrainHeight(x, z);
  }
  const fuel = new Float32Array(N * N), moist = new Float32Array(N * N),
        moistBase = new Float32Array(N * N), state = new Uint8Array(N * N),
        burn = new Float32Array(N * N), heat = new Float32Array(N * N);
  const n = G.noise;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const c = idx(i, j), cc = cellCenter(i, j);
    const patch = n(cc.x * 0.02 + 5.5, cc.z * 0.02 + 2.2);       // petak hutan
    const patch2 = n(cc.x * 0.05 + 9.9, cc.z * 0.05 + 8.8);     // variasi halus
    let f = 0.32 + patch * 0.55 + (patch2 - 0.5) * 0.2;
    // koridor hutan: sabuk bahan bakar padat dari titik nyala ke desa —
    // menjamin api punya jalur yang bisa terbakar sampai ke desa (tanpa ini
    // api bisa mati sendiri di petak rumput jarang)
    if (cc.x > -78 && cc.x < 96 && Math.abs(cc.z) < 62) f = Math.max(f, 0.58 + patch2 * 0.25);
    // jalur tanah / jalan setapak desa->hutan: bahan bakar rendah
    const roadD = Math.abs(cc.z - (-6 + Math.sin(cc.x * 0.02) * 8));
    if (cc.x > -20 && cc.x < 100 && roadD < 4) f = Math.min(f, 0.22);
    // dekat sungai: basah, bahan bakar rendah
    if (cc.x < -104) f = Math.min(f, 0.25);
    // dalam desa (v3): LANTAI bahan bakar 0,5 — api harus bertahan di desa
    // sampai semua rumah hangus; di v1/v2 cap 0,42 membuat api padam
    // dengan 1 rumah tersisa (diam saja bisa menang)
    const dv = Math.hypot(cc.x - 104, cc.z);
    if (dv < 30) f = clamp(Math.max(f, 0.5), 0.05, 0.62);
    fuel[c] = clamp(f, 0.05, 1);
    let m = 0.12 + n(cc.x * 0.03 + 1.1, cc.z * 0.03 + 6.6) * 0.2;
    if (cc.x < -100) m = 0.65;
    moistBase[c] = clamp(m, 0.05, 0.8);
    moist[c] = moistBase[c];
  }
  G.grid = { fuel, moist, moistBase, state, burn, heat };
  G.riverX = -118;
  // nyala awal: GARIS api selebar ~84 m di hutan barat (x -62), bukan 3 titik kecil —
  // garis yang lebar punya daya tahan: satu kali angin berbalik tidak bisa mematikannya.
  G.ignitions = [];
  for (let k = 0; k <= 10; k++) {
    G.ignitions.push({ x: -62 + (rand() - 0.5) * 6, z: -42 + k * 8.4 + (rand() - 0.5) * 4 });
  }
  G.dirtyCells = new Set();
}

/* ================= 4. SCENE THREE.JS ================= */
let renderer, scene, camera, sunLight, hemiLight;
let terrainMesh, terrainGeo, terrainColors;
let grassMesh, trunkMesh, canopyMesh, branchMesh, treeData = [];
let blobBase = [], blobColor = [], branchBase = [], treeLODState = [];
let riverMesh, houseMeshes = [], crewMeshes = [];
let windUniforms = { uWind: { value: new THREE.Vector2(1, 0) }, uTime: { value: 0 }, uGust: { value: 0 } };
let flameTexture, smokeTexture, glowTexture;

function makeRadialTexture(stops, size) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size || 64;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  stops.forEach(s => g.addColorStop(s[0], s[1]));
  ctx.fillStyle = g; ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(cv); tex.needsUpdate = true; return tex;
}
function makeLeafTexture() {
  // tekstur daun: gugus daun kecil + celah gelap — memberi permukaan gugus
  // tampilan dedaunan, bukan plastik polos (v2)
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#4a7a2e'; ctx.fillRect(0, 0, 128, 128);
  const rand = mulberry32(777);
  for (let i = 0; i < 260; i++) {
    const x = rand() * 128, y = rand() * 128, r = 3 + rand() * 7;
    const g = 70 + rand() * 100;
    ctx.fillStyle = 'rgba(' + (30 + rand() * 35 | 0) + ',' + (g | 0) + ',' + (15 + rand() * 25 | 0) + ',0.9)';
    ctx.beginPath(); ctx.ellipse(x, y, r, r * 0.55, rand() * Math.PI, 0, Math.PI * 2); ctx.fill();
  }
  for (let i = 0; i < 110; i++) {
    ctx.fillStyle = 'rgba(15,28,8,0.65)';
    ctx.beginPath(); ctx.arc(rand() * 128, rand() * 128, 2 + rand() * 4, 0, Math.PI * 2); ctx.fill();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}
function makeBarkTexture() {
  // tekstur kulit kayu: serat vertikal + retakan gelap (v2)
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#7a5a38'; ctx.fillRect(0, 0, 128, 128);
  const rand = mulberry32(4242);
  for (let i = 0; i < 90; i++) {
    const x = rand() * 128, w = 2 + rand() * 7, h = 20 + rand() * 100, s = rand();
    ctx.fillStyle = s < 0.5 ? 'rgba(60,40,20,0.35)' : (s < 0.8 ? 'rgba(120,90,55,0.35)' : 'rgba(40,26,14,0.4)');
    ctx.fillRect(x, rand() * 40 - 20, w, h);
  }
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = 'rgba(30,18,8,0.5)';
    ctx.fillRect(rand() * 128, 0, 1 + rand() * 2, 128);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 1); // serat lebih rapat — tidak terbaca seperti papan
  return tex;
}
// --- tekstur AI (v4 daun+kulit kayu, v5 api): hasil generate gambar ---
// Dimuat sebelum initScene; bila gagal (mis. file:// tanpa server) atau lewat
// batas waktu, kembali ke tekstur prosedural — boot tidak pernah tertahan.
// MirroredRepeat menyembunyikan sambungan: gambar AI bukan tileable, jadi
// Repeat biasa akan menampakkan garis putus di tepi UV.
// Api (v5): potongan persegi inti lidah api, latar hitam murni — dipakai
// dengan additive blending, jadi hitam = tembus pandang. Encoding dibiarkan
// mentah (sama seperti tekstur radial prosedural) karena shader partikel
// memakai nilai RGB apa adanya.
let aiTreeTex = { leaf: null, bark: null, flame: null };
function loadOneAITexture(url, timeoutMs) {
  return new Promise(resolve => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve(null); } }, timeoutMs);
    new THREE.TextureLoader().load(url,
      tex => { if (done) return; done = true; clearTimeout(timer); resolve(tex); },
      undefined,
      () => { if (done) return; done = true; clearTimeout(timer); resolve(null); });
  });
}
async function loadAITextures() {
  const out = { leaf: null, bark: null, flame: null };
  try {
    const [leaf, bark, flame] = await Promise.all([
      loadOneAITexture('textures/leaf-ai.jpg', 4000),
      loadOneAITexture('textures/bark-ai.jpg', 4000),
      loadOneAITexture('textures/flame-ai.jpg', 4000)
    ]);
    if (leaf) { leaf.wrapS = leaf.wrapT = THREE.MirroredRepeatWrapping; leaf.encoding = THREE.sRGBEncoding; leaf.needsUpdate = true; out.leaf = leaf; }
    if (bark) { bark.wrapS = bark.wrapT = THREE.MirroredRepeatWrapping; bark.encoding = THREE.sRGBEncoding; bark.repeat.set(2, 1); bark.needsUpdate = true; out.bark = bark; }
    if (flame) { flame.needsUpdate = true; out.flame = flame; }
  } catch (e) { /* jatuh ke prosedural */ }
  return out;
}
function treeCanopyTint(t) {
  // warna dasar tajuk per jenis (dikalikan tekstur daun): 0 pinus, 1 ek, 2 betula
  const c = new THREE.Color();
  if (t.type === 0) c.setHSL(0.33 + t.hue * 0.04, 0.45, 0.82);
  else if (t.type === 1) c.setHSL(0.22 + t.hue * 0.05, 0.5, 0.82);
  else c.setHSL(0.13 + t.hue * 0.03, 0.5, 0.88);
  return c;
}
function treeTrunkTint(t) {
  return t.type === 2 ? new THREE.Color(0xd5cdb8) : (t.type === 1 ? new THREE.Color(0xf0d0a0) : new THREE.Color(0xffffff));
}
function addWindSwayWorld(material, bendAmp, heightRef) {
  // seperti addWindSway, tapi tinggi dihitung dari posisi DUNIA instance
  // (dipakai tajuk/cabang pohon: posisi lokal gugus tidak mengandung tinggi pohon)
  material.onBeforeCompile = function (shader) {
    shader.uniforms.uWind = windUniforms.uWind;
    shader.uniforms.uTime = windUniforms.uTime;
    shader.uniforms.uGust = windUniforms.uGust;
    shader.vertexShader = 'uniform vec2 uWind;\nuniform float uTime;\nuniform float uGust;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\n' +
      '{\n' +
      '  float wy = position.y;\n' +
      '  float ph = 0.0;\n' +
      '  #ifdef USE_INSTANCING\n' +
      '    wy += instanceMatrix[3][1];\n' +
      '    ph = instanceMatrix[3][0] * 0.35 + instanceMatrix[3][2] * 0.43;\n' +
      '  #endif\n' +
      '  float hgt = clamp(wy / ' + heightRef.toFixed(2) + ', 0.0, 1.0);\n' +
      '  float sway = sin(uTime * 1.7 + ph) * 0.12 + sin(uTime * 3.1 + ph * 1.7) * 0.06;\n' +
      '  float bend = hgt * hgt * ' + bendAmp.toFixed(3) + ' * (1.0 + uGust * 0.9);\n' +
      '  transformed.x += uWind.x * bend + uWind.x * sway * hgt;\n' +
      '  transformed.z += uWind.y * bend + uWind.y * sway * hgt;\n' +
      '}');
  };
  return material;
}
function addWindSway(material, bendAmp, heightRef) {
  material.onBeforeCompile = function (shader) {
    shader.uniforms.uWind = windUniforms.uWind;
    shader.uniforms.uTime = windUniforms.uTime;
    shader.uniforms.uGust = windUniforms.uGust;
    shader.vertexShader = 'uniform vec2 uWind;\nuniform float uTime;\nuniform float uGust;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\n' +
      '{\n' +
      '  float hgt = clamp(position.y / ' + heightRef.toFixed(2) + ', 0.0, 1.0);\n' +
      '  float ph = 0.0;\n' +
      '  #ifdef USE_INSTANCING\n' +
      '    ph = instanceMatrix[3][0] * 0.35 + instanceMatrix[3][2] * 0.43;\n' +
      '  #endif\n' +
      '  float sway = sin(uTime * 1.7 + ph) * 0.12 + sin(uTime * 3.1 + ph * 1.7) * 0.06;\n' +
      '  float bend = hgt * hgt * ' + bendAmp.toFixed(3) + ' * (1.0 + uGust * 0.9);\n' +
      '  transformed.x += uWind.x * bend + uWind.x * sway * hgt;\n' +
      '  transformed.z += uWind.y * bend + uWind.y * sway * hgt;\n' +
      '}');
  };
  return material;
}
function initScene() {
  const canvas = document.getElementById('gl');
  const LOW = new URLSearchParams(location.search).has('low');
  renderer = new THREE.WebGLRenderer({ canvas, antialias: !LOW, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, LOW ? 1 : 1.75));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = !LOW;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x87b5d6);
  scene.fog = new THREE.Fog(0xc8d8e2, 220, 520);

  camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.5, 900);

  hemiLight = new THREE.HemisphereLight(0xbfd9ff, 0x8a6a3f, 0.75);
  scene.add(hemiLight);
  sunLight = new THREE.DirectionalLight(0xffdf9e, 1.25);
  sunLight.position.set(-90, 130, 60);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  sunLight.shadow.camera.left = -160; sunLight.shadow.camera.right = 160;
  sunLight.shadow.camera.top = 160; sunLight.shadow.camera.bottom = -160;
  sunLight.shadow.camera.far = 420;
  sunLight.shadow.bias = -0.0006;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // v5: tekstur api AI (lidah api asli) bila termuat, kalau tidak radial prosedural
  flameTexture = aiTreeTex.flame || makeRadialTexture([[0, 'rgba(255,255,240,1)'], [0.25, 'rgba(255,214,90,0.95)'], [0.55, 'rgba(255,122,26,0.75)'], [1, 'rgba(200,40,0,0)']], 64);
  smokeTexture = makeRadialTexture([[0, 'rgba(120,115,110,0.55)'], [0.5, 'rgba(90,85,82,0.32)'], [1, 'rgba(70,66,64,0)']], 64);
  glowTexture = makeRadialTexture([[0, 'rgba(255,140,40,0.9)'], [0.6, 'rgba(255,80,10,0.35)'], [1, 'rgba(255,60,0,0)']], 64);

  buildTerrainMesh();
  buildRiver();
  buildVegetation();
  buildVillage();
  buildCrews();
  initParticles();
  buildCutPreview();

  window.addEventListener('resize', onResize);
}
function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}
function heightAt(x, z) {
  // interpolasi bilinear dari grid tinggi
  const gx = clamp(x / CELL + N / 2, 0, N - 0.001), gz = clamp(z / CELL + N / 2, 0, N - 0.001);
  const i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j;
  const H = G.heights, W = N + 1;
  const h00 = H[j * W + i], h10 = H[j * W + i + 1], h01 = H[(j + 1) * W + i], h11 = H[(j + 1) * W + i + 1];
  return lerp(lerp(h00, h10, fx), lerp(h01, h11, fx), fz);
}
function terrainBaseColor(x, z, h) {
  const n = G.noise;
  const dry = n(x * 0.02 + 5.5, z * 0.02 + 2.2);
  const v = n(x * 0.11 + 2.2, z * 0.11 + 3.3);
  let r, g, b;
  if (h < -0.4) { r = 0.45; g = 0.36; b = 0.24; }                    // dasar sungai
  else if (dry > 0.62) { r = 0.62; g = 0.55; b = 0.22; }             // rumput kering
  else { r = 0.32 + v * 0.1; g = 0.52 + v * 0.12; b = 0.2 + v * 0.06; } // rumput hijau
  if (h > 4.5) { r = 0.55; g = 0.5; b = 0.42; }                      // batuan tinggi
  const dv = Math.hypot(x - 104, z);
  if (dv < 30) { r = 0.62; g = 0.52; b = 0.36; }                     // tanah desa
  const roadD = Math.abs(z - (-6 + Math.sin(x * 0.02) * 8));
  if (x > -20 && x < 100 && roadD < 3.4) { r = 0.58; g = 0.46; b = 0.3; }
  return [r, g, b];
}
function buildTerrainMesh() {
  const geo = new THREE.PlaneGeometry(MAP_HALF * 2, MAP_HALF * 2, N, N);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position, colors = new Float32Array(pos.count * 3);
  for (let v = 0; v < pos.count; v++) {
    const x = pos.getX(v), z = pos.getZ(v);
    const h = heightAt(x, z);
    pos.setY(v, h);
    const c = terrainBaseColor(x, z, h);
    colors[v * 3] = c[0]; colors[v * 3 + 1] = c[1]; colors[v * 3 + 2] = c[2];
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  terrainGeo = geo; terrainColors = colors;
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  terrainMesh = new THREE.Mesh(geo, mat);
  terrainMesh.receiveShadow = true;
  scene.add(terrainMesh);
}
function markCellDirty(i, j) { G.dirtyCells.add(idx(i, j)); }
function refreshTerrainColors() {
  if (G.dirtyCells.size === 0) return;
  const g = G.grid, W = N + 1;
  const pulse = 0.5 + 0.5 * Math.sin(G.simTime * 9);
  G.dirtyCells.forEach(c => {
    const i = c % N, j = (c / N) | 0;
    const st = g.state[c];
    for (let dj = 0; dj <= 1; dj++) for (let di = 0; di <= 1; di++) {
      const vi = (j + dj) * W + (i + di);
      const x = ((i + di) - N / 2) * CELL, z = ((j + dj) - N / 2) * CELL;
      let col = terrainBaseColor(x, z, heightAt(x, z));
      if (st === 2) { // hangus / sekat: tanah gelap
        const wet = g.moist[c] > 0.75;
        col = wet ? [0.2, 0.18, 0.16] : [0.16, 0.12, 0.09];
      } else if (st === 1) { // membara: pijar oranye
        const k = 0.35 + 0.45 * pulse;
        col = [lerp(col[0], 1.0, k), lerp(col[1], 0.35, k), lerp(col[2], 0.05, k)];
      } else if (g.moist[c] > 0.75) { // basah
        col = [col[0] * 0.6, col[1] * 0.62, col[2] * 0.62];
      }
      terrainColors[vi * 3] = col[0]; terrainColors[vi * 3 + 1] = col[1]; terrainColors[vi * 3 + 2] = col[2];
    }
  });
  terrainGeo.attributes.color.needsUpdate = true;
  G.dirtyCells.clear();
}
function buildRiver() {
  const geo = new THREE.PlaneGeometry(26, MAP_HALF * 2 + 40, 1, 1);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshLambertMaterial({ color: 0x2e7fb8, transparent: true, opacity: 0.88 });
  riverMesh = new THREE.Mesh(geo, mat);
  riverMesh.position.set(-122, -0.55, 0);
  riverMesh.receiveShadow = true;
  scene.add(riverMesh);
  // jembatan kecil di jalan setapak
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(30, 0.5, 7),
    new THREE.MeshLambertMaterial({ color: 0x8a6a42 }));
  bridge.position.set(-118, 0.4, -6);
  bridge.castShadow = true; bridge.receiveShadow = true;
  scene.add(bridge);
}

/* ================= 5. VEGETASI ================= */
function buildVegetation() {
  const rand = mulberry32(G.seed + 101);
  const g = G.grid;
  // --- semak bawah (v5): kerucut rumput v1 diganti gumpalan daun kecil ---
  // Alasan: kerucut kuning 4-sisi terbaca seperti tusuk gigi dan kontras
  // dengan pohon bertekstur AI. Semak memakai tekstur daun AI yang sama
  // dengan tajuk (icosahedron dipipihkan) — terbaca semak berdaun, bukan
  // batu, karena teksturnya daun individual + warnanya hijau tua. Penempatan,
  // jumlah (2600), dan aturan fuel SAMA seperti rumput v1 — hanya visual.
  const shrubTex = aiTreeTex.leaf || makeLeafTexture();
  const grassGeo = new THREE.IcosahedronGeometry(0.55, 0);
  grassGeo.translate(0, 0.28, 0);
  const grassMat = addWindSway(new THREE.MeshLambertMaterial({ map: shrubTex, color: 0xffffff }), 0.25, 0.6);
  const grassCount = 2600;
  grassMesh = new THREE.InstancedMesh(grassGeo, grassMat, grassCount);
  const dummy = new THREE.Object3D(), col = new THREE.Color();
  let gi = 0, guard = 0;
  while (gi < grassCount && guard++ < grassCount * 12) {
    const x = (rand() * 2 - 1) * (MAP_HALF - 6), z = (rand() * 2 - 1) * (MAP_HALF - 6);
    if (x < -104 || Math.hypot(x - 104, z) < 28) continue; // bukan di sungai/desa
    const c = cellOf(x, z), ci = idx(c.i, c.j);
    if (g.fuel[ci] < 0.2) continue;
    dummy.position.set(x, heightAt(x, z) - 0.05, z);
    dummy.rotation.y = rand() * TAU;
    const s = 0.7 + rand() * 0.9;
    dummy.scale.set(s, s * (0.45 + rand() * 0.3), s); // pipih: semak, bukan bola
    dummy.updateMatrix();
    grassMesh.setMatrixAt(gi, dummy.matrix);
    const dry = g.fuel[ci] > 0.62;
    // tint terang (seperti tajuk, lightness ~0,82) supaya tekstur daun tetap
    // terbaca — hijau tua untuk semak hijau, kuning untuk area kering
    col.setHSL(dry ? 0.12 + rand() * 0.03 : 0.30 + rand() * 0.05, dry ? 0.55 : 0.45, 0.82 + rand() * 0.06);
    grassMesh.setColorAt(gi, col);
    gi++;
  }
  grassMesh.count = gi;
  grassMesh.instanceMatrix.needsUpdate = true;
  if (grassMesh.instanceColor) grassMesh.instanceColor.needsUpdate = true;
  scene.add(grassMesh);

  // --- pohon v2: 3 jenis (0 pinus / 1 ek / 2 betula), batang berkulit +
  // cabang + tajuk gugus daun (4 gugus/pohon), goyang angin per gugus ---
  const BLOBS = 4;
  const treeSpots = [];
  guard = 0;
  while (treeSpots.length < 560 && guard++ < 20000) {
    const x = (rand() * 2 - 1) * (MAP_HALF - 8), z = (rand() * 2 - 1) * (MAP_HALF - 8);
    if (x < -102 || Math.hypot(x - 104, z) < 30) continue;
    const c = cellOf(x, z), ci = idx(c.i, c.j);
    if (g.fuel[ci] < 0.5) continue;
    if (treeSpots.some(t => (t.x - x) * (t.x - x) + (t.z - z) * (t.z - z) < 30)) continue;
    const r = rand();
    treeSpots.push({ x, z, s: 0.8 + rand() * 0.9, type: r < 0.6 ? 0 : (r < 0.85 ? 1 : 2), hue: rand() });
  }
  treeData = treeSpots.map(t => ({ ...t, burned: false }));
  const barkTex = aiTreeTex.bark || makeBarkTexture(), leafTex = aiTreeTex.leaf || makeLeafTexture();
  [barkTex, leafTex].forEach(t => { if (t.image) t.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy()); });
  // batang v3: dipanjangkan 2,2 -> 3,0 supaya pucuknya MASUK ke dalam tajuk
  // (di v2 pucuk datar kelihatan dari atas — terbaca tiang terpotong)
  const trunkGeo = new THREE.CylinderGeometry(0.22, 0.34, 3.0, 6);
  trunkGeo.translate(0, 1.5, 0);
  const trunkMat = new THREE.MeshLambertMaterial({ map: barkTex, color: 0xffffff });
  trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, treeSpots.length);
  // cabang v3: 2 per pohon, PANJANG + TEBAL, diarahkan ke gugus samping
  // supaya kayunya masuk ke dalam tajuk (di v2 cabang 1,1 m terlalu pendek
  // dan hampir vertikal — tidak terbaca menyambung ke tajuk)
  const branchGeo = new THREE.CylinderGeometry(0.12, 0.22, 2.2, 5);
  branchGeo.translate(0, 1.1, 0);
  const branchMat = addWindSwayWorld(new THREE.MeshLambertMaterial({ map: barkTex, color: 0xffffff }), 0.5, 6.5);
  branchMesh = new THREE.InstancedMesh(branchGeo, branchMat, treeSpots.length * 2);
  // tajuk: gugus daun (icosahedron) bertekstur daun, 4 gugus/pohon
  const blobGeo = new THREE.IcosahedronGeometry(1, 1);
  const canopyMat = addWindSwayWorld(new THREE.MeshLambertMaterial({ map: leafTex, color: 0xffffff }), 0.4, 6.5);
  canopyMesh = new THREE.InstancedMesh(blobGeo, canopyMat, treeSpots.length * BLOBS);
  canopyMesh.castShadow = true;
  // susunan gugus per jenis: [dx, dy, dz, radius] (diskala s pohon)
  const BLOB_LAYOUT = [
    [[0, 5.6, 0, 1.5], [0.5, 4.6, 0.3, 1.25], [-0.5, 4.4, -0.3, 1.2], [0, 3.6, 0, 1.0]],   // pinus: sempit menjulang
    [[0, 4.6, 0, 1.9], [1.3, 4.0, 0.5, 1.5], [-1.2, 4.1, -0.4, 1.5], [0.3, 5.4, -0.5, 1.3]], // ek: lebar merata
    [[0, 4.4, 0, 1.3], [0.7, 3.7, 0.3, 1.0], [-0.6, 3.8, -0.2, 1.0], [0, 5.1, 0.2, 0.9]]    // betula: kecil (v3: gugus bawah diturunkan — pucuk batang 3,0 masuk ke tajuk)
  ];
  blobBase = []; blobColor = []; branchBase = []; treeLODState = [];
  treeSpots.forEach((t, k) => {
    const gy = heightAt(t.x, t.z) - 0.1;
    dummy.position.set(t.x, gy, t.z);
    dummy.rotation.set(0, rand() * TAU, 0);
    dummy.scale.set(t.s, t.s, t.s);
    dummy.updateMatrix();
    trunkMesh.setMatrixAt(k, dummy.matrix);
    trunkMesh.setColorAt(k, treeTrunkTint(t));
    // cabang (v3): pangkal di batang (y 1,8), ujung diarahkan ke gugus
    // samping layout[b+1] — cabang MASUK ke dalam tajuk, tidak ada gugus
    // yang melayang tanpa penghubung kayu
    for (let b = 0; b < 2; b++) {
      const o = BLOB_LAYOUT[t.type][b + 1];
      const dx = o[0], dy = o[1] - 1.8, dz = o[2];
      const dl = Math.hypot(dx, dy, dz) || 1;
      dummy.position.set(t.x + dx * 0.12, gy + 1.8 * t.s, t.z + dz * 0.12);
      dummy.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / dl, dy / dl, dz / dl));
      dummy.scale.set(t.s, t.s, t.s);
      dummy.updateMatrix();
      branchMesh.setMatrixAt(k * 2 + b, dummy.matrix);
      branchMesh.setColorAt(k * 2 + b, treeTrunkTint(t));
    }
    branchBase[k] = treeTrunkTint(t);
    // gugus daun
    const base = treeCanopyTint(t);
    BLOB_LAYOUT[t.type].forEach((o, b) => {
      const jx = (rand() - 0.5) * 0.3, jz = (rand() - 0.5) * 0.3;
      const bx = t.x + (o[0] + jx) * t.s, by = gy + o[1] * t.s, bz = t.z + (o[2] + jz) * t.s;
      const bs = o[3] * t.s * 0.9; // gugus sedikit lebih kecil — tajuk terbaca bergerombol, bukan 4 balon
      const ry = rand() * TAU;
      dummy.position.set(bx, by, bz);
      dummy.rotation.set(0, ry, 0);
      dummy.scale.set(bs, bs * 0.92, bs);
      dummy.updateMatrix();
      canopyMesh.setMatrixAt(k * BLOBS + b, dummy.matrix);
      const cc = base.clone();
      cc.offsetHSL(0, 0, (rand() - 0.5) * 0.07);
      canopyMesh.setColorAt(k * BLOBS + b, cc);
      blobBase[k * BLOBS + b] = { x: bx, y: by, z: bz, s: bs, ry };
      blobColor[k * BLOBS + b] = cc;
    });
    treeLODState[k] = false;
  });
  trunkMesh.instanceMatrix.needsUpdate = true;
  branchMesh.instanceMatrix.needsUpdate = true;
  canopyMesh.instanceMatrix.needsUpdate = true;
  if (trunkMesh.instanceColor) trunkMesh.instanceColor.needsUpdate = true;
  if (branchMesh.instanceColor) branchMesh.instanceColor.needsUpdate = true;
  if (canopyMesh.instanceColor) canopyMesh.instanceColor.needsUpdate = true;
  scene.add(trunkMesh); scene.add(branchMesh); scene.add(canopyMesh);
}
// LOD pohon (v2): pohon jauh dari target kamera (>130 m) menciut jadi 1 gugus
// (siluet saja) — dipanggil 2x/detik dari loop utama; tanpa ini 2240 gugus
// digambar penuh setiap frame
let lodAcc = 0;
function updateTreeLOD() {
  if (!canopyMesh || !treeData.length) return;
  const tx = G.cam.tx, tz = G.cam.tz;
  const dummy = new THREE.Object3D();
  let changed = false;
  for (let k = 0; k < treeData.length; k++) {
    const t = treeData[k];
    const d2 = (t.x - tx) * (t.x - tx) + (t.z - tz) * (t.z - tz);
    const far = d2 > 130 * 130;
    if (far === treeLODState[k]) continue;
    treeLODState[k] = far;
    for (let b = 0; b < 4; b++) {
      const bb = blobBase[k * 4 + b];
      const s = (far && b > 0) ? 0.0001 : bb.s;
      dummy.position.set(bb.x, bb.y, bb.z);
      dummy.rotation.set(0, bb.ry, 0);
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      canopyMesh.setMatrixAt(k * 4 + b, dummy.matrix);
    }
    changed = true;
  }
  if (changed) canopyMesh.instanceMatrix.needsUpdate = true;
}
function charTreeAt(x, z) {
  // pohon di sel yang hangus -> tajuk + cabang menghitam (sekali per pohon)
  for (let k = 0; k < treeData.length; k++) {
    const t = treeData[k];
    if (!t.burned && Math.abs(t.x - x) < 3 && Math.abs(t.z - z) < 3) {
      t.burned = true;
      const dark = new THREE.Color(0x1a120c);
      for (let b = 0; b < 4; b++) canopyMesh.setColorAt(k * 4 + b, dark);
      for (let b = 0; b < 2; b++) branchMesh.setColorAt(k * 2 + b, dark);
      if (canopyMesh.instanceColor) canopyMesh.instanceColor.needsUpdate = true;
      if (branchMesh.instanceColor) branchMesh.instanceColor.needsUpdate = true;
    }
  }
}

/* ================= 6. DESA ================= */
const HOUSE_DEFS = [
  { x: 96, z: -18, c: 0xe8b04b, r: 0.1 }, { x: 100, z: -6, c: 0xd96a4a, r: -0.15 },
  { x: 98, z: 8, c: 0x7fb069, r: 0.2 }, { x: 102, z: 20, c: 0x5b8dbf, r: -0.1 },
  { x: 112, z: -14, c: 0xc96a8a, r: 0.05 }, { x: 114, z: 0, c: 0xe8d44b, r: 0.12 },
  { x: 112, z: 14, c: 0x8a6fc9, r: -0.2 }, { x: 122, z: 6, c: 0x69bfa8, r: 0.0 }
];
function buildVillage() {
  // balai desa (lebih besar, di tengah)
  const hall = makeHouse(106, -30, 0xcf8a3a, 5.4, 3.6, 4.6, true);
  scene.add(hall.group);
  G.hall = hall;
  HOUSE_DEFS.forEach((d, k) => {
    const h = makeHouse(d.x, d.z, d.c, 3.6, 2.6, 3.2, false);
    h.group.rotation.y = d.r;
    h.id = k; h.name = 'House ' + (k + 1);
    scene.add(h.group);
    G.houses.push(h);
  });
  // sumur
  const well = new THREE.Group();
  const wellBase = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.2, 1.0, 8),
    new THREE.MeshLambertMaterial({ color: 0x9a8a76 }));
  wellBase.position.y = 0.5; wellBase.castShadow = true; well.add(wellBase);
  const wellRoof = new THREE.Mesh(new THREE.ConeGeometry(1.5, 0.9, 4),
    new THREE.MeshLambertMaterial({ color: 0x8a4a2a }));
  wellRoof.position.y = 2.2; wellRoof.rotation.y = Math.PI / 4; well.add(wellRoof);
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.4, 5),
    new THREE.MeshLambertMaterial({ color: 0x5a3a22 }));
  post.position.set(0, 1.5, 0.9); well.add(post);
  const post2 = post.clone(); post2.position.z = -0.9; well.add(post2);
  well.position.set(106, heightAt(106, -22), -22);
  scene.add(well);
  // hidran (titik isi ulang air di desa)
  const hyd = new THREE.Group();
  const hydBody = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.38, 1.0, 8),
    new THREE.MeshLambertMaterial({ color: 0xd42a2a }));
  hydBody.position.y = 0.5; hydBody.castShadow = true; hyd.add(hydBody);
  const hydTop = new THREE.Mesh(new THREE.SphereGeometry(0.3, 8, 6),
    new THREE.MeshLambertMaterial({ color: 0xb01e1e }));
  hydTop.position.y = 1.05; hyd.add(hydTop);
  hyd.position.set(94, heightAt(94, 2), 2);
  scene.add(hyd);
  G.hydrant = { x: 94, z: 2 };
  // penanda zona isi ulang: lingkaran biru tipis di tanah
  const ring = new THREE.Mesh(new THREE.RingGeometry(3.4, 4.0, 32),
    new THREE.MeshBasicMaterial({ color: 0x37b6ff, transparent: true, opacity: 0.5, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2; ring.position.set(94, heightAt(94, 2) + 0.08, 2);
  scene.add(ring);
  const ring2 = ring.clone();
  ring2.position.set(-112, heightAt(-112, -6) + 0.08, -6);
  scene.add(ring2);
  G.riverRefill = { x: -112, z: -6 };
}
function makeHouse(x, z, wallColor, w, h, d, isHall) {
  const group = new THREE.Group();
  const y = heightAt(x, z);
  const walls = new THREE.Mesh(new THREE.BoxGeometry(w, h, d),
    new THREE.MeshLambertMaterial({ color: wallColor }));
  walls.position.y = h / 2; walls.castShadow = true; walls.receiveShadow = true;
  group.add(walls);
  const roof = new THREE.Mesh(new THREE.ConeGeometry(Math.max(w, d) * 0.78, h * 0.75, 4),
    new THREE.MeshLambertMaterial({ color: isHall ? 0x7a2d12 : 0x9a4a24 }));
  roof.position.y = h + h * 0.36; roof.rotation.y = Math.PI / 4;
  roof.castShadow = true;
  group.add(roof);
  // pintu + jendela (kotak kecil menempel)
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.5, 0.12),
    new THREE.MeshLambertMaterial({ color: 0x4a2c14 }));
  door.position.set(0, 0.75, d / 2 + 0.06); group.add(door);
  const winMat = new THREE.MeshBasicMaterial({ color: 0xffe9a8 });
  const winGeo = new THREE.BoxGeometry(0.7, 0.7, 0.1);
  const w1 = new THREE.Mesh(winGeo, winMat); w1.position.set(-w / 4, h * 0.62, d / 2 + 0.05); group.add(w1);
  const w2 = new THREE.Mesh(winGeo, winMat); w2.position.set(w / 4, h * 0.62, d / 2 + 0.05); group.add(w2);
  group.position.set(x, y, z);
  return { group, walls, roof, x, z, y, hp: 100, state: 'ok', w, h, d, winMat };
}

/* ================= 7. KRU PEMADAM ================= */
const CREW_DEFS = [
  { name: 'Ember Crew', color: 0xd42a2a, helmet: 0xe8b13a, skin: [0xe8b88a, 0xc98d5f, 0x8a5a3a],
    members: ['Danu', 'Raka', 'Sinta'], spawn: { x: 86, z: -10 } },
  { name: 'Wind Crew', color: 0x2a6fd4, helmet: 0xf2f2f2, skin: [0xd9a06a, 0xe8b88a, 0x6a4530],
    members: ['Bimo', 'Ayu', 'Fajar'], spawn: { x: 86, z: 0 } },
  { name: 'Dew Crew', color: 0x2a9d4a, helmet: 0xffd23e, skin: [0xc98d5f, 0xe8b88a, 0xa06a42],
    members: ['Gilang', 'Maya', 'Tono'], spawn: { x: 86, z: 10 } }
];
function makeFace(parent, skinColor, helmetColor) {
  // kepala + helm + WAJAH (mata, alis, mulut) — menghadap +Z lokal
  const head = new THREE.Group();
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.34, 12, 10),
    new THREE.MeshLambertMaterial({ color: skinColor }));
  skull.position.y = 0.34; skull.castShadow = true; head.add(skull);
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.38, 12, 8, 0, TAU, 0, Math.PI * 0.55),
    new THREE.MeshLambertMaterial({ color: helmetColor }));
  helmet.position.y = 0.42; helmet.castShadow = true; head.add(helmet);
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.46, 0.07, 12),
    new THREE.MeshLambertMaterial({ color: helmetColor }));
  brim.position.y = 0.44; head.add(brim);
  const ridge = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.16, 0.5),
    new THREE.MeshLambertMaterial({ color: helmetColor }));
  ridge.position.set(0, 0.62, 0.02); head.add(ridge);
  // mata: putih + pupil (dua bola kecil di depan wajah)
  const eyeWhite = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const pupilMat = new THREE.MeshLambertMaterial({ color: 0x1a1a1a });
  const eyes = [];
  [-0.13, 0.13].forEach(ex => {
    const ew = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), eyeWhite);
    ew.position.set(ex, 0.36, 0.3); head.add(ew);
    const pu = new THREE.Mesh(new THREE.SphereGeometry(0.038, 8, 6), pupilMat);
    pu.position.set(ex, 0.36, 0.36); head.add(pu);
    eyes.push(pu);
  });
  // alis: kotak tipis, bisa miring (ekspresi tegang/lega)
  const browMat = new THREE.MeshLambertMaterial({ color: 0x2a1a0e });
  const brows = [];
  [-0.13, 0.13].forEach(ex => {
    const br = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.035, 0.03), browMat);
    br.position.set(ex, 0.5, 0.31); head.add(br);
    brows.push(br);
  });
  // mulut kecil
  const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.025, 0.02),
    new THREE.MeshLambertMaterial({ color: 0x7a3a2a }));
  mouth.position.set(0, 0.16, 0.31); head.add(mouth);
  // hidung kecil
  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.09, 0.05),
    new THREE.MeshLambertMaterial({ color: skinColor }));
  nose.position.set(0, 0.26, 0.33); head.add(nose);
  parent.add(head);
  return { head, eyes, brows, mouth };
}
function makeMember(def, mi, skinColor) {
  const g = new THREE.Group();
  const coat = new THREE.MeshLambertMaterial({ color: 0xc9a227 });
  const dark = new THREE.MeshLambertMaterial({ color: 0x3a2c1c });
  // kaki (poros di pinggul, untuk siklus jalan)
  const legL = new THREE.Group(), legR = new THREE.Group();
  legL.position.set(-0.13, 0.78, 0); legR.position.set(0.13, 0.78, 0);
  const legGeo = new THREE.BoxGeometry(0.16, 0.78, 0.18);
  const ll = new THREE.Mesh(legGeo, dark); ll.position.y = -0.39; ll.castShadow = true; legL.add(ll);
  const lr = new THREE.Mesh(legGeo, dark); lr.position.y = -0.39; lr.castShadow = true; legR.add(lr);
  const bootGeo = new THREE.BoxGeometry(0.17, 0.12, 0.3);
  const bl = new THREE.Mesh(bootGeo, new THREE.MeshLambertMaterial({ color: 0x1e1a16 }));
  bl.position.set(0, -0.74, 0.05); legL.add(bl);
  const br = new THREE.Mesh(bootGeo, new THREE.MeshLambertMaterial({ color: 0x1e1a16 }));
  br.position.set(0, -0.74, 0.05); legR.add(br);
  g.add(legL); g.add(legR);
  // badan (poros di pinggang, untuk membungkuk/jongkok)
  const body = new THREE.Group(); body.position.y = 0.78;
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.62, 0.34), coat);
  torso.position.y = 0.31; torso.castShadow = true; body.add(torso);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.09, 0.36),
    new THREE.MeshLambertMaterial({ color: 0xd8e02a }));
  stripe.position.y = 0.34; body.add(stripe);
  // tangki SCBA di punggung
  const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.42, 8),
    new THREE.MeshLambertMaterial({ color: 0x9aa2a8 }));
  tank.position.set(0, 0.36, -0.24); body.add(tank);
  // lengan (poros di bahu)
  const armL = new THREE.Group(), armR = new THREE.Group();
  armL.position.set(-0.34, 0.56, 0); armR.position.set(0.34, 0.56, 0);
  const armGeo = new THREE.BoxGeometry(0.14, 0.56, 0.15);
  const al = new THREE.Mesh(armGeo, coat); al.position.y = -0.26; al.castShadow = true; armL.add(al);
  const ar = new THREE.Mesh(armGeo, coat); ar.position.y = -0.26; ar.castShadow = true; armR.add(ar);
  body.add(armL); body.add(armR);
  // kepala + wajah (di atas badan)
  const face = makeFace(body, skinColor, def.helmet);
  face.head.position.y = 0.62;
  g.add(body);
  // nozel selang (hanya anggota 0 / pemimpin regu)
  let nozzle = null;
  if (mi === 0) {
    nozzle = new THREE.Group();
    const noz = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 0.5, 8),
      new THREE.MeshLambertMaterial({ color: 0xc0c0c0 }));
    noz.rotation.x = Math.PI / 2; nozzle.add(noz);
    nozzle.position.set(0, -0.52, 0.12);
    armR.add(nozzle);
  }
  g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  return { group: g, body, legL, legR, armL, armR, face, nozzle, phase: Math.random() * TAU, name: def.members[mi] };
}
function buildCrews() {
  CREW_DEFS.forEach((def, ci) => {
    const crew = {
      id: ci, name: def.name, color: def.color, def,
      x: def.spawn.x, z: def.spawn.z, angle: -Math.PI / 2, // menghadap barat (ke api)
      hp: CFG.CREW_HP, water: CFG.TANK, state: 'idle', task: null,
      target: null, cutLine: null, cutIndex: 0, sprayTarget: null,
      speed: 0, heat: 0, down: false, selected: ci === 0, lowWarned: false, // v6: sudah diperingatkan sekarat (sekali per permainan)
      retreatWarned: false, // v7: sudah diperingatkan mundur otomatis (sekali per permainan)
      // v8: mundur aman — tujuan + jalur disimpan saat mundur dimulai; flag
      // retreatedToRefill = sampai ke titik isi ulang LEWAT mundur (untuk
      // mundur-ulang bila api menyusul ke hidran); pendingCut = sisa potongan
      // yang terputus mundur otomatis (untuk lanjut potong sesudah pulih)
      // v9: acted = regu pernah beraksi (selesai memotong / mundur otomatis /
      // kembali ke markas) — jaring pengaman butir 1: regu yang pernah
      // beraksi lalu IDLE tidak boleh diam saat api mendekat. Regu idle
      // sejak awal (T9) tidak pernah beraksi -> tetap diam dan kalah.
      // Flag gugur bila regu diperintah manual (orderCrew/assignCut/
      // retreatSelected/debug API) — pemain yang memegang kendali.
      retreatedToRefill: false, retreatTarget: null, retreatPath: null, retreatPathIdx: 0, pendingCut: null, acted: false,
      retreatReplanAt: 0 // v8: simTime rencana jalur mundur terakhir (anti-plin-plan)
    };
    const group = new THREE.Group();
    crew.members = [];
    const offsets = [[0, 0], [-0.9, 0.7], [-0.9, -0.7]];
    def.members.forEach((m, mi) => {
      const mem = makeMember(def, mi, def.skin[mi]);
      mem.group.position.set(offsets[mi][0], 0, offsets[mi][1]);
      group.add(mem.group);
      crew.members.push(mem);
    });
    // cincin seleksi (di bawah regu, hanya bila terpilih)
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.5, 1.85, 32),
      new THREE.MeshBasicMaterial({ color: 0xffb45a, transparent: true, opacity: 0.9, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.12; ring.visible = ci === 0;
    group.add(ring);
    crew.ring = ring;
    // selang: rantai bola mengikuti kurva melengkung di belakang regu.
    // v2: arang gelap + penanda kuning tiap segmen ke-3 — terbaca sebagai
    // selang, bukan bara (selang v1 merah-oranye mirip bara dari jauh)
    const hoseMatDark = new THREE.MeshLambertMaterial({ color: 0x26262b });
    const hoseMatMark = new THREE.MeshLambertMaterial({ color: 0xc08a1e });
    const hoseGeo = new THREE.SphereGeometry(0.13, 6, 5);
    crew.hose = [];
    for (let k = 0; k < 12; k++) {
      const s = new THREE.Mesh(hoseGeo, k % 3 === 2 ? hoseMatMark : hoseMatDark);
      s.castShadow = true;
      scene.add(s);
      crew.hose.push(s);
    }
    group.position.set(crew.x, heightAt(crew.x, crew.z), crew.z);
    scene.add(group);
    crew.group = group;
    G.crews.push(crew);
    crewMeshes.push(group);
  });
}
/* ---- garis preview potong sekat ---- */
let cutPreview = null, cutDrag = null;
function buildCutPreview() {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
  cutPreview = new THREE.Line(geo, new THREE.LineDashedMaterial({ color: 0xffb45a, dashSize: 1.2, gapSize: 0.8, linewidth: 2 }));
  cutPreview.visible = false;
  cutPreview.computeLineDistances();
  scene.add(cutPreview);
}
function setCutPreview(a, b) {
  if (!a || !b) { cutPreview.visible = false; return; }
  const p = cutPreview.geometry.attributes.position;
  p.setXYZ(0, a.x, heightAt(a.x, a.z) + 0.25, a.z);
  p.setXYZ(1, b.x, heightAt(b.x, b.z) + 0.25, b.z);
  p.needsUpdate = true;
  cutPreview.computeLineDistances();
  cutPreview.visible = true;
}

/* ================= 8. ANGIN ================= */
/* Angin: basis selalu ke timur (menuju desa) — pergantian arah adalah
   kunjungan pulang-pergi: tenang -> peringatan 10 dtk -> berbelok -> tahan
   20-35 dtk -> kembali ke basis. Sesekali (25%) berbalik penuh 140-180 dtk
   — dramatis, tapi sementara, supaya api tidak kabur dari desa dan mati sendiri. */
function initWind() {
  const w = G.wind;
  w.angle = 0; w.speed = 3.4;
  w.baseAngle = 0; w.baseSpeed = 3.4;
  w.mode = 'calm'; w.gust = 0; w.warned = false;
  w.shiftTo = 0; w.shiftSpeed = 7; w.holdUntil = 0;
  scheduleShift();
}
function scheduleShift() {
  const w = G.wind;
  w.shiftAt = G.simTime + 40 + Math.random() * 30;
  const full = Math.random() < 0.15; // berbalik penuh (jarang)
  const turnDeg = full ? 140 + Math.random() * 40 : 50 + Math.random() * 80;
  const sign = Math.random() < 0.5 ? 1 : -1;
  w.shiftTo = w.baseAngle + turnDeg * Math.PI / 180 * sign;
  w.shiftSpeed = 6.5 + Math.random() * 2.5;
  w.warned = false; w.mode = 'calm';
}
function windVector(out) {
  out = out || {};
  out.x = Math.cos(G.wind.angle); out.z = -Math.sin(G.wind.angle); // arah tiup (x timur, z: -sin karena utara = -z)
  out.speed = G.wind.speed;
  return out;
}
function updateWind(dt) {
  const w = G.wind;
  const warnEl = document.getElementById('gustWarn');
  if (w.mode === 'calm') {
    if (G.simTime >= w.shiftAt - 10 && !w.warned) {
      w.warned = true; w.mode = 'warn';
      warnEl.style.display = 'block'; playAlarm();
      teachForecastFirst(); // v10.2: ramalan pertama berubah (antre di belakang peringatan ini)
    } else {
      w.angle = angLerp(w.angle, w.baseAngle, 1 - Math.pow(0.5, dt / 8));
      w.angle += Math.sin(G.simTime * 0.05) * 0.0012 * dt * 10;
      w.speed = lerp(w.speed, w.baseSpeed, 1 - Math.pow(0.5, dt / 6));
      w.gust = Math.max(0, w.gust - dt * 0.25);
    }
  } else if (w.mode === 'warn') {
    if (G.simTime >= w.shiftAt) { w.mode = 'out'; warnEl.style.display = 'none'; }
  } else if (w.mode === 'out') {
    w.angle = angLerp(w.angle, w.shiftTo, 1 - Math.pow(0.5, dt / 2.2));
    w.speed = lerp(w.speed, w.shiftSpeed, 1 - Math.pow(0.5, dt / 1.5));
    w.gust = 1;
    if (Math.abs(angDiff(w.angle, w.shiftTo)) < 0.06) {
      w.mode = 'hold'; w.holdUntil = G.simTime + 12 + Math.random() * 10;
    }
  } else if (w.mode === 'hold') {
    w.gust = Math.max(0.4, w.gust - dt * 0.1);
    w.speed = lerp(w.speed, w.shiftSpeed * 0.9, 1 - Math.pow(0.5, dt / 3));
    if (G.simTime >= w.holdUntil) w.mode = 'back';
  } else if (w.mode === 'back') {
    w.angle = angLerp(w.angle, w.baseAngle, 1 - Math.pow(0.5, dt / 2.2));
    w.speed = lerp(w.speed, w.baseSpeed, 1 - Math.pow(0.5, dt / 2));
    w.gust = Math.max(0, w.gust - dt * 0.3);
    if (Math.abs(angDiff(w.angle, w.baseAngle)) < 0.06) scheduleShift();
  }
  const wv = windVector();
  const eff = wv.speed * (1 + w.gust * 0.6);
  windUniforms.uWind.value.set(wv.x * eff * 0.12, wv.z * eff * 0.12);
  windUniforms.uGust.value = w.gust;
  windUniforms.uTime.value = G.simTime;
}
function windForecastText() {
  const w = G.wind;
  if (w.mode === 'out' || w.mode === 'hold')
    return 'Forecast: wind is ' + (Math.abs(angDiff(w.baseAngle, w.shiftTo)) > 2.4 ? 'REVERSING' : 'shifting') +
      ' to ' + dirName(w.shiftTo) + ' (' + w.shiftSpeed.toFixed(1) + ' m/s) — soon back to ' + dirName(w.baseAngle);
  if (w.mode === 'warn') {
    const inSec = Math.max(0, w.shiftAt - G.simTime);
    return 'Forecast ' + Math.round(inSec) + 's: shifting to ' + dirName(w.shiftTo) + ' (' + w.shiftSpeed.toFixed(1) + ' m/s)';
  }
  if (w.mode === 'back') return 'Forecast: wind returning to ' + dirName(w.baseAngle);
  const inSec = Math.max(0, w.shiftAt - G.simTime);
  return 'Forecast ' + Math.round(inSec) + 's: shifting to ' + dirName(w.shiftTo) + ' (' + w.shiftSpeed.toFixed(1) + ' m/s)';
}

/* ================= 9. SIMULASI API ================= */
const NEIGH8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
let simAcc = 0;
function igniteCell(i, j, intensity) {
  const g = G.grid, c = idx(i, j);
  if (!inGrid(i, j) || g.state[c] !== 0 || g.fuel[c] < 0.12 || g.moist[c] > 0.8) return false;
  g.state[c] = 1;
  g.burn[c] = (7 + g.fuel[c] * 12) * (intensity || 1);
  markCellDirty(i, j);
  return true;
}
function igniteAt(x, z, radius) {
  const c = cellOf(x, z), r = radius || 0;
  for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
    if (Math.hypot(di, dj) <= r + 0.5) igniteCell(c.i + di, c.j + dj, 1);
  }
}
function extinguishCell(i, j) {
  const g = G.grid, c = idx(i, j);
  if (g.state[c] === 1) { g.state[c] = 2; g.burn[c] = 0; g.moist[c] = 1; markCellDirty(i, j); return true; }
  g.moist[c] = 1; markCellDirty(i, j);
  return false;
}
function fireSimStep() {
  const g = G.grid, wv = windVector();
  const wx = wv.x, wz = wv.z, ws = wv.speed;
  const toIgnite = [];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const c = idx(i, j);
    if (g.state[c] !== 1) continue;
    // sel membakar: habiskan waktu bakar
    g.burn[c] -= CFG.TICK;
    if (g.burn[c] <= 0) {
      g.state[c] = 2; g.fuel[c] = 0; markCellDirty(i, j);
      charTreeAt(...Object.values(cellCenter(i, j)));
      continue;
    }
    // coba nyalakan tetangga
    for (let k = 0; k < 8; k++) {
      const di = NEIGH8[k][0], dj = NEIGH8[k][1];
      const ni = i + di, nj = j + dj;
      if (!inGrid(ni, nj)) continue;
      const nc = idx(ni, nj);
      if (g.state[nc] !== 0 || g.fuel[nc] < 0.12 || g.moist[nc] > 0.8) continue;
      // selaras angin: tetangga searah angin jauh lebih mudah terbakar
      const len = Math.hypot(di, dj);
      const dot = (di * wx + dj * wz) / len; // +1 = searah angin
      let windF = dot > 0.6 ? 2.3 : (dot > 0 ? 1.0 : (dot > -0.6 ? 0.45 : 0.12));
      windF *= 1 + (ws - 3) * 0.09;
      const diag = len > 1 ? 0.7 : 1;
      // kemiringan: api naik bukit lebih cepat
      const hHere = heightAt(...Object.values(cellCenter(i, j)));
      const hThere = heightAt(...Object.values(cellCenter(ni, nj)));
      const slopeF = hThere > hHere ? 1.25 : 0.9;
      const p = 0.009 * g.fuel[nc] * (1 - g.moist[nc]) * windF * slopeF * diag;
      if (Math.random() < p) toIgnite.push(nc);
    }
  }
  toIgnite.forEach(c => { const i = c % N, j = (c / N) | 0; igniteCell(i, j, 1); });
  // kelembapan kembali kering pelan (kecuali di dekat sungai)
  for (let c = 0; c < N * N; c++) {
    if (g.moist[c] > g.moistBase[c]) g.moist[c] = Math.max(g.moistBase[c], g.moist[c] - 0.004);
  }
}
function countBurning() {
  let n = 0; const g = G.grid;
  for (let c = 0; c < N * N; c++) if (g.state[c] === 1) n++;
  return n;
}
function countBurned() {
  let n = 0; const g = G.grid;
  for (let c = 0; c < N * N; c++) if (g.state[c] === 2 && g.fuel[c] <= 0.01) n++;
  return n;
}

/* ================= 10. PARTIKEL ================= */
// v10: api dibuat berlapis dan selalu lahir dari sel yang benar-benar
// terbakar. Cara lama mengundi seluruh 72x72 sel; dengan 78 sel terbakar
// peluang satu undian mengenai api hanya sekitar 1,5%, jadi kobaran nyaris
// tidak pernah sempat terbentuk. Lapisan visual sekarang: pijar tanah
// ter-instance, lidah api luar, inti terang, asap gelap, dan bara visual.
// Bara gameplay lama tetap memakai pool serta undian/peluang lamanya sendiri
// di emitSpotFireEmbers(), terpisah dari semua kepadatan visual baru.
function makeSmokeTexture() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const ctx = cv.getContext('2d');
  const blobs = [[64, 68, 54, 0.72], [42, 58, 34, 0.58], [86, 56, 36, 0.62],
                 [54, 38, 28, 0.48], [78, 82, 32, 0.5], [35, 82, 24, 0.42]];
  blobs.forEach(b => {
    const g = ctx.createRadialGradient(b[0], b[1], 0, b[0], b[1], b[2]);
    g.addColorStop(0, 'rgba(52,48,46,' + b[3] + ')');
    g.addColorStop(0.58, 'rgba(58,54,51,' + (b[3] * 0.55) + ')');
    g.addColorStop(1, 'rgba(62,58,55,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 128, 128);
  });
  const tex = new THREE.CanvasTexture(cv); tex.needsUpdate = true; return tex;
}
function makePointsSystem(count, opts) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(count * 3), col = new Float32Array(count * 3),
        size = new Float32Array(count), alpha = new Float32Array(count),
        seedAttr = new Float32Array(count), ageAttr = new Float32Array(count);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seedAttr, 1));
  geo.setAttribute('aAge', new THREE.BufferAttribute(ageAttr, 1));
  const maxPx = (opts.maxPx || 150).toFixed(1);
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: opts.texture }, uPixelRatio: { value: renderer.getPixelRatio() },
                uCore: { value: opts.kind === 'core' ? 1 : 0 } },
    vertexShader: 'attribute vec3 aColor; attribute float aSize; attribute float aAlpha;\n' +
      'attribute float aSeed; attribute float aAge;\n' +
      'uniform float uPixelRatio; varying vec3 vColor; varying float vAlpha; varying float vSeed; varying float vAge;\n' +
      'void main(){ vColor = aColor; vAlpha = aAlpha; vSeed = aSeed; vAge = aAge;\n' +
      '  vec4 mv = modelViewMatrix * vec4(position, 1.0);\n' +
      '  gl_PointSize = min(aSize * (240.0 / max(1.0, -mv.z)), ' + maxPx + ') * uPixelRatio;\n' +
      '  gl_Position = projectionMatrix * mv; }',
    // v10.1: siluet tidak lagi dipotong masker kerucut yang sama untuk semua
    // partikel. Koordinat tekstur asli dibalik, digeser, dibengkokkan, dan
    // diberi tonjolan berbeda menurut benih serta umur partikel; latar hitam
    // dan celah gelap pada gambar sendirilah yang menjadi tepi transparan.
    // Dengan begitu jilatan, lubang gelap, merah tua, oranye, dan kuning pada
    // tekstur tetap terlihat dari dekat. Inti hanya mengambil bagian paling
    // terang dari gambar yang sama, jadi bentuk dan letaknya ikut bervariasi.
    fragmentShader: opts.flame
      ? 'uniform sampler2D map; uniform float uCore;\n' +
        'varying vec3 vColor; varying float vAlpha; varying float vSeed; varying float vAge;\n' +
        'float hash1(float n){ return fract(sin(n) * 43758.5453123); }\n' +
        'void main(){ vec2 p = gl_PointCoord; float h = 1.0 - p.y;\n' +
        '  float s = vSeed;\n' +
        '  float flip = hash1(s * 17.0 + 3.1) < 0.5 ? -1.0 : 1.0;\n' +
        '  float center = 0.5 + (hash1(s * 23.0 + 7.7) - 0.5) * 0.10;\n' +
        '  float lean = (hash1(s * 31.0 + 1.3) - 0.5) * 0.30;\n' +
        '  float phase = s * 71.0 + vAge * (5.0 + hash1(s * 13.0) * 5.0);\n' +
        '  float wiggle = (sin(h * 9.0 + phase) * 0.038 + sin(h * 21.0 - phase * 1.7) * 0.018) * h;\n' +
        '  float width = mix(0.80, 0.34, pow(h, 1.28));\n' +
        '  width += sin(h * 11.0 + s * 53.0) * 0.075 * (1.0 - h * 0.55);\n' +
        '  width += sin(h * 23.0 - s * 37.0 + vAge * 4.0) * 0.035;\n' +
        '  width *= (0.82 + hash1(s * 41.0 + 9.2) * 0.34) * mix(1.0, 0.74, uCore);\n' +
        '  float localX = (p.x - center - lean * h * h - wiggle) / max(width, 0.15);\n' +
        '  float crop = (hash1(s * 47.0 + 4.6) - 0.5) * 0.18;\n' +
        '  float uvx = 0.5 + crop + flip * localX * (0.62 + hash1(s * 59.0) * 0.36);\n' +
        '  float rise = 0.90 + hash1(s * 67.0 + 2.8) * 0.20;\n' +
        '  float uvy = 0.045 + h * rise + sin(localX * 7.0 + phase) * 0.012 * h;\n' +
        '  if (uvx < 0.0 || uvx > 1.0 || uvy < 0.0 || uvy > 1.0) discard;\n' +
        '  vec4 t = texture2D(map, vec2(uvx, uvy));\n' +
        '  float lum = dot(t.rgb, vec3(0.299, 0.587, 0.114));\n' +
        '  float heat = max(t.r, lum * 1.18);\n' +
        '  float grain = sin(uvx * 47.0 + s * 83.0) * sin(uvy * 39.0 - s * 61.0);\n' +
        '  float erode = grain * 0.035 + h * h * vAge * 0.10;\n' +
        '  float outerA = smoothstep(0.025 + erode, 0.24 + erode, heat);\n' +
        '  float coreA = smoothstep(0.40 + erode, 0.76, lum);\n' +
        '  float a = mix(outerA, coreA, uCore);\n' +
        '  float tip = 0.86 + hash1(s * 73.0 + 6.4) * 0.10 + grain * 0.025;\n' +
        '  a *= 1.0 - smoothstep(tip, 1.0, uvy) * 0.82;\n' +
        '  a *= smoothstep(0.0, 0.13, h) * vAlpha;\n' +
        '  vec3 detail = t.rgb;\n' +
        '  gl_FragColor = vec4(vColor * detail * mix(1.06, 1.18, uCore), a);\n' +
        '  if (gl_FragColor.a < 0.012) discard; }'
      : 'uniform sampler2D map; varying vec3 vColor; varying float vAlpha; varying float vSeed; varying float vAge;\n' +
        'void main(){ vec2 p = gl_PointCoord;\n' +
        (opts.kind === 'smoke'
          ? '  float a0 = vSeed * 6.28318 + vAge * (0.35 + vSeed * 0.55);\n' +
            '  float ca = cos(a0), sa = sin(a0);\n' +
            '  p = mat2(ca, -sa, sa, ca) * (p - 0.5) * (0.88 + vSeed * 0.18) + 0.5;\n' +
            '  if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0) discard;\n'
          : '') +
        '  vec4 t = texture2D(map, p);\n' +
        '  gl_FragColor = vec4(vColor, t.a * vAlpha);\n' +
        '  if (gl_FragColor.a < 0.01) discard; }',
    transparent: true, depthWrite: false,
    blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = opts.renderOrder || 3;
  scene.add(points);
  return { geo, pos, col, size, alpha, seedAttr, ageAttr, count, points, kind: opts.kind || 'other',
           vel: new Float32Array(count * 3), life: new Float32Array(count), maxLife: new Float32Array(count),
           seed: new Float32Array(count), size0: new Float32Array(count), cursor: 0 };
}
let firePS, corePS, smokePS, emberPS, sparkPS, jetPS, groundFireMesh;
let burningVisualCells = [], burningVisualAt = -1;
let fireEmitAcc = { outer: 0, core: 0, smoke: 0, spark: 0 };
const GROUND_FIRE_MAX = 700;
function initParticles() {
  // Lidah luar memakai pencampuran biasa supaya merah/oranyenya tetap jenuh
  // di atas tanah terang; hanya inti kecil dan bara yang aditif.
  firePS = makePointsSystem(CFG.FIRE_PARTICLES, { texture: flameTexture, additive: false, flame: true, kind: 'flame', maxPx: 128, renderOrder: 3 });
  corePS = makePointsSystem(CFG.CORE_PARTICLES, { texture: flameTexture, additive: true, flame: true, kind: 'core', maxPx: 92, renderOrder: 4 });
  smokePS = makePointsSystem(CFG.SMOKE_PARTICLES, { texture: makeSmokeTexture(), additive: false, kind: 'smoke', maxPx: 170, renderOrder: 5 });
  emberPS = makePointsSystem(CFG.EMBER_PARTICLES, { texture: glowTexture, additive: true, kind: 'ember', maxPx: 24, renderOrder: 6 });
  sparkPS = makePointsSystem(CFG.SPARK_PARTICLES, { texture: glowTexture, additive: true, kind: 'spark', maxPx: 24, renderOrder: 6 });
  jetPS = makePointsSystem(CFG.JET_PARTICLES, { texture: smokeTexture, additive: false, kind: 'jet', renderOrder: 7 });
  [firePS, corePS, smokePS, emberPS, sparkPS, jetPS].forEach(ps => {
    ps.life.fill(0);
    Object.values(ps.geo.attributes).forEach(a => a.setUsage(THREE.DynamicDrawUsage));
  });

  // Satu bidang ter-instance per sel terbakar: hangus gelap di tepi, merah
  // bara, lalu oranye/kuning di tengah. Ini yang membuat garis bakar terbaca
  // dari kamera awal bahkan sebelum lidah api terlihat satu-satu.
  const groundTex = makeRadialTexture([
    [0, 'rgba(255,126,18,0.96)'], [0.28, 'rgba(224,62,4,0.94)'],
    [0.55, 'rgba(166,35,3,0.9)'], [0.78, 'rgba(48,16,7,0.82)'],
    [1, 'rgba(24,10,5,0)']
  ], 128);
  const groundGeo = new THREE.PlaneGeometry(1, 1);
  groundGeo.rotateX(-Math.PI / 2);
  groundFireMesh = new THREE.InstancedMesh(groundGeo,
    new THREE.MeshBasicMaterial({ map: groundTex, transparent: true, depthWrite: false }), GROUND_FIRE_MAX);
  groundFireMesh.count = 0;
  groundFireMesh.frustumCulled = false;
  groundFireMesh.renderOrder = 1;
  groundFireMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(groundFireMesh);
}
function spawnParticle(ps, x, y, z, vx, vy, vz, life, size, r, g, b) {
  const k = ps.cursor; ps.cursor = (ps.cursor + 1) % ps.count;
  ps.pos[k * 3] = x; ps.pos[k * 3 + 1] = y; ps.pos[k * 3 + 2] = z;
  ps.vel[k * 3] = vx; ps.vel[k * 3 + 1] = vy; ps.vel[k * 3 + 2] = vz;
  ps.life[k] = life; ps.maxLife[k] = life;
  ps.size[k] = size; ps.size0[k] = size;
  ps.col[k * 3] = r; ps.col[k * 3 + 1] = g; ps.col[k * 3 + 2] = b;
  ps.seed[k] = Math.random() * 100;
  ps.seedAttr[k] = ps.seed[k] / 100;
  ps.ageAttr[k] = 0;
}
function updateParticles(ps, dt, advect) {
  const wv = windVector();
  for (let k = 0; k < ps.count; k++) {
    if (ps.life[k] <= 0) { ps.alpha[k] = 0; continue; }
    ps.life[k] -= dt;
    const f = Math.max(0, ps.life[k] / ps.maxLife[k]);
    const age = 1 - f;
    ps.ageAttr[k] = age;
    ps.pos[k * 3] += ps.vel[k * 3] * dt + (advect ? wv.x * wv.speed * advect * dt : 0);
    ps.pos[k * 3 + 1] += ps.vel[k * 3 + 1] * dt;
    ps.pos[k * 3 + 2] += ps.vel[k * 3 + 2] * dt + (advect ? wv.z * wv.speed * advect * dt : 0);
    // turbulensi
    const t = G.simTime * 3 + ps.seed[k];
    ps.pos[k * 3] += Math.sin(t * 1.3) * dt * 0.6;
    ps.pos[k * 3 + 2] += Math.cos(t * 1.1) * dt * 0.6;
    if (ps.kind === 'flame') {
      // Hampir tanpa pewarna ulang: merah tua, oranye, kuning, dan celah
      // gelap harus datang dari tekstur asli, bukan diratakan jadi oranye.
      ps.col[k * 3] = 1.05;
      ps.col[k * 3 + 1] = lerp(0.90, 0.78, age);
      ps.col[k * 3 + 2] = lerp(0.72, 0.58, age);
      ps.size[k] = ps.size0[k] * (0.74 + 0.36 * Math.sin(Math.PI * age));
      ps.alpha[k] = Math.min(1, age / 0.1) * Math.min(1, f / 0.36) * 0.94;
    } else if (ps.kind === 'core') {
      ps.col[k * 3] = 1.08; ps.col[k * 3 + 1] = lerp(1.02, 0.9, age); ps.col[k * 3 + 2] = lerp(0.96, 0.8, age);
      ps.size[k] = ps.size0[k] * (0.68 + 0.42 * Math.sin(Math.PI * age));
      ps.alpha[k] = Math.min(1, age / 0.08) * Math.min(1, f / 0.34) * 0.62;
    } else if (ps.kind === 'smoke') {
      ps.size[k] = ps.size0[k] * (0.72 + 1.28 * age);
      ps.alpha[k] = Math.min(1, age / 0.12) * Math.min(1, f / 0.42) * 0.70;
    } else if (ps.kind === 'spark' || ps.kind === 'ember') {
      ps.alpha[k] = Math.pow(f, 0.65) * (0.78 + 0.22 * Math.sin(t * 7.0));
    } else {
      ps.alpha[k] = f * 0.8;
    }
  }
  ps.geo.attributes.position.needsUpdate = true;
  ps.geo.attributes.aAlpha.needsUpdate = true;
  ps.geo.attributes.aColor.needsUpdate = true;
  ps.geo.attributes.aSize.needsUpdate = true;
  ps.geo.attributes.aSeed.needsUpdate = true;
  ps.geo.attributes.aAge.needsUpdate = true;
}
function refreshBurningVisualCells(force) {
  if (!force && G.simTime - burningVisualAt < 0.2) return;
  burningVisualAt = G.simTime;
  burningVisualCells.length = 0;
  const g = G.grid;
  for (let c = 0; c < N * N; c++) {
    if (g.state[c] !== 1) continue;
    const i = c % N, j = (c / N) | 0, cc = cellCenter(i, j);
    const burnFrac = clamp(g.burn[c] / (7 + g.fuel[c] * 12), 0, 1);
    burningVisualCells.push({
      c, x: cc.x, z: cc.z, y: heightAt(cc.x, cc.z),
      intensity: clamp(0.58 + g.fuel[c] * 0.52 + (1 - burnFrac) * 0.12, 0.58, 1.18)
    });
  }
}
function updateGroundFire() {
  if (!groundFireMesh) return;
  const n = Math.min(burningVisualCells.length, GROUND_FIRE_MAX);
  const dummy = new THREE.Object3D();
  for (let k = 0; k < n; k++) {
    const cell = burningVisualCells[k];
    const flicker = 0.92 + 0.13 * Math.sin(G.simTime * 7.3 + cell.c * 1.71) +
                    0.05 * Math.sin(G.simTime * 13.7 + cell.c * 0.37);
    const s = (6.7 + cell.intensity * 1.9) * flicker;
    dummy.position.set(cell.x, cell.y + 0.09, cell.z);
    dummy.rotation.set(0, (cell.c % 17) * 0.37, 0);
    dummy.scale.set(s, 1, s * 0.92);
    dummy.updateMatrix();
    groundFireMesh.setMatrixAt(k, dummy.matrix);
  }
  groundFireMesh.count = n;
  groundFireMesh.instanceMatrix.needsUpdate = true;
}
function pickBurningVisualCell() {
  let cell = burningVisualCells[(Math.random() * burningVisualCells.length) | 0];
  // Satu undian ulang ringan untuk sel lemah: kepadatan condong ke bahan
  // bakar/intensitas besar tanpa membuat sel kecil kehilangan api sama sekali.
  if (Math.random() > 0.42 + cell.intensity * 0.48)
    cell = burningVisualCells[(Math.random() * burningVisualCells.length) | 0];
  return cell;
}
function emitSpotFireEmbers(dt) {
  // GAMEPLAY LAMA, sengaja tidak diperbaiki bersama visual: anggaran,
  // undian seluruh peta, peluang bara 5%, kecepatan, umur, adveksi pool ini,
  // dan peluang menyala 0,02 x 0,15 sama seperti v9. Bara visual baru ada di
  // sparkPS dan tidak pernah memanggil igniteCell.
  const g = G.grid, wv = windVector();
  const budget = Math.floor(dt * 900);
  for (let n = 0; n < budget; n++) {
    const c = (Math.random() * N * N) | 0;
    if (g.state[c] !== 1) continue;
    const i = c % N, j = (c / N) | 0;
    const cc = cellCenter(i, j);
    const y = heightAt(cc.x, cc.z);
    if (Math.random() < 0.05) {
      spawnParticle(emberPS, cc.x, y + 2.5, cc.z,
        wv.x * (wv.speed * 1.4 + 2) + (Math.random() - 0.5), 2.5 + Math.random() * 2, wv.z * (wv.speed * 1.4 + 2) + (Math.random() - 0.5),
        2.2 + Math.random() * 1.8, 0.9 + Math.random() * 0.7, 1.0, 0.55, 0.1);
    }
  }
  for (let k = 0; k < emberPS.count; k++) {
    if (emberPS.life[k] > 0 && emberPS.life[k] < 0.35 && Math.random() < 0.02) {
      const x = emberPS.pos[k * 3], z = emberPS.pos[k * 3 + 2];
      const c = cellOf(x, z);
      if (Math.random() < 0.15) igniteCell(c.i, c.j, 0.8);
    }
  }
}
function emitFire(dt) {
  emitSpotFireEmbers(dt);
  refreshBurningVisualCells(false);
  updateGroundFire();
  const cells = burningVisualCells;
  if (!cells.length) return;
  const wv = windVector();
  // Partikel dianimasikan dengan waktu nyata, jadi kelahiran visual juga
  // memakai waktu nyata. Kecepatan permainan tidak lagi membanjiri pool
  // empat/delapan kali lipat; simulasi dan bara gameplay tetap memakai dt sim.
  const visualDt = dt / Math.max(1, G.speed);
  const density = clamp(135 / Math.max(135, cells.length), 0.38, 1);
  const rates = {
    outer: cells.length * 4.6 * density,
    core: cells.length * 1.8 * density,
    smoke: cells.length * 0.74 * density,
    spark: cells.length * 1.25 * density
  };
  Object.keys(rates).forEach(k => { fireEmitAcc[k] += rates[k] * visualDt; });

  while (fireEmitAcc.outer >= 1) {
    fireEmitAcc.outer--;
    const cell = pickBurningVisualCell(), q = cell.intensity;
    const windPush = 1.0 + wv.speed * 0.34;
    spawnParticle(firePS,
      cell.x + (Math.random() - 0.5) * 4.4, cell.y + 1.1 + Math.random() * 2.0, cell.z + (Math.random() - 0.5) * 4.4,
      wv.x * windPush + (Math.random() - 0.5) * 1.1, (4.6 + Math.random() * 3.2) * q,
      wv.z * windPush + (Math.random() - 0.5) * 1.1,
      0.78 + Math.random() * 0.52, (6.4 + Math.random() * 3.8) * q, 1.08, 0.5, 0.12);
  }
  while (fireEmitAcc.core >= 1) {
    fireEmitAcc.core--;
    const cell = pickBurningVisualCell(), q = cell.intensity;
    const windPush = 0.7 + wv.speed * 0.24;
    spawnParticle(corePS,
      cell.x + (Math.random() - 0.5) * 3.2, cell.y + 0.7 + Math.random() * 1.3, cell.z + (Math.random() - 0.5) * 3.2,
      wv.x * windPush + (Math.random() - 0.5) * 0.7, (3.8 + Math.random() * 2.4) * q,
      wv.z * windPush + (Math.random() - 0.5) * 0.7,
      0.46 + Math.random() * 0.36, (3.8 + Math.random() * 2.4) * q, 1.15, 0.94, 0.5);
  }
  while (fireEmitAcc.smoke >= 1) {
    fireEmitAcc.smoke--;
    const cell = pickBurningVisualCell(), q = cell.intensity;
    const shade = 0.055 + Math.random() * 0.075;
    spawnParticle(smokePS,
      cell.x + (Math.random() - 0.5) * 3.6, cell.y + 6.2 + Math.random() * 3.4, cell.z + (Math.random() - 0.5) * 3.6,
      wv.x * wv.speed * 0.78 + (Math.random() - 0.5) * 0.5, (2.9 + Math.random() * 1.5) * q,
      wv.z * wv.speed * 0.78 + (Math.random() - 0.5) * 0.5,
      4.4 + Math.random() * 2.8, (10.5 + Math.random() * 7) * q, shade, shade * 0.96, shade * 0.92);
  }
  while (fireEmitAcc.spark >= 1) {
    fireEmitAcc.spark--;
    const cell = pickBurningVisualCell(), q = cell.intensity;
    spawnParticle(sparkPS,
      cell.x + (Math.random() - 0.5) * 3.8, cell.y + 2.2 + Math.random() * 3.2, cell.z + (Math.random() - 0.5) * 3.8,
      wv.x * (wv.speed * 1.05 + 1.2) + (Math.random() - 0.5) * 1.6, (3.8 + Math.random() * 3.4) * q,
      wv.z * (wv.speed * 1.05 + 1.2) + (Math.random() - 0.5) * 1.6,
      1.1 + Math.random() * 1.3, 2.4 + Math.random() * 1.7, 1.12, 0.58, 0.1);
  }
}
function emitJet(crew, dt) {
  // semburan air dari nozel pemimpin regu ke arah target semprot
  const lead = crew.members[0];
  const nozWorld = new THREE.Vector3();
  if (lead.nozzle) lead.nozzle.getWorldPosition(nozWorld);
  else lead.group.getWorldPosition(nozWorld);
  const t = crew.sprayTarget;
  const dx = t.x - nozWorld.x, dz = t.z - nozWorld.z;
  const dist = Math.hypot(dx, dz) || 1;
  const dirX = dx / dist, dirZ = dz / dist;
  const n = Math.floor(dt * 260);
  for (let k = 0; k < n; k++) {
    const spread = (Math.random() - 0.5) * 0.5;
    const px = -dirZ * spread, pz = dirX * spread;
    const speed = 13 + Math.random() * 5;
    spawnParticle(jetPS, nozWorld.x, nozWorld.y + 0.1, nozWorld.z,
      (dirX + px) * speed, 2.5 + Math.random() * 1.5, (dirZ + pz) * speed,
      0.55 + Math.random() * 0.25, 1.6 + Math.random() * 1.2, 0.55, 0.75, 1.0);
  }
}

/* ================= 11. LOGIKA KRU ================= */
function nearestBurningDist(x, z, radius) {
  const g = G.grid, c = cellOf(x, z), r = Math.ceil(radius / CELL);
  let best = 1e9;
  for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
    const i = c.i + di, j = c.j + dj;
    if (!inGrid(i, j)) continue;
    if (g.state[idx(i, j)] === 1) {
      const cc = cellCenter(i, j);
      const d = Math.hypot(cc.x - x, cc.z - z);
      if (d < best) best = d;
    }
  }
  return best;
}
function nearestRefill(x, z) {
  const d1 = Math.hypot(x - G.riverRefill.x, z - G.riverRefill.z);
  const d2 = Math.hypot(x - G.hydrant.x, z - G.hydrant.z);
  return d1 < d2 ? G.riverRefill : G.hydrant;
}
// v8 (butir 1): tujuan mundur harus TITIK AMAN. Hidran di samping desa
// adalah tujuan api — mundur ke sana lalu diam = jebakan maut (run v7:
// 2 regu tumbang di hidran). Pilih titik isi ulang yang JAUH dari api;
// bila keduanya dekat api, lari menjauhi sel terbakar terdekat.
function safeRetreatPoint(crew) {
  const cands = [G.hydrant, G.riverRefill];
  let best = null, bestFire = -1, bestDist = 1e9;
  for (const p of cands) {
    const dFire = nearestBurningDist(p.x, p.z, 80);
    const dCrew = Math.hypot(p.x - crew.x, p.z - crew.z);
    if (dFire > bestFire || (dFire === bestFire && dCrew < bestDist)) { best = p; bestFire = dFire; bestDist = dCrew; }
  }
  if (bestFire >= 30) return { x: best.x, z: best.z };
  // kedua titik isi ulang dekat api — lari 60 m menjauhi sel terbakar terdekat
  const nb = nearestBurningCell(crew.x, crew.z, 80);
  if (!nb) return { x: best.x, z: best.z };
  let dx = crew.x - nb.x, dz = crew.z - nb.z;
  const d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d;
  return {
    x: clamp(crew.x + dx * 60, -MAP_HALF + 6, MAP_HALF - 6),
    z: clamp(crew.z + dz * 60, -MAP_HALF + 6, MAP_HALF - 6)
  };
}
// v8 (butir 3): jalur mundur menghindari api. Garis lurus ke titik aman
// bisa menembus garis depan (darah 40 -> 20 dalam ~4 dtk sim, run 6) — bila
// ada sel terbakar dalam 8 m dari garis, sisipkan waypoint memutar tegak
// lurus di sisi yang lebih jauh dari api. Panas selama mundur TIDAK
// dikurangi (regu tidak kebal); yang diubah hanya rutenya.
// v8: jalur mundur yang menghindari api (butir 3).
// Bukan sekadar satu titik memutar 12 m -- titik itu bisa ikut terbakar
// (temuan S1: regu merangkak 19 m / 140 dtk sim karena titik memutarnya
// sudah jadi api dan rencana diulang tiap 2 dtk). Di sini dicari dari
// KEDUA sisi garis (12/24/36/48/64 m) titik yang membuat SELURUH jalur
// (regu -> titik memutar -> target) paling aman; bila tak ada yang lebih
// aman dari garis lurus, lari lurus saja (jalan memutar tanpa guna hanya
// menambah waktu di dalam api).
function planRetreatPath(crew, target) {
  const dx = target.x - crew.x, dz = target.z - crew.z;
  const len = Math.hypot(dx, dz);
  if (len < 1) return [target];
  // jarak terdekat ke api di sepanjang sebuah ruas garis (tiap 4 m);
  // 1e9 = tidak ada api dalam 15 m.
  const lineMinD = (ax, az, bx, bz) => {
    const L = Math.hypot(bx - ax, bz - az);
    if (L < 1) return nearestBurningDist(ax, az, 15);
    let m = Infinity;
    for (let d = 0; d <= L; d += 4) {
      const nd = nearestBurningDist(ax + (bx - ax) * (d / L), az + (bz - az) * (d / L), 15);
      if (nd < m) m = nd;
    }
    return m;
  };
  const directMinD = lineMinD(crew.x, crew.z, target.x, target.z);
  if (directMinD >= 10) return [target]; // garis lurus sudah aman (panas ~0)
  // titik terburuk di garis lurus = pusat pencarian titik memutar
  let worst = null, minD = Infinity;
  for (let d = 2; d <= len; d += 2) {
    const px = crew.x + dx * (d / len), pz = crew.z + dz * (d / len);
    const nd = nearestBurningDist(px, pz, 15);
    if (nd < minD) { minD = nd; worst = { x: px, z: pz }; }
  }
  if (!worst) return [target];
  const nx = -dz / len, nz = dx / len;
  let best = null, bestD = directMinD;
  for (const side of [1, -1]) for (const off of [12, 24, 36, 48, 64]) {
    const cand = {
      x: clamp(worst.x + nx * off * side, -MAP_HALF + 6, MAP_HALF - 6),
      z: clamp(worst.z + nz * off * side, -MAP_HALF + 6, MAP_HALF - 6)
    };
    const m = Math.min(lineMinD(crew.x, crew.z, cand.x, cand.z), lineMinD(cand.x, cand.z, target.x, target.z));
    if (m > bestD) { bestD = m; best = cand; }
    if (m >= 10) break; // cukup aman di sisi ini; jangan cari lebih jauh
  }
  return best ? [best, target] : [target];
}
// v8 (butir 5): lanjutkan potongan yang terputus mundur otomatis — hanya
// bila regu sudah pulih (darah > 60, air > 50) DAN waypoint berikutnya
// cukup dingin (api >= 10 m). Bila api sudah di garis, potong sia-sia:
// pendingCut dibuang diam-diam (celahnya tetap ditandai di minimap).
function maybeResumeCut(crew) {
  const pc = crew.pendingCut;
  if (!pc || !pc.line || pc.index >= pc.line.length) { crew.pendingCut = null; return false; }
  if (crew.hp < 60 || crew.water < 50) return false;
  // waypoint berikutnya harus cukup dingin untuk dipijak (api >= 10 m —
  // panas di sana <= ~1/dtk; jaring pengaman darah < 45 tetap jadi penahan
  // bila api menyusul). Bila api sudah di garis, potong sia-sia: pendingCut
  // dibuang (celahnya tetap ditandai di minimap).
  const wp = pc.line[pc.index];
  if (nearestBurningDist(wp.x, wp.z, 15) < 10) { crew.pendingCut = null; return false; }
  crew.cutLine = pc.line; crew.cutIndex = pc.index; crew.pendingCut = null;
  crew.state = 'cut'; crew.target = null; crew.sprayTarget = null;
  return true;
}
// v8 (butir 5): titik-titik celah pada satu segmen sekat — sel di garis
// tengah yang masih bisa terbakar (state 0, fuel > 0,05). Dipakai minimap
// + debug API; segmen tanpa celah dianggap selesai dan dibersihkan.
function cutGaps(seg) {
  const out = [];
  const len = Math.hypot(seg.b.x - seg.a.x, seg.b.z - seg.a.z);
  const n = Math.max(1, Math.round(len / 4));
  for (let k = 0; k <= n; k++) {
    const x = lerp(seg.a.x, seg.b.x, k / n), z = lerp(seg.a.z, seg.b.z, k / n);
    const c = cellOf(x, z), ci = idx(c.i, c.j);
    if (G.grid.state[ci] === 0 && G.grid.fuel[ci] > 0.05) out.push({ x: +x.toFixed(1), z: +z.toFixed(1) });
  }
  return out;
}
// v7: regu yang tiba di titik isi ulang (atau diam di dekatnya) dengan air
// belum penuh masuk state 'refill' — sebelumnya isi ulang HANYA masuk dari
// state spray saat air 0, dan perintah Pindah manual menimpa state refill
// yang sedang berjalan sehingga regu diam di hidran tanpa pernah terisi.
function tryEnterRefill(crew) {
  if (crew.down || crew.state === 'refill' || crew.water >= CFG.TANK - 0.5) return false;
  const rp = nearestRefill(crew.x, crew.z);
  if (Math.hypot(rp.x - crew.x, rp.z - crew.z) > 6) return false;
  crew.state = 'refill'; crew.target = null;
  return true;
}
function crewMoveToward(crew, tx, tz, speed, dt) {
  const dx = tx - crew.x, dz = tz - crew.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 0.6) return true;
  let dirX = dx / dist, dirZ = dz / dist;
  // hindari api: bila sel di depan membakar, belok
  let avoided = false;
  const ahead = { x: crew.x + dirX * 3, z: crew.z + dirZ * 3 };
  const ac = cellOf(ahead.x, ahead.z);
  if (G.grid.state[idx(ac.i, ac.j)] === 1) {
    const rot = 1.1;
    const nx = dirX * Math.cos(rot) - dirZ * Math.sin(rot);
    const nz = dirX * Math.sin(rot) + dirZ * Math.cos(rot);
    dirX = nx; dirZ = nz;
    avoided = true;
  }
  const step = speed * dt;
  // jangan lewati titik tujuan: langkah besar (kecepatan 8x di probe,
  // dt sampai 2 dtk) bisa melompati waypoint bolak-balik tanpa pernah sampai
  if (!avoided && step >= dist) {
    crew.x = tx; crew.z = tz;
    crew.angle = angLerp(crew.angle, Math.atan2(dirX, dirZ), 1);
    crew.speed = speed;
    return true;
  }
  crew.x += dirX * step; crew.z += dirZ * step;
  crew.x = clamp(crew.x, -MAP_HALF + 6, MAP_HALF - 6);
  crew.z = clamp(crew.z, -MAP_HALF + 6, MAP_HALF - 6);
  const targetAngle = Math.atan2(dirX, dirZ);
  crew.angle = angLerp(crew.angle, targetAngle, 1 - Math.pow(0.5, dt / 0.12));
  crew.speed = speed;
  return false;
}
function clearCutCells(crew) {
  // bersihkan sel dalam radius sekat di sekitar posisi regu
  const g = G.grid, c = cellOf(crew.x, crew.z), r = 1;
  for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
    const i = c.i + di, j = c.j + dj;
    if (!inGrid(i, j)) continue;
    const cc = cellCenter(i, j);
    if (Math.hypot(cc.x - crew.x, cc.z - crew.z) > CFG.CUT_WIDTH) continue;
    const ci = idx(i, j);
    if (g.state[ci] === 0 && g.fuel[ci] > 0.05) {
      g.fuel[ci] = 0; g.state[ci] = 2; markCellDirty(i, j);
      G.stats.cutMeters += CELL * 0.5;
    }
  }
}
function sprayConeEffect(crew) {
  // kerucut semprot dari posisi regu ke target: basahi + padamkan
  const g = G.grid;
  const t = crew.sprayTarget;
  const dx = t.x - crew.x, dz = t.z - crew.z;
  const dist = Math.hypot(dx, dz) || 1;
  const dirX = dx / dist, dirZ = dz / dist;
  const c0 = cellOf(crew.x, crew.z);
  const range = Math.ceil(CFG.SPRAY_RANGE / CELL);
  for (let dj = -range; dj <= range; dj++) for (let di = -range; di <= range; di++) {
    const i = c0.i + di, j = c0.j + dj;
    if (!inGrid(i, j)) continue;
    const cc = cellCenter(i, j);
    const vx = cc.x - crew.x, vz = cc.z - crew.z;
    const d = Math.hypot(vx, vz);
    if (d > CFG.SPRAY_RANGE || d < 1) continue;
    const dot = (vx * dirX + vz * dirZ) / d;
    if (dot < Math.cos(CFG.SPRAY_HALF_ANGLE)) continue;
    const ci = idx(i, j);
    g.moist[ci] = 1;
    if (g.state[ci] === 1 && Math.random() < CFG.SPRAY_EXTINGUISH) {
      g.state[ci] = 2; g.burn[ci] = 0; markCellDirty(i, j);
    } else markCellDirty(i, j);
  }
}
// v7: semprot — target kedaluwarsa
function targetHasFire(t) {
  const tc = cellOf(t.x, t.z);
  for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
    const i = tc.i + di, j = tc.j + dj;
    if (inGrid(i, j) && G.grid.state[idx(i, j)] === 1) return true;
  }
  return false;
}
function nearestBurningCell(x, z, maxR) {
  const g = G.grid, c = cellOf(x, z), r = Math.ceil(maxR / CELL);
  let best = null, bestD = 1e9;
  for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
    const i = c.i + di, j = c.j + dj;
    if (!inGrid(i, j) || g.state[idx(i, j)] !== 1) continue;
    const cc = cellCenter(i, j);
    const d = Math.hypot(cc.x - x, cc.z - z);
    if (d < bestD) { bestD = d; best = cc; }
  }
  return best;
}
// v9: apakah kerucut semprot dari posisi regu ke target benar-benar
// mengenai api — targetHasFire (±2 sel di sekitar TITIK target) terlalu
// kasar: satu bara di tepi kotak tapi di luar kerucut membuat regu
// menyemprot titik kosong tanpa henti (S2 v8: kerucut kosong, targetHasFire
// true, api 4,6 m dari regu, 34 dtk sim menyemprot angin, air 100 -> 16).
// Geometri sama persis dengan sprayConeEffect (jangkauan 15 m, setengah
// sudut 0,32 rad).
function sprayConeHasFire(crew) {
  const t = crew.sprayTarget;
  if (!t) return false;
  const dx = t.x - crew.x, dz = t.z - crew.z;
  const dist = Math.hypot(dx, dz) || 1;
  const dirX = dx / dist, dirZ = dz / dist;
  const c0 = cellOf(crew.x, crew.z);
  const range = Math.ceil(CFG.SPRAY_RANGE / CELL);
  const cosA = Math.cos(CFG.SPRAY_HALF_ANGLE);
  for (let dj = -range; dj <= range; dj++) for (let di = -range; di <= range; di++) {
    const i = c0.i + di, j = c0.j + dj;
    if (!inGrid(i, j) || G.grid.state[idx(i, j)] !== 1) continue;
    const cc = cellCenter(i, j);
    const vx = cc.x - crew.x, vz = cc.z - crew.z;
    const d = Math.hypot(vx, vz);
    if (d > CFG.SPRAY_RANGE || d < 1) continue;
    if ((vx * dirX + vz * dirZ) / d < cosA) continue;
    return true;
  }
  return false;
}
// v7: target lama padam / kedaluwarsa — cari api terdekat (maks 60 m).
// v9: bila tidak ada api lagi, JANGAN diam (idle) di garis depan — dulu
// regu diam di sana lalu mati saat api sampai (S2 v8 Fase A: diperintah
// menyemprot titik kosong, regu IDLE di posisi spawn dalam 4 dtk sim).
// Kini kembali ke titik aman lewat mesin mundur v8 (jalur memutar +
// retreatedToRefill + mundur-ulang).
function retargetSpray(crew) {
  const nb = nearestBurningCell(crew.x, crew.z, 60);
  if (nb) { crew.sprayTarget = { x: nb.x, z: nb.z }; return true; }
  crew.sprayTarget = null; crew.cutLine = null; crew.target = null;
  crew.state = 'retreat';
  crew.retreatTarget = safeRetreatPoint(crew); crew.retreatPath = null; crew.retreatPathIdx = 0;
  crew.acted = true; // v9: kembali ke markas tetap dijaga jaring butir 1
  return false;
}
function updateCrew(crew, dt) {
  if (crew.down) { animateMemberPoses(crew, dt, 'down'); return; }
  // panas dari api di sekitar
  const nd = nearestBurningDist(crew.x, crew.z, 12);
  crew.heat = clamp(1 - nd / 12, 0, 1);
  // v7: kerusakan panas 9 -> 6/dtk (mati ~11-22 dtk sim -> ~17-33 dtk sim) —
  // regu sempat merespons sebelum tumbang; diam saja tetap kalah (T9) karena
  // regu idle tidak mundur otomatis (lihat jaring pengaman di bawah).
  if (crew.heat > 0.35) crew.hp -= crew.heat * 6 * dt;
  else if (crew.hp < CFG.CREW_HP) crew.hp = Math.min(CFG.CREW_HP, crew.hp + 2.5 * dt);
  if (crew.hp <= 0) {
    crew.hp = 0; crew.down = true; crew.state = 'down';
    G.stats.crewsDown++;
    updateCrewCards();
    return;
  }
  // v6: peringatan SEKALI per regu per permainan saat darah < 30 — sebelumnya
  // regu bisa tumbang tanpa aba-aba (satu-satunya peringatan hanya hembusan angin)
  if (crew.hp < 30 && !crew.lowWarned) {
    crew.lowWarned = true;
    showLowHpWarn(crew);
  }
  // v7: jaring pengaman — regu yang SEDANG bekerja (move/cut/spray/refill)
  // otomatis mundur saat darah < 45 (spanduk v6 kini ada aksinya). Regu yang
  // diam (idle) TIDAK mundur otomatis: diam saja harus tetap kalah (T9).
  if (crew.hp < 45 && (crew.state === 'move' || crew.state === 'cut' || crew.state === 'spray' || crew.state === 'refill')) {
    // v8: potongan yang terputus disimpan (lanjut sesudah pulih — butir 5);
    // tujuan mundur dihitung SEKALI ke titik aman + jalurnya (butir 1 & 3).
    if (crew.state === 'cut' && crew.cutLine) crew.pendingCut = { line: crew.cutLine, index: crew.cutIndex };
    crew.state = 'retreat'; crew.target = null; crew.cutLine = null; crew.sprayTarget = null;
    crew.retreatTarget = safeRetreatPoint(crew); crew.retreatPath = null; crew.retreatPathIdx = 0;
    crew.acted = true; // v9: mundur otomatis = sudah beraksi (jaring butir 1)
    if (!crew.retreatWarned) { crew.retreatWarned = true; showRetreatWarn(crew, 'hp'); }
  }
  // v8 (butir 1): regu yang mundur ke hidran lalu DIAM di sana harus mundur
  // LAGI bila api menyusul — jebakan maut v7. Hanya untuk regu yang memang
  // sampai ke titik isi ulang LEWAT mundur (retreatedToRefill). Regu idle
  // sejak awal (T9) tidak pernah punya flag ini, jadi tetap diam dan kalah.
  if (!crew.down && crew.retreatedToRefill && (crew.state === 'idle' || crew.state === 'refill') &&
      nearestBurningDist(crew.x, crew.z, 25) < 20) {
    crew.state = 'retreat'; crew.target = null; crew.cutLine = null; crew.sprayTarget = null;
    crew.retreatTarget = safeRetreatPoint(crew); crew.retreatPath = null; crew.retreatPathIdx = 0;
    // v9.1: pemicu di sini api mendekat — tapi bila darah memang <45,
    // teks darah yang lebih menjelaskan (kedua pemicu bersamaan).
    showRetreatWarn(crew, crew.hp < 45 ? 'hp' : 'fire');
  }
  // v8: flag mundur-ke-hidran gugur sendiri bila regu sudah jauh dari titik
  // isi ulang (mis. diperintah pergi) — bukan status permanen.
  if (crew.retreatedToRefill) {
    const rp = nearestRefill(crew.x, crew.z);
    if (Math.hypot(rp.x - crew.x, rp.z - crew.z) > 10) crew.retreatedToRefill = false;
  }
  // v9 (sisa butir 4): regu yang pernah beraksi lalu IDLE tidak boleh diam
  // saat api mendekat — mundur lagi ke titik aman bila api <20 m. Sisa v8:
  // regu selesai memotong, melangkah mundur 10 m, lalu IDLE; api menyusup
  // lewat ujung garis dan regu tumbang diam di sana (S1 v8: jarak api
  // 26,5 -> 1,3 m, regu tidak bergerak, tumbang sim 126). Regu idle sejak
  // awal (T9) tidak pernah beraksi (acted=false) -> tetap diam dan kalah.
  // Catatan: ambang 20 m memang membuat regu mundur juga saat api
  // tertahan sekat (8-12 m, tanpa panas) — itu perilaku aman sesuai
  // spesifikasi tugas; pemain bisa memerintahkan regu kembali ke garis.
  // Pemicu panas (>0,35) sempat dicoba tapi membuat S1 tidak andal: api
  // sekarat bisa padam sebelum mencapai 7,8 m sehingga jaring tak teruji.
  if (!crew.down && crew.acted && crew.state === 'idle' &&
      nearestBurningDist(crew.x, crew.z, 25) < 20) {
    crew.state = 'retreat'; crew.target = null; crew.cutLine = null; crew.sprayTarget = null;
    crew.retreatTarget = safeRetreatPoint(crew); crew.retreatPath = null; crew.retreatPathIdx = 0;
    // v9.1: pemicu di sini api mendekat — tapi bila darah memang <45,
    // teks darah yang lebih menjelaskan (kedua pemicu bersamaan).
    showRetreatWarn(crew, crew.hp < 45 ? 'hp' : 'fire');
  }
  crew.speed = 0;
  switch (crew.state) {
    case 'move': {
      if (!crew.target) { crew.state = 'idle'; break; }
      if (crewMoveToward(crew, crew.target.x, crew.target.z, CFG.WALK_SPEED, dt)) {
        crew.target = null;
        if (!tryEnterRefill(crew)) crew.state = 'idle'; // v7: tiba di hidran/sungai -> isi ulang
      }
      animateMemberPoses(crew, dt, 'walk');
      break;
    }
    case 'retreat': {
      // v8: tujuan + jalur disimpan saat mundur dimulai (butir 1 & 3) — bukan
      // dihitung ulang tiap tick (target lari menjauhi api akan bergeser).
      if (!crew.retreatTarget) crew.retreatTarget = safeRetreatPoint(crew);
      if (!crew.retreatPath) crew.retreatPath = planRetreatPath(crew, crew.retreatTarget);
      let wp = crew.retreatPath[crew.retreatPathIdx || 0] || crew.retreatTarget;
      // v8: waypoint yang sudah terbakar (api menyusul selama lari) tidak
      // boleh didatangi — rencanakan ulang, maks 1x per 2 dtk sim supaya
      // tidak plin-plan. Tanpa ini regu lari ke titik yang sudah jadi api.
      const wpc = cellOf(wp.x, wp.z);
      if (G.grid.state[idx(wpc.i, wpc.j)] === 1 && G.simTime - (crew.retreatReplanAt || 0) > 10) {
        crew.retreatPath = planRetreatPath(crew, crew.retreatTarget);
        crew.retreatPathIdx = 0; crew.retreatReplanAt = G.simTime;
        wp = crew.retreatPath[0] || crew.retreatTarget;
      }
      if (crewMoveToward(crew, wp.x, wp.z, CFG.RUN_SPEED, dt)) {
        crew.retreatPathIdx = (crew.retreatPathIdx || 0) + 1;
        if (crew.retreatPathIdx >= crew.retreatPath.length) {
          crew.retreatPath = null; crew.retreatPathIdx = 0;
          // tiba: tandai bila di titik isi ulang (untuk mundur-ulang butir 1)
          const rp = nearestRefill(crew.x, crew.z);
          crew.retreatedToRefill = Math.hypot(rp.x - crew.x, rp.z - crew.z) <= 6;
          if (!tryEnterRefill(crew)) crew.state = 'idle';
        }
      }
      animateMemberPoses(crew, dt, 'run');
      break;
    }
    case 'cut': {
      const line = crew.cutLine;
      if (!line) { crew.state = 'idle'; animateMemberPoses(crew, dt, 'idle'); break; }
      if (crew.cutIndex >= line.length) {
        // v8 (butir 5A): sapu akhir di waypoint terakhir — dulu regu langsung
        // idle tanpa sapu akhir sehingga ~5 m di ujung tiap paruh tidak
        // terpotong (celah yang dilewati api, run 3).
        clearCutCells(crew);
        crew.acted = true; // v9: selesai memotong = sudah beraksi (jaring butir 1)
        // v8 (butir 4): sesudah selesai memotong, melangkah mundur ~10 m
        // menjauhi api (bukan diam di ujung garis sekat — run 5: regu
        // tumbang di ujung garis karena api sampai). Hanya sesudah aksi
        // potong — regu idle sejak awal (T9) tidak pernah memotong.
        const nb = nearestBurningCell(crew.x, crew.z, 60);
        crew.cutLine = null;
        if (nb) {
          let dx = crew.x - nb.x, dz = crew.z - nb.z;
          const d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d;
          crew.target = {
            x: clamp(crew.x + dx * 10, -MAP_HALF + 6, MAP_HALF - 6),
            z: clamp(crew.z + dz * 10, -MAP_HALF + 6, MAP_HALF - 6)
          };
          crew.state = 'move';
        } else crew.state = 'idle';
        animateMemberPoses(crew, dt, 'idle'); break;
      }
      const wp = line[crew.cutIndex];
      clearCutCells(crew);
      if (crewMoveToward(crew, wp.x, wp.z, CFG.CUT_SPEED, dt)) crew.cutIndex++;
      animateMemberPoses(crew, dt, 'cut');
      break;
    }
    case 'spray': {
      let t = crew.sprayTarget;
      if (!t) { crew.state = 'idle'; break; }
      if (crew.water <= 0) {
        crew.pending = { type: 'spray', target: t };
        crew.state = 'refill';
        break;
      }
      // v7: target kedaluwarsa — arahkan ulang ke api terdekat (cek tiap 2 dtk sim)
      // v9: kerucut semprot kosong juga = target kedaluwarsa (api di dekat
      // target tapi di luar kerucut — S2 v8: 34 dtk sim menyemprot angin).
      // Hanya saat sudah dalam jangkauan semprot (d<=12); saat berjalan ke
      // target, kerucut memang belum sampai ke api.
      crew.sprayRetargetAcc = (crew.sprayRetargetAcc || 0) + dt;
      if (crew.sprayRetargetAcc >= 2) {
        crew.sprayRetargetAcc = 0;
        const d0 = Math.hypot(t.x - crew.x, t.z - crew.z);
        if (!targetHasFire(t) || (d0 <= 12 && !sprayConeHasFire(crew))) { if (!retargetSpray(crew)) break; t = crew.sprayTarget; }
      }
      const d = Math.hypot(t.x - crew.x, t.z - crew.z);
      if (d > 12) {
        // dekati dari sisi terdekat
        const tx = t.x - (t.x - crew.x) / d * 10, tz = t.z - (t.z - crew.z) / d * 10;
        crewMoveToward(crew, tx, tz, CFG.WALK_SPEED, dt);
        animateMemberPoses(crew, dt, 'walk');
      } else {
        // hadap target, semprot
        const ta = Math.atan2(t.x - crew.x, t.z - crew.z);
        crew.angle = angLerp(crew.angle, ta, 1 - Math.pow(0.5, dt / 0.1));
        crew.water = Math.max(0, crew.water - CFG.SPRAY_DRAIN * dt);
        G.stats.waterUsed += CFG.SPRAY_DRAIN * dt;
        crew.sprayAcc = (crew.sprayAcc || 0) + dt;
        if (crew.sprayAcc >= CFG.TICK) { crew.sprayAcc = 0; sprayConeEffect(crew); }
        emitJet(crew, dt);
        animateMemberPoses(crew, dt, 'spray');
        // v7: bila area target sudah padam, cari api terdekat (bukan diam)
        // v9: kerucut kosong juga = target kedaluwarsa — cek tiap tick saat
        // menyemprot (batas atas semprot-angin ~1 tick). Tanpa ini, cek
        // 2-detik saja membiarkan ~2 dtk semprot-angin per episode (S2 v9:
        // 12 dtk sim kumulatif saat api sekarat).
        if (!targetHasFire(t) || !sprayConeHasFire(crew)) retargetSpray(crew);
      }
      break;
    }
    case 'refill': {
      const rp = nearestRefill(crew.x, crew.z);
      const d = Math.hypot(rp.x - crew.x, rp.z - crew.z);
      if (d > 3.5) {
        crewMoveToward(crew, rp.x, rp.z, CFG.WALK_SPEED, dt);
        animateMemberPoses(crew, dt, 'walk');
      } else {
        crew.water = Math.min(CFG.TANK, crew.water + 25 * dt);
        animateMemberPoses(crew, dt, 'idle');
        if (crew.water >= CFG.TANK - 0.5) {
          if (crew.pending && crew.pending.type === 'spray') {
            crew.sprayTarget = crew.pending.target; crew.pending = null; crew.state = 'spray';
          } else if (!maybeResumeCut(crew)) crew.state = 'idle'; // v8 (butir 5): lanjut potongan yang terputus
        }
      }
      break;
    }
    default: // idle
      tryEnterRefill(crew); // v7: diam di dekat hidran/sungai -> isi ulang
      if (crew.state === 'idle') maybeResumeCut(crew); // v8 (butir 5): lanjut potongan yang terputus
      animateMemberPoses(crew, dt, 'idle');
  }
  // posisi grup 3D mengikuti logika
  crew.group.position.set(crew.x, heightAt(crew.x, crew.z), crew.z);
  crew.group.rotation.y = crew.angle;
  updateHose(crew);
}
function animateMemberPoses(crew, dt, mode) {
  const t = G.simTime;
  crew.members.forEach((m, mi) => {
    const lead = mi === 0;
    const ph = m.phase + t * (mode === 'run' ? 11 : mode === 'walk' || mode === 'cut' ? 7 : 2);
    if (mode === 'walk' || mode === 'run' || mode === 'cut') {
      const amp = mode === 'run' ? 0.85 : 0.6;
      const sw = Math.sin(ph + mi * 0.6);
      m.legL.rotation.x = sw * amp;
      m.legR.rotation.x = -sw * amp;
      m.armL.rotation.x = -sw * amp * 0.7;
      m.armR.rotation.x = sw * amp * 0.7;
      m.body.position.y = 0.78 + Math.abs(Math.cos(ph)) * (mode === 'run' ? 0.09 : 0.05);
      m.body.rotation.x = mode === 'run' ? 0.16 : 0.08;
      if (mode === 'cut' && lead) {
        // ayun kapak: lengan kanan mengayun besar
        m.armR.rotation.x = -1.1 + Math.sin(t * 7 + mi) * 0.8;
        m.body.rotation.x = 0.3;
        m.legL.rotation.x = 0.5; m.legR.rotation.x = -0.35;
      }
    } else if (mode === 'spray') {
      if (lead) {
        // jongkok-menyemprot: badan merendah, condong, kedua lengan ke depan pegang nozel
        m.body.position.y = 0.52;
        m.body.rotation.x = 0.42;
        m.armL.rotation.x = -1.35 + Math.sin(t * 22) * 0.03;
        m.armR.rotation.x = -1.35 + Math.sin(t * 22) * 0.03;
        m.legL.rotation.x = 0.9; m.legR.rotation.x = 0.25;
      } else if (mi === 1) {
        // berlutut pegang selang
        m.body.position.y = 0.45;
        m.body.rotation.x = 0.3;
        m.legL.rotation.x = 1.2; m.legR.rotation.x = -0.1;
        m.armL.rotation.x = -0.7; m.armR.rotation.x = -0.7;
      } else {
        // berdiri siaga, satu tangan lindungi wajah dari panas
        m.body.position.y = 0.78;
        m.body.rotation.x = 0.1;
        m.armL.rotation.x = -1.9; // tangan ke dahi
        m.armR.rotation.x = -0.4;
        m.legL.rotation.x = 0.15; m.legR.rotation.x = -0.15;
      }
    } else if (mode === 'down') {
      // tumbang: duduk merosot, kepala tertunduk
      m.body.position.y = 0.3;
      m.body.rotation.x = 0.55;
      m.legL.rotation.x = 1.3; m.legR.rotation.x = 1.25;
      m.armL.rotation.x = 0.3; m.armR.rotation.x = 0.3;
      m.face.head.rotation.x = 0.5;
    } else { // idle: napas + kepala menoleh
      m.body.position.y = 0.78 + Math.sin(t * 1.8 + mi * 2) * 0.015;
      m.body.rotation.x = 0;
      m.legL.rotation.x = 0; m.legR.rotation.x = 0;
      m.armL.rotation.x = Math.sin(t * 1.8 + mi) * 0.06;
      m.armR.rotation.x = -Math.sin(t * 1.8 + mi) * 0.06;
      m.face.head.rotation.y = Math.sin(t * 0.5 + mi * 1.7) * 0.45;
    }
    // ekspresi: alis turun saat panas/tegang, naik saat aman
    const stress = clamp(crew.heat, 0, 1);
    const browTilt = -0.5 * stress + 0.12 * (1 - stress);
    m.face.brows[0].rotation.z = browTilt;
    m.face.brows[1].rotation.z = -browTilt;
    // mata: menyipit saat panas menyengat
    const eyeS = 1 - 0.45 * stress;
    m.face.eyes.forEach(e => e.scale.set(1, eyeS, 1));
    if (mode !== 'down' && mode !== 'idle') m.face.head.rotation.x = 0;
    if (mode === 'down') m.face.head.rotation.y = 0;
  });
}
function updateHose(crew) {
  // selang terseret di belakang regu: kurva melengkung dari nozel ke tanah
  const lead = crew.members[0];
  const start = new THREE.Vector3();
  if (lead.nozzle) lead.nozzle.getWorldPosition(start);
  else { start.set(crew.x, heightAt(crew.x, crew.z) + 0.8, crew.z); }
  const backX = Math.sin(crew.angle), backZ = Math.cos(crew.angle);
  const tail = new THREE.Vector3(crew.x - backX * 5.5, heightAt(crew.x - backX * 5.5, crew.z - backZ * 5.5) + 0.15, crew.z - backZ * 5.5);
  const n = crew.hose.length;
  for (let k = 0; k < n; k++) {
    const f = k / (n - 1);
    const x = lerp(start.x, tail.x, f) + Math.sin(f * 5 + G.simTime * 2) * 0.25 * (1 - f);
    const z = lerp(start.z, tail.z, f) + Math.cos(f * 4 + G.simTime * 1.7) * 0.25 * (1 - f);
    const y = lerp(start.y, tail.y, f) - Math.sin(f * Math.PI) * 0.35;
    crew.hose[k].position.set(x, Math.max(y, heightAt(x, z) + 0.12), z);
  }
}

/* ================= 12. RUMAH + PENDUDUK ================= */
function updateHouses(dt) {
  const g = G.grid;
  let burningHouses = 0;
  G.houses.forEach(h => {
    if (h.state === 'ruined') return;
    // kerusakan dari sel terbakar di sekitar
    let near = 0;
    const c = cellOf(h.x, h.z);
    for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
      const i = c.i + di, j = c.j + dj;
      if (inGrid(i, j) && g.state[idx(i, j)] === 1) near++;
    }
    if (near > 0) {
      h.hp -= near * 4.0 * dt;
      if (h.state === 'ok' && h.hp < 55) {
        h.state = 'burning';
        h.roof.material.color.setHex(0x2a1a10);
      }
    }
    // membara (v3): rumah yang pernah tersentuh api (hp<100) terus kehilangan
    // hp walau api di sekitarnya sudah padam — rumah setengah hangus tidak
    // boleh selamat sendiri; tanpa ini diam saja bisa menang dengan 1 rumah
    if (h.state === 'ok' && h.hp < 100) {
      h.hp -= 2.0 * dt;
      if (h.hp < 55) {
        h.state = 'burning';
        h.roof.material.color.setHex(0x2a1a10);
      }
    }
    if (h.state === 'burning') {
      burningHouses++;
      // rumah terbakar memancarkan api + asap + menyalakan sel di sekitar
      if (Math.random() < dt * 6) {
        spawnParticle(firePS, h.x + (Math.random() - 0.5) * 3, h.y + h.h + 0.5, h.z + (Math.random() - 0.5) * 3,
          (Math.random() - 0.5), 4.2 + Math.random() * 2.4, (Math.random() - 0.5),
          0.75 + Math.random() * 0.5, 8.5 + Math.random() * 5, 1.08, 0.68, 0.2);
      }
      if (Math.random() < dt * 3) {
        spawnParticle(smokePS, h.x, h.y + h.h + 3, h.z, 0.5, 2, 0.5, 4 + Math.random() * 2, 10 + Math.random() * 6, 0.16, 0.15, 0.14);
      }
      if (Math.random() < dt * 1.2) {
        const ci = cellOf(h.x + (Math.random() - 0.5) * 10, h.z + (Math.random() - 0.5) * 10);
        igniteCell(ci.i, ci.j, 0.7);
      }
      h.hp -= 1.6 * dt;
    }
    if (h.hp <= 0 && h.state !== 'ruined') {
      h.state = 'ruined';
      h.hp = 0;
      h.walls.scale.y = 0.28;
      h.walls.material.color.setHex(0x1a120c);
      h.roof.visible = false;
      h.winMat.color.setHex(0x1a120c);
      G.stats.housesSaved--;
      updateCrewCards();
    }
  });
  G.burningHouses = burningHouses;
}
function buildPeople() {
  const rand = mulberry32(G.seed + 303);
  const colors = [0xd96a4a, 0x5b8dbf, 0x7fb069, 0xc96a8a, 0xe8b04b, 0x8a6fc9];
  for (let k = 0; k < CFG.PEOPLE; k++) {
    const grp = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.3, 0.9, 8),
      new THREE.MeshLambertMaterial({ color: colors[k % colors.length] }));
    body.position.y = 0.85; body.castShadow = true; grp.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.26, 10, 8),
      new THREE.MeshLambertMaterial({ color: 0xe8b88a }));
    head.position.y = 1.55; head.castShadow = true; grp.add(head);
    const hair = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 6, 0, TAU, 0, Math.PI * 0.5),
      new THREE.MeshLambertMaterial({ color: k % 2 ? 0x2a1a0e : 0x4a2c14 }));
    hair.position.y = 1.62; grp.add(hair);
    const x = 100 + rand() * 16, z = -22 + rand() * 44;
    grp.position.set(x, heightAt(x, z), z);
    scene.add(grp);
    G.people.push({ group: grp, x, z, state: 'idle', speed: 2.6 + rand() * 0.7, home: { x, z } });
  }
}
function updatePeople(dt) {
  const fireNear = nearestBurningDist(104, 0, 60) < 60;
  G.people.forEach(p => {
    if (p.state === 'down' || p.state === 'safe') return;
    if (p.state === 'idle' && (fireNear || G.burningHouses > 0)) p.state = 'flee';
    if (p.state === 'flee') {
      const tx = G.riverRefill.x, tz = G.riverRefill.z;
      const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
      if (d < 4) { p.state = 'safe'; return; }
      p.x += dx / d * p.speed * dt; p.z += dz / d * p.speed * dt;
      p.group.position.set(p.x, heightAt(p.x, p.z), p.z);
      p.group.rotation.y = Math.atan2(dx, dz);
      p.group.position.y += Math.abs(Math.sin(G.simTime * 9)) * 0.06; // langkah lari
      // tertangkap api?
      const c = cellOf(p.x, p.z);
      if (G.grid.state[idx(c.i, c.j)] === 1) {
        p.state = 'down';
        p.group.rotation.x = Math.PI / 2 * 0.9;
        p.group.position.y = heightAt(p.x, p.z) + 0.3;
        G.stats.peopleSaved--;
        updateCrewCards();
      }
    }
  });
}

/* ================= 13. INPUT + KAMERA ================= */
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
let dragInfo = null;
function pickGround(clientX, clientY) {
  pointerNDC.x = (clientX / window.innerWidth) * 2 - 1;
  pointerNDC.y = -(clientY / window.innerHeight) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, camera);
  const hit = raycaster.intersectObject(terrainMesh);
  if (hit.length) return { x: hit[0].point.x, z: hit[0].point.z };
  return null;
}
function pickCrew(clientX, clientY) {
  pointerNDC.x = (clientX / window.innerWidth) * 2 - 1;
  pointerNDC.y = -(clientY / window.innerHeight) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, camera);
  for (let ci = 0; ci < G.crews.length; ci++) {
    const hits = raycaster.intersectObject(G.crews[ci].group, true);
    if (hits.length) return ci;
  }
  return -1;
}
function selectCrew(ci) {
  if (ci < 0 || ci >= G.crews.length) return;
  G.selected = ci;
  G.crews.forEach((c, k) => { c.ring.visible = k === ci; c.selected = k === ci; });
  updateCrewCards();
}
function orderCrew(crew, point) {
  if (crew.down) return;
  crew.pendingCut = null; // perintah baru menggantikan sisa potongan lama
  crew.acted = false; // v9: perintah manual = pemain memegang kendali (jaring butir 1 gugur)
  if (G.tool === 'spray') {
    crew.sprayTarget = { x: point.x, z: point.z };
    crew.state = 'spray'; crew.pending = null;
  } else {
    crew.state = 'move'; crew.target = { x: point.x, z: point.z };
    crew.cutLine = null; crew.sprayTarget = null;
  }
}
function setTool(t) {
  G.tool = t;
  ['toolMove', 'toolCut', 'toolSpray'].forEach(id => document.getElementById(id).classList.remove('active'));
  if (t === 'move') document.getElementById('toolMove').classList.add('active');
  if (t === 'cut') document.getElementById('toolCut').classList.add('active');
  if (t === 'spray') document.getElementById('toolSpray').classList.add('active');
  if (t === 'cut') dismissTeach('cut');
  if (t === 'spray' && G.running) teachSprayFirst(); // v10.2: pemain sudah menemukan B — petunjuk awal selesai
  document.getElementById('hint').innerHTML =
    t === 'cut' ? 'FIREBREAK mode: drag a line on the ground — the selected crew will cut it (~6 m wide).' :
    t === 'spray' ? 'SPRAY mode: click a fire — the crew moves in and sprays until it is out or the tank is empty, then seeks the nearest fire.' :
    'Click a crew or press <b>1</b><b>2</b><b>3</b> to select · click ground to move · <b>B</b> firebreak · <b>S</b> spray · right-drag/WASD camera';
}
function wireInput() {
  const cv = document.getElementById('gl');
  cv.addEventListener('pointerdown', e => {
    // sx/sy = titik awal seret (untuk bedakan klik vs seret);
    // x/y = posisi pointer TERAKHIR (untuk selisih per event — v6, bug A).
    dragInfo = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, button: e.button, moved: false, cutStart: null };
    if (e.button === 0 && G.tool === 'cut') {
      const p = pickGround(e.clientX, e.clientY);
      if (p) { dragInfo.cutStart = p; setCutPreview(p, p); }
    }
  });
  // v6, bug B: pointermove/pointerup pindah ke window, bukan kanvas — seret
  // yang dimulai di kanvas tetap hidup walau pointer melewati panel HUD
  // (minimap, kotak angin, kartu kru, toolbar). pointerdown tetap di kanvas
  // sebagai pemicu, jadi klik di panel HUD tidak pernah memulai seret.
  window.addEventListener('pointermove', e => {
    if (!dragInfo) return;
    // v7: bila tidak ada tombol yang ditekan (pointerup terlewat — mis. lepas
    // di luar jendela), akhiri seret yang nyangkut supaya kamera tidak terus
    // bergeser dan seret baru bisa mulai. Hanya untuk event asli (isTrusted)
    // supaya event sintetis probe (v6-camdiag) tetap jalan.
    if (e.buttons === 0 && e.isTrusted) { setCutPreview(null); dragInfo = null; return; }
    const dx = e.clientX - dragInfo.x, dy = e.clientY - dragInfo.y;
    if (Math.abs(e.clientX - dragInfo.sx) + Math.abs(e.clientY - dragInfo.sy) > 5) dragInfo.moved = true;
    if (dragInfo.button === 2 || dragInfo.button === 1) {
      // geser kamera — pakai SELISIH dari event sebelumnya (v6, bug A: dulu
      // dx dihitung dari awal seret tanpa memperbarui dragInfo.x/y, sehingga
      // total geseran = jarak x (N+1)/2 untuk N event)
      const s = G.cam.dist * 0.0011;
      const fwd = { x: 0, z: -1 }, right = { x: 1, z: 0 };
      G.cam.tx = clamp(G.cam.tx - dx * s * right.x - dy * s * fwd.x, -120, 120);
      G.cam.tz = clamp(G.cam.tz - dx * s * right.z - dy * s * fwd.z, -120, 120);
    } else if (dragInfo.button === 0 && G.tool === 'cut' && dragInfo.cutStart) {
      const p = pickGround(e.clientX, e.clientY);
      if (p) setCutPreview(dragInfo.cutStart, p);
    }
    dragInfo.x = e.clientX; dragInfo.y = e.clientY;
  });
  window.addEventListener('pointerup', e => {
    if (!dragInfo) return;
    const wasClick = !dragInfo.moved;
    if (e.button === 0) {
      if (G.tool === 'cut' && dragInfo.cutStart) {
        const p = pickGround(e.clientX, e.clientY);
        setCutPreview(null);
        if (p && Math.hypot(p.x - dragInfo.cutStart.x, p.z - dragInfo.cutStart.z) > 4) {
          assignCut(dragInfo.cutStart, p);
        }
      } else if (wasClick && G.running && !G.over) {
        const ci = pickCrew(e.clientX, e.clientY);
        if (ci >= 0) selectCrew(ci);
        else {
          const p = pickGround(e.clientX, e.clientY);
          if (p) orderCrew(G.crews[G.selected], p);
        }
      }
    }
    dragInfo = null;
  });
  // pointercancel (pointer dirampas sistem / keluar jendela): akhiri seret
  // dengan bersih supaya dragInfo tidak nyangkut dan preview sekat hilang.
  window.addEventListener('pointercancel', () => {
    if (!dragInfo) return;
    setCutPreview(null);
    dragInfo = null;
  });
  // v7: jendela kehilangan fokus di tengah seret (mis. Alt-Tab saat seret
  // kanan) — akhiri seret supaya tidak nyangkut.
  window.addEventListener('blur', () => {
    if (!dragInfo) return;
    setCutPreview(null);
    dragInfo = null;
  });
  cv.addEventListener('contextmenu', e => e.preventDefault());
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    G.cam.dist = clamp(G.cam.dist * (1 + Math.sign(e.deltaY) * 0.09), 14, 175);
  }, { passive: false });
  window.addEventListener('keydown', e => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    G.keys[e.key.toLowerCase()] = true;
    if (e.key === '1') selectCrew(0);
    if (e.key === '2') selectCrew(1);
    if (e.key === '3') selectCrew(2);
    if (e.key.toLowerCase() === 'b') setTool('cut');
    if (e.key.toLowerCase() === 's') setTool('spray');
    if (e.key.toLowerCase() === 'm' || e.key === 'Escape') setTool('move');
    if (e.key.toLowerCase() === 'r') retreatSelected();
    if (e.key === ' ') { e.preventDefault(); togglePause(); }
    if (e.key.toLowerCase() === 'f') focusCrew();
  });
  window.addEventListener('keyup', e => { G.keys[e.key.toLowerCase()] = false; });
  document.getElementById('toolMove').addEventListener('click', () => setTool('move'));
  document.getElementById('toolCut').addEventListener('click', () => setTool('cut'));
  document.getElementById('toolSpray').addEventListener('click', () => setTool('spray'));
  document.getElementById('toolRetreat').addEventListener('click', retreatSelected);
  document.querySelectorAll('#speedBox [data-spd]').forEach(b => {
    b.addEventListener('click', () => setSpeed(parseFloat(b.dataset.spd)));
  });
  document.getElementById('pauseBtn').addEventListener('click', togglePause);
}
function assignCut(a, b) {
  // bangun garis waypoint tiap ~6 m, tugaskan ke regu terpilih (atau terdekat bila tumbang)
  let crew = G.crews[G.selected];
  if (crew.down) crew = G.crews.find(c => !c.down) || crew;
  if (!crew || crew.down) return;
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  const steps = Math.max(2, Math.round(len / 6));
  const line = [];
  for (let k = 0; k <= steps; k++) {
    line.push({ x: lerp(a.x, b.x, k / steps), z: lerp(a.z, b.z, k / steps) });
  }
  crew.cutLine = line; crew.cutIndex = 0;
  crew.state = 'cut'; crew.target = null; crew.sprayTarget = null;
  crew.pendingCut = null; // perintah potong baru menggantikan sisa potongan lama
  crew.acted = false; // v9: perintah manual (jaring butir 1 gugur sampai aksi selesai)
  // v8 (butir 5): catat segmen yang dipesan — celah yang belum terpotong
  // ditandai di minimap sampai tertutup / terbakar.
  G.cutSegments.push({ a: { x: a.x, z: a.z }, b: { x: b.x, z: b.z } });
}
function retreatSelected() {
  const crew = G.crews[G.selected];
  if (!crew || crew.down) return;
  // v8: mundur manual juga ke titik aman (butir 1) dengan jalur memutar
  // (butir 3); perintah mundur eksplisit membatalkan sisa potongan lama.
  crew.state = 'retreat'; crew.target = null; crew.cutLine = null; crew.sprayTarget = null;
  crew.pendingCut = null;
  crew.acted = false; // v9: mundur manual = perintah pemain (jaring butir 1 gugur)
  crew.retreatTarget = safeRetreatPoint(crew); crew.retreatPath = null; crew.retreatPathIdx = 0;
}
function focusCrew() {
  const crew = G.crews[G.selected];
  if (!crew) return;
  G.cam.tx = clamp(crew.x, -120, 120);
  G.cam.tz = clamp(crew.z, -120, 120);
  G.cam.dist = 16;
}
function setSpeed(s) {
  G.speed = s;
  document.querySelectorAll('#speedBox [data-spd]').forEach(b => {
    b.classList.toggle('active', parseFloat(b.dataset.spd) === s);
  });
}
function togglePause() {
  G.paused = !G.paused;
  document.getElementById('pauseBtn').textContent = G.paused ? '▶ Resume' : '⏸ Pause';
}
function updateCamera(dt) {
  const pan = G.cam.dist * 0.55 * dt;
  if (G.keys['w'] || G.keys['arrowup']) G.cam.tz -= pan;
  if (G.keys['s'] || G.keys['arrowdown']) G.cam.tz += pan;
  if (G.keys['a'] || G.keys['arrowleft']) G.cam.tx -= pan;
  if (G.keys['d'] || G.keys['arrowright']) G.cam.tx += pan;
  G.cam.tx = clamp(G.cam.tx, -125, 125);
  G.cam.tz = clamp(G.cam.tz, -125, 125);
  const d = G.cam.dist;
  // makin dekat zoom, makin rendah sudut kamera — supaya wajah kru kelihatan
  const k = clamp((d - 14) / 40, 0, 1);
  const hF = lerp(0.42, 0.78, k), zF = lerp(0.9, 0.62, k);
  camera.position.set(G.cam.tx, d * hF, G.cam.tz + d * zF);
  camera.lookAt(G.cam.tx, 0, G.cam.tz);
}

/* ================= 14. HUD + MINIMAP ================= */
const $ = id => document.getElementById(id);
function buildCrewCards() {
  const bar = $('crewBar');
  bar.innerHTML = '';
  G.crews.forEach((c, ci) => {
    const d = document.createElement('div');
    d.className = 'crewCard panel' + (ci === G.selected ? ' sel' : '');
    d.id = 'crewCard' + ci;
    d.innerHTML =
      '<div class="cname"><span>' + c.name + '</span><span class="dot" style="background:#' + c.color.toString(16).padStart(6, '0') + '"></span></div>' +
      '<div class="cstat" id="crewStat' + ci + '">Ready</div>' +
      '<div class="lbl"><span>❤ Health</span><span id="crewHpT' + ci + '">100</span></div>' +
      '<div class="bar"><div class="hp" id="crewHp' + ci + '" style="width:100%"></div></div>' +
      '<div class="lbl"><span>💧 Water</span><span id="crewWtT' + ci + '">100</span></div>' +
      '<div class="bar"><div class="wt" id="crewWt' + ci + '" style="width:100%"></div></div>';
    d.addEventListener('click', () => selectCrew(ci));
    d.addEventListener('dblclick', () => { selectCrew(ci); focusCrew(); });
    bar.appendChild(d);
  });
}
const CREW_STATE_ID = { idle: 'Ready', move: 'Moving', cut: 'Cutting firebreak', spray: 'Spraying', refill: 'Refilling water', retreat: 'Retreating', down: 'DOWN' };
// v6: spanduk peringatan regu sekarat (sekali per regu per permainan, 6 dtk;
// bila regu lain ikut sekarat saat spanduk tampil, teks diperbarui + timer diulang)
let lowHpTimer = null;
function showLowHpWarn(crew) {
  const el = document.getElementById('lowHpWarn');
  if (!el) return;
  el.textContent = '⚠ ' + crew.name.toUpperCase() + ' IN DANGER — health below 30! Retreat (R) or find water!';
  playAlarm();
  el.style.display = 'block';
  if (lowHpTimer) clearTimeout(lowHpTimer);
  lowHpTimer = setTimeout(() => { el.style.display = 'none'; }, 6000);
}
// v8 (butir 2): spanduk mundur otomatis punya ELEMEN + TIMER SENDIRI
// (#retreatWarn, kuning-oranye). Dulu berbagi #lowHpWarn dengan spanduk
// sekarat — spanduk mundur tampil saat darah 40 lalu tertimpa "SEKARAT"
// begitu darah jatuh di bawah 30 (run 6). Kini keduanya bisa tampil
// bersamaan, masing-masing 6 dtk.
// v9.1: dua teks sesuai pemicu — 'hp' (jaring darah <45 v7) vs 'fire'
// (jaring api mendekat v8/v9). Dulu satu teks "darah di bawah 45!" untuk
// semua pemicu — menyesatkan saat regu mundur dengan darah 100 karena api
// mendekat (S1 v9: Bara Mundur, Daya tahan 100). Bila kedua pemicu
// bersamaan, pemanggil memilih 'hp' bila darah memang <45.
let retreatTimer = null;
function showRetreatWarn(crew, reason) {
  const el = document.getElementById('retreatWarn');
  if (!el) return;
  el.textContent = '⚠ ' + crew.name.toUpperCase() + ' AUTO-RETREAT — ' +
    (reason === 'hp' ? 'health below 45!' : 'fire closing in!');
  playAlarm();
  el.style.display = 'block';
  if (retreatTimer) clearTimeout(retreatTimer);
  retreatTimer = setTimeout(() => { el.style.display = 'none'; }, 6000);
}
/* v10.2 ajar-saat-butuh: satu petunjuk sekali-tampil pada satu waktu,
   antre di belakang peringatan angin berbalik / regu sekarat / mundur
   (elemen terpisah, tidak pernah menimpa). Petunjuk tidak mengunci
   alat/kontrol apa pun — pemain bebas bertindak selama petunjuk tampil. */
let teachTimer = null;
function teachWarnVisible() {
  return ['gustWarn', 'lowHpWarn', 'retreatWarn'].some(id => {
    const el = document.getElementById(id);
    return el && el.style.display === 'block';
  });
}
function pumpTeach() {
  const t = G.teach;
  if (t.current || !t.queue.length) return;
  if (!G.running || G.over) return;
  if (teachWarnVisible()) { // jangan bertabrakan dengan peringatan
    if (teachTimer) clearTimeout(teachTimer);
    teachTimer = setTimeout(pumpTeach, 1000);
    return;
  }
  const tip = t.queue.shift();
  t.current = tip.id;
  const el = document.getElementById('teachTip');
  if (!el) { t.current = null; return; }
  el.innerHTML = tip.html;
  el.style.display = 'block';
  if (teachTimer) clearTimeout(teachTimer);
  teachTimer = setTimeout(() => {
    el.style.display = 'none';
    t.current = null;
    pumpTeach();
  }, tip.ms);
}
function queueTeach(id, html, ms) {
  const t = G.teach;
  if (t[id]) return; // sekali per permainan
  t[id] = true;
  t.queue.push({ id, html, ms });
  pumpTeach();
}
function dismissTeach(id) {
  const t = G.teach;
  t[id] = true;
  t.queue = t.queue.filter(q => q.id !== id);
  if (t.current === id) {
    const el = document.getElementById('teachTip');
    if (el) el.style.display = 'none';
    if (teachTimer) clearTimeout(teachTimer);
    t.current = null;
    pumpTeach();
  }
}
function clearTeach() {
  G.teach.queue = [];
  G.teach.current = null;
  if (teachTimer) { clearTimeout(teachTimer); teachTimer = null; }
  const el = document.getElementById('teachTip');
  if (el) el.style.display = 'none';
}
function resetTeach() {
  G.teach = { select: false, cut: false, spray: false, forecast: false, water: false, queue: [], current: null };
  clearTeach();
}
function teachSelectFirst() {
  queueTeach('select',
    '🧑‍🚒 <b>Select a crew</b> by clicking it or pressing <kbd>1</kbd><kbd>2</kbd><kbd>3</kbd>, then click the ground to move. ' +
    'Watch the wind compass at top left — the fire follows the wind.',
    8000);
}
function teachSprayFirst() {
  queueTeach('spray',
    '💦 <b>Spraying:</b> click a fire and the crew will douse it. Tanks run dry — refill at the river (west) or the village hydrant (blue circle).',
    8000);
}
function teachCutFirst() {
  queueTeach('cut',
    '🪓 <b>Cut a firebreak</b> ahead of the flames: press <kbd>B</kbd>, then drag a line on the ground — ' +
    'the selected crew will cut it (~6 m wide). A well-placed break stops the fire.',
    10000);
}
function teachForecastFirst() {
  queueTeach('forecast',
    '🌬 <b>The forecast is changing:</b> watch the wind compass and forecast line at top left — ' +
    'when the wind reverses, the fire line reverses too. Move your breaks and crews to match.',
    9000);
}
function teachWaterFirst(crew) {
  queueTeach('water',
    '💦 <b>' + crew.name + ' tank below 30%.</b> Spraying (<kbd>S</kbd>, click a fire) uses water — ' +
    'refill at the river (west) or the village hydrant (blue circle).',
    9000);
}
function updateCrewCards() {
  G.crews.forEach((c, ci) => {
    const card = $('crewCard' + ci);
    if (!card) return;
    card.classList.toggle('sel', ci === G.selected);
    card.classList.toggle('down', c.down);
    card.classList.toggle('low', !c.down && c.hp < 30); // v6: kartu berkedip selama darah < 30
    const st = $('crewStat' + ci);
    if (st) {
      // v7: saat masih berjalan ke target, tampilkan 'Berjalan ke api' —
      // dulu status 'Menyemprot' dipakai juga saat belum menyemprot.
      let label = CREW_STATE_ID[c.state] || c.state;
      if (c.state === 'spray' && c.sprayTarget &&
          Math.hypot(c.sprayTarget.x - c.x, c.sprayTarget.z - c.z) > 12) label = 'Moving to fire';
      st.textContent = label;
    }
    const hp = $('crewHp' + ci), hpt = $('crewHpT' + ci);
    if (hp) hp.style.width = Math.max(0, c.hp) + '%';
    if (hpt) hpt.textContent = Math.round(c.hp);
    const wt = $('crewWt' + ci), wtt = $('crewWtT' + ci);
    if (wt) wt.style.width = Math.max(0, c.water) + '%';
    if (wtt) wtt.textContent = Math.round(c.water);
  });
}
let hudAcc = 0;
function updateHUD(dt) {
  hudAcc += dt;
  if (hudAcc < 0.25) return;
  hudAcc = 0;
  const w = G.wind;
  $('windDir').textContent = dirName(w.angle);
  $('windSpd').textContent = w.speed.toFixed(1) + ' m/s';
  $('windDesc').textContent = 'Wind is pushing the fire ' + dirName(w.angle).toLowerCase() +
    ((w.mode === 'out' || w.mode === 'hold') ? ' — SHIFTING NOW!' : '.');
  $('compassArrow').style.transform = 'rotate(' + (90 - w.angle * 180 / Math.PI) + 'deg)';
  $('forecast').textContent = windForecastText();
  $('stHouses').textContent = G.stats.housesSaved + ' / ' + CFG.HOUSES;
  $('stHouses').className = G.stats.housesSaved <= 2 ? 'danger' : '';
  $('stHa').textContent = fmtNum(G.stats.burnedHa, 1) + ' ha';
  $('stTime').textContent = fmtTime(G.simTime);
  const waterTot = G.crews.reduce((s, c) => s + c.water, 0);
  const waterMax = CFG.TANK * CFG.CREWS;
  $('stWater').textContent = Math.round(waterTot) + ' / ' + waterMax;
  $('waterBar').firstElementChild.style.width = (waterTot / waterMax * 100) + '%';
  $('stScore').textContent = fmtNum(currentScore(), 0);
  $('stPeople').textContent = G.stats.peopleSaved + ' / ' + CFG.PEOPLE;
  // v10.2: tangki regu pertama di bawah 30% -> ajarkan air + isi ulang
  if (G.running && !G.over && !G.teach.water) {
    const low = G.crews.find(c => !c.down && c.water < CFG.TANK * 0.3);
    if (low) teachWaterFirst(low);
  }
  updateCrewCards();
  drawMinimap();
}
function drawMinimap() {
  const cv = $('minimap'), ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height, g = G.grid;
  const cell = W / N;
  ctx.fillStyle = '#2a4a22'; ctx.fillRect(0, 0, W, H);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const c = idx(i, j);
    if (g.state[c] === 1) ctx.fillStyle = '#ff5a1e';
    else if (g.state[c] === 2) ctx.fillStyle = '#241a12';
    else if (g.fuel[c] > 0.6) ctx.fillStyle = '#3f7a2e';
    else if (g.fuel[c] > 0.3) ctx.fillStyle = '#6a8a3a';
    else ctx.fillStyle = '#8a7a52';
    ctx.fillRect(i * cell, j * cell, cell + 0.5, cell + 0.5);
  }
  // sungai (barat)
  ctx.fillStyle = '#2e7fb8'; ctx.fillRect(0, 0, 5, H);
  // desa
  ctx.fillStyle = '#7ddf8e'; ctx.fillRect(W - 14, H / 2 - 10, 12, 20);
  // v8 (butir 5): celah sekat yang belum terpotong — kotak oranye di garis
  // segmen yang dipesan; segmen tanpa celah dibersihkan dari daftar.
  if (G.cutSegments.length) {
    ctx.fillStyle = '#ff7a00';
    G.cutSegments = G.cutSegments.filter(seg => {
      const gaps = cutGaps(seg);
      gaps.forEach(gp => {
        const px = (gp.x / CELL + N / 2) * cell, pz = (gp.z / CELL + N / 2) * cell;
        ctx.fillRect(px - 2, pz - 2, 4, 4);
      });
      return gaps.length > 0;
    });
  }
  // regu
  G.crews.forEach(c => {
    ctx.fillStyle = c.down ? '#888' : '#fff';
    ctx.beginPath();
    ctx.arc((c.x / CELL + N / 2) * cell, (c.z / CELL + N / 2) * cell, 3.4, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#000'; ctx.stroke();
  });
  // panah angin
  const wv = windVector();
  ctx.strokeStyle = '#ffd9a0'; ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(14, 14);
  ctx.lineTo(14 + wv.x * 12, 14 + wv.z * 12);
  ctx.stroke();
}

/* ================= 15. SKOR + MENANG/KALAH ================= */
function currentScore() {
  const s = G.stats;
  let sc = s.housesSaved * 1000;
  sc += Math.max(0, 1500 - s.burnedHa * 8);
  sc += s.peopleSaved * 60;
  sc += (CFG.CREWS - s.crewsDown) * 250;
  sc += Math.round(s.cutMeters * 2);
  if (G.result === 'win') sc += 1000 + Math.max(0, 600 - Math.round(G.simTime / 10));
  return sc;
}
function checkEnd() {
  if (G.over || !G.running) return;
  const burning = countBurning();
  if (G.stats.housesSaved <= 0) return endGame('lose', 'Every house in the village burned. The fire won — only ashes remain.');
  if (G.stats.crewsDown >= CFG.CREWS) return endGame('lose', 'Every crew fell to heat and smoke. No one is left to fight the fire.');
  if (burning === 0 && G.burningHouses === 0 && G.simTime > 15) {
    return endGame('win', G.stats.housesSaved >= CFG.HOUSES
      ? 'The fire is completely out — the village stands untouched. A perfect save!'
      : 'The fire is out. The village still stands with ' + G.stats.housesSaved + ' of ' + CFG.HOUSES + ' houses saved.');
  }
}
function endGame(result, reason) {
  G.over = true; G.running = false; G.result = result;
  clearTeach(); // v10.2: petunjuk tidak ikut ke layar akhir
  G.score = currentScore();
  const best = parseInt(localStorage.getItem(CFG.BEST_KEY) || '0', 10);
  const isBest = G.score > best;
  if (isBest) localStorage.setItem(CFG.BEST_KEY, String(G.score));
  const t = $('endTitle');
  t.textContent = result === 'win' ? '🔥 VILLAGE SAVED' : '💔 VILLAGE LOST';
  t.className = result === 'win' ? 'win' : 'lose';
  $('endReason').textContent = reason;
  const s = G.stats;
  $('endStats').innerHTML =
    '<div class="r"><span>🏠 Houses saved</span><b>' + s.housesSaved + ' / ' + CFG.HOUSES + '</b></div>' +
    '<div class="r"><span>👨‍👩‍👧 People saved</span><b>' + s.peopleSaved + ' / ' + CFG.PEOPLE + '</b></div>' +
    '<div class="r"><span>🔥 Hectares burned</span><b>' + fmtNum(s.burnedHa, 1) + ' ha</b></div>' +
    '<div class="r"><span>💧 Water used</span><b>' + fmtNum(s.waterUsed, 0) + ' units</b></div>' +
    '<div class="r"><span>🪓 Firebreak cut</span><b>' + fmtNum(s.cutMeters, 0) + ' m</b></div>' +
    '<div class="r"><span>⏱ Time</span><b>' + fmtTime(G.simTime) + '</b></div>' +
    '<div class="r"><span>🧑‍🚒 Crews down</span><b>' + s.crewsDown + ' / ' + CFG.CREWS + '</b></div>' +
    '<div class="r"><span>⭐ SCORE</span><b>' + fmtNum(G.score, 0) + '</b></div>';
  $('bestLine').textContent = isBest ? '🏆 NEW RECORD! Previous best: ' + fmtNum(best, 0)
    : 'Best score: ' + fmtNum(Math.max(best, G.score), 0);
  $('endScreen').classList.remove('hidden');
  $('hud').classList.remove('on');
}

/* ================= 16. RESET + BOOT ================= */
function resetGame(newSeed) {
  G.seed = newSeed || (G.seed + 1);
  G.simTime = 0; G.over = false; G.result = null; G.paused = false;
  G.stats = { burnedHa: 0, waterUsed: 0, housesSaved: CFG.HOUSES, peopleSaved: CFG.PEOPLE, crewsDown: 0, cutMeters: 0 };
  G.selected = 0; G.tool = 'move'; G.burningHouses = 0;
  resetTeach(); // v10.2: petunjuk sekali-tampil boleh muncul lagi di permainan baru
  G.cutSegments = []; // v8: segmen sekat permainan sebelumnya dibuang
  buildTerrainData(G.seed);
  // reset warna medan penuh
  for (let c = 0; c < N * N; c++) G.dirtyCells.add(c);
  refreshTerrainColors();
  // reset pohon yang menghitam (kembalikan warna gugus + cabang)
  treeData.forEach((t, k) => {
    if (!t.burned) return;
    t.burned = false;
    for (let b = 0; b < 4; b++) canopyMesh.setColorAt(k * 4 + b, blobColor[k * 4 + b]);
    for (let b = 0; b < 2; b++) branchMesh.setColorAt(k * 2 + b, branchBase[k]);
  });
  if (canopyMesh.instanceColor) canopyMesh.instanceColor.needsUpdate = true;
  if (branchMesh.instanceColor) branchMesh.instanceColor.needsUpdate = true;
  // reset rumah
  G.houses.forEach(h => {
    h.hp = 100; h.state = 'ok';
    h.walls.scale.y = 1;
    h.walls.material.color.setHex(h === G.hall ? 0xcf8a3a : h.walls.material.color.getHex());
    h.roof.visible = true;
    h.roof.material.color.setHex(h === G.hall ? 0x7a2d12 : 0x9a4a24);
    h.winMat.color.setHex(0xffe9a8);
  });
  // warna dinding rumah: kembalikan dari definisi
  G.houses.forEach((h, k) => h.walls.material.color.setHex(HOUSE_DEFS[k].c));
  // reset penduduk
  G.people.forEach(p => {
    p.state = 'idle'; p.x = p.home.x; p.z = p.home.z;
    p.group.position.set(p.x, heightAt(p.x, p.z), p.z);
    p.group.rotation.set(0, 0, 0);
  });
  // reset kru
  G.crews.forEach((c, ci) => {
    c.x = c.def.spawn.x; c.z = c.def.spawn.z;
    c.hp = CFG.CREW_HP; c.water = CFG.TANK; c.down = false;
    c.lowWarned = false; // v6: peringatan sekarat boleh muncul lagi di permainan baru
    c.retreatWarned = false; // v7: peringatan mundur otomatis boleh muncul lagi di permainan baru
    c.retreatedToRefill = false; c.retreatTarget = null; c.retreatPath = null; c.retreatPathIdx = 0; c.pendingCut = null; c.retreatReplanAt = 0; c.acted = false; // v8 + v9 (acted: jaring butir 1)
    c.state = 'idle'; c.target = null; c.cutLine = null; c.sprayTarget = null; c.pending = null;
    c.angle = -Math.PI / 2;
    c.group.position.set(c.x, heightAt(c.x, c.z), c.z);
    c.group.rotation.y = c.angle;
    c.members.forEach(m => { m.body.position.y = 0.78; m.body.rotation.x = 0; m.face.head.rotation.set(0, 0, 0); });
  });
  // bersihkan partikel
  [firePS, corePS, smokePS, emberPS, sparkPS, jetPS].forEach(ps => { ps.life.fill(0); ps.alpha.fill(0); });
  burningVisualCells.length = 0; burningVisualAt = -1;
  fireEmitAcc = { outer: 0, core: 0, smoke: 0, spark: 0 };
  if (groundFireMesh) groundFireMesh.count = 0;
  initWind();
  G.ignitions.forEach(ig => igniteAt(ig.x, ig.z, 1));
  setTool('move');
  setSpeed(1);
  G.cam.tx = 8; G.cam.tz = 0; G.cam.dist = 125;
  updateCrewCards();
  // v6: sembunyikan spanduk sekarat dari permainan sebelumnya
  const lowEl = document.getElementById('lowHpWarn');
  if (lowEl) lowEl.style.display = 'none';
  if (lowHpTimer) { clearTimeout(lowHpTimer); lowHpTimer = null; }
  // v8: sembunyikan juga spanduk mundur (elemen sendiri sejak v8)
  const retEl = document.getElementById('retreatWarn');
  if (retEl) retEl.style.display = 'none';
  if (retreatTimer) { clearTimeout(retreatTimer); retreatTimer = null; }
}
function startGame() {
  initAudio(); // gestur klik tombol mulai -> audio boleh bunyi
  $('startScreen').classList.add('hidden');
  $('endScreen').classList.add('hidden');
  $('hud').classList.add('on');
  G.started = true; G.running = true; G.over = false; G.paused = false;
  teachSelectFirst(); teachCutFirst(); // tutorial singkat: pilih regu lalu sekat
}

/* ================= 17. LOOP UTAMA ================= */
let lastT = performance.now(), fpsAcc = 0, fpsN = 0;
function animate(now) {
  requestAnimationFrame(animate);
  const frameT0 = performance.now();
  const rawDt = Math.min(0.25, (now - lastT) / 1000);
  lastT = now;
  const dt = (G.running && !G.paused && !G.over) ? rawDt * G.speed : 0;
  if (dt > 0) {
    const simT0 = performance.now();
    G.simTime += dt;
    updateWind(dt);
    // simulasi api per langkah tetap
    simAcc += dt;
    while (simAcc >= CFG.TICK) { simAcc -= CFG.TICK; fireSimStep(); G.perf.ticks++; }
    // kelembapan semprot: padamkan lewat kerucut (diterapkan di updateCrew tiap frame)
    G.crews.forEach(c => updateCrew(c, dt));
    updateHouses(dt);
    updatePeople(dt);
    G.stats.burnedHa = countBurned() * (CELL * CELL) / 10000;
    emitFire(dt);
    updateAudio(dt);
    checkEnd();
    G.perf.simMs += performance.now() - simT0;
  }
  // partikel selalu dianimasikan (meski jeda, biar hidup)
  const pdt = G.paused ? 0 : rawDt;
  updateParticles(firePS, pdt, 0.28); // v10: condong terbaca tanpa rebah menyamping
  updateParticles(corePS, pdt, 0.2);
  updateParticles(smokePS, pdt, 0.68);
  updateParticles(emberPS, pdt, 2.2); // gameplay lama: lintasan bara spot fire tidak diubah
  updateParticles(sparkPS, pdt, 0.55);
  updateParticles(jetPS, pdt, 0.4);
  // jet jatuh oleh gravitasi (turun tiap frame)
  for (let k = 0; k < jetPS.count; k++) if (jetPS.life[k] > 0) jetPS.vel[k * 3 + 1] -= 22 * pdt;
  refreshTerrainColors();
  updateCamera(rawDt);
  lodAcc += rawDt;
  if (lodAcc > 0.5) { lodAcc = 0; updateTreeLOD(); } // v2: LOD pohon 2x/detik
  updateHUD(rawDt);
  const renderT0 = performance.now();
  G.fps.simMs = G.fps.simMs ? lerp(G.fps.simMs, renderT0 - frameT0, 0.05) : renderT0 - frameT0;
  renderer.render(scene, camera);
  // biaya JS per frame (sim + render CPU) — penanda mampu 60fps di GPU asli
  const jsMs = performance.now() - frameT0;
  G.fps.jsMs = G.fps.jsMs ? lerp(G.fps.jsMs, jsMs, 0.05) : jsMs;
  G.fps.renderMs = G.fps.renderMs ? lerp(G.fps.renderMs, performance.now() - renderT0, 0.05) : performance.now() - renderT0;
  // FPS
  fpsAcc += rawDt; fpsN++;
  if (fpsAcc >= 1) { G.fps.value = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0; }
}

/* ================= 18. DEBUG API (untuk probe, bukan cheat main) ================= */
window.EMBERLINE = {
  G, CFG,
  state: () => ({
    running: G.running, over: G.over, result: G.result, simTime: +G.simTime.toFixed(1),
    burning: countBurning(), burned: countBurned(), burnedHa: +G.stats.burnedHa.toFixed(2),
    housesSaved: G.stats.housesSaved, peopleSaved: G.stats.peopleSaved,
    crewsDown: G.stats.crewsDown, waterUsed: Math.round(G.stats.waterUsed),
    windDeg: +((G.wind.angle * 180 / Math.PI % 360 + 360) % 360).toFixed(1),
    windSpeed: +G.wind.speed.toFixed(2),
    crews: G.crews.map(c => ({ name: c.name, state: c.state, hp: Math.round(c.hp), water: Math.round(c.water), x: +c.x.toFixed(1), z: +c.z.toFixed(1), down: c.down })),
    fps: +G.fps.value.toFixed(1), jsMs: +G.fps.jsMs.toFixed(1), simMs: +G.fps.simMs.toFixed(1), renderMs: +G.fps.renderMs.toFixed(1),
    simMsPerTick: G.perf.ticks ? +(G.perf.simMs / G.perf.ticks).toFixed(2) : 0, score: currentScore(),
    audio: { started: AU.started, state: AU.ctx ? AU.ctx.state : 'none', muted: AU.muted,
             wind: AU.windGain ? +AU.windGain.gain.value.toFixed(3) : 0,
             fire: AU.fireGain ? +AU.fireGain.gain.value.toFixed(3) : 0,
             spray: AU.sprayGain ? +AU.sprayGain.gain.value.toFixed(3) : 0 },
    teach: { cut: G.teach.cut, forecast: G.teach.forecast, water: G.teach.water,
             current: G.teach.current, queued: G.teach.queue.map(q => q.id) }
  }),
  setWindDeg: deg => { const a = deg * Math.PI / 180; G.wind.angle = a; G.wind.baseAngle = a; G.wind.mode = 'calm'; G.wind.shiftAt = G.simTime + 3600; document.getElementById('gustWarn').style.display = 'none'; },
  setWindSpeed: s => { G.wind.speed = s; G.wind.baseSpeed = s; },
  ignite: (x, z, r) => igniteAt(x, z, r || 1),
  setSpeed: s => setSpeed(s),
  selectCrew: i => selectCrew(i),
  orderMove: (ci, x, z) => { const c = G.crews[ci]; c.pendingCut = null; c.acted = false; c.state = 'move'; c.target = { x, z }; c.cutLine = null; c.sprayTarget = null; },
  orderCut: (ci, a, b) => { selectCrew(ci); assignCut(a, b); },
  orderSpray: (ci, x, z) => { const c = G.crews[ci]; c.pendingCut = null; c.acted = false; c.sprayTarget = { x, z }; c.state = 'spray'; },
  setWater: (ci, v) => { G.crews[ci].water = v; },
  damageHouse: i => { G.houses[i].hp = 1; },
  start: () => startGame(),
  reset: s => { resetGame(s); startGame(); },
  fireCentroid: () => {
    let sx = 0, sz = 0, n = 0; const g = G.grid;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) if (g.state[idx(i, j)] === 1) {
      const cc = cellCenter(i, j); sx += cc.x; sz += cc.z; n++;
    }
    return n ? { x: +(sx / n).toFixed(1), z: +(sz / n).toFixed(1), n } : { x: 0, z: 0, n: 0 };
  },
  // v8: celah sekat per segmen yang dipesan (untuk probe butir 5)
  cutGaps: () => G.cutSegments.map(seg => cutGaps(seg)),
  cutSegments: () => G.cutSegments.map(s => ({ a: s.a, b: s.b })),
  // partikel hidup (untuk debug visual): posisi + warna RGB tiap sistem
  particles: () => {
    const out = {};
    for (const [name, ps] of [['fire', firePS], ['core', corePS], ['smoke', smokePS], ['ember', emberPS], ['spark', sparkPS], ['jet', jetPS]]) {
      const pts = [];
      for (let k = 0; k < ps.count; k++) if (ps.life[k] > 0)
        pts.push([+ps.pos[k * 3].toFixed(1), +ps.pos[k * 3 + 1].toFixed(1), +ps.pos[k * 3 + 2].toFixed(1),
                  +ps.col[k * 3].toFixed(2), +ps.col[k * 3 + 1].toFixed(2), +ps.col[k * 3 + 2].toFixed(2)]);
      out[name] = pts.slice(0, 10);
      out[name + 'Count'] = pts.length;
    }
    return out;
  },
  visualStats: () => {
    const alive = ps => { let n = 0; for (let k = 0; k < ps.count; k++) if (ps.life[k] > 0) n++; return n; };
    return {
      speed: G.speed, burningCells: burningVisualCells.length,
      groundFire: groundFireMesh ? groundFireMesh.count : 0,
      outerFlames: alive(firePS), cores: alive(corePS), smoke: alive(smokePS),
      gameplayEmbers: alive(emberPS), visualSparks: alive(sparkPS), jet: alive(jetPS),
      drawCalls: renderer.info.render.calls, triangles: renderer.info.render.triangles,
      geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures,
      pixelRatio: renderer.getPixelRatio()
    };
  }
};

/* ================= 19. BOOT ================= */
async function boot() {
  try {
    aiTreeTex = await loadAITextures();
    buildTerrainData(G.seed);
    initScene();
    buildPeople();
    buildCrewCards();
    wireInput();
    setTool('move');
    initWind();
    G.ignitions.forEach(ig => igniteAt(ig.x, ig.z, 1));
    $('startBtn').addEventListener('click', startGame);
    $('soundBtn').addEventListener('click', () => { initAudio(); AU.muted = !AU.muted;
      if (AU.master) AU.master.gain.value = AU.muted ? 0 : 0.9;
      $('soundBtn').textContent = AU.muted ? '🔇 Muted' : '🔊 Sound'; });
    window.addEventListener('pointerdown', initAudio);
    window.addEventListener('keydown', initAudio);
    $('againBtn').addEventListener('click', () => { resetGame(); startGame(); });
    updateCamera(0.016);
    renderer.render(scene, camera);
    requestAnimationFrame(animate);
  } catch (err) {
    const box = document.getElementById('errBox');
    box.style.display = 'block';
    box.textContent = 'BOOT ERROR: ' + (err && err.message ? err.message : err) + '\n' + (err && err.stack ? err.stack : '');
    console.error(err);
  }
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
})();
