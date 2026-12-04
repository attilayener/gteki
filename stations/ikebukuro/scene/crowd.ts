// Ambient pedestrians for immersion. They walk only along verified graph edge polylines
// (with a small lateral offset), so the crowd never suggests a route the data lacks.
// Presentation: smooth procedural commuters in the style of the player avatar (lathe / superellipsoid
// parts, jacket over shirt, hair cap, rounded shoes with a darker sole, elbow and knee joints), drawn as
// one InstancedMesh per part with per-instance colour; no per-agent objects, no physics.
import type * as THREE_NS from "three";
import type { StationScene } from "@gteki/scene-api";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { buildTripTable, pickDestination, queueLimit } from "./crowd-trips.ts";
import type { TimeBand } from "./time-band.ts";

interface P3 { x: number; y: number; z: number | null }
interface Edge { id: string; from: string; to: string; verification: string; geometry: P3[] }

/** cum: 3D arc length (walking speed); hcum: horizontal distance, the axis crowd_lanes.json is sampled on. */
interface Path { pts: THREE_NS.Vector3[]; cum: number[]; hcum: number[]; length: number; from: string; to: string; lane?: Lane }
/** Safe lateral extent (m) over each stepM interval of horizontal distance along an edge (the last ends at the end node), from pipeline/build_station.py. */
export interface Lane { stepM: number; left: number[]; right: number[] }
/** phase: gait phase in radians, advanced by distance walked (one cycle per two steps). bobPhase: the earlier build's bob phase
 * (one cycle per ~1.45 m); it only feeds the near-camera / visibility decisions, which must not change with the new pose. */
interface Agent {
  path: number; forward: boolean; s: number; speed: number; offset: number; phase: number; bobPhase: number; hiddenUntil: number;
  waiting: number;
  /** Rendered heading while easing into a traffic turn. */
  turnHeading?: number;
  /** Node this commuter is walking to (a dead-end), or null when it has no onward route to one. */
  dest: string | null;
  /** Seconds spent standing at the front of a gate line this visit. */
  hold: number;
  /** Passed the gate queue on this trip: walks on to the dead-end without queueing again. */
  through: boolean;
}

/** Gate queue (#627): stop this far short of the gate, keep this gap to the person ahead, hold this long. */
export const QUEUE_STOP_M = 1.0;
export const QUEUE_GAP_M = 0.7;
export const GATE_HOLD_S = 4;
export const QUEUE_MAX = 6;
/** A queueing walker settles onto a planted gait within this long (s). */
const PLANT_EASE_S = 0.3;
const WALKER_GAP_M = 0.51;
const ARRIVAL_GAP_M = 1.0;
const REPLY_CLEARANCE_M = 0.72;

/* ------------------------------------------------------------------------------------------ */
/* appearance palettes (sRGB hex; albedos kept realistic so nothing washes out to grey)        */
/* ------------------------------------------------------------------------------------------ */

const SUIT = [0x1a1f2b, 0x222838, 0x14161b, 0x2b2e36, 0x1b2740, 0x30343c, 0x202a38];
const CASUAL = [0x3a4a3a, 0x54402f, 0x1f2a3a, 0x666a72, 0x76282c, 0x2c4a63, 0x82724f, 0x2b2c30, 0xada791, 0x3a4252];
const KNIT = [0x82858c, 0x2b3a55, 0x6a3835, 0x33503d, 0xcfc8ba, 0x1b1b1e, 0x45506b, 0x8a6a4a, 0x5b4660];
const TRENCH = [0xbfa882, 0xad9670, 0x8a8372, 0xd0c6b0, 0x474c54, 0x2a2f3a, 0x6d5a45];
const SHIRT = [0xe4e5e2, 0xe4e5e2, 0xe4e5e2, 0xbccce2, 0xdcd5c6, 0xd9c3cb, 0x9aa2af, 0xa8bfd8];
const TEE = [0xe4e5e2, 0x2a2c33, 0x7a2a2e, 0x2c4a63, 0xcfc8ba, 0x6b7a5e, 0xc9a24a];
const PANTS = [0x1b1d22, 0x2c3442, 0x5e5649, 0x2f4466, 0x41454c, 0xb0a48a, 0x3b3631, 0x26324a];
const SKIRT = [0x1b1d22, 0x2a3350, 0x6a5a48, 0x80858f, 0xc2b69c, 0x4a2f3a, 0x30343c];
const SKIN = [0xe0bfa3, 0xd5ad8c, 0xc99b7a, 0xe8cdb5, 0xdcb596, 0xc79a79];
const HAIR = [0x16130f, 0x16130f, 0x221b15, 0x2a1f16, 0x3a2b1f, 0x5a4636, 0x8f8f8f, 0x6b4a2e];
const SHOE = [0x14141a, 0x14141a, 0x14141a, 0x3a2a20, 0xdcdcd8, 0x70747b, 0x1f2a44, 0x5a3b2a];
const BAG = [0x15171a, 0x15171a, 0x3d2f25, 0x2f3a4a, 0x5a5f66, 0x7b6a52];

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/* ------------------------------------------------------------------------------------------ */
/* small math                                                                                  */
/* ------------------------------------------------------------------------------------------ */

const TAU = Math.PI * 2;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const gauss = (x: number, s: number) => Math.exp(-((x * x) / (s * s)));
const cr = (p0: number, p1: number, p2: number, p3: number, t: number) =>
  0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);

/** Smooth 1-D function through (x, y) knots (Catmull-Rom). */
function tableFn(pts: readonly (readonly [number, number])[]): (x: number) => number {
  const p = [...pts].sort((a, b) => a[0] - b[0]);
  return (x: number) => {
    if (x <= p[0]![0]) return p[0]![1];
    for (let i = 1; i < p.length; i++) {
      if (p[i]![0] >= x) {
        const a = p[Math.max(0, i - 2)]!, b = p[i - 1]!, c = p[i]!, d = p[Math.min(p.length - 1, i + 1)]!;
        return cr(a[1], b[1], c[1], d[1], (x - b[0]) / Math.max(1e-9, c[0] - b[0]));
      }
    }
    return p[p.length - 1]![1];
  };
}

/* ------------------------------------------------------------------------------------------ */
/* body dimensions (m); the model is authored facing +Z, origin on the floor                   */
/* ------------------------------------------------------------------------------------------ */

const HIPS_Y = 0.945; // pelvis pivot height at rest
const THIGH_X = 0.088; // lateral offset of each hip joint
const THIGH_DY = -0.04; // hip joint below the pelvis pivot
const L_THIGH = 0.435;
const L_SHIN = 0.405;
const ANKLE_H = 0.072; // ankle pivot above the sole
const CHEST_DY = 0.14; // chest pivot above the pelvis pivot
const CHEST_Y = HIPS_Y + CHEST_DY; // torso geometry is authored in world y minus this
const SHOULDER_X = 0.165;
const SHOULDER_DY = 0.288;
const L_UPPER_ARM = 0.29;
const L_FOREARM = 0.26;
const HEAD_PIVOT_DY = 0.44; // head pivot above the chest pivot
const HEAD_SCALE = 1.08;
const TORSO_DEPTH = 0.72; // z radius / x radius of the torso section
const TAIL_TOP = 0.99; // waist line where a long coat / skirt starts
const RUB_DROP = 0.36;
const RUB_HIP_BACK = 0.13;

/* ------------------------------------------------------------------------------------------ */
/* walk cycle (foot trajectory after the player avatar: stance is linear so planted feet do not */
/* slide; the swing is a Hermite arc; heel-strike then toe-off pitch)                           */
/* ------------------------------------------------------------------------------------------ */

const BETA = 0.6; // stance fraction of the cycle
interface FootSample { f: number; lift: number; pitch: number }

function sampleFoot(phi: number, stride: number, out: FootSample) {
  const p = phi - Math.floor(phi);
  if (p < BETA) {
    const u = p / BETA;
    out.f = stride * (BETA / 2 - p);
    out.lift = 0;
    out.pitch = 0.3 * (1 - smoothstep(0, 0.22, u)) - 0.29 * smoothstep(0.45, 1, u); // toes up positive
  } else {
    const q = (p - BETA) / (1 - BETA);
    const f0 = (-stride * BETA) / 2, f1 = (stride * BETA) / 2, m = -stride * (1 - BETA);
    const q2 = q * q, q3 = q2 * q;
    out.f = (2 * q3 - 3 * q2 + 1) * f0 + (q3 - 2 * q2 + q) * m + (-2 * q3 + 3 * q2) * f1 + (q3 - q2) * m;
    out.lift = 0.09 * Math.sin(Math.PI * (q + 0.07 * Math.sin(TAU * q))) ** 1.2;
    out.pitch = lerp(-0.29, 0.3, smoothstep(0.1, 0.9, q));
  }
}

/** Nearest gait phase (radians, near `phase`) where both feet are planted in both quality tiers: high-quality
 * double support (cycle fraction in [0, 0.1) or [0.5, 0.6)) and no low-tier swing lift (sin(phase) = 0, i.e.
 * a multiple of pi). */
function plantedPhase(phase: number): number {
  const lower = Math.floor(phase / Math.PI) * Math.PI;
  const upper = lower + Math.PI;
  return phase - lower <= upper - phase ? lower : upper;
}

// The planted foot is a rigid shoe that rolls about its lowest support point: the heel while the toes are up
// (heel-strike, pitch > 0) and the toe edge of the sole while the heel is up (toe-off, pitch < 0), so no sole
// vertex ever goes below the floor and the contact point stays fixed on it. The support points are the actual
// sole vertices of the shoe geometry in use (low and high quality differ), as (z, y) pairs relative to the ankle
// in the flat-foot pose; toe points to +Z.
/** Ankle displacement (from its flat-foot position) that puts the lowest sole vertex on the floor, fixed in z, at pitch th (toes up positive). */
function pivotOffset(th: number, sole: Float64Array, out: { dy: number; dz: number }) {
  const c = Math.cos(th), s = Math.sin(th);
  let low = Infinity, z0 = 0, z1 = 0;
  for (let k = 0; k < sole.length; k += 2) {
    const z = sole[k]!, y = sole[k + 1]!;
    const ry = y * c + z * s;
    if (ry < low) { low = ry; z0 = z; z1 = -y * s + z * c; }
  }
  out.dy = -ANKLE_H - low;
  out.dz = z0 - z1;
}

/* ------------------------------------------------------------------------------------------ */
/* geometry                                                                                    */
/* ------------------------------------------------------------------------------------------ */

type V3 = [number, number, number];
/** A cross-section: points c + a cos(t) + b sin(t) (superellipse). a = b = 0 is a pole. */
interface Ring { c: V3; a: V3; b: V3 }
const Yring = (y: number, rx: number, rz = rx, cz = 0, cx = 0): Ring => ({ c: [cx, y, cz], a: [rx, 0, 0], b: [0, 0, rz] });
const Zring = (z: number, hw: number, hh: number, cy: number, cx = 0): Ring => ({ c: [cx, cy, z], a: [hw, 0, 0], b: [0, hh, 0] });

/** The face budget of the whole person, by part: radial segments of each lofted piece (high quality). */
const SEG_HIGH = { torso: 14, torus: 10, head: 14, hair: 10, limb: 8, thigh: 9, shin: 8, shoe: 8, hand: 7, pack: 8 };
/** Low quality: coarser sections (even counts keep the soles flat), one cap step, fewer stations. */
const SEG_LOW = { torso: 8, torus: 6, head: 8, hair: 6, limb: 6, thigh: 6, shin: 6, shoe: 6, hand: 4, pack: 6 };
/** The quality is the one the scene already selects through the head-count: 56 on low, 150 on high. */
export const LOW_QUALITY_MAX_COUNT = 80;

function makeGeometry(THREE: typeof THREE_NS, low: boolean) {
  const SEG = low ? SEG_LOW : SEG_HIGH;
  const CS = low ? 1 : 2; // elliptical cap steps
  const subdivide = (rs: Ring[], sub: number): Ring[] => {
    if (sub <= 1 || rs.length < 3) return rs;
    const flat = rs.map((r) => [...r.c, ...r.a, ...r.b]);
    const out: number[][] = [];
    for (let i = 0; i < flat.length - 1; i++) {
      const p0 = flat[Math.max(0, i - 1)]!, p1 = flat[i]!, p2 = flat[i + 1]!, p3 = flat[Math.min(flat.length - 1, i + 2)]!;
      for (let s = 0; s < sub; s++) out.push(p1.map((_, k) => cr(p0[k]!, p1[k]!, p2[k]!, p3[k]!, s / sub)));
    }
    out.push(flat[flat.length - 1]!);
    return out.map((v) => ({ c: [v[0]!, v[1]!, v[2]!], a: [v[3]!, v[4]!, v[5]!], b: [v[6]!, v[7]!, v[8]!] }));
  };

  /** Round both ends of a ring sequence with elliptical caps (heights in m along the end tangent). */
  const caps = (rs: Ring[], h0: number, h1: number, steps: number): Ring[] => {
    const n = rs.length;
    const out = [...rs];
    const end = (last: Ring, prev: Ring, h: number, put: (r: Ring) => void) => {
      const d: V3 = [last.c[0] - prev.c[0], last.c[1] - prev.c[1], last.c[2] - prev.c[2]];
      const l = Math.hypot(...d) || 1;
      for (let k = 1; k <= steps; k++) {
        const ang = (k / steps) * (Math.PI / 2), sc = Math.cos(ang), sh = Math.sin(ang) * h / l;
        put({
          c: [last.c[0] + d[0] * sh, last.c[1] + d[1] * sh, last.c[2] + d[2] * sh],
          a: [last.a[0] * sc, last.a[1] * sc, last.a[2] * sc],
          b: [last.b[0] * sc, last.b[1] * sc, last.b[2] * sc],
        });
      }
    };
    if (h1 > 0) end(rs[n - 1]!, rs[n - 2]!, h1, (r) => out.push(r));
    if (h0 > 0) end(rs[0]!, rs[1]!, h0, (r) => out.unshift(r));
    return out;
  };

  /** Smooth closed surface through a ring sequence (poles collapse to one vertex). */
  const loft = (rings: Ring[], seg: number, n = 2, closed = false): THREE_NS.BufferGeometry => {
    const pos: number[] = [], idx: number[] = [], start: number[] = [], size: number[] = [];
    const cs: number[] = [], sn: number[] = [];
    for (let k = 0; k < seg; k++) {
      const c = Math.cos((k / seg) * TAU), s = Math.sin((k / seg) * TAU);
      cs.push(Math.sign(c) * Math.abs(c) ** (2 / n));
      sn.push(Math.sign(s) * Math.abs(s) ** (2 / n));
    }
    for (const r of rings) {
      start.push(pos.length / 3);
      if (!closed && Math.abs(r.a[0]) + Math.abs(r.a[1]) + Math.abs(r.a[2]) + Math.abs(r.b[0]) + Math.abs(r.b[1]) + Math.abs(r.b[2]) < 1e-6) {
        pos.push(...r.c);
        size.push(1);
      } else {
        for (let k = 0; k < seg; k++) pos.push(r.c[0] + r.a[0] * cs[k]! + r.b[0] * sn[k]!, r.c[1] + r.a[1] * cs[k]! + r.b[1] * sn[k]!, r.c[2] + r.a[2] * cs[k]! + r.b[2] * sn[k]!);
        size.push(seg);
      }
    }
    const last = closed ? rings.length : rings.length - 1;
    for (let i = 0; i < last; i++) {
      const j = (i + 1) % rings.length;
      const A = start[i]!, B = start[j]!, na = size[i]!, nb = size[j]!;
      if (na === 1 && nb === 1) continue;
      for (let k = 0; k < seg; k++) {
        const k1 = (k + 1) % seg;
        if (na === 1) idx.push(A, B + k, B + k1);
        else if (nb === 1) idx.push(A + k, B, A + k1);
        else idx.push(A + k, B + k, A + k1, A + k1, B + k, B + k1);
      }
    }
    // Orient outward: a closed surface has positive signed volume.
    let vol = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t]! * 3, b = idx[t + 1]! * 3, c = idx[t + 2]! * 3;
      vol += pos[a]! * (pos[b + 1]! * pos[c + 2]! - pos[b + 2]! * pos[c + 1]!) - pos[a + 1]! * (pos[b]! * pos[c + 2]! - pos[b + 2]! * pos[c]!) + pos[a + 2]! * (pos[b]! * pos[c + 1]! - pos[b + 1]! * pos[c]!);
    }
    if (vol < 0) for (let t = 0; t < idx.length; t += 3) { const x = idx[t + 1]!; idx[t + 1] = idx[t + 2]!; idx[t + 2] = x; }
    return finish(pos, idx);
  };

  const finish = (pos: number[], idx: number[]) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    g.setAttribute("color", new THREE.Float32BufferAttribute(new Array(pos.length).fill(1), 3));
    return g;
  };

  /** Multiply a baked shading term (ambient occlusion / painted tone, optionally tinted) into the vertex colours. */
  const bake = (g: THREE_NS.BufferGeometry, fn: ((x: number, y: number, z: number, nx: number, ny: number, nz: number) => number) | null, tint?: [number, number, number]) => {
    const p = g.getAttribute("position"), nr = g.getAttribute("normal"), col = g.getAttribute("color");
    for (let i = 0; i < p.count; i++) {
      const v = fn ? fn(p.getX(i), p.getY(i), p.getZ(i), nr.getX(i), nr.getY(i), nr.getZ(i)) : 1;
      col.setXYZ(i, col.getX(i) * v * (tint ? tint[0] : 1), col.getY(i) * v * (tint ? tint[1] : 1), col.getZ(i) * v * (tint ? tint[2] : 1));
    }
    return g;
  };
  const dark = (g: THREE_NS.BufferGeometry, k: number) => bake(g, null, [k, k, k]);

  const merge = (list: THREE_NS.BufferGeometry[]): THREE_NS.BufferGeometry => {
    let nv = 0, ni = 0;
    for (const g of list) { nv += g.getAttribute("position").count; ni += g.index!.count; }
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), col = new Float32Array(nv * 3), idx = new Uint32Array(ni);
    let ov = 0, oi = 0;
    for (const g of list) {
      const n = g.getAttribute("position").count;
      pos.set(g.getAttribute("position").array as Float32Array, ov * 3);
      nor.set(g.getAttribute("normal").array as Float32Array, ov * 3);
      col.set(g.getAttribute("color").array as Float32Array, ov * 3);
      const gi = g.index!.array;
      for (let i = 0; i < gi.length; i++) idx[oi + i] = gi[i]! + ov;
      ov += n; oi += gi.length;
      g.dispose();
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    out.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
    out.setAttribute("color", new THREE.BufferAttribute(col, 3));
    out.setIndex(new THREE.BufferAttribute(idx, 1));
    return out;
  };

  const ellipsoid = (rx: number, ry: number, rz: number, seg: number, rows: number) => {
    const rs: Ring[] = [];
    for (let j = 0; j <= rows; j++) {
      const ang = -Math.PI / 2 + (j / rows) * Math.PI;
      rs.push(Yring(ry * Math.sin(ang), rx * Math.cos(ang), rz * Math.cos(ang)));
    }
    return loft(rs, seg);
  };

  /** Torus around a vertical axis (collars). rx, rz: ring radii; tube: half-width and half-height of the section. */
  const torus = (y: number, rx: number, rz: number, tw: number, th: number, seg: number, tubeSeg: number, cz = 0) => {
    const rs: Ring[] = [];
    for (let k = 0; k < seg; k++) {
      const phi = (k / seg) * TAU, rad = Math.hypot(Math.cos(phi) * rz, Math.sin(phi) * rx) || 1;
      const nx = (Math.cos(phi) * rz) / rad, nz = (Math.sin(phi) * rx) / rad; // radial direction in the xz plane
      rs.push({ c: [rx * Math.cos(phi), y, rz * Math.sin(phi) + cz], a: [nx * tw, 0, nz * tw], b: [0, th, 0] });
    }
    return loft(rs, tubeSeg, 2, true);
  };

  /** A tapered limb hanging from its pivot (y = 0) down to -len, ball-capped at both ends. */
  const limb = (len: number, rTop: number, rows: readonly (readonly [number, number])[], rBot: number, seg: number, zs = 1, capBot = rBot) => {
    // low quality keeps only the widest station between the ends
    const kept = low ? [rows.reduce((m, r) => (r[1] > m[1] ? r : m))] : rows;
    const rs: Ring[] = [Yring(0, rTop, rTop * zs), ...kept.map(([t, r]) => Yring(-t * len, r, r * zs)), Yring(-len, rBot, rBot * zs)];
    return loft(caps(rs, rTop, capBot, CS), seg);
  };

  /** Ribbon along a smoothed path (straps). */
  const strap = (pts: V3[], halfW: number, halfT: number, outward: (p: V3) => V3) => {
    const sub = low ? 1 : 2;
    const path: V3[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)]!, p1 = pts[i]!, p2 = pts[i + 1]!, p3 = pts[Math.min(pts.length - 1, i + 2)]!;
      for (let s = 0; s < sub; s++) path.push([0, 1, 2].map((k) => cr(p0[k]!, p1[k]!, p2[k]!, p3[k]!, s / sub)) as V3);
    }
    path.push(pts[pts.length - 1]!);
    const rs: Ring[] = path.map((p, i) => {
      const q = path[Math.min(path.length - 1, i + 1)]!, o = path[Math.max(0, i - 1)]!;
      const t = new THREE.Vector3(q[0] - o[0], q[1] - o[1], q[2] - o[2]).normalize();
      const on = outward(p);
      const n = new THREE.Vector3(on[0], on[1], on[2]);
      n.addScaledVector(t, -n.dot(t)).normalize();
      const w = new THREE.Vector3().crossVectors(t, n).normalize();
      return { c: p, a: [w.x * halfW, w.y * halfW, w.z * halfW], b: [n.x * halfT, n.y * halfT, n.z * halfT] };
    });
    return loft(caps(rs, halfT, halfT, 1), 4, 5);
  };

  /* ---------------- torso: jacket / coat body, shirt, tail ---------------- */
  const JACKET_HIGH: [number, number][] = [
    [0.85, 0.19], [0.93, 0.176], [1.02, 0.156], [1.12, 0.15], [1.22, 0.157], [1.3, 0.161], [1.36, 0.16], [1.4, 0.15], [1.435, 0.115], [1.468, 0.066],
  ];
  const JACKET: [number, number][] = low ? JACKET_HIGH.filter(([y]) => ![0.93, 1.12, 1.3].includes(y)) : JACKET_HIGH;
  const rJ = tableFn(JACKET);
  const ly = (y: number) => y - CHEST_Y;
  const rLin = (y: number) => {
    for (let i = 1; i < JACKET.length; i++) if (y <= JACKET[i]![0]) return lerp(JACKET[i - 1]![1], JACKET[i]![1], (y - JACKET[i - 1]![0]) / (JACKET[i]![0] - JACKET[i - 1]![0]));
    return JACKET[JACKET.length - 1]![1];
  };
  const torso = loft(caps(JACKET.map(([y, r]) => Yring(ly(y), r, r * TORSO_DEPTH)), 0.014, 0.022, CS), SEG.torso, 2.3);
  bake(torso, (x, y, z, _nx, ny) => {
    const wy = y + CHEST_Y;
    let f = 0.74 + 0.26 * smoothstep(0.85, 1.08, wy);
    f *= 1 - 0.34 * gauss(Math.abs(x) - 0.15, 0.05) * gauss(wy - 1.27, 0.075); // armpit
    f *= 1 - 0.3 * smoothstep(1.43, 1.47, wy); // neck base
    if (z > 0.02 && Math.abs(x) < 0.014 && wy > 0.88 && wy < 1.42) f *= 0.72; // zip / placket line
    f *= 0.9 + 0.1 * smoothstep(-0.1, 0.1, z); // back slightly deeper in tone
    return f * (1 + 0.06 * clamp(ny, 0, 1));
  });

  // Open-collar shirt: light V panel just proud of the coat front + a collar band around the neck.
  const panelCols = low ? 4 : 5;
  const ppos: number[] = [], pidx: number[] = [];
  const panelYs = low ? [1.452, 1.435, 1.4, 1.36, 1.22, 1.02] : [1.452, 1.435, 1.4, 1.36, 1.3, 1.22, 1.12, 1.03]; // includes the jacket's own stations: no chord cuts a corner
  const panelRows = panelYs.length;
  for (let j = 0; j < panelRows; j++) {
    const y = panelYs[j]!;
    const w = lerp(0.0, 0.44, smoothstep(1.02, 1.42, y) ** 0.8);
    for (let i = 0; i < panelCols; i++) {
      // on the lofted surface (linear between the stations, superellipse section), a little proud of it
      const phi = lerp(-w, w, i / (panelCols - 1)), r = rLin(y) + 0.009;
      ppos.push(r * Math.sign(phi) * Math.abs(Math.sin(phi)) ** (2 / 2.3), ly(y), r * TORSO_DEPTH * Math.cos(phi) ** (2 / 2.3));
    }
  }
  for (let j = 0; j < panelRows - 1; j++) for (let i = 0; i < panelCols - 1; i++) {
    const a = j * panelCols + i, b = a + 1, c = a + panelCols, d = c + 1;
    pidx.push(a, c, b, b, c, d);
  }
  let panel = finish(ppos, pidx);
  if (panel.getAttribute("normal").getZ(Math.floor(panelCols / 2)) < 0) { // face outward (+Z at the front)
    for (let t = 0; t < pidx.length; t += 3) { const x = pidx[t + 1]!; pidx[t + 1] = pidx[t + 2]!; pidx[t + 2] = x; }
    panel.dispose();
    panel = finish(ppos, pidx);
  }
  bake(panel, (x, y) => {
    const wy = y + CHEST_Y;
    return (0.7 + 0.3 * smoothstep(1.0, 1.4, wy)) * (1 - 0.4 * smoothstep(0.03, 0.06, Math.abs(x)) * smoothstep(1.46, 1.3, wy));
  });
  const collar = torus(ly(1.484), 0.06, 0.054, 0.014, 0.016, SEG.torus, low ? 3 : 4);
  bake(collar, (_x, _y, z) => 0.85 + 0.15 * smoothstep(-0.05, 0.05, z));
  const shirt = merge([panel, collar]);

  // Long coat / skirt: one flared tube per leg, hanging from the hip joint, so the hem swings with each leg and
  // a stepping thigh never pokes out through it. Above the jacket hem it stays inside the torso.
  const HIP_Y = HIPS_Y + THIGH_DY;
  const skirt = loft(
    caps([Yring(TAIL_TOP - HIP_Y, 0.06, 0.075), Yring(0, 0.08, 0.1), Yring(0.85 - HIP_Y, 0.092, 0.122), Yring(0.82 - HIP_Y, 0.114, 0.135), Yring(0.68 - HIP_Y, 0.13, 0.15), Yring(0.5 - HIP_Y, 0.14, 0.16)], 0.012, 0.01, 1),
    SEG.thigh,
    2.2,
  );
  bake(skirt, (_x, y, z) => (0.66 + 0.34 * smoothstep(-0.45, -0.02, y)) * (0.92 + 0.08 * smoothstep(-0.1, 0.1, z)));

  /* ---------------- head: skull + neck + ears + eyes ---------------- */
  const HC = 0.05; // skull centre above the head pivot
  const wx = 0.0775, wz = 0.098, hh = 0.1075;
  const kx = (ny: number) => 1 - 0.3 * (ny < 0 ? -ny : 0) ** 1.7;
  const kz = (ny: number) => 1 - 0.2 * (ny < 0 ? -ny : 0) ** 1.4;
  const skullRings: Ring[] = [];
  const SROWS = low ? 6 : 10;
  for (let j = 0; j <= SROWS; j++) {
    const ang = -Math.PI / 2 + (j / SROWS) * Math.PI, ny = Math.sin(ang), sc = Math.cos(ang);
    skullRings.push(Yring(HC + ny * hh, wx * kx(ny) * sc, wz * kz(ny) * sc, 0.004));
  }
  const frontZ = (x: number, y: number) => {
    const ny = clamp((y - HC) / hh, -1, 1), nx = x / (wx * kx(ny));
    return Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny)) * wz * kz(ny) + 0.004;
  };
  const skull = loft(skullRings, SEG.head);
  bake(skull, (x, y, z, _nx, ny) => {
    let f = 1 - 0.26 * smoothstep(-0.2, -0.9, ny) * smoothstep(HC - 0.03, HC - 0.07, y);
    if (Math.abs(x) > 0.07) f *= 0.93;
    return f;
  });
  const neck = loft(caps([Yring(-0.1, 0.058, 0.055, 0.008), Yring(-0.01, 0.05, 0.048, 0.008), Yring(0.04, 0.046, 0.045, 0.008)], 0.01, 0.01, 1), low ? 5 : 8);
  bake(neck, (_x, y) => 1 - 0.45 * smoothstep(0.0, 0.08, y) - 0.1 * smoothstep(-0.06, -0.1, y));
  const nose = ellipsoid(0.0085, 0.019, 0.013, low ? 4 : 6, low ? 3 : 4).rotateX(-0.3).translate(0, HC - 0.014, frontZ(0, HC - 0.014) - 0.001);
  const ears = low ? [] : [-1, 1].map((s) => ellipsoid(0.0075, 0.023, 0.0145, 5, 4).translate(s * (wx - 0.001), HC - 0.004, 0.008));
  const eyes = [-1, 1].map((s) => dark(ellipsoid(0.0085, 0.0062, 0.004, low ? 4 : 5, low ? 2 : 3).translate(s * 0.031, HC + 0.006, frontZ(s * 0.031, HC + 0.006) + 0.0005), 0.16));
  const head = merge([skull, neck, nose, ...ears, ...eyes]);

  /* ---------------- hair: three silhouettes (short, long, ponytail) ---------------- */
  const hairCap = () => {
    const all = [
      Yring(-0.04, 0.062, 0.068, -0.036), Yring(-0.005, 0.075, 0.086, -0.027), Yring(0.03, 0.08, 0.098, -0.018), Yring(0.065, 0.088, 0.106, -0.01),
      Yring(0.095, 0.085, 0.108, -0.004), Yring(0.125, 0.068, 0.092, 0), Yring(0.15, 0.04, 0.055, 0),
    ];
    const rs = low ? [all[0]!, all[2]!, all[4]!, all[5]!, all[6]!] : all; // keep the crown ring: it covers the skull top
    return loft(caps(rs, 0.012, 0.016, CS), SEG.hair);
  };
  const hairShade = (g: THREE_NS.BufferGeometry) => bake(g, (x, y, z) => (0.5 + 0.5 * smoothstep(-0.1, 0.15, y)) * (0.92 + 0.08 * Math.sin(x * 120 + z * 80 + y * 50)));
  const hair0 = hairShade(hairCap());
  const hair1 = hairShade(merge([hairCap(), loft(caps([Yring(0.05, 0.075, 0.045, -0.075), Yring(-0.03, 0.085, 0.05, -0.085), Yring(-0.1, 0.09, 0.052, -0.09), Yring(-0.16, 0.088, 0.045, -0.085)], 0.02, 0.03, CS), low ? 5 : 8)]));
  const hair2 = hairShade(merge([hairCap(), loft(caps([Yring(0.1, 0.02, 0.02, -0.1), Yring(0.04, 0.026, 0.026, -0.12), Yring(-0.03, 0.024, 0.024, -0.125), Yring(-0.1, 0.016, 0.016, -0.12)], 0.03, 0.03, CS), low ? 4 : 6)]));

  /* ---------------- limbs ---------------- */
  const upperArm = limb(L_UPPER_ARM, 0.052, [[0.15, 0.056], [0.55, 0.05]], 0.046, SEG.limb);
  bake(upperArm, (x, y) => (1 - 0.3 * smoothstep(0.0, 0.05, Math.abs(x)) * smoothstep(-0.02, -0.12, y) * 0.8) * (1 - 0.1 * smoothstep(-0.24, -0.3, y)));
  const foreArm = limb(L_FOREARM, 0.046, [[0.15, 0.045], [0.6, 0.038]], 0.0345, SEG.limb, 1, 0.014);
  bake(foreArm, (_x, y) => (y < -0.235 ? 0.78 : 1));
  const hand = loft(caps([Yring(-0.012, 0.022, 0.028), Yring(-0.05, 0.0185, 0.037), Yring(-0.1, 0.0175, 0.039), Yring(-0.14, 0.0125, 0.031)], 0.01, 0.028, CS), SEG.hand);
  bake(hand, (_x, y) => 0.86 + 0.14 * smoothstep(-0.17, -0.05, y));
  const thigh = limb(L_THIGH, 0.07, [[0.14, 0.08], [0.55, 0.066]], 0.054, SEG.thigh);
  bake(thigh, (_x, y, z) => {
    let f = 1;
    if (y > -0.04) f *= 0.8 + 0.2 * smoothstep(0.1, -0.04, y);
    if (z > 0.03 && y < -0.38) f *= 0.88;
    return f;
  });
  const shin = limb(L_SHIN, 0.053, [[0.15, 0.054], [0.6, 0.044]], 0.039, SEG.shin);
  bake(shin, (_x, y, z) => (y < -0.36 ? 0.86 + 0.14 * smoothstep(-0.405, -0.36, y) : 1) * (z > 0.03 && y > -0.1 ? 0.9 : 1));

  /* ---------------- shoe: rounded upper + darker sole ---------------- */
  const upperTop = tableFn([[-0.08, -0.012], [-0.056, 0.014], [-0.02, 0.026], [0.025, 0.022], [0.065, 0.008], [0.105, -0.008], [0.142, -0.022], [0.176, -0.032]]);
  const half = tableFn([[-0.08, 0.034], [-0.06, 0.041], [-0.02, 0.045], [0.04, 0.047], [0.09, 0.05], [0.13, 0.05], [0.178, 0.04]]);
  const shoeRings = (low ? [-0.08, 0.0, 0.1, 0.176] : [-0.08, -0.03, 0.04, 0.11, 0.176]).map((z) => {
    const top = upperTop(z), bot = -0.052;
    return Zring(z, half(z), (top - bot) / 2, (top + bot) / 2);
  });
  const upper = loft(caps(shoeRings, 0.006, 0.006, CS), SEG.shoe, 2.6);
  bake(upper, (_x, y) => 0.8 + 0.2 * smoothstep(-0.05, 0.0, y));
  const soleRings = (low ? [-0.084, 0.1, 0.18] : [-0.084, 0.0, 0.1, 0.18]).map((z, i) => Zring(z, (low ? [0.035, 0.052, 0.04] : [0.035, 0.048, 0.052, 0.04])[i]!, 0.015, -0.057));
  const sole = dark(loft(caps(soleRings, 0.004, 0.004, 1), SEG.shoe, 3.4), 0.34);
  const shoe = merge([upper, sole]);
  // Rigid-foot support points: every vertex in the lower part of the shoe as (z, y), with duplicates folded.
  const solePts = (() => {
    const p = shoe.getAttribute("position"), seen = new Set<string>(), out: number[] = [];
    for (let i = 0; i < p.count; i++) {
      const z = p.getZ(i), y = p.getY(i);
      if (y > -0.045) continue;
      const key = `${Math.round(z * 1e4)},${Math.round(y * 1e4)}`;
      if (!seen.has(key)) { seen.add(key); out.push(z, y); }
    }
    return new Float64Array(out);
  })();

  /* ---------------- bags ---------------- */
  const outward = (p: V3): V3 => {
    const r = rJ(p[1] + CHEST_Y);
    return [p[0] / (r * r), 0.18, p[2] / (r * r * TORSO_DEPTH * TORSO_DEPTH)];
  };
  const surf = (y: number, phi: number, inset = 0): V3 => {
    const r = rJ(y) - inset;
    return [r * Math.sin(phi), ly(y), r * TORSO_DEPTH * Math.cos(phi)];
  };
  const backpackBody = loft(caps([Yring(ly(1.0), 0.13, 0.06, -0.19), Yring(ly(1.12), 0.146, 0.07, -0.19), Yring(ly(1.3), 0.146, 0.07, -0.19), Yring(ly(1.4), 0.128, 0.062, -0.19)], 0.03, 0.03, CS), SEG.pack, 4.2);
  const pocket = loft(caps([Yring(ly(1.05), 0.09, 0.025, -0.255), Yring(ly(1.17), 0.1, 0.028, -0.255)], 0.02, 0.02, 1), low ? 6 : 8, 4);
  const straps = [-1, 1].map((s) => strap([
    [s * 0.1, ly(1.37), -0.17], [s * 0.098, ly(1.45), -0.06], surf(1.39, Math.PI - s * 0.95, -0.004), surf(1.25, Math.PI - s * 1.3, -0.004), [s * 0.14, ly(1.08), -0.08],
  ], 0.021, 0.006, outward));
  const backpack = merge([backpackBody, pocket, ...straps]);
  bake(backpack, (_x, y, z) => (0.78 + 0.22 * smoothstep(ly(1.0), ly(1.3), y)) * (z > -0.15 ? 0.82 : 1));

  const bagBody = loft(caps([Yring(0.86 - CHEST_Y, 0.052, 0.14, -0.01, 0.275), Yring(0.95 - CHEST_Y, 0.057, 0.16, -0.01, 0.275), Yring(1.04 - CHEST_Y, 0.052, 0.15, -0.01, 0.275)], 0.03, 0.02, CS), SEG.pack, 3.2);
  const bagStrap = strap([
    [0.27, 1.04 - CHEST_Y, 0.1], [0.245, 1.2 - CHEST_Y, 0.075], [0.19, 1.37 - CHEST_Y, 0.05], [0.14, ly(1.45), 0.0], [0.19, 1.37 - CHEST_Y, -0.06], [0.245, 1.2 - CHEST_Y, -0.09], [0.27, 1.04 - CHEST_Y, -0.12],
  ], 0.014, 0.006, (p) => [p[0] - 0.1, 0.6, p[2] * 4]);
  const shoulderBag = merge([bagBody, bagStrap]);
  bake(shoulderBag, (_x, y) => 0.7 + 0.3 * smoothstep(0.86 - CHEST_Y, 1.04 - CHEST_Y, y));

  return { torso, shirt, skirt, head, hair0, hair1, hair2, upperArm, foreArm, hand, thigh, shin, shoe, solePts, backpack, shoulderBag };
}

interface Look {
  sh: number; sw: number; stride: number; stoop: number; headPitch: number; glance: number; glanceRate: number;
  hair: 0 | 1 | 2; open: boolean; tail: number; carry: "backpack" | "shoulderBag" | null; bagSide: 1 | -1;
}

/**
 * Game simulation, art direction: not real or live passenger data (#627). density scales the head-count;
 * suitBias shifts the outfit draw toward suits (positive) or away from them (negative).
 */
export const CROWD_BANDS: Record<TimeBand, { density: number; suitBias: number; toGate: number }> = {
  morning: { density: 1, suitBias: 0.25, toGate: 0.85 },
  midday: { density: 0.6, suitBias: -0.2, toGate: 0.5 },
  evening: { density: 0.4, suitBias: 0, toGate: 0.35 },
};

export function buildCrowd(
  THREE: typeof THREE_NS,
  edges: Edge[],
  toRenderer: (x: number, y: number, z: number) => THREE_NS.Vector3,
  maxCount: number,
  envMap: THREE_NS.Texture,
  lanes: Record<string, Lane> = {},
  band?: TimeBand,
  gates: readonly string[] = [],
  contact?: THREE_NS.Mesh<THREE_NS.PlaneGeometry, THREE_NS.MeshBasicMaterial>,
  dressing: readonly {
    speed: number;
    sample(time: number, position: THREE_NS.Vector3, direction: THREE_NS.Vector3): boolean;
  }[] = [],
  catReactions = false,
  walkSeed = 7,
  setCommuterUpperBodySource?: (source: NonNullable<StationScene["forEachCommuterUpperBody"]>) => void,
) {
  const preset = band ? CROWD_BANDS[band] : { density: 1, suitBias: 0, toGate: 0.5 };
  const ambientCount = Math.max(1, Math.round(maxCount * preset.density));
  const count = ambientCount + dressing.length;
  const paths: (Path & { id: string })[] = [];
  for (const e of edges) {
    if (e.verification !== "verified" || e.geometry.some((p) => p.z === null)) continue;
    const pts = e.geometry.map((p) => toRenderer(p.x, p.y, p.z as number));
    const cum = [0], hcum = [0];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!, b = pts[i]!;
      cum.push(cum[i - 1]! + b.distanceTo(a));
      hcum.push(hcum[i - 1]! + Math.hypot(b.x - a.x, b.z - a.z));
    }
    if (cum[cum.length - 1]! > 1) paths.push({ id: e.id, pts, cum, hcum, length: cum[cum.length - 1]!, from: e.from, to: e.to, lane: lanes[e.id] });
  }
  const byNode = new Map<string, number[]>();
  paths.forEach((p, i) => {
    for (const n of [p.from, p.to]) byNode.set(n, [...(byNode.get(n) ?? []), i]);
  });

  // Ends of the graph (exits): where people enter and leave.
  const deadEnds: { path: number; forward: boolean }[] = [];
  paths.forEach((p, i) => {
    if (byNode.get(p.from)?.length === 1) deadEnds.push({ path: i, forward: true });
    if (byNode.get(p.to)?.length === 1) deadEnds.push({ path: i, forward: false });
  });
  // Trips (#627): each commuter aims at a dead-end. Destinations use their own random stream, like the
  // appearance stream `vr` below, so the walking stream (`rand`) is consumed exactly as it was.
  const table = buildTripTable(paths);
  const tr = rng(0x627d3e5);

  // Gate queues: a gate is a dead-end node whose single path carries everyone heading through it.
  interface GateLine { id: string; path: number; agents: number[]; rems: number[] }
  const gateLines: GateLine[] = [];
  const gateIndex = new Map<string, number>();
  const pathGate = new Int32Array(paths.length).fill(-1);
  for (const id of gates) {
    const at = byNode.get(id);
    if (at?.length !== 1 || gateIndex.has(id)) continue;
    gateIndex.set(id, gateLines.length);
    pathGate[at[0]!] = gateLines.length;
    gateLines.push({ id, path: at[0]!, agents: [], rems: [] });
  }
  const entrances = deadEnds.filter(exit => pathGate[exit.path]! < 0);

  /** Pick the destination for the node ahead of `a`, from the node ahead and the one behind. */
  function setDest(a: Agent) {
    const p = paths[a.path]!;
    const ahead = a.forward ? p.to : p.from;
    const behind = a.forward ? p.from : p.to;
    a.dest = pickDestination(table, ahead, behind, gates, preset.toGate, tr);
    a.hold = 0;
    a.through = false;
  }

  const rand = rng(walkSeed);
  const total = paths.reduce((s, p) => s + p.length, 0);
  // Independent patrol paths, such as shop counters, can each keep one resident walker.
  const patrol = paths.length >= ambientCount && deadEnds.length === paths.length * 2;
  // A crowded straight path without a passing lane can circulate in single file.
  const singleFile = paths.length === 1 && paths[0]!.pts.length === 2 && !paths[0]!.lane &&
    !gates.length && ambientCount * WALKER_GAP_M > total / 2;
  const freePaths = patrol ? paths.map((_, i) => i) : [];
  const agents: Agent[] = [];
  for (let i = 0; i < ambientCount; i++) {
    // place proportionally to path length
    let r = rand() * total, k = 0;
    while (k < paths.length - 1 && r > paths[k]!.length) r -= paths[k++]!.length;
    if (patrol) {
      const fraction = r / paths[k]!.length;
      k = freePaths.splice(freePaths.length === 1 ? 0 : Math.floor(rand() * freePaths.length), 1)[0]!;
      r = fraction * paths[k]!.length;
    }
    agents.push({ path: k, forward: rand() < 0.5, s: r, speed: 1.15 + rand() * 0.5, offset: (rand() * 2 - 1) * 0.9, phase: 0, bobPhase: 0, hiddenUntil: -1, dest: null, hold: 0, through: false, waiting: 0 });
    const a = agents[i]!;
    if (singleFile) {
      a.forward = agents[0]!.forward;
      a.speed = agents[0]!.speed;
    }
    const gate = pathGate[k]!;
    if (gate >= 0) a.forward = paths[k]!.to === gateLines[gate]!.id;
    a.phase = a.bobPhase = rand() * 6.28;
    setDest(a);
  }
  for (const person of dressing) {
    agents.push({ path: 0, forward: true, s: 0, speed: person.speed, offset: 0, phase: 0, bobPhase: 0, hiddenUntil: -1, dest: null, hold: 0, through: false, waiting: 0 });
  }

  const low = maxCount <= LOW_QUALITY_MAX_COUNT;
  const geo = makeGeometry(THREE, low);
  // One material per surface type. Albedos are real-world values; the envMap is the only light, so it is
  // held down a little to keep dark coats dark.
  // Specular is cut back (MeshPhysicalMaterial.specularIntensity): with F0 = 0.04 against a bright studio envMap,
  // the fresnel term alone would turn a navy coat mid-grey.
  const mat = (rough: number, envMapIntensity: number, specularIntensity: number) =>
    new THREE.MeshPhysicalMaterial({ roughness: rough, metalness: 0, envMap, envMapIntensity, specularIntensity, vertexColors: true });
  const nearFade = { value: new THREE.Vector2(0, 0) };
  const M = { cloth: mat(0.95, 0.7, 0.22), skin: mat(0.6, 0.7, 0.5), hair: mat(0.6, 0.7, 0.45), shoe: mat(0.5, 0.7, 0.6), bag: mat(0.85, 0.7, 0.3) };

  // Appearance has its own random stream: the walking stream (`rand`) is consumed exactly as before, so
  // where everyone walks and when is unchanged.
  const vr = rng(0x2f6e2b1);
  const dressingLook = rng(0x71b7);
  const pick = <T,>(a: readonly T[]) => a[Math.floor(vr() * a.length)]!;
  const looks: Look[] = [];
  const cols: Record<string, number[]> = {};
  const colorOf = (key: string, i: number, hex: number) => { (cols[key] ??= [])[i] = hex; };
  const jitter = (hex: number, amt: number) => new THREE.Color(hex).multiplyScalar(1 - amt + vr() * 2 * amt).getHex();
  for (let i = 0; i < count; i++) {
    // legacy draws (carry choice, then 15 colour draws) keep the walking stream aligned with earlier builds
    const r = i < ambientCount ? rand() : dressingLook();
    if (i < ambientCount) {
      rand(); // coat
      if (!(rand() < 0.6)) rand(); // trousers
      rand(); rand(); // skin, hair
      for (let k = 0; k < 11; k++) rand(); // bag colour per part
    }
    const male = vr() < 0.52;
    const o = Math.min(0.999, Math.max(0, vr() - preset.suitBias));
    // 0 suit, 1 casual jacket, 2 hoodie / knit, 3 trench, 4 skirt outfit
    const outfit = male ? (o < 0.36 ? 0 : o < 0.68 ? 1 : o < 0.85 ? 2 : 3) : o < 0.1 ? 0 : o < 0.28 ? 1 : o < 0.42 ? 2 : o < 0.64 ? 3 : 4;
    let coat: number, shirtHex = 0, open = false, tail = 0, leg: number;
    if (outfit === 0) {
      coat = pick(SUIT); open = vr() < 0.88; shirtHex = pick(SHIRT);
      leg = vr() < 0.7 ? jitter(coat, 0.1) : pick(PANTS.slice(0, 5));
    } else if (outfit === 1) {
      coat = pick(CASUAL); open = vr() < 0.4; shirtHex = pick(TEE); leg = pick(PANTS);
    } else if (outfit === 2) {
      coat = pick(KNIT); leg = pick(PANTS);
    } else if (outfit === 3) {
      coat = pick(TRENCH); open = vr() < 0.55; shirtHex = pick(male ? SHIRT : TEE); tail = 2; leg = male ? pick(PANTS.slice(0, 5)) : vr() < 0.5 ? 0x25262b : pick(PANTS.slice(0, 5));
    } else {
      coat = pick(vr() < 0.5 ? SUIT : vr() < 0.5 ? KNIT : CASUAL); open = vr() < 0.55; shirtHex = pick(SHIRT);
      tail = 1; leg = vr() < 0.55 ? 0x26272c : vr() < 0.5 ? 0x4a4a52 : pick(SKIN);
    }
    coat = jitter(coat, 0.06);
    const skin = pick(SKIN);
    const hairHex = jitter(pick(HAIR), 0.1);
    const hairR = vr();
    const hair = male ? 0 : hairR < 0.2 ? 0 : hairR < 0.65 ? 1 : 2;
    const sh = male ? 0.98 + vr() * 0.08 : 0.92 + vr() * 0.08;
    const sw = sh * (male ? 0.98 + vr() * 0.1 : 0.9 + vr() * 0.1);
    const speed = agents[i]!.speed;
    looks.push({
      sh, sw, stride: speed === 0 ? 0.30 : Math.min(0.75 + 0.31 * speed, 1.3) * (male ? 1 : 0.94), stoop: vr() < 0.2 ? 0.05 + vr() * 0.08 : vr() * 0.04, headPitch: vr() < 0.14 ? 0.25 + vr() * 0.2 : vr() * 0.06,
      glance: vr() * 6.28, glanceRate: 0.25 + vr() * 0.4, hair: hair as 0 | 1 | 2, open, tail,
      carry: r < 0.3 ? "backpack" : r < 0.55 ? "shoulderBag" : null, bagSide: vr() < 0.5 ? 1 : -1,
    });
    colorOf("coat", i, coat);
    colorOf("shirt", i, shirtHex);
    colorOf("tail", i, tail === 1 ? pick(SKIRT) : coat);
    colorOf("skin", i, skin);
    colorOf("hair", i, hairHex);
    colorOf("leg", i, leg);
    colorOf("shoe", i, pick(SHOE));
    colorOf("bag", i, pick(BAG));
  }

  /** One InstancedMesh per part. per = instances per person (2 for left/right); slots map people to instances for optional parts. */
  interface Part { mesh: THREE_NS.InstancedMesh; per: number; slots: Int32Array | null }
  const group = new THREE.Group();
  group.name = "ikebukuro_crowd";
  // QA captures keep commuters out of both stations, regardless of elapsed frames.
  const params = new URLSearchParams(globalThis.location?.search);
  group.visible = params.get("qaCrowd") !== "off";
  const shadows = contact && new THREE.InstancedMesh(contact.geometry, contact.material, count);
  if (shadows) {
    shadows.name = "commuter-contact-shadows";
    shadows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    shadows.frustumCulled = false;
    shadows.renderOrder = 1;
    group.add(shadows);
  }
  const diagnostics = params.get("qaSceneQuery") === "1";
  const edgeAt = (agent: number) => paths[agents[agent]!.path]!.id;
  const c = new THREE.Color();
  const owned: THREE_NS.BufferGeometry[] = [];
  const make = (name: string, g: THREE_NS.BufferGeometry, m: THREE_NS.Material, per: number, has: ((l: Look, i: number) => boolean) | null, colorKey: string): Part => {
    owned.push(g);
    let slots: Int32Array | null = null, people = count;
    if (has) {
      slots = new Int32Array(count).fill(-1);
      people = 0;
      for (let i = 0; i < count; i++) if (has(looks[i]!, i)) slots[i] = people++;
    }
    const n = people * per;
    g.setAttribute("openingFade", new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, people)).fill(1), 1, false, per).setUsage(THREE.DynamicDrawUsage));
    const mesh = new THREE.InstancedMesh(g, m, Math.max(1, n));
    mesh.count = n;
    mesh.name = `crowd_${name}`;
    for (let i = 0; i < count; i++) {
      for (let s = 0; s < per; s++) {
        const who = slots ? slots[i]! : i;
        if (who < 0) continue;
        mesh.setColorAt(who * per + s, c.setHex(cols[colorKey]![i]!));
      }
    }
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.userData.gteki_role = "ambient_crowd";
    if (diagnostics) {
      const peopleBySlot = slots && Array.from(slots.keys()).filter(i => slots[i]! >= 0);
      mesh.userData.instanceDataId = (instance: number) => {
        const slot = Math.floor(instance / per);
        return edgeAt(peopleBySlot ? peopleBySlot[slot]! : slot);
      };
    }
    if (!low) group.add(mesh);
    return { mesh, per, slots };
  };
  const P = {
    torso: make("torso", geo.torso, M.cloth, 1, null, "coat"),
    shirt: make("shirt", geo.shirt, M.cloth, 1, (l) => l.open, "shirt"),
    skirt: make("skirt", geo.skirt, M.cloth, 2, (l) => l.tail > 0, "tail"),
    head: make("head", geo.head, M.skin, 1, null, "skin"),
    hair0: make("hair_short", geo.hair0, M.hair, 1, (l) => l.hair === 0, "hair"),
    hair1: make("hair_long", geo.hair1, M.hair, 1, (l) => l.hair === 1, "hair"),
    hair2: make("hair_tail", geo.hair2, M.hair, 1, (l) => l.hair === 2, "hair"),
    upperArm: make("upper_arm", geo.upperArm, M.cloth, 2, null, "coat"),
    foreArm: make("forearm", geo.foreArm, M.cloth, 2, null, "coat"),
    hand: make("hand", geo.hand, M.skin, 2, null, "skin"),
    thigh: make("thigh", geo.thigh, M.cloth, 2, null, "leg"),
    shin: make("shin", geo.shin, M.cloth, 2, null, "leg"),
    shoe: make("shoe", geo.shoe, M.shoe, 2, null, "shoe"),
    backpack: make("backpack", geo.backpack, M.bag, 1, (l) => l.carry === "backpack", "bag"),
    shoulderBag: make("shoulder_bag", geo.shoulderBag, M.bag, 1, (l) => l.carry === "shoulderBag", "bag"),
  };
  const parts = Object.values(P);
  const hairParts = [P.hair0, P.hair1, P.hair2];

  // Phone: one merged rest figure, a packed per-person palette, and simple GPU limb swings.
  // Optional pieces collapse to zero area in the same draw; desktop keeps its full CPU IK pose.
  let lowMesh: THREE_NS.InstancedMesh | undefined;
  let lowPhase: THREE_NS.InstancedBufferAttribute | undefined;
  let lowReaction: THREE_NS.InstancedBufferAttribute | undefined;
  if (low) {
    const pieces: THREE_NS.BufferGeometry[] = [];
    const add = (g: THREE_NS.BufferGeometry, color: number, variant: number, x: number, y: number, scale = 1, pivot = 0, swing = 0) => {
      const rest = g.clone().scale(scale, scale, scale).translate(x, y, 0);
      const meta = Array.from({ length: rest.getAttribute("position").count }, () => [color, variant, pivot, swing]).flat();
      rest.setAttribute("part", new THREE.Float32BufferAttribute(meta, 4));
      pieces.push(rest);
    };
    add(geo.torso, 0, 0, 0, CHEST_Y);
    add(geo.shirt, 1, 1, 0, CHEST_Y);
    const neck = CHEST_Y + HEAD_PIVOT_DY;
    add(geo.head, 3, 0, 0, neck, HEAD_SCALE, catReactions ? -neck : 0);
    add(geo.hair0, 4, 0, 0, neck, HEAD_SCALE, catReactions ? -neck : 0);
    add(geo.shoulderBag, 7, 7, 0, CHEST_Y);
    add(geo.skirt, 2, 2, 0, HIPS_Y + THIGH_DY);
    for (const side of [1, -1]) {
      const hip = HIPS_Y + THIGH_DY, shoulder = CHEST_Y + SHOULDER_DY;
      add(geo.thigh, 5, 0, side * THIGH_X, hip, 1, hip, side * 0.32);
      add(geo.shin, 5, catReactions ? -1 : 0, side * THIGH_X, hip - L_THIGH, 1, hip, side * 0.32);
      add(geo.shoe, 6, 0, side * THIGH_X, ANKLE_H, 1, hip, side * 0.32);
      add(geo.upperArm, 0, 0, side * SHOULDER_X, shoulder, 1, shoulder, -side * 0.25);
      add(geo.foreArm, 0, 0, side * SHOULDER_X, shoulder - L_UPPER_ARM, 1, shoulder, -side * 0.25);
      add(geo.hand, 3, 0, side * SHOULDER_X, shoulder - L_UPPER_ARM - L_FOREARM, 1, shoulder, -side * 0.25);
    }
    const merged = mergeGeometries(pieces)!;
    pieces.forEach((g) => g.dispose());
    owned.push(merged);
    const paletteKeys = ["coat", "shirt", "tail", "skin", "hair", "leg", "shoe", "bag"];
    for (let half = 0; half < 2; half++) {
      const colors = looks.flatMap((_, i) => paletteKeys.slice(half * 4, half * 4 + 4).map((key) => cols[key]![i]!));
      merged.setAttribute(`palette${half}`, new THREE.InstancedBufferAttribute(new Float32Array(colors), 4));
    }
    const variants = looks.flatMap((l) => [Number(l.open), l.tail, l.hair, l.carry ? 2 * l.bagSide : 0]);
    merged.setAttribute("look", new THREE.InstancedBufferAttribute(new Float32Array(variants), 4));
    merged.setAttribute("stride", new THREE.InstancedBufferAttribute(new Float32Array(looks.map((l) => l.stride)), 1));
    lowPhase = new THREE.InstancedBufferAttribute(new Float32Array(count), 1).setUsage(THREE.DynamicDrawUsage);
    merged.setAttribute("phase", lowPhase);
    if (catReactions) {
      lowReaction = new THREE.InstancedBufferAttribute(new Float32Array(count * 2), 2).setUsage(THREE.DynamicDrawUsage);
      merged.setAttribute("catReaction", lowReaction);
    }
    merged.setAttribute("openingFade", new THREE.InstancedBufferAttribute(new Float32Array(count).fill(1), 1).setUsage(THREE.DynamicDrawUsage));
    M.cloth.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
        attribute vec4 part, palette0, palette1, look;
        attribute float phase, stride;
        ${catReactions ? "attribute vec2 catReaction;" : ""}
        ${catReactions ? `
        // Two-bone bend in the sagittal plane, with the ankle fixed at its rest position.
        vec2 crowdKneeAngles() {
          float rise = ${HIPS_Y + THIGH_DY - ANKLE_H} - ${RUB_DROP} * catReaction.y;
          float back = ${RUB_HIP_BACK} * catReaction.y;
          float lengthSq = rise * rise + back * back;
          float distance = sqrt(lengthSq);
          float tilt = atan(back, rise);
          float thigh = acos(clamp((lengthSq + ${L_THIGH ** 2 - L_SHIN ** 2}) / (${2 * L_THIGH} * distance), -1.0, 1.0));
          float shin = acos(clamp((lengthSq + ${L_SHIN ** 2 - L_THIGH ** 2}) / (${2 * L_SHIN} * distance), -1.0, 1.0));
          return vec2(-tilt - thigh, shin - tilt);
        }` : ""}
        float crowdLegPhase() { return mod(phase + (part.w < 0.0 ? ${Math.PI} : 0.0), ${TAU}); }
        float crowdFootForward() {
          ${catReactions ? "if (catReaction.x > 0.0) return 0.0;" : ""}
          float p = crowdLegPhase() / ${TAU};
          // Phase advances by speed / (stride * body width): world stance velocity is exactly -speed.
          if (p >= 0.5) return stride * (0.75 - p);
          float u = p * 2.0;
          return stride * (-0.25 - 0.5 * u + 3.0 * u * u - 2.0 * u * u * u);
        }
        float crowdAngle() {
          ${catReactions ? `if (part.z < 0.0) return catReaction.x;
          if (catReaction.y > 0.0) {
            if (part.x == 5.0) {
              vec2 angles = crowdKneeAngles();
              return part.y < 0.0 ? angles.y : angles.x;
            }
            if (part.w > 0.0 && part.z > ${HIPS_Y}) return -0.30 * catReaction.y;
          }
          if (catReaction.x > 0.0) return 0.0;` : ""}
          if (part.x == 6.0) return 0.0; // a flat sole has a fixed contact vertex throughout stance
          if (part.x == 5.0) return -asin(crowdFootForward() / (${HIPS_Y + THIGH_DY - ANKLE_H}));
          return sin(phase) * part.w;
        }
        vec3 crowdSwing(vec3 v) {
          float a = crowdAngle();
          return vec3(v.x, cos(a) * v.y - sin(a) * v.z, sin(a) * v.y + cos(a) * v.z);
        }
        float crowdLegOffset() {
          ${catReactions ? "if (catReaction.x > 0.0) return 0.0;" : ""}
          if (part.x != 5.0 && part.x != 6.0) return 0.0;
          float a = crowdAngle();
          float low = 1e9;
          ${Array.from({ length: geo.solePts.length / 2 }, (_, i) => {
            const y = geo.solePts[i * 2 + 1]!;
            return `low = min(low, (${ANKLE_H} - part.z) * cos(a) + ${y.toFixed(9)});`;
          }).join("\n")}
          return -part.z - low + ${LOW_SWING_LIFT} * max(0.0, sin(phase) * sign(part.w));
        }
      `).replace("#include <color_vertex>", `#include <color_vertex>
        int slot = int(part.x);
        float hex = slot < 4 ? palette0[slot] : palette1[slot - 4];
        vec3 rgb = mod(floor(hex / vec3(65536.0, 256.0, 1.0)), 256.0) / 255.0;
        vColor.rgb *= mix(rgb / 12.92, pow((rgb + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), rgb));
      `).replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
        if (part.y == 7.0 && look.w < 0.0) objectNormal.xz *= -1.0;
        objectNormal = crowdSwing(objectNormal);
      `).replace("#include <begin_vertex>", `#include <begin_vertex>
        float tag = part.y;
        bool shown = tag <= 0.0 || (tag == 1.0 && look.x > 0.5) || (tag == 2.0 && look.y > 0.5)
          || (tag >= 3.0 && tag <= 5.0 && tag - 3.0 == look.z)
          || (tag == 6.0 && look.w == 1.0) || (tag == 7.0 && abs(look.w) == 2.0);
        if (tag == 2.0 && look.y == 1.0) transformed.y = ${TAIL_TOP} + (transformed.y - ${TAIL_TOP}) * 0.62;
        if (tag == 7.0 && look.w < 0.0) transformed.xz *= -1.0;
        float pivot = abs(part.z);
        ${catReactions ? `if (tag < 0.0 && catReaction.y > 0.0) pivot -= ${L_THIGH};` : ""}
        transformed.y -= pivot;
        transformed = crowdSwing(transformed);
        transformed.y += pivot;
        // Ground the flat sole and align its rigid leg's ankle; only the swing side lifts.
        transformed.y += crowdLegOffset();
        if (part.x == 6.0) transformed.z += crowdFootForward();
        ${catReactions ? `
          if (catReaction.y > 0.0 && part.x != 6.0) {
            if (tag < 0.0) {
              float shin = crowdKneeAngles().y;
              transformed.y += ${ANKLE_H} + ${L_SHIN} * cos(shin) - pivot;
              transformed.z += ${L_SHIN} * sin(shin);
            } else {
              transformed.y -= ${RUB_DROP} * catReaction.y;
              float lean = part.x == 5.0 ? 0.0 : clamp((transformed.y + ${RUB_DROP} * catReaction.y - ${HIPS_Y}) * 0.43, 0.0, 0.28);
              transformed.z += (lean - ${RUB_HIP_BACK}) * catReaction.y;
            }
          }
        ` : ""}
        if (!shown) transformed = vec3(0.0);
      `);
    };
    lowMesh = new THREE.InstancedMesh(merged, M.cloth, count);
    lowMesh.name = "crowd_low";
    lowMesh.frustumCulled = false;
    lowMesh.userData.gteki_role = "ambient_crowd";
    if (diagnostics) lowMesh.userData.instanceDataId = edgeAt;
    lowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    group.add(lowMesh);
  }

  for (const material of Object.values(M)) {
    const previous = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      previous.call(material, shader, renderer);
      shader.uniforms.uNearFade = nearFade;
      shader.vertexShader = shader.vertexShader
        .replace("void main() {", "attribute float openingFade;\nvarying float vOpeningFade;\nvoid main() {\nvOpeningFade = openingFade;");
      shader.fragmentShader = shader.fragmentShader
        .replace("void main() {", "uniform vec2 uNearFade;\nvarying float vOpeningFade;\nvoid main() {")
        .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
          if (vOpeningFade <= 1.0 && (uNearFade.y > uNearFade.x || vOpeningFade < 1.0)) {
            float crowdFade = vOpeningFade * (uNearFade.y > uNearFade.x ? smoothstep(uNearFade.x, uNearFade.y, length(vViewPosition)) : 1.0);
            float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
            if (ign >= crowdFade) discard;
          }`);
    };
    material.customProgramCacheKey = () => low && material === M.cloth
      ? (catReactions ? "crowd-near-fade-low-cat" : "crowd-near-fade-low") : "crowd-near-fade";
  }

  // GTAO draws the scene with one override material, which would ignore that discard and put the whole person
  // into its depth/normal buffers (a dark halo on the walls behind a faded pedestrian). Each high-tier part is
  // therefore drawn with this normal-material twin instead (`allowOverride = false` keeps GTAO's override off
  // it), carrying the same dither on the same nearFade uniform. `meshnormal` has no vViewPosition without
  // FLAT_SHADED, so the twin carries its own view-space varying. One twin for every part: one program, no
  // allocation per frame. Low tier has no GTAO.
  let normalTwin: THREE_NS.MeshNormalMaterial | undefined;
  if (!low) {
    normalTwin = new THREE.MeshNormalMaterial();
    normalTwin.blending = THREE.NoBlending;
    normalTwin.allowOverride = false;
    normalTwin.onBeforeCompile = (shader) => {
      shader.uniforms.uNearFade = nearFade;
      shader.vertexShader = shader.vertexShader
        .replace("void main() {", "attribute float openingFade;\nvarying float vOpeningFade;\nvoid main() {\nvOpeningFade = openingFade;")
        .replace("#include <common>", `varying vec3 vCrowdView;\n#include <common>`)
        .replace("#include <project_vertex>", `#include <project_vertex>\nvCrowdView = -mvPosition.xyz;`);
      shader.fragmentShader = shader.fragmentShader
        .replace("void main() {", "uniform vec2 uNearFade;\nvarying float vOpeningFade;\nvarying vec3 vCrowdView;\nvoid main() {")
        .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
          if (vOpeningFade <= 1.0 && (uNearFade.y > uNearFade.x || vOpeningFade < 1.0)) {
            float crowdFade = vOpeningFade * (uNearFade.y > uNearFade.x ? smoothstep(uNearFade.x, uNearFade.y, length(vCrowdView)) : 1.0);
            float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
            if (ign >= crowdFade) discard;
          }`);
    };
    normalTwin.customProgramCacheKey = () => "crowd-near-fade-normal";
    for (const part of parts) part.mesh.userData.gteki_gtao_twin = normalTwin;
  }

  const pos = new THREE.Vector3(), dir = new THREE.Vector3(), side = new THREE.Vector3();
  const catTargets = catReactions ? Array.from({ length: count }, () => new THREE.Vector3(Infinity, 0, 0)) : null;
  type PassingObstacle = { feet: THREE_NS.Vector3; cat: THREE_NS.Vector3 };
  const stagedByPath = new Map<Path, PassingObstacle[]>();
  const replyOffsets = catReactions ? new Float64Array(ambientCount) : null;
  const walkerPositions = Array.from({ length: count }, () => new THREE.Vector3(Infinity, 0, 0));
  const dressingDirections = dressing.map(() => new THREE.Vector3());
  const beforeMove = { ...agents[0]! };
  const walkOrder = agents.map((_, i) => i);
  let initialized = false;
  const catReactionSeconds = 2.70;
  let reaction: { index: number; cat: THREE_NS.Vector3; until: number; rub: boolean; feet: THREE_NS.Vector3 } | null = null;
  let along = 0; // horizontal distance from the edge start at the last sample()
  const q = new THREE.Quaternion(), base = new THREE.Matrix4();
  const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  const bodyScale = new THREE.Vector3();
  // Camera position as last rendered (onBeforeRender gives the camera without any API change);
  // pedestrians that would fill the lens are hidden instead of blocking the view.
  const cam = new THREE.Vector3(1e9, 0, 0);
  let cameraFocus: THREE_NS.Vector3 | null = null;
  let avatarPosition: THREE_NS.Vector3 | null = null;
  let openingZone: { camera: THREE_NS.Camera; floorY: number } | null = null;
  const openingFades = new Float32Array(count).fill(1);
  const focusFades = new Float32Array(count).fill(1);
  const renderFades = new Float32Array(count).fill(1);
  const openingHeld = new Uint8Array(count);
  let cameraSignFocus: { x: number; y: number; z: number; halfWidthX: number; halfWidthZ: number; halfHeight: number } | null = null;
  const projected = new THREE.Vector3();
  const focusSegment = new THREE.Vector3(), focusBody = new THREE.Vector3();
  const focusBounds = new THREE.Box3();
  const camForward = new THREE.Vector3(0, 0, -1), camHeading = new THREE.Vector3();
  const frustum = new THREE.Frustum(), viewProj = new THREE.Matrix4();
  let renders = 0;
  (lowMesh ?? P.torso.mesh).onBeforeRender = (_r, _s, camera) => {
    renders++;
    cam.setFromMatrixPosition(camera.matrixWorld);
    camHeading.setFromMatrixColumn(camera.matrixWorld, 2).negate(); // the camera looks down its local -Z
    camHeading.y = 0;
    if (camHeading.lengthSq() > 1e-8) camForward.copy(camHeading).normalize(); // straight down/up: keep the last heading
    frustum.setFromProjectionMatrix(viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  };
  // A fixed head-count spread over every verified passage is ~1 person per 30 m on phones. Instead,
  // people far from the camera and out of view step back in 6-40 m away on low tier, or 12-40 m
  // on high tier. Low tier prefers landings ahead of the camera and walks toward the camera
  // along the local path tangent, so a person beyond the top of the frame can walk into it.
  const FAR_M = 50, SPAWN_MIN_M = low ? 6 : 12, SPAWN_MAX_M = 40, MAX_MOVES_PER_FRAME = 2;
  // The camera's actual view volume, padded by a body-sized sphere (any aspect ratio or FOV).
  const body = new THREE.Sphere(new THREE.Vector3(), 1.2);
  // The pad grows ~7° with distance: the view used is the last rendered one, a frame behind a fast turn.
  const inView = (p: THREE_NS.Vector3) =>
    frustum.intersectsSphere(body.set(body.center.set(p.x, p.y + 0.9, p.z), 1.2 + 0.12 * p.distanceTo(cam)));
  function blocker(i: number, gap = WALKER_GAP_M, from?: THREE_NS.Vector3) {
    for (let j = 0; j < count; j++) {
      if (j === i) continue;
      const other = walkerPositions[j]!;
      if (Math.abs(pos.x - other.x) >= gap || Math.abs(pos.z - other.z) >= gap) continue;
      const distance = other.distanceToSquared(pos);
      if (distance < gap * gap && (!from || distance <= other.distanceToSquared(from))) return j;
    }
    return -1;
  }

  function movementBlocker(i: number, path: number, from: THREE_NS.Vector3) {
    if (pathGate[path]! >= 0) {
      for (let j = 0; j < ambientCount; j++) {
        if (j === i || agents[j]!.path !== path) continue;
        const other = walkerPositions[j]!;
        const distance = other.distanceToSquared(pos);
        if (distance < QUEUE_GAP_M ** 2 && distance <= other.distanceToSquared(from)) return j;
      }
    }
    return blocker(i, WALKER_GAP_M, from);
  }

  function relocate(i: number, a: Agent): boolean {
    for (let attempt = 0; attempt < (low ? 32 : 8); attempt++) {
      let r = rand() * total, k = 0;
      while (k < paths.length - 1 && r > paths[k]!.length) r -= paths[k++]!.length;
      // Ticket gates drain their queues. New passengers enter at the station's other ends.
      if (pathGate[k]! >= 0) continue;
      sample(paths[k]!, r);
      const dx = pos.x - cam.x, dy = pos.y + 1.1 - cam.y, dz = pos.z - cam.z;
      const d = Math.hypot(dx, dy, dz);
      if (d < SPAWN_MIN_M || d > SPAWN_MAX_M || Math.abs(dy) > 6 || inView(pos)) continue;
      const behind = dx * camForward.x + dz * camForward.z < 0;
      // Phone arrivals favour the view ahead, while still admitting walkers on rear passages.
      if (low && attempt < 24 && behind) continue;
      const towardCamera = -dir.x * dx - dir.z * dz;
      const forward = !low || Math.abs(towardCamera) < 1e-6 ? rand() < 0.5 : towardCamera > 0;
      sampleWalker(paths[k]!, a, r, null, 0, 0, k, forward);
      if (blocker(i, ARRIVAL_GAP_M) >= 0 || inView(pos) ||
          clearanceSq(pos, reaction, stagedByPath.get(paths[k]!)) < REPLY_CLEARANCE_M ** 2) continue;
      let locals = 0;
      for (let j = 0; j < ambientCount; j++) {
        if (j !== i && walkerPositions[j]!.distanceToSquared(pos) < 64) locals++;
      }
      if (locals >= (low && behind ? 3 : 7)) continue;
      a.forward = forward;
      a.path = k;
      a.s = Math.min(paths[k]!.length, r);
      a.hiddenUntil = renders;
      a.waiting = 0;
      setDest(a);
      return true;
    }
    return false;
  }
  const NEAR_CAM_M = 1.2;
  const up = new THREE.Vector3(0, 1, 0);

  function sample(p: Path, s: number) {
    let i = 1;
    while (i < p.cum.length - 1 && p.cum[i]! < s) i++;
    const t = Math.min(1, Math.max(0, (s - p.cum[i - 1]!) / Math.max(1e-6, p.cum[i]! - p.cum[i - 1]!)));
    pos.lerpVectors(p.pts[i - 1]!, p.pts[i]!, t);
    along = p.hcum[i - 1]! + t * (p.hcum[i]! - p.hcum[i - 1]!);
    dir.subVectors(p.pts[i]!, p.pts[i - 1]!).setY(0).normalize();
  }

  function sampleWalker(p: Path, a: Agent, s: number, obstacle: PassingObstacle | null, lastOffset: number, dt: number,
    pathIndex = a.path, forward = a.forward) {
    sample(p, s);
    if (!forward) dir.negate();
    side.crossVectors(dir, up);
    let off = -0.3 + a.offset * 0.4;
    const gateHere = pathGate[pathIndex]!;
    if (gateHere >= 0 && (forward ? p.to : p.from) === gateLines[gateHere]!.id) {
      off *= Math.max(0, Math.min(1, (forward ? p.length - s : s) / 6));
    }
    let min = 0, max = 0;
    if (p.lane?.left.length) {
      // Lane bounds use horizontal distance, and leave room for shoulders.
      const k = Math.min(p.lane.left.length - 1, Math.floor(along / p.lane.stepM));
      const left = Math.max(0, p.lane.left[k]! - 0.2);
      const right = Math.max(0, p.lane.right[k]! - 0.2);
      min = forward ? -left : -right;
      max = forward ? right : left;
    }
    off = clamp(off, min, max);
    let desired = off;
    for (const staged of stagedByPath.get(p) ?? []) desired = bypassOffset(staged, desired, min, max);
    const shift = obstacle ? bypassOffset(obstacle, desired, min, max) - off : desired !== off ? desired - off
      : Math.sign(lastOffset) * Math.max(0, Math.abs(lastOffset) - dt * 1.15);
    const placed = clamp(off + shift, min, max);
    pos.addScaledVector(side, placed);
    return placed - off;
  }

  function bypassOffset(obstacle: PassingObstacle, offset: number, min: number, max: number) {
    if (Math.abs(pos.y - obstacle.feet.y) >= 0.7) return offset;
    const ax = obstacle.feet.x - pos.x, az = obstacle.feet.z - pos.z;
    const bx = obstacle.cat.x - pos.x, bz = obstacle.cat.z - pos.z;
    const aheadA = ax * dir.x + az * dir.z, aheadB = bx * dir.x + bz * dir.z;
    const acrossA = ax * side.x + az * side.z, acrossB = bx * side.x + bz * side.z;
    const ahead = Math.max(0, Math.min(aheadA, aheadB), -Math.max(aheadA, aheadB));
    // Stay on one side of the whole pair as the walker advances along the lane.
    const left = Math.min(acrossA, acrossB) - 0.76;
    const right = Math.max(acrossA, acrossB) + 0.76;
    if (offset <= left || offset >= right) return offset;
    const bypass = left >= min && (right > max || offset - left <= right - offset) ? left : right <= max ? right
      : min - left < right - max ? min : max;
    return lerp(offset, bypass, 1 - smoothstep(0.72, 1.95, ahead));
  }

  function replyDistanceSq(walker: THREE_NS.Vector3, feet: THREE_NS.Vector3, cat: THREE_NS.Vector3) {
    const x = cat.x - feet.x, z = cat.z - feet.z;
    const dx = walker.x - feet.x, dz = walker.z - feet.z;
    const lengthSq = x * x + z * z;
    const t = lengthSq ? clamp((dx * x + dz * z) / lengthSq, 0, 1) : 0;
    return Math.abs(walker.y - lerp(feet.y, cat.y, t)) < 0.7 ? (dx - t * x) ** 2 + (dz - t * z) ** 2 : Infinity;
  }

  function clearanceSq(walker: THREE_NS.Vector3, reply: PassingObstacle | null, staged?: PassingObstacle[]) {
    let clearance = reply ? replyDistanceSq(walker, reply.feet, reply.cat) : Infinity;
    for (const person of staged ?? []) clearance = Math.min(clearance, replyDistanceSq(walker, person.feet, person.cat));
    return clearance;
  }

  /* ---------------- pose: chained pivot matrices per person ---------------- */
  const eul = new THREE.Euler(), qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), qc = new THREE.Quaternion();
  const vp = new THREE.Vector3(), vs = new THREE.Vector3(1, 1, 1), vsc = new THREE.Vector3(), axisX = new THREE.Vector3(1, 0, 0);
  const mHipsL = new THREE.Matrix4(), mHips = new THREE.Matrix4(), mHipsInv = new THREE.Matrix4(), mChest = new THREE.Matrix4(), mHead = new THREE.Matrix4();
  const mT = new THREE.Matrix4(), mA = new THREE.Matrix4(), mB = new THREE.Matrix4(), mC = new THREE.Matrix4();
  const ftL: FootSample = { f: 0, lift: 0, pitch: 0 }, ftR: FootSample = { f: 0, lift: 0, pitch: 0 };
  const gnd = { dy: 0, dz: 0 };
  const d3 = new THREE.Vector3(), u3 = new THREE.Vector3(), n3 = new THREE.Vector3(), t3 = new THREE.Vector3();
  const xAx = new THREE.Vector3(), yAx = new THREE.Vector3(), zAx = new THREE.Vector3();
  let clock = 0;

  /** local = translation * rotation (YXZ euler), written into out. */
  const loc = (out: THREE_NS.Matrix4, x: number, y: number, z: number, rx: number, ry: number, rz: number) => {
    eul.set(rx, ry, rz, "YXZ");
    return out.makeRotationFromEuler(eul).setPosition(x, y, z);
  };
  const put = (part: Part, i: number, side: number, m: THREE_NS.Matrix4) => {
    const who = part.slots ? part.slots[i]! : i;
    if (who >= 0) part.mesh.setMatrixAt(who * part.per + side, m);
  };
  const hide = (i: number) => {
    shadows?.setMatrixAt(i, hidden);
    if (lowMesh) { lowMesh.setMatrixAt(i, hidden); return; }
    for (const part of parts) {
      if (part.per === 2) { put(part, i, 0, hidden); put(part, i, 1, hidden); } else put(part, i, 0, hidden);
    }
  };

  /** Two-bone leg to an ankle target given in the pelvis frame; writes the thigh quaternion and the knee flexion. */
  function legIK(s: number, tx: number, ty: number, tz: number, qThigh: THREE_NS.Quaternion): number {
    d3.set(tx - s * THIGH_X, ty - THIGH_DY, tz);
    const len = clamp(d3.length(), Math.abs(L_THIGH - L_SHIN) + 0.02, (L_THIGH + L_SHIN) * 0.994);
    u3.copy(d3).normalize();
    const cosKnee = (L_THIGH * L_THIGH + L_SHIN * L_SHIN - len * len) / (2 * L_THIGH * L_SHIN);
    const flex = Math.PI - Math.acos(clamp(cosKnee, -1, 1));
    const cosA = (L_THIGH * L_THIGH + len * len - L_SHIN * L_SHIN) / (2 * L_THIGH * len);
    const ang = Math.acos(clamp(cosA, -1, 1));
    // the knee points forward (a little outward); the bend plane holds the hip-ankle line and that direction
    const fwd = n3.set(s * 0.1, 0, 1).normalize();
    const fx = fwd.x, fy = fwd.y, fz = fwd.z;
    n3.addScaledVector(u3, -n3.dot(u3)).normalize();
    t3.copy(u3).multiplyScalar(Math.cos(ang)).addScaledVector(n3, Math.sin(ang));
    yAx.copy(t3).negate();
    xAx.set(yAx.y * fz - yAx.z * fy, yAx.z * fx - yAx.x * fz, yAx.x * fy - yAx.y * fx);
    if (xAx.lengthSq() < 1e-8) xAx.set(1, 0, 0);
    xAx.normalize();
    zAx.crossVectors(xAx, yAx);
    mC.makeBasis(xAx, yAx, zAx);
    qThigh.setFromRotationMatrix(mC);
    return flex;
  }

  const qThigh = new THREE.Quaternion(), qKnee = new THREE.Quaternion(), qFoot = new THREE.Quaternion(), qHipsL = new THREE.Quaternion();

  function pose(i: number, a: Agent, L: Look, bodyBase: THREE_NS.Matrix4, paused: boolean, glanceDown: number, crouch: number) {
    const cyc = a.phase / TAU, ph = cyc - Math.floor(cyc);
    const standing = paused || a.speed === 0;
    if (standing) {
      ftL.f = ftL.lift = ftL.pitch = 0;
      ftR.f = ftR.lift = ftR.pitch = 0;
    } else {
      sampleFoot(ph, L.stride, ftL);
      sampleFoot(ph + 0.5, L.stride, ftR);
    }
    const F = (L.stride * BETA) / 2;
    const fl = ftL.f / F, fr = ftR.f / F; // fore-aft fraction of each foot, ~ -1 (back) .. 1 (front)
    const stanceSide = standing ? 0 : Math.cos(TAU * (ph - BETA / 2)); // +1 over the left (+X) foot, -1 over the right
    const bob = Math.cos(2 * TAU * (ph - BETA / 2)); // pelvis rises over each stance foot

    // pelvis: bob, sway towards the stance foot, roll, counter-rotating yaw
    const hipsY = standing ? ANKLE_H - THIGH_DY + (L_THIGH + L_SHIN) * 0.992 : 0.918 + 0.026 * bob - L.stoop * 0.12;
    loc(mHipsL, 0.012 * stanceSide, hipsY - RUB_DROP * crouch, -RUB_HIP_BACK * crouch, 0.02, -0.075 * fl, 0.035 * stanceSide);
    mHips.multiplyMatrices(bodyBase, mHipsL);
    mHipsInv.copy(mHipsL).invert();
    qHipsL.setFromRotationMatrix(mHipsL);

    // chest: lean, counter-twist, counter-roll
    loc(mT, 0, CHEST_DY, 0, 0.03 + L.stoop + 0.30 * crouch, 0.11 * fl, -0.5 * 0.035 * stanceSide);
    mChest.multiplyMatrices(mHips, mT);
    // head: stabilised against the trunk, a slow look-around, optional phone-down tilt
    const gaze = Math.sin(clock * L.glanceRate * TAU + L.glance);
    loc(mT, 0, HEAD_PIVOT_DY, 0, -(0.03 + L.stoop) * 0.7 + L.headPitch + glanceDown, -0.11 * fl * 0.5 + 0.28 * gaze, 0.015 * stanceSide);
    mT.scale(vsc.setScalar(HEAD_SCALE));
    mHead.multiplyMatrices(mChest, mT);

    put(P.torso, i, 0, mChest);
    put(P.shirt, i, 0, mChest);
    put(P.head, i, 0, mHead);
    for (const h of hairParts) put(h, i, 0, mHead);
    if (L.carry === "backpack") put(P.backpack, i, 0, mChest);
    else if (L.carry === "shoulderBag") {
      if (L.bagSide > 0) put(P.shoulderBag, i, 0, mChest);
      else put(P.shoulderBag, i, 0, mA.multiplyMatrices(mChest, mB.makeRotationY(Math.PI)));
    }
    // arms: counter-swing to the same-side leg, elbow flexes more as the hand comes forward
    for (let sd = 0; sd < 2; sd++) {
      const s = sd === 0 ? 1 : -1; // +X is the person's left
      const fs = sd === 0 ? fl : fr;
      const bagArm = L.carry === "shoulderBag" && L.bagSide === s;
      const amp = bagArm ? 0.08 : 0.42;
      const abduct = bagArm ? 0.05 : 0.035 + 0.015 * Math.abs(fs); // sideways angle: arms hang close to the body (<= 3 deg)
      const fwd = -fs * amp + 0.07;
      const fwdN = bagArm ? 0.3 : clamp(0.5 - 0.5 * fs, 0, 1);
      const reach = s === -1 ? crouch : 0;
      eul.set(-fwd - (bagArm ? 0.05 : 0) - 0.58 * reach, 0, s * abduct, "XZY");
      mT.makeRotationFromEuler(eul).setPosition(s * SHOULDER_X, SHOULDER_DY, 0);
      mA.multiplyMatrices(mChest, mT); // upper arm
      put(P.upperArm, i, sd, mA);
      loc(mT, 0, -L_UPPER_ARM, 0, -(0.2 + 0.24 * fwdN + (bagArm ? 0.18 : 0)) * (1 - reach), 0, 0);
      mB.multiplyMatrices(mA, mT); // forearm
      put(P.foreArm, i, sd, mB);
      loc(mT, 0, -L_FOREARM, 0, -0.1, 0, 0);
      put(P.hand, i, sd, mC.multiplyMatrices(mB, mT));
    }

    // legs: foot trajectory -> two-bone IK -> thigh / shin / foot matrices
    for (let sd = 0; sd < 2; sd++) {
      const s = sd === 0 ? 1 : -1;
      const ft = sd === 0 ? ftL : ftR;
      pivotOffset(ft.pitch, geo.solePts, gnd);
      vp.set(s * 0.095, ANKLE_H + gnd.dy + ft.lift, ft.f + gnd.dz).applyMatrix4(mHipsInv);
      const flex = legIK(s, vp.x, vp.y, vp.z, qThigh);
      qKnee.setFromAxisAngle(axisX, flex);
      // foot orientation in the body frame: toe-out yaw * pitch; expressed relative to the shin
      eul.set(-ft.pitch, s * 0.1, 0, "YXZ");
      qb.setFromEuler(eul);
      qa.copy(qHipsL).multiply(qThigh).multiply(qKnee).invert();
      qFoot.multiplyQuaternions(qa, qb);
      mT.compose(vp.set(s * THIGH_X, THIGH_DY, 0), qThigh, vs);
      mA.multiplyMatrices(mHips, mT); // thigh
      put(P.thigh, i, sd, mA);
      if (L.tail > 0) {
        // long coat / skirt tube follows most of the thigh swing; skirts are shorter
        const k = L.tail === 2 ? 1 : 0.62;
        qa.identity().slerp(qThigh, 0.8);
        mT.compose(vp.set(s * THIGH_X, THIGH_DY + (TAIL_TOP - HIPS_Y - THIGH_DY) * (1 - k), 0), qa, vsc.set(1, k, 1));
        put(P.skirt, i, sd, mC.multiplyMatrices(mHips, mT));
      }
      mT.compose(vp.set(0, -L_THIGH, 0), qKnee, vs);
      mB.multiplyMatrices(mA, mT); // shin
      put(P.shin, i, sd, mB);
      qc.copy(qFoot);
      mT.compose(vp.set(0, -L_SHIN, 0), qc, vs);
      put(P.shoe, i, sd, mC.multiplyMatrices(mB, mT));
    }
  }

  let nearby = 0;
  // Gate line membership this frame (reused; no per-frame objects). lineOf: gate index or -1.
  const lineOf = new Int32Array(agents.length).fill(-1);
  const lineLead = new Uint8Array(agents.length);
  const lineLimit = new Float64Array(agents.length);
  let queued = 0;

  function collectGateLines() {
    for (const gl of gateLines) { gl.agents.length = 0; gl.rems.length = 0; }
    lineOf.fill(-1);
    for (let i = 0; i < agents.length; i++) {
      const a = agents[i]!;
      if (walkerPositions[i]!.x === Infinity || a.through || a.dest === null) continue;
      const gi = gateIndex.get(a.dest);
      if (gi === undefined) continue;
      const gl = gateLines[gi]!;
      const p = paths[a.path]!;
      if (a.path !== gl.path) continue;
      if (!(a.forward ? p.to === gl.id : p.from === gl.id)) continue;
      const rem = a.forward ? p.length - a.s : a.s;
      gl.agents.push(0);
      gl.rems.push(0);
      let k = gl.agents.length - 1;
      while (k > 0 && gl.rems[k - 1]! > rem) { gl.rems[k] = gl.rems[k - 1]!; gl.agents[k] = gl.agents[k - 1]!; k--; }
      gl.agents[k] = i;
      gl.rems[k] = rem;
    }
    for (let g = 0; g < gateLines.length; g++) {
      const gl = gateLines[g]!;
      for (let k = 0; k < gl.agents.length; k++) {
        const i = gl.agents[k]!;
        lineOf[i] = g;
        lineLead[i] = k === 0 ? 1 : 0;
        lineLimit[i] = k === 0 ? QUEUE_STOP_M : queueLimit(gl.rems[k - 1]!, QUEUE_GAP_M);
      }
    }
  }

  function placeWalker(i: number, a: Agent) {
    const offset = a.offset;
    const place = (path: number, s: number, gap: number) => {
      const p = paths[path]!;
      for (const lateral of [0, -0.2, 0.2, -0.6, 0.6, -1.3, 1.3, -2.5, 2.5, -4, 4]) {
        a.offset = offset + lateral;
        sampleWalker(p, a, s, null, 0, 0, path);
        if (blocker(i, gap) >= 0) continue;
        if (a.path !== path) {
          a.path = path;
          setDest(a);
        }
        a.s = s;
        walkerPositions[i]!.copy(pos);
        return true;
      }
      return false;
    };
    const spread = Math.max(WALKER_GAP_M, Math.min(16, total / ambientCount / 4));
    if (place(a.path, a.s, pathGate[a.path]! >= 0 ? Math.max(spread, QUEUE_GAP_M) : spread)) return;
    const p = paths[a.path]!;
    for (let d = spread / 2; d < p.length; d += spread / 2) {
      if (a.s + d <= p.length && place(a.path, a.s + d, spread)) return;
      if (a.s - d >= 0 && place(a.path, a.s - d, spread)) return;
    }
    for (let j = 0; j < paths.length; j++) {
      const path = (a.path + j) % paths.length;
      for (let s = 0; s < paths[path]!.length; s += 0.25) {
        if (place(path, s, WALKER_GAP_M)) return;
      }
    }
    // The graph can start full. Admit this walker at its entrance once space opens up.
    a.offset = offset;
  }

  function admitWalker(i: number, a: Agent) {
    const p = paths[a.path]!;
    const s = a.forward ? 0 : p.length;
    sampleWalker(p, a, s, null, 0, 0);
    if (blocker(i, ARRIVAL_GAP_M) >= 0 || cam.x < 1e8 && inView(pos)) return;
    a.s = s;
    a.hiddenUntil = renders;
    walkerPositions[i]!.copy(pos);
  }

  function update(dt: number, elapsed: number, nearCamera = cam) {
    let near = 0, moves = 0;
    let signMinX = Infinity, signMaxX = -Infinity, signMinY = Infinity, signMaxY = -Infinity;
    const sign = cameraSignFocus;
    const softenFocus = !openingZone && !sign;
    const focusDepthSq = softenFocus && avatarPosition ? avatarPosition.distanceToSquared(cam) : Infinity;
    if (sign) for (let x = -1; x <= 1; x += 2) for (let y = -1; y <= 1; y += 2) {
      projected.set(sign.x + x * sign.halfWidthX, sign.y + y * sign.halfHeight, sign.z + x * sign.halfWidthZ).applyMatrix4(viewProj);
      signMinX = Math.min(signMinX, projected.x); signMaxX = Math.max(signMaxX, projected.x);
      signMinY = Math.min(signMinY, projected.y); signMaxY = Math.max(signMaxY, projected.y);
    }
    const hideRadius = Math.max(NEAR_CAM_M, nearFade.value.x);
    clock += dt;
    if (reaction && clock >= reaction.until) reaction = null;
    for (let i = 0; i < dressing.length; i++) {
      const feet = walkerPositions[ambientCount + i]!;
      if (!dressing[i]!.sample(elapsed, feet, dressingDirections[i]!)) feet.x = Infinity;
    }
    for (let i = 0; i < ambientCount; i++) {
      if (walkerPositions[i]!.x !== Infinity) continue;
      if (!initialized) placeWalker(i, agents[i]!);
      else if (dt > 0) admitWalker(i, agents[i]!);
    }
    initialized = true;
    if (singleFile) {
      const direction = agents[0]!.forward ? -1 : 1;
      walkOrder.sort((i, j) => direction * (agents[i]!.s - agents[j]!.s));
    }
    collectGateLines();
    queued = 0;
    for (const i of walkOrder) {
      const a = agents[i]!;
      const person = dressing[i - ambientCount];
      const target = catTargets?.[i];
      if (target) target.x = Infinity;
      const answer = reaction?.index === i ? reaction : null;
      const paused = answer !== null;
      const obstacle = !answer && !person ? reaction : null;
      const lastOffset = replyOffsets?.[i] ?? 0;
      const previous = walkerPositions[i]!;
      if (previous.x === Infinity) {
        hide(i);
        continue;
      }
      let relocated = false;
      if (!answer && !person && moves < MAX_MOVES_PER_FRAME && cam.x < 1e8) {
        sample(paths[a.path]!, a.s);
        const dx = pos.x - cam.x, dy = pos.y + 1.1 - cam.y, dz = pos.z - cam.z;
        const d = Math.hypot(dx, dy, dz);
        if ((d > FAR_M || a.waiting > 2 && lineOf[i]! < 0) && !inView(pos) && relocate(i, a)) {
          moves++;
          relocated = true;
          previous.copy(pos);
          lineOf[i] = -1; // its line membership was collected for the path it just left
        }
      }
      let p = paths[a.path]!;
      const L = looks[i]!;
      // Walk by the distance actually walked: a queued person stands still, and a stand-holding
      // person's feet keep their phase instead of skating.
      const step = person || paused ? 0 : a.speed * dt;
      const gi = lineOf[i]!;
      Object.assign(beforeMove, a);
      let move = step;
      if (gi >= 0) {
        const rem = a.forward ? p.length - a.s : a.s;
        if (rem - step < lineLimit[i]!) move = Math.max(0, rem - lineLimit[i]!);
      }
      const staged = stagedByPath.get(p);
      if ((obstacle || staged) && move > 0) {
        const next = a.s + (a.forward ? move : -move);
        sampleWalker(p, a, next, obstacle, lastOffset, dt);
        const nextDistance = clearanceSq(pos, obstacle, staged);
        if (nextDistance < REPLY_CLEARANCE_M ** 2) {
          sampleWalker(p, a, a.s, obstacle, lastOffset, dt);
          if (nextDistance <= clearanceSq(pos, obstacle, staged)) move = 0;
        }
      }
      a.s += (a.forward ? 1 : -1) * move;
      const crossedEnd = a.s > p.length || a.s < 0;
      if (crossedEnd && singleFile) {
        previous.x = Infinity;
        admitWalker(i, a);
        if (previous.x === Infinity) {
          hide(i);
          continue;
        }
      } else if (crossedEnd) {
        const node = a.s > p.length ? p.to : p.from;
        const other = p.from === node ? p.to : p.from;
        const options = (byNode.get(node) ?? []).filter((j) => j !== a.path);
        // The walking stream is drawn exactly as before (only when there is a choice to make).
        const draw = options.length ? Math.floor(rand() * options.length) : -1;
        let next = draw >= 0 ? options[draw]! : a.path;
        const wanted = a.dest === null ? undefined : table.row(a.dest)?.next.get(node);
        if (wanted !== undefined) next = wanted;
        const atGate = pathGate[next]!;
        if (wanted !== undefined && next !== a.path && atGate >= 0 && gateLines[atGate]!.agents.length >= QUEUE_MAX) {
          // The line at this gate is full: choose another destination, never this gate.
          const gateId = gateLines[atGate]!.id;
          a.dest = pickDestination(table, node, other, gates, preset.toGate, tr, [gateId]);
          a.hold = 0;
          a.through = false;
          const again = a.dest === null ? undefined : table.row(a.dest)?.next.get(node);
          next = again ?? (draw >= 0 ? options[draw]! : a.path);
        }
        if (next === a.path && (patrol || !deadEnds.length)) {
          a.forward = !a.forward;
          a.s = Math.min(p.length, Math.max(0, a.s));
          setDest(a);
        } else if (next === a.path) {
          // Dead end = an exit stair top: this person leaves; someone else enters at another exit,
          // one out of view. With every exit in view, they turn back instead.
          let enter: (typeof deadEnds)[number] | null = null;
          const start = Math.floor(rand() * entrances.length);
          for (let attempt = 0; attempt < entrances.length && !enter; attempt++) {
            const e = entrances[(start + attempt) % entrances.length]!;
            const q = paths[e.path]!;
            sampleWalker(q, a, e.forward ? 0 : q.length, null, 0, 0, e.path, e.forward);
            if ((cam.x > 1e8 || !inView(pos)) && blocker(i, ARRIVAL_GAP_M) < 0 &&
                clearanceSq(pos, obstacle, stagedByPath.get(q)) >= REPLY_CLEARANCE_M ** 2) enter = e;
          }
          if (enter) {
            a.path = enter.path;
            p = paths[enter.path]!;
            a.forward = enter.forward;
            a.s = a.forward ? 0 : p.length;
            a.hiddenUntil = renders;
            setDest(a);
          } else {
            a.forward = !a.forward;
            a.s = Math.min(p.length, Math.max(0, a.s));
            setDest(a);
          }
        } else {
          a.path = next;
          p = paths[next]!;
          a.forward = p.from === node;
          a.s = a.forward ? 0 : p.length;
        }
      }
      if (person) {
        pos.copy(previous);
        dir.copy(dressingDirections[i - ambientCount]!);
        a.phase = elapsed * person.speed * TAU / (L.stride * L.sw);
      } else if (answer) {
        sample(p, a.s);
        if (!a.forward) dir.negate();
        pos.copy(answer.feet);
      } else {
        let shift = sampleWalker(p, a, a.s, obstacle, relocated ? 0 : lastOffset, dt);
        // Ease changes in world space: both the reply bypass and path joins can move the lane sideways.
        if (catReactions && low && a.hiddenUntil < 0) {
          const distance = previous.distanceTo(pos);
          const maxStep = 5.4 * dt;
          if (distance > maxStep) pos.lerp(previous, 1 - maxStep / distance);
        }
        let otherIndex = movementBlocker(i, a.path, previous);
        if (otherIndex >= 0 && move > 0 && a.path === beforeMove.path && a.forward === beforeMove.forward && p.lane) {
          // Try a small step across the lane before stopping or yielding the passage.
          const offset = a.offset;
          const stagedHere = stagedByPath.get(p);
          for (const direction of [-1, 1]) {
            a.offset = offset + direction * dt * 7.5;
            const sidestep = sampleWalker(p, a, a.s, obstacle, lastOffset, dt);
            if (movementBlocker(i, a.path, previous) >= 0 ||
                clearanceSq(pos, obstacle, stagedHere) < REPLY_CLEARANCE_M ** 2) continue;
            shift = sidestep;
            otherIndex = -1;
            break;
          }
          if (otherIndex >= 0) a.offset = offset;
        }
        if (otherIndex >= 0) {
          Object.assign(a, beforeMove);
          p = paths[a.path]!;
          sampleWalker(p, a, a.s, obstacle, lastOffset, dt);
          pos.copy(previous);
          move = 0;
          a.waiting += dt;
          const other = agents[otherIndex]!;
          const headOn = otherIndex < ambientCount && other.path === a.path && other.forward !== a.forward;
          // Follow same-direction traffic; if a narrow path is blocked, turn back and give way.
          const otherInQueue = lineOf[otherIndex]! >= 0;
          const shouldTurn = headOn ? otherInQueue || i > otherIndex || other.waiting > 0
            : other.path !== a.path && a.waiting >= 0.3 + (i % 7) * 0.1;
          const stalled = a.waiting >= 0.75 && !gateIndex.has(a.dest ?? "");
          if (gi < 0 && (shouldTurn || stalled) && step > 0) {
            const previousHeading = Math.atan2(dir.x, dir.z);
            a.forward = !a.forward;
            a.offset = 1.5 - a.offset; // keep the same side of the path when turning around
            const back = a.s + (a.forward ? step : -step);
            shift = sampleWalker(p, a, back, obstacle, lastOffset, dt);
            if (back >= 0 && back <= p.length && movementBlocker(i, a.path, previous) < 0 &&
                clearanceSq(pos, obstacle, stagedByPath.get(p)) >= REPLY_CLEARANCE_M ** 2) {
              a.s = back;
              move = step;
              if (replyOffsets) replyOffsets[i] = shift;
              a.waiting = 0;
              a.turnHeading ??= previousHeading;
              setDest(a);
            } else {
              // Stay facing the route if there is no room to retreat. The other walker can yield.
              a.forward = beforeMove.forward;
              a.offset = beforeMove.offset;
              dir.negate();
              pos.copy(previous);
            }
          }
        } else {
          if (replyOffsets) replyOffsets[i] = shift;
          a.waiting = 0;
        }
        a.phase += (move * TAU) / (L.stride * L.sw);
        a.bobPhase += (move * TAU) / 1.45;
        if (gi >= 0 && a.path === beforeMove.path && a.forward === beforeMove.forward && lineLead[i]) {
          const rem = a.forward ? p.length - a.s : a.s;
          if (rem <= QUEUE_STOP_M + 1e-6) {
            a.hold += dt;
            if (a.hold >= GATE_HOLD_S) { a.hold = 0; a.through = true; }
          } else a.hold = 0;
        }
        if (move <= 1e-9 && (a.waiting > 0 || gi >= 0 && !a.through)) {
          const d = plantedPhase(a.phase) - a.phase;
          a.phase += Math.sign(d) * Math.min(Math.abs(d), ((Math.PI / 2) / PLANT_EASE_S) * dt);
          if (gi >= 0) queued++;
        }
      }
      if (!person) previous.copy(pos);
      let heading = Math.atan2(dir.x, dir.z);
      if (a.turnHeading !== undefined) {
        const delta = heading - a.turnHeading;
        const turn = Math.atan2(Math.sin(delta), Math.cos(delta));
        if (Math.abs(turn) <= TAU * dt) {
          a.turnHeading = undefined;
        } else {
          heading = a.turnHeading += Math.sign(turn) * TAU * dt;
        }
      }
      let glanceDown = 0;
      let crouch = 0;
      if (answer) {
        const remaining = answer.until - clock;
        const elapsedReply = catReactionSeconds - remaining;
        const weight = Math.min(1, elapsedReply / 0.32, remaining / 0.42);
        const turn = Math.atan2(answer.cat.x - pos.x, answer.cat.z - pos.z) - heading;
        const bodyTurn = answer.rub ? weight : Math.min(1, elapsedReply / 0.55, remaining / 0.42);
        heading += Math.atan2(Math.sin(turn), Math.cos(turn)) * bodyTurn;
        const nod = Math.sin(Math.PI * clamp((elapsedReply - 0.34) / 0.55, 0, 1));
        glanceDown = (answer.rub ? 0.84 : 0.64 + 0.32 * nod) * weight;
        crouch = answer.rub ? weight : 0;
      }
      q.setFromAxisAngle(up, heading);
      base.compose(pos, q, bodyScale.set(L.sw, L.sh, L.sw)); // rendered pose: the feet stand on the true floor
      // Visibility and proximity decisions keep the earlier build's small vertical bob so who gets hidden
      // near the camera (and who counts as nearby) is unchanged; the pose above does not use it.
      const floorY = pos.y;
      pos.y += Math.abs(Math.cos(a.bobPhase)) * 0.025;
      const dx = pos.x - cam.x, dz = pos.z - cam.z, dy = pos.y + 1.1 - cam.y;
      // Simulation can step several times between renders. Near hiding follows the simulation pose.
      const nearDistanceSq = nearCamera.distanceToSquared(focusBody.set(pos.x, pos.y + 1.1, pos.z));
      if (dx * dx + dz * dz + dy * dy < 64) near++;
      // Someone who just moved stays hidden until a frame rendered after the move shows the spot out
      // of view: a turn of any speed between the move and the next frame never shows the jump.
      let shown = true;
      if (a.hiddenUntil >= 0) {
        if (renders > a.hiddenUntil && !inView(pos)) a.hiddenUntil = -1;
        else shown = false;
      }
      pos.y = floorY;
      // A reply can start with a walker already inside the clearance, especially in a narrow lane.
      // Keep it off screen until its walking path has cleared the pair.
      const insideReply = (obstacle || staged) && clearanceSq(pos, obstacle, staged) < REPLY_CLEARANCE_M ** 2;
      let blocksFocus = false;
      if (cameraFocus && !answer) {
        focusBody.set(pos.x, floorY + 0.9, pos.z).sub(cam);
        // A guide can aim beyond the cat, where a commuter cannot occlude it.
        if (focusBody.lengthSq() < focusDepthSq) {
          focusSegment.copy(cameraFocus).sub(cam);
          const lengthSq = focusSegment.lengthSq();
          const t = lengthSq > 0 ? focusBody.dot(focusSegment) / lengthSq : -1;
          blocksFocus = t >= 0 && t <= 1 && focusBody.addScaledVector(focusSegment, -t).lengthSq() <= 0.45 * 0.45;
        }
      }
      // A leg or shoe can cross the target even when the body's centre is behind it.
      focusBounds.min.set(pos.x - 0.65 * L.sw, floorY, pos.z - 0.65 * L.sw);
      focusBounds.max.set(pos.x + 0.65 * L.sw, floorY + 1.95 * L.sh, pos.z + 0.65 * L.sw);
      if (!answer && !blocksFocus && sign && focusBounds.distanceToPoint(cam) ** 2 < focusSegment.set(sign.x, sign.y, sign.z).distanceToSquared(cam)) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (let x = -1; x <= 1; x += 2) for (let y = 0; y <= 1; y++) for (let z = -1; z <= 1; z += 2) {
          projected.set(pos.x + x * 0.65 * L.sw, floorY + y * 1.95 * L.sh, pos.z + z * 0.65 * L.sw).applyMatrix4(viewProj);
          minX = Math.min(minX, projected.x); maxX = Math.max(maxX, projected.x);
          minY = Math.min(minY, projected.y); maxY = Math.max(maxY, projected.y);
        }
        blocksFocus = minX <= signMaxX && maxX >= signMinX && minY <= signMaxY && maxY >= signMinY;
      }
      let excluded = false;
      if (openingZone) {
        focusBody.set(pos.x, floorY + 0.9 * L.sh, pos.z);
        const distanceSq = focusBody.distanceToSquared(cam);
        excluded = distanceSq < 25
          || (distanceSq < 64 && floorY < openingZone.floorY && inView(pos));
        if (!excluded && cameraFocus) {
          focusSegment.copy(cameraFocus).sub(cam);
          const length = focusSegment.length();
          if (length > 0) {
            focusSegment.multiplyScalar((length + 1) / length);
            focusBody.sub(cam);
            const t = clamp(focusBody.dot(focusSegment) / focusSegment.lengthSq(), 0, 1);
            excluded = focusBody.addScaledVector(focusSegment, -t).lengthSq() <= 0.6 * 0.6;
          }
        }
      }
      if (openingHeld[i]) {
        focusBody.set(pos.x, floorY + 0.9 * L.sh, pos.z);
        if (!avatarPosition || focusBody.distanceToSquared(avatarPosition) < 9) excluded = true;
        else openingHeld[i] = 0;
      }
      // The opening hold keeps its half-second return. A moving focus line fades over 0.2 s
      // in either direction so a single update across a commuter cannot erase their body.
      // Staged people remain opaque and leave the view outright if they get too close or cross the cat.
      if (person && (excluded || blocksFocus || nearDistanceSq < (nearFade.value.y + 1.2) ** 2)) {
        hide(i);
        continue;
      }
      const openingFade = excluded ? 0 : Math.min(1, openingFades[i]! + dt / 0.5);
      const focusFade = !person && softenFocus ? clamp(focusFades[i]! + (blocksFocus ? -dt : dt) / 0.2, 0, 1) : 1;
      const fade = Math.min(openingFade, focusFade);
      // A value above one keeps the answering commuter solid through the near-camera dither.
      const renderFade = answer && !excluded ? 2 : Math.fround(fade);
      if (renderFade !== renderFades[i]) {
        renderFades[i] = renderFade;
        if (lowMesh) {
          const attr = lowMesh.geometry.getAttribute("openingFade") as THREE_NS.InstancedBufferAttribute;
          attr.setX(i, renderFade); attr.needsUpdate = true;
        } else for (const part of parts) {
          const who = part.slots ? part.slots[i]! : i;
          if (who < 0) continue;
          const attr = part.mesh.geometry.getAttribute("openingFade") as THREE_NS.InstancedBufferAttribute;
          attr.setX(who, renderFade); attr.needsUpdate = true;
        }
      }
      openingFades[i] = openingFade;
      focusFades[i] = focusFade;
      const hideFocus = blocksFocus && (!softenFocus || focusFade === 0);
      if (excluded || !shown || hideFocus || insideReply || (!answer && nearDistanceSq < hideRadius * hideRadius)) {
        hide(i);
        continue;
      }
      target?.copy(pos);
      if (lowMesh) {
        lowMesh.setMatrixAt(i, base);
        lowPhase!.setX(i, a.phase);
        lowReaction?.setXY(i, glanceDown, crouch);
      } else pose(i, a, L, base, paused, glanceDown, crouch);
      if (shadows) {
        if (floorY < -.9) {
          mT.compose(pos.setY(floorY + .012), q, vsc.set(L.sw * fade, 1, L.sw * fade));
          shadows.setMatrixAt(i, mT);
        } else shadows.setMatrixAt(i, hidden);
      }
    }
    if (lowMesh) {
      lowMesh.instanceMatrix.needsUpdate = true;
      lowPhase!.needsUpdate = true;
      if (lowReaction) lowReaction.needsUpdate = true;
    } else for (const part of parts) part.mesh.instanceMatrix.needsUpdate = true;
    if (shadows) shadows.instanceMatrix.needsUpdate = true;
    nearby = near;
  }
  update(0, 0);

  if (setCommuterUpperBodySource) {
    const vertices = (geometry: THREE_NS.BufferGeometry) => {
      const position = geometry.getAttribute("position");
      return Array.from({ length: position.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(position, i));
    };
    const coat = vertices(geo.torso);
    const openCoat = [...coat, ...vertices(geo.shirt)];
    const head = vertices(geo.head);
    const heads = [geo.hair0, geo.hair1, geo.hair2].map(hair => [...head, ...vertices(hair)]);
    const matrix = new THREE.Matrix4();
    const rotation = new THREE.Matrix4();
    const posed = Array.from({ length: Math.max(openCoat.length, ...heads.map(h => h.length)) }, () => new THREE.Vector3());
    const lowVertices: THREE_NS.Vector3[] = [];
    const neck = CHEST_Y + HEAD_PIVOT_DY;
    setCommuterUpperBodySource(visit => {
      if (!group.visible) return;
      const torsoMesh = lowMesh ?? P.torso.mesh;
      for (let i = 0; i < torsoMesh.count; i++) {
        torsoMesh.getMatrixAt(i, matrix);
        if (matrix.elements[5] === 0 || renderFades[i] === 0) continue;
        matrix.premultiply(torsoMesh.matrixWorld);
        const look = looks[i]!;
        const torso = look.open ? openCoat : coat;
        const hairAndHead = lowMesh && look.hair !== 0 ? head : heads[look.hair]!;
        if (lowMesh) {
          const crouch = lowReaction?.getY(i) ?? 0;
          const glance = lowReaction?.getX(i) ?? 0;
          rotation.makeRotationX(glance);
          // Match the merged phone mesh's neck pivot, crouch and lean.
          for (const [part, scale, height] of [[torso, 1, CHEST_Y], [hairAndHead, HEAD_SCALE, neck]] as const) {
            lowVertices.length = part.length;
            for (let j = 0; j < part.length; j++) {
              const p = posed[j]!.copy(part[j]!).multiplyScalar(scale);
              if (height === neck) p.applyMatrix4(rotation);
              p.y += height;
              p.z += (clamp((p.y - HIPS_Y) * 0.43, 0, 0.28) - RUB_HIP_BACK) * crouch;
              p.y -= RUB_DROP * crouch;
              lowVertices[j] = p;
            }
            visit(lowVertices, matrix, i);
          }
        } else {
          visit(torso, matrix, i);
          P.head.mesh.getMatrixAt(i, matrix);
          visit(hairAndHead, matrix.premultiply(P.head.mesh.matrixWorld), i);
        }
      }
    });
  }
  return {
    group,
    update,
    commuterParts: { geo, THIGH_X, THIGH_DY, L_THIGH, L_SHIN, ANKLE_H, CHEST_DY, SHOULDER_X, SHOULDER_DY,
      L_UPPER_ARM, L_FOREARM, HEAD_PIVOT_DY, HEAD_SCALE },
    setStagedCommuter(feet: THREE_NS.Vector3) {
      for (const path of paths) {
        if (!path.pts.some((point, i) => i > 0 && replyDistanceSq(feet, path.pts[i - 1]!, point) < 3 ** 2)) continue;
        const person = { feet, cat: feet };
        const staged = stagedByPath.get(path);
        if (staged) staged.push(person);
        else stagedByPath.set(path, [person]);
      }
    },
    ...(catTargets ? { reactToCat: (verb: "meow" | "rub", cat: THREE_NS.Vector3): THREE_NS.Vector3 | null => {
      let best = verb === "rub" ? 0.8 ** 2 : 2 ** 2;
      let index = -1;
      let clearIndex = -1, clearDistance = best;
      for (let i = 0; i < ambientCount; i++) {
        const target = catTargets[i]!;
        if (Math.abs(target.y - cat.y) > 0.55) continue;
        const distance = target.distanceToSquared(cat);
        if (distance >= Math.max(best, clearDistance) || (renders > 0 && !inView(target))) continue;
        if (distance < best) { best = distance; index = i; }
        if (distance < clearDistance && !catTargets.some((other, j) =>
          j !== i && replyDistanceSq(other, target, cat) < REPLY_CLEARANCE_M ** 2)) {
          clearDistance = distance;
          clearIndex = i;
        }
      }
      if (clearIndex >= 0) index = clearIndex;
      if (index < 0) return null;
      const rub = verb === "rub";
      const feet = catTargets[index]!.clone();
      reaction = { index, cat: cat.clone(), rub, feet, until: clock + catReactionSeconds };
      return feet;
    } } : {}),
    setCameraFocus(x: number | null, y = 0, z = 0, sign: { x: number; y: number; z: number; halfWidthX: number; halfWidthZ: number; halfHeight: number } | null = null, opening: { camera: THREE_NS.Camera; floorY: number } | null = null, avatar?: { x: number; y: number; z: number } | null) {
      const released = openingZone !== null && opening === null;
      if (released) {
        for (let i = 0; i < count; i++) openingHeld[i] = openingFades[i]! < 1 ? 1 : 0;
      }
      if (x === null) cameraFocus = null;
      else (cameraFocus ??= new THREE.Vector3()).set(x, y, z);
      cameraSignFocus = sign;
      avatarPosition = avatar ? (avatarPosition ?? new THREE.Vector3()).copy(avatar) : null;
      openingZone = opening;
      if (opening) {
        // Apply before the first render too: the usual camera callback is one frame behind.
        opening.camera.updateMatrixWorld(true);
        cam.setFromMatrixPosition(opening.camera.matrixWorld);
        frustum.setFromProjectionMatrix(viewProj.multiplyMatrices(opening.camera.projectionMatrix, opening.camera.matrixWorldInverse));
      }
      if (opening || released) update(0, clock);
    },
    setCameraNearFade(startM: number, endM: number) { nearFade.value.set(startM, endM); },
    /** Pedestrians within 8 m of the last rendered camera (for ambience). */
    nearby: () => nearby,
    /** People currently standing in gate lines (for tests and QA). */
    queued: () => queued,
    dispose() {
      owned.forEach((g) => g.dispose());
      Object.values(M).forEach((m) => m.dispose());
      parts.forEach((p) => p.mesh.dispose());
      normalTwin?.dispose();
      lowMesh?.dispose();
      shadows?.dispose();
      contact?.geometry.dispose();
      contact?.material.map?.dispose();
      contact?.material.dispose();
    },
  };
}

const LOW_SWING_LIFT = 0.05;

/** Phone vertex shader transform for the non-optional legs/shoes; sole points are ankle-relative (z, y) pairs. */
export function transformLowCrowdVertex(position: readonly number[], part: readonly number[], phase: number, sole: Float64Array, stride: number): V3 {
  const [x, y, z] = position as V3;
  const [slot, , pivot, swing] = part as [number, number, number, number];
  const p = ((phase + (swing < 0 ? Math.PI : 0)) / TAU) % 1;
  const u = p * 2;
  const forward = stride * (p >= 0.5 ? 0.75 - p : -0.25 - 0.5 * u + 3 * u * u - 2 * u * u * u);
  const a = slot === 6 ? 0 : slot === 5 ? -Math.asin(forward / (HIPS_Y + THIGH_DY - ANKLE_H)) : Math.sin(phase) * swing;
  const c = Math.cos(a), s = Math.sin(a);
  let dy = 0;
  if (slot === 5 || slot === 6) {
    const support = { dy: 0, dz: 0 };
    pivotOffset(0, sole, support);
    dy = support.dy + (ANKLE_H - pivot) * (1 - c) + LOW_SWING_LIFT * Math.max(0, Math.sin(phase) * Math.sign(swing));
  }
  return [x, pivot + (y - pivot) * c - z * s + dy, (y - pivot) * s + z * c + (slot === 6 ? forward : 0)];
}
