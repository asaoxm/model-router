import {
  AdditiveBlending,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  PerspectiveCamera,
  Points,
  Scene,
  ShaderMaterial,
  WebGLRenderer,
} from "three";

/**
 * The homepage backdrop: one particle field that changes shape as the reader
 * scrolls. Each shape stands for a chapter of the page:
 *
 *   0  core     a sphere: one endpoint
 *   1  routes   lanes fanning out from the core to every model
 *   2  trace    a double helix: the decision, step by step
 *   3  catalog  a moving grid: many models, many providers
 *   4  answer   a spiral galaxy: everything resolved
 *
 * Sections mark their shape with `data-backdrop="<stage>"`. Between two marked
 * sections the field morphs, and it holds its shape while a section is
 * centered. Colors come from the M3 tokens, so the field follows the theme.
 */

const STAGES = 5;
const LANES = 9;

interface Marker {
  center: number;
  stage: number;
}

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildShapes(count: number) {
  const rand = mulberry32(20261220);
  const shapes = Array.from({ length: STAGES }, () => new Float32Array(count * 3));
  const seeds = new Float32Array(count);
  const golden = Math.PI * (3 - Math.sqrt(5));

  for (let i = 0; i < count; i++) {
    const o = i * 3;
    const r = rand();
    seeds[i] = r;

    // 0: Fibonacci sphere with a soft shell.
    {
      const y = 1 - (i / (count - 1)) * 2;
      const radius = Math.sqrt(1 - y * y);
      const theta = golden * i;
      const shell = 2.3 + (rand() - 0.5) * 0.25;
      shapes[0]![o] = Math.cos(theta) * radius * shell;
      shapes[0]![o + 1] = y * shell;
      shapes[0]![o + 2] = Math.sin(theta) * radius * shell;
    }

    // 1: lanes from the core out to a ring of models.
    {
      const lane = i % LANES;
      const t = Math.pow(rand(), 0.8);
      const angle = (lane / LANES) * Math.PI * 2 + 0.35;
      const endX = Math.cos(angle) * 6.2;
      const endY = Math.sin(angle) * 3.4;
      const endZ = Math.sin(angle * 2) * 1.4;
      // Quadratic curve that bows away from the straight line.
      const ctrlX = endX * 0.35 - Math.sin(angle) * 1.6;
      const ctrlY = endY * 0.35 + Math.cos(angle) * 1.1;
      const u = 1 - t;
      const spread = 0.08 + t * 0.22;
      shapes[1]![o] = 2 * u * t * ctrlX + t * t * endX + (rand() - 0.5) * spread;
      shapes[1]![o + 1] = 2 * u * t * ctrlY + t * t * endY + (rand() - 0.5) * spread;
      shapes[1]![o + 2] = t * t * endZ + (rand() - 0.5) * spread;
    }

    // 2: double helix along x, with rungs.
    {
      const x = (rand() - 0.5) * 15;
      const strand = i % 3;
      const phase = x * 0.85;
      if (strand < 2) {
        const offset = strand === 0 ? 0 : Math.PI;
        shapes[2]![o] = x;
        shapes[2]![o + 1] = Math.cos(phase + offset) * 1.35 + (rand() - 0.5) * 0.12;
        shapes[2]![o + 2] = Math.sin(phase + offset) * 1.35 + (rand() - 0.5) * 0.12;
      } else {
        const rungX = Math.round(x / 0.6) * 0.6;
        const k = rand() * 2 - 1;
        shapes[2]![o] = rungX;
        shapes[2]![o + 1] = Math.cos(rungX * 0.85) * 1.35 * k;
        shapes[2]![o + 2] = Math.sin(rungX * 0.85) * 1.35 * k;
      }
    }

    // 3: a grid floor. The vertex shader makes it ripple.
    {
      const columns = Math.ceil(Math.sqrt(count * 1.6));
      const col = i % columns;
      const row = Math.floor(i / columns);
      const rows = Math.ceil(count / columns);
      shapes[3]![o] = (col / (columns - 1) - 0.5) * 16;
      shapes[3]![o + 1] = -1.6;
      shapes[3]![o + 2] = (row / Math.max(1, rows - 1) - 0.5) * 10 - 1;
    }

    // 4: a three-armed spiral.
    {
      const arm = i % 3;
      const d = Math.pow(rand(), 0.6) * 5.4;
      const angle = d * 0.9 + (arm / 3) * Math.PI * 2 + (rand() - 0.5) * 0.5;
      shapes[4]![o] = Math.cos(angle) * d;
      shapes[4]![o + 1] = (rand() - 0.5) * 0.35 * (1.2 - d / 6);
      shapes[4]![o + 2] = Math.sin(angle) * d;
    }
  }
  return { shapes, seeds };
}

const vertexShader = /* glsl */ `
  attribute vec3 aCore;
  attribute vec3 aRoutes;
  attribute vec3 aTrace;
  attribute vec3 aGrid;
  attribute vec3 aGalaxy;
  attribute float aSeed;
  uniform float uStage;
  uniform float uTime;
  uniform float uSize;
  uniform float uPixelRatio;
  varying float vSeed;
  varying float vAlpha;

  vec3 shapeAt(float index) {
    if (index < 0.5) return aCore;
    if (index < 1.5) return aRoutes;
    if (index < 2.5) return aTrace;
    if (index < 3.5) {
      vec3 p = aGrid;
      p.y += sin(p.x * 0.7 + uTime * 0.8) * 0.35 + cos(p.z * 0.9 + uTime * 0.6) * 0.3;
      return p;
    }
    return aGalaxy;
  }

  void main() {
    float stage = clamp(uStage, 0.0, 4.0);
    float from = min(floor(stage), 3.0);
    float t = stage - from;
    // Each particle leaves a little later than the last, so shapes pour
    // into each other instead of snapping.
    float local = clamp((t - aSeed * 0.35) / 0.65, 0.0, 1.0);
    local = local * local * (3.0 - 2.0 * local);
    vec3 p = mix(shapeAt(from), shapeAt(from + 1.0), local);

    // A slow, per-particle drift keeps every shape alive.
    p += 0.06 * vec3(
      sin(uTime * 0.6 + aSeed * 40.0),
      cos(uTime * 0.5 + aSeed * 31.0),
      sin(uTime * 0.4 + aSeed * 17.0)
    );

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float twinkle = 0.75 + 0.25 * sin(uTime * 1.7 + aSeed * 60.0);
    gl_PointSize = uSize * (0.55 + aSeed * 0.9) * twinkle * uPixelRatio / -mv.z;
    vSeed = aSeed;
    vAlpha = twinkle * smoothstep(-16.0, -4.0, mv.z);
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform vec3 uColorC;
  uniform float uOpacity;
  varying float vSeed;
  varying float vAlpha;

  void main() {
    float d = length(gl_PointCoord - 0.5);
    float glow = smoothstep(0.5, 0.0, d);
    vec3 color = mix(uColorA, uColorB, smoothstep(0.15, 0.85, vSeed));
    color = mix(color, uColorC, step(0.92, vSeed));
    gl_FragColor = vec4(color, glow * glow * vAlpha * uOpacity);
  }
`;

/** Resolves a CSS custom property to an rgb() string three can parse. */
function readToken(host: HTMLElement, name: string, fallback: string): Color {
  const probe = document.createElement("span");
  probe.style.color = `var(${name}, ${fallback})`;
  probe.style.display = "none";
  host.appendChild(probe);
  const value = window.getComputedStyle(probe).color;
  probe.remove();
  try {
    return new Color(value);
  } catch {
    return new Color(fallback);
  }
}

function readMarkers(): Marker[] {
  const scrollY = window.scrollY;
  return Array.from(document.querySelectorAll<HTMLElement>("[data-backdrop]"))
    .map((el) => {
      const rect = el.getBoundingClientRect();
      return { center: rect.top + scrollY + rect.height / 2, stage: Number(el.dataset.backdrop) };
    })
    .filter((m) => Number.isFinite(m.stage))
    .sort((a, b) => a.center - b.center);
}

/** The stage for the current scroll position, holding near each section. */
export function stageAt(markers: Marker[], viewportCenter: number): number {
  if (markers.length === 0) return 0;
  const first = markers[0]!;
  const last = markers[markers.length - 1]!;
  if (viewportCenter <= first.center) return first.stage;
  if (viewportCenter >= last.center) return last.stage;
  for (let i = 0; i < markers.length - 1; i++) {
    const a = markers[i]!;
    const b = markers[i + 1]!;
    if (viewportCenter >= a.center && viewportCenter <= b.center) {
      const t = (viewportCenter - a.center) / Math.max(1, b.center - a.center);
      const hold = Math.min(1, Math.max(0, (t - 0.25) / 0.5));
      const eased = hold * hold * (3 - 2 * hold);
      return a.stage + (b.stage - a.stage) * eased;
    }
  }
  return last.stage;
}

export function mountBackdrop(host: HTMLElement): () => void {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ alpha: true, antialias: false, powerPreference: "low-power" });
  } catch {
    return () => {};
  }

  const compact = window.innerWidth < 760;
  const count = compact ? 2200 : 5200;
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.75);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.setClearColor(0x000000, 0);
  host.appendChild(renderer.domElement);

  const scene = new Scene();
  const camera = new PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 60);
  camera.position.set(0, 0, compact ? 12 : 9.5);

  const { shapes, seeds } = buildShapes(count);
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(shapes[0]!, 3));
  geometry.setAttribute("aCore", new Float32BufferAttribute(shapes[0]!, 3));
  geometry.setAttribute("aRoutes", new Float32BufferAttribute(shapes[1]!, 3));
  geometry.setAttribute("aTrace", new Float32BufferAttribute(shapes[2]!, 3));
  geometry.setAttribute("aGrid", new Float32BufferAttribute(shapes[3]!, 3));
  geometry.setAttribute("aGalaxy", new Float32BufferAttribute(shapes[4]!, 3));
  geometry.setAttribute("aSeed", new Float32BufferAttribute(seeds, 1));

  const material = new ShaderMaterial({
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: {
      uStage: { value: 0 },
      uTime: { value: 0 },
      uSize: { value: compact ? 46 : 52 },
      uPixelRatio: { value: pixelRatio },
      uOpacity: { value: 0 },
      uColorA: { value: readToken(host, "--md-sys-color-primary", "#a8c7fa") },
      uColorB: { value: readToken(host, "--md-sys-color-tertiary", "#d7bde4") },
      uColorC: { value: readToken(host, "--md-sys-color-secondary", "#c2e7ff") },
    },
  });

  const points = new Points(geometry, material);
  points.frustumCulled = false;
  scene.add(points);

  let markers = readMarkers();
  let stage = stageAt(markers, window.scrollY + window.innerHeight / 2);
  let pointerX = 0;
  let pointerY = 0;
  let tiltX = 0;
  let tiltY = 0;
  let frame = 0;
  let last = performance.now();
  let elapsed = 0;
  let spin = 0;
  let lastScroll = window.scrollY;
  let scrollVelocity = 0;

  const render = (now: number) => {
    frame = 0;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    elapsed += dt;

    const target = stageAt(markers, window.scrollY + window.innerHeight / 2);
    stage += (target - stage) * (1 - Math.exp(-dt * 3.2));

    const scrollDelta = window.scrollY - lastScroll;
    lastScroll = window.scrollY;
    scrollVelocity += (scrollDelta - scrollVelocity) * (1 - Math.exp(-dt * 6));
    spin += dt * 0.06 + scrollVelocity * 0.0009;

    tiltX += (pointerY * 0.18 - tiltX) * (1 - Math.exp(-dt * 2));
    tiltY += (pointerX * 0.28 - tiltY) * (1 - Math.exp(-dt * 2));

    points.rotation.set(0.32 + tiltX, spin + tiltY, 0);
    // The grid reads best seen from above; tip the field as it arrives.
    const gridWeight = Math.max(0, 1 - Math.abs(stage - 3));
    points.rotation.x += gridWeight * 0.12;
    points.rotation.y -= gridWeight * spin * 0.85;

    const u = material.uniforms;
    u.uStage!.value = stage;
    u.uTime!.value = elapsed;
    u.uOpacity!.value = Math.min(1, (u.uOpacity!.value as number) + dt * 0.9);

    renderer.render(scene, camera);
    if (!document.hidden) frame = window.requestAnimationFrame(render);
  };

  const start = () => {
    if (frame || document.hidden) return;
    last = performance.now();
    frame = window.requestAnimationFrame(render);
  };

  const onResize = () => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    markers = readMarkers();
  };
  const onPointer = (event: PointerEvent) => {
    pointerX = event.clientX / window.innerWidth - 0.5;
    pointerY = event.clientY / window.innerHeight - 0.5;
  };
  const onVisibility = () => {
    if (document.hidden) {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
    } else {
      start();
    }
  };

  // Sections change height as fonts and images load; re-measure then.
  const sizeObserver = new ResizeObserver(() => {
    markers = readMarkers();
  });
  sizeObserver.observe(document.body);

  window.addEventListener("resize", onResize);
  window.addEventListener("pointermove", onPointer, { passive: true });
  document.addEventListener("visibilitychange", onVisibility);
  host.dataset.ready = "true";
  start();

  return () => {
    if (frame) window.cancelAnimationFrame(frame);
    sizeObserver.disconnect();
    window.removeEventListener("resize", onResize);
    window.removeEventListener("pointermove", onPointer);
    document.removeEventListener("visibilitychange", onVisibility);
    geometry.dispose();
    material.dispose();
    renderer.dispose();
    renderer.domElement.remove();
    delete host.dataset.ready;
  };
}
