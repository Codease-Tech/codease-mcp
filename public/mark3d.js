/*
 * 3D animation of the CodEase C mark (welcome screen). Only the mark itself was taken from the `canvas#gl` scene on
 * codease.io (app/scene.js): the logo's 4 squares + bracket are extruded, lit with studio lighting, and float gently
 * and sway left and right while idle. The site's page director, labels and flows were not taken.
 * three.js is loaded from the CDN at the site's version (0.170.0), only when the mark is first shown. Without WebGL or
 * the CDN a flat (SVG) mark is shown. If the user prefers reduced motion a single frame is drawn.
 */
const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js';

/* Logo geometry (codease.io shared/brand/logo-paths.js; viewBox 0 0 505 479, y down). */
const RECTS = [
  { x: 175, y: 0, w: 246, h: 84 }, { x: 421, y: 84, w: 84, h: 85 },
  { x: 421, y: 310, w: 84, h: 85 }, { x: 175, y: 395, w: 246, h: 84 },
];
const BRACKET = 'M91.43 84H175.57V92.75C172.4 133.51 162.14 164.78 142.15 194.64C132.49 209.06 124.39 218.63 111.83 230.48L102.32 239.46L115.03 251.98C150.64 287.04 170.66 329.79 174.99 380C175.54 386.33 175.99 392.29 175.99 395H91.43L90.23 383.65C86.41 347.64 66.45 315.68 36.01 296.81C27.15 291.31 13.06 285.18 4.25 282.98L0 281.92V197.04L2.75 196.43C9.62 194.91 19.2 191.37 27 187.45C62.57 169.6 85.96 135.52 90.23 95.35Z';
const BLUE = 0x009ff6;

const RM = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const rad = (d) => (d * Math.PI) / 180;

/** Flat mark: when there is no WebGL or three.js cannot be loaded. */
function fallbackSvg() {
  const rects = RECTS.map((r) => `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"/>`).join('');
  return `<svg viewBox="-20 -20 545 519" class="mark-fallback" aria-hidden="true"><g fill="#009FF6">${rects}<path d="${BRACKET}"/></g></svg>`;
}

/** The bracket path only uses absolute M/H/V/L/C/Z commands; it is parsed here instead of using SVGLoader (and the import map it needs). */
function bracketShape(THREE) {
  const s = new THREE.Shape();
  const tokens = BRACKET.match(/[MHVLCZ]|-?\d*\.?\d+/g);
  let i = 0, cmd = '', x = 0, y = 0;
  const num = () => parseFloat(tokens[i++]);

  while (i < tokens.length) {
    if (/[A-Z]/.test(tokens[i])) cmd = tokens[i++];
    if (cmd === 'M') { x = num(); y = num(); s.moveTo(x, y); }
    else if (cmd === 'L') { x = num(); y = num(); s.lineTo(x, y); }
    else if (cmd === 'H') { x = num(); s.lineTo(x, y); }
    else if (cmd === 'V') { y = num(); s.lineTo(x, y); }
    else if (cmd === 'C') { const a = [num(), num(), num(), num(), num(), num()]; s.bezierCurveTo(...a); x = a[4]; y = a[5]; }
    else if (cmd === 'Z') { s.closePath(); }
  }

  return s;
}

function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  } catch { return false; }
}

/**
 * Mounts the mark inside the container. Returns { start(), stop() } (called as the welcome screen opens and closes).
 * The container size comes from CSS; the drawing scales to it.
 */
export async function mountMark(container) {
  const idle = { start() {}, stop() {} };

  if (!webglAvailable()) { container.innerHTML = fallbackSvg(); return idle; }

  let THREE;
  try { THREE = await import(THREE_URL); } catch (error) {
    console.warn('[mark3d] three.js could not be loaded; showing the flat mark', error);
    container.innerHTML = fallbackSvg();
    return idle;
  }

  const canvas = document.createElement('canvas');
  container.appendChild(canvas);

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch {
    canvas.remove();
    container.innerHTML = fallbackSvg();
    return idle;
  }

  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 100);
  camera.position.set(0, 0.55, 9);
  camera.lookAt(0, 0, 0);

  // Studio lighting (as on the site): soft spot from the top right, cool rim light from behind, gentle front fill. Stronger hemisphere light for light backgrounds.
  scene.add(new THREE.HemisphereLight(0xdff0ff, 0x1d3a5c, 1.4));
  const key = new THREE.SpotLight(0xffffff, 520, 0, Math.PI / 7.5, 0.8, 2);
  key.position.set(3.4, 7.2, 6.2);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.025;
  key.shadow.radius = 7;
  key.shadow.camera.near = 3;
  key.shadow.camera.far = 22;
  scene.add(key, key.target);
  const rim = new THREE.DirectionalLight(0x58c0ff, 2.4);
  rim.position.set(-5, 3.2, -6);
  scene.add(rim);
  const fill = new THREE.DirectionalLight(0xd6eaff, 0.6);
  fill.position.set(-4.5, 1.2, 5);
  scene.add(fill);

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.ShadowMaterial({ opacity: 0.14, color: 0x0b2747 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -1.5;
  floor.receiveShadow = true;
  scene.add(floor);

  // Mark: each part is a separate extrusion (the site's depth and bevel values), same material.
  const ext = { depth: 74, bevelEnabled: true, bevelThickness: 7, bevelSize: 4.5, bevelOffset: -4.5, bevelSegments: 5, curveSegments: 36 };
  const mat = new THREE.MeshStandardMaterial({ color: BLUE, emissive: 0x003b6b, emissiveIntensity: 0.4, roughness: 0.34, metalness: 0.14 });
  const shapes = RECTS.map((r) => {
    const s = new THREE.Shape();
    s.moveTo(r.x, r.y); s.lineTo(r.x + r.w, r.y); s.lineTo(r.x + r.w, r.y + r.h); s.lineTo(r.x, r.y + r.h); s.lineTo(r.x, r.y);
    return [s];
  });
  shapes.push([bracketShape(THREE)]);

  const root = new THREE.Group();
  const spin = new THREE.Group();
  const mark = new THREE.Group();
  root.add(spin); spin.add(mark); scene.add(root);

  const box = new THREE.Box3();
  const geos = shapes.map((s) => {
    const g = new THREE.ExtrudeGeometry(s, ext);
    g.rotateX(Math.PI); // SVG y down → 3D y up
    g.computeBoundingBox();
    box.union(g.boundingBox);
    return g;
  });
  const center = box.getCenter(new THREE.Vector3());
  geos.forEach((g) => {
    g.translate(-center.x, -center.y, -center.z);
    const mesh = new THREE.Mesh(g, mat);
    mesh.castShadow = true;
    mark.add(mesh);
  });
  mark.scale.setScalar(2.6 / (box.max.x - box.min.x));

  function resize() {
    const w = Math.max(1, container.clientWidth), h = Math.max(1, container.clientHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  // Pose: slow sway and float around the site's opening pose (rx 8°, ry -26°).
  function pose(t) {
    root.position.y = 0.1 + Math.sin(t * 0.9) * 0.05;
    spin.rotation.set(rad(8 + Math.sin(t * 0.45) * 3), rad(-26 + Math.sin(t * 0.5) * 22), 0);
  }

  let raf = 0, running = false;
  let phase = 0, last = performance.now(), scale = 1; // phase: accumulated time so the pose does not jump when the speed changes
  function frame(now) {
    phase += Math.min(0.1, (now - last) / 1000) * scale;
    last = now;
    pose(phase);
    renderer.render(scene, camera);
    raf = running ? requestAnimationFrame(frame) : 0;
  }

  const ro = 'ResizeObserver' in window ? new ResizeObserver(() => { resize(); if (!running) frame(performance.now()); }) : null;
  ro?.observe(container);
  resize();
  pose(0);
  renderer.render(scene, camera);

  let wanted = false; // is the welcome screen open (pauses while the tab is hidden, resumes when it returns)
  const run = () => {
    if (RM) { resize(); pose(0); renderer.render(scene, camera); return; }
    if (running || document.hidden || !wanted) return;
    running = true;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  };
  const halt = () => { running = false; cancelAnimationFrame(raf); };

  document.addEventListener('visibilitychange', () => (document.hidden ? halt() : run()));

  return {
    start() { wanted = true; run(); },
    stop() { wanted = false; halt(); },
    /** Spin speed multiplier (1 = idle; raised while "thinking" in voice mode). */
    speed(value) { scale = Math.max(0.1, Number(value) || 1); },
  };
}
