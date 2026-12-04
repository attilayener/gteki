import type { StationBundle, Edge, Node } from "@gteki/schema";

type TenantCoverage = "complete" | "partial" | "unknown";
interface DepatoFloor {
  level: string;
  order: number;
  category: string;
  label: { ja: string; en: string };
  tenants: { ja: string; en: string; category?: string; zone_text?: string }[];
  source: string;
  read: string;
  section_id?: string;
  tenant_coverage?: TenantCoverage;
}

export interface DepatoStore {
  id: string;
  name: { ja: string; en: string };
  building: string | null;
  floors: DepatoFloor[];
}

type SourceFloor = Omit<DepatoFloor, "tenant_coverage"> & { tenant_coverage?: string };
type SourceStore = Omit<DepatoStore, "floors"> & { floors: SourceFloor[] };

export function readDepatoFloors(data: { version: number; stores: SourceStore[] }) {
  return data.stores.map(store => ({
    ...store,
    floors: store.floors.map(floor => {
      const coverage = floor.tenant_coverage ?? "unknown";
      if (coverage !== "complete" && coverage !== "partial" && coverage !== "unknown") {
        throw new Error(`Invalid tenant_coverage for ${store.id} ${floor.level}: ${coverage}`);
      }
      return { ...floor, tenant_coverage: coverage } satisfies DepatoFloor;
    }),
  }));
}

export type PlanPoint = [number, number]; // renderer x, z (east, south), metres

// The shell stays neutral. Store colours belong to trim and name bands.
export const retailShell = {
  wall: "#fcfcfc",
  grid: "#d3d6da",
  floors: { concrete: "#a7a9ab", "dark-concrete": "#898b8b", "warm-grey": "#b1a99e", taupe: "#cbbfae" },
} as const;

export interface DepatoInput {
  store: DepatoStore;
  footprint: PlanPoint[];
  poiId: string;
  sourceId: string;
  elevations: Record<string, number>;
  circulation?: { aisleX: number; from: number; to: number };
  upperBank?: { transfer: string; x: number; from: number; to: number };
  floorFootprint?: (level: string) => PlanPoint[];
  tobuLift?: { x: number; z: number; entrance: string; destinations: string[]; source: string };
  flights?: Record<string, "escalator" | "stairs">; // keyed by the upper landing
  lifts?: { from: string; to: string; x: number; z: number; label: { ja: string; en: string }; source: string }[];
  retailBounds?: { left: number; right: number; front: number; back: number };
  palette?: { accent: string; band: string; floor: keyof typeof retailShell.floors };
  floorTreatments?: Record<string, {
    palette?: DepatoInput["palette"];
    display: "showcases" | "categories";
    finish: "food-hall" | "retail-tile";
    directory?: "framed";
    replaceStock?: boolean;
    features: { point: PlanPoint; listing: number; facing?: number; goods?: GoodsTones; display?: Display }[];
    tables?: PlanPoint[];
    racks?: PlanPoint[];
    figures?: PlanPoint[];
    seating?: PlanPoint[];
    wallMarker?: PlanPoint;
  }>;
  paidListings?: Record<string, number>; // trailing listings whose fare-side floor is outside this preview
  roof?: { level: string; edgeX: number; label: { ja: string; en: string } };
  lift?: PlanPoint;
  entrances: { level: string; point: PlanPoint; outsideNode: string; inward?: PlanPoint }[];
}

/** Reusable circulation plan: any number of floors, with paired station-family escalators per pair. */
export function depatoLayout(input: DepatoInput) {
  const { store, footprint, elevations } = input;
  const ordinal = (level: string) => level.startsWith("B") ? -Number(level.slice(1)) : Number(level.replace("F", "")) - 1;
  const height = (level: string) => elevations[level] ?? elevations["1F"]! + ordinal(level) * 4.5;
  const floors = [...store.floors].sort((a, b) => height(a.level) - height(b.level));
  const boundsOf = (points: PlanPoint[]) => {
    const xs = points.map(p => p[0]), zs = points.map(p => p[1]);
    return { left: Math.min(...xs), right: Math.max(...xs), front: Math.min(...zs), back: Math.max(...zs) };
  };
  const bounds = boundsOf(footprint);
  const flight = (upper: string) => input.flights ? input.flights[upper] : "escalator";
  const aisleX = input.circulation?.aisleX ?? (bounds.left + bounds.right) / 2;
  const stair = { x: aisleX, from: input.circulation?.from ?? bounds.front + 26, to: input.circulation?.to ?? bounds.front + 38, width: 4.2 };
  const upper = input.upperBank && { ...input.upperBank, width: stair.width };
  const bank = (level: string) => upper && height(level) >= height(upper.transfer) ? upper : stair;
  const crossZ = upper ? Math.max(stair.to, upper.to) + 4 : stair.to + 4;
  const plateFor = (points: PlanPoint[], banks: (typeof stair)[], main: typeof stair) => {
    const bounds = boundsOf(points);
    const contains = ([x, z]: PlanPoint) => {
      let inside = false;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const a = points[i]!, b = points[j]!;
        if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
      }
      return inside;
    };
    const counters: PlanPoint[] = [];
    for (let rowZ = bounds.front + 12; rowZ < bounds.back - 5; rowZ += 7) {
      for (const side of [-1, 1]) for (let offset = 2.3; offset < (bounds.right - bounds.left) / 2; offset += 4) {
        const x = main.x + side * offset;
        if (banks.some(b => rowZ > b.from - 5 && rowZ < b.to + 5 && Math.abs(x - b.x) < 6)) continue;
        // The tower's first east-side row faces the landing across the cross-aisle.
        const z = main === upper && banks.length === 1 && side === 1 && rowZ === bounds.front + 12 ? bounds.back - 3 : rowZ;
        if (input.entrances.some(e => Math.abs(e.point[1] - z) < 4)) continue;
        if (upper && Math.abs(z - crossZ) < 3) continue;
        if (input.tobuLift && Math.abs(z - input.tobuLift.z) < 5 && Math.abs(x - input.tobuLift.x) < 5) continue;
        if ([-0.55, 0.55].every(dx => [-2, 2].every(dz => contains([x + dx, z + dz])))) counters.push([x, z]);
      }
    }
    return { footprint: points, bounds, counters, contains };
  };
  const base = plateFor(footprint, [stair], stair);
  const plates = input.floorFootprint && new Map(floors.map(({ level }) => [
    level, plateFor(input.floorFootprint!(level), level === upper?.transfer ? [stair, upper] : [bank(level)], bank(level)),
  ]));
  return { input, ...base, floors, height, aisleX, stair, bank, crossZ, flight, plate: (level: string) => plates?.get(level) ?? base };
}
export type DepatoLayout = ReturnType<typeof depatoLayout>;

type GoodsTones = readonly [string, string, string];
type Display = "food" | "dining" | "fashion" | "accessories" | "beauty" | "neutral";
type RetailBayKind = "fragrance" | "boutique" | "accessories";
type Counter = {
  x: number; z: number; facing: number; listing?: number; showcaseWidth?: number;
  dressed?: boolean; kind?: RetailBayKind; display?: Display; goods?: GoodsTones;
};

function listingDisplay(category = ""): Display {
  const parts = category.toLowerCase().trim().split(/\s*[／/]\s*/u);
  if (parts.some(part => /^(japanese candied apple|fresh cake|drink|クレープリー|フレッシュケーキ)$/u.test(part))) return "food";
  if (parts.some(part => /^(cafe|restaurant|restaurants|カフェ|レストラン)$/u.test(part))) return "dining";
  if (parts.some(part => /^(food|sweets|fresh cake|食品|菓子|スイーツ|グルメ＆スイーツ)$/u.test(part))) return "food";
  if (parts.some(part => /^(fragrance|cosmetics|beauty products|コスメ＆ビューティー)$/u.test(part))) return "beauty";
  if (parts.some(part => /^(accessories|bags?|jewelry|shoes|women's shoes|japanese pop culture goods|靴|バッグ|アクセサリー|ファッション雑貨|ジュエリー・アクセサリー)$/u.test(part))) return "accessories";
  if (parts.some(part => /^(women's|men's|kids|baby|apparel|fashion|boutique|ファッション|プレステージブティック|レディスファッション|レディス・メンズファッション|韓国ブランド)$/u.test(part))) return "fashion";
  return "neutral";
}

export function depatoFrontages(
  plan: DepatoLayout, floor: DepatoLayout["floors"][number], bundle: StationBundle,
  defaults: PlanPoint[], allows: (point: PlanPoint) => boolean = () => true,
) {
  const { level, tenants } = floor;
  const plate = plan.plate(level), bank = plan.bank(level);
  const paid = plan.input.paidListings?.[level] ?? 0;
  const treatment = plan.input.floorTreatments?.[level];
  const palette = treatment?.palette ?? plan.input.palette;
  const showcases = treatment?.display === "showcases";
  const usesCase = (display: Display) => showcases || Boolean(palette && display === "food");
  const featured: Counter[] = treatment?.features.map(({ point: [x, z], listing, facing = Math.sign(bank.x - x), goods, display: authoredDisplay }) => {
    const category = tenants[listing]!.category ?? "";
    const display = authoredDisplay ?? (plan.input.store.id === "lumine-ikebukuro" && (category === "フラワー" || category === "時計") ? "accessories" :
      plan.input.store.id === "lumine-ikebukuro" && (category === "コスメショップ" || category === "フレグランス") ? "beauty" : listingDisplay(category));
    const kind = showcases ? undefined : display === "beauty" ? "fragrance" : display === "fashion" ? "boutique" :
      display === "accessories" ? "accessories" : undefined;
    const dressed = usesCase(display) || Boolean(palette && (category === "カフェ" || authoredDisplay === "dining"));
    return { x, z, facing, listing, kind, display, goods, dressed, showcaseWidth: 4 };
  }) ?? [];
  if (treatment?.replaceStock) {
    const gap = tenants.length - new Set(featured.map(bay => bay.listing)).size;
    return { width: 4, counters: featured, capacity: {
      level, floorId: `depato-${plan.input.store.id}-${level}-floor`, listings: tenants.length,
      bays: featured.length, gap, reason: gap ? "authored public concourse and circulation clearances" : "",
      incomplete: floor.tenant_coverage === "partial",
    } };
  }
  const enter = plan.input.entrances.find(e => e.level === level);
  const entranceZ = enter?.point[1] ?? bank.to + 2;
  const groups = new Map<string, number[]>();
  tenants.slice(0, tenants.length - paid).forEach((tenant, index) => {
    const key = tenant.zone_text ? `zone:${tenant.zone_text}` : `category:${tenant.category || floor.category}`;
    const group = groups.get(key);
    if (group) group.push(index);
    else groups.set(key, [index]);
  });
  let listings = [...groups.values()].flat();

  let width = 4;
  let counters: Counter[] = defaults.filter(allows).map(([x, z]) => ({ x, z, facing: x < bank.x ? 1 : -1 }));
  if (!showcases && (listings.length > counters.length || listings.length > 80)) {
    width = 1.5;
    const prefix = `depato-${plan.input.store.id}-${level}-`;
    const nodes = new Map(bundle.nodes.filter(n => n.id.startsWith(prefix)).map(n => [n.id, n.position]));
    // Reserve the existing guide's doors, landing turns, bypass and lift access.
    const passages = bundle.edges.flatMap(edge => {
      const a = nodes.get(edge.from), b = nodes.get(edge.to);
      return edge.mode === "walk" && a && b ? [
        [Math.min(a.x,b.x)-1.2, Math.max(a.x,b.x)+1.2, Math.min(-a.y,-b.y)-1.2, Math.max(-a.y,-b.y)+1.2],
      ] : [];
    });
    const floorIndex = plan.floors.indexOf(floor);
    const previous = plan.floors[floorIndex-1];
    const banks = new Set([bank, ...(previous ? [plan.bank(previous.level)] : [])]);
    for (const { x, from, to } of banks) passages.push([x - 6, x + 4.8, from - 5, to + 4]);
    const { left, right, front, back } = plan.input.retailBounds ?? plate.bounds;
    const rows: { distance: number; counters: Counter[] }[] = [];
    // Two 1.1 m counter bodies share a back. Aisles between rows are 2.6 m wide.
    for (let center = bank.x + 2.4 - Math.floor((bank.x + 2.4 - left)/4.8)*4.8; center < right; center += 4.8) {
      for (let start = front + 2; start < back; start += 21) {
        const row: Counter[] = [];
        // Break both faces every 12 bays so the cross-aisles run through the whole plate.
        for (const facing of [-1, 1]) for (let i = 0; i < 12; i++) {
          const x = center + facing * 0.55, z = start + width / 2 + (facing < 0 ? i : 11-i) * 1.55;
          if (!allows([x,z]) || passages.some(([l,r,f,b]) => x+0.55>l! && x-0.55<r! && z+0.75>f! && z-0.75<b!)) continue;
          const edgeX = x - facing * 0.56, aisleX = x + facing * 1.95;
          if (Math.min(edgeX, aisleX) < left || Math.max(edgeX, aisleX) > right || z + 1.1 > back) continue;
          if ([edgeX, aisleX].every(px => [-1.1,1.1].every(dz => plate.contains([px,z+dz])))) row.push({ x, z, facing });
        }
        if (row.length) rows.push({ distance: Math.hypot(center - (enter?.point[0] ?? bank.x), start + 9 - entranceZ), counters: row });
      }
    }
    counters = rows.sort((a,b) => a.distance - b.distance).flatMap(row => row.counters);
  } else {
    counters.sort((a,b) => Math.hypot(a.x-(enter?.point[0] ?? bank.x),a.z-entranceZ) -
      Math.hypot(b.x-(enter?.point[0] ?? bank.x),b.z-entranceZ));
  }
  if (featured.length) {
    counters = counters.filter(({ x, z }) => !featured.some(bay => {
      const portal = bay.kind === "boutique" || bay.kind === "accessories";
      return Math.abs(x - bay.x + (portal ? bay.facing * 0.5 : 0)) < (portal ? 1.65 : 1.1) &&
        Math.abs(z - bay.z) < (width + 4) / 2;
    }));
    const featuredListings = new Set(featured.map(bay => bay.listing));
    listings = listings.filter(listing => !featuredListings.has(listing));
  }
  const bays = counters.length + featured.length;
  const placed = Math.min(counters.length, listings.length);
  if (!showcases && placed && (width === 1.5 || floor.tenant_coverage === "complete")) counters.length = placed;
  counters = [...featured, ...counters.map((counter, i) => {
    const listing = listings[i];
    const display = treatment?.display === "categories" || palette ? listingDisplay(tenants[listing!]?.category) : undefined;
    return { ...counter, listing, dressed: usesCase(display ?? "neutral"), display };
  })];
  const gap = tenants.length - placed - featured.length;
  const reasons = [
    ...(gap > paid ? [plan.input.retailBounds ? "authored public concourse and circulation clearances" : "aisle, shell and circulation clearances"] : []),
    ...(paid ? [`${paid} listings beyond the modeled fare boundary`] : []),
  ];
  return { width, counters, capacity: {
    level, floorId: `depato-${plan.input.store.id}-${level}-floor`, listings: tenants.length, bays, gap, reason: reasons.join("; "),
    incomplete: floor.tenant_coverage === "partial",
  } };
}

/** Preview-only graph, kept out of the published station's survey data. */
export function depatoBundle(bundle: StationBundle, plan: DepatoLayout): StationBundle {
  const { store, entrances } = plan.input;
  const odakyuOrKeio = store.id === "odakyu-shinjuku" || store.id === "keio-shinjuku";
  const fullStore = plan.input.lifts !== undefined || plan.input.lift !== undefined || odakyuOrKeio;
  const nodes: Node[] = [], edges: Edge[] = [];
  const prefix = `depato-${store.id}`;
  const evidence = { sourceIds: [plan.input.sourceId], method: "Owner-requested generated interior preview; circulation and tenant placements are illustrative, not surveyed", checkedDate: "2026-11-22" };
  const id = (level: string, part: string) => `${prefix}-${level}-${part}`;
  const node = (level: string, part: string, x: number, z: number) => {
    const n: Node = { id: id(level, part), floorId: id(level, "floor"), position: { x, y: -z, z: plan.height(level) }, kind: "junction", inOut: "inside", sourceRefs: [] };
    nodes.push(n); return n;
  };
  const edge = (a: Node, b: Node, mode: Edge["mode"] = "walk", authoredSource?: string) => {
    const access = authoredSource ? { ...evidence, method: `Public lift access: ${authoredSource}; preview lift positions are illustrative.` } : evidence;
    edges.push({ id: `${a.id}__${b.id}`, from: a.id, to: b.id, direction: mode === "escalator" || mode === "stairs" ? "forward" : "both", mode,
      lengthM: Math.hypot(b.position.x - a.position.x, b.position.y - a.position.y, b.position.z! - a.position.z!),
      geometry: [a.position, b.position], paid: false, crossesFareBoundary: false, wheelchair: mode === "walk" || mode === "elevator", steps: mode === "escalator" || mode === "stairs",
      hours: null, closed: false, verification: fullStore ? "verified" : "geometry_only", geometryEvidence: mode === "elevator" && plan.input.tobuLift ? { ...evidence, method: `Public restaurant lift access: ${plan.input.tobuLift.source}; preview stops are illustrative` } : evidence, accessEvidence: fullStore ? access : null,
      ...(authoredSource ? { attributes: { deferredScene: true } } :
        mode === "escalator" && odakyuOrKeio ? { attributes: { authoredStairwell: true } } : {}) });
  };
  const halls = (level: string, bank: typeof plan.stair, suffix = "") => {
    const { x, from, to } = bank;
    const lower = node(level, "lower" + suffix, x, from - 2);
    const upper = node(level, "upper" + suffix, x, to + 2);
    const aisle = node(level, "aisle" + suffix, x - 4, from - 2);
    const bypass = node(level, "bypass" + suffix, x - 4, to + 2);
    edge(lower, aisle); edge(aisle, bypass); edge(bypass, upper);
    return { lower, upper, aisle, bypass };
  };
  const liftStops: Node[] = [];
  let previousLift: Node | undefined;
  let previous: ReturnType<typeof halls> | undefined;
  for (const [index, floor] of plan.floors.entries()) {
    const { level } = floor, bank = plan.bank(level), main = halls(level, bank);
    const { bypass } = main;
    const below = plan.floors[index - 1]?.level;
    if (plan.input.lift && floor.category !== "rooftop") {
      const [x, z] = plan.input.lift;
      const hall = node(level, "lift-hall", plan.aisleX - 4, z);
      const lift = node(level, "lift", x, z);
      edge(main.aisle, hall); edge(hall, bypass); edge(hall, lift);
      if (previousLift) edge(previousLift, lift, "elevator");
      previousLift = lift;
    }
    const mode = plan.flight(level);
    if (previous && below && mode) {
      const incoming = plan.bank(below), { x, from, to } = incoming;
      const arrival = incoming === bank ? main : halls(level, incoming, "-arrival");
      if (arrival !== main) {
        const a = node(level, "transfer-from", incoming.x - 4, plan.crossZ);
        const b = node(level, "transfer-to", bank.x - 4, plan.crossZ);
        edge(arrival.bypass, a); edge(a, b); edge(b, bypass);
      }
      const takeoff = node(below, "takeoff", x - 0.95, from);
      const landing = node(level, "landing", x - 0.95, to);
      edge(previous.lower, takeoff); edge(takeoff, landing, mode); edge(landing, arrival.upper);
      const downStart = node(level, "down-start", x + 0.95, from);
      const downEnd = node(below, "down-end", x + 0.95, to);
      edge(arrival.lower, downStart); edge(downStart, downEnd, mode); edge(downEnd, previous.upper);
    }
    previous = main;
    const lift = plan.input.tobuLift;
    if (lift && (level === lift.entrance || lift.destinations.includes(level))) {
      const stop = node(level, "lift", lift.x, lift.z - 2);
      const turn = node(level, "lift-turn", bank.x - 4, plan.crossZ);
      const lobby = node(level, "lift-lobby", lift.x, plan.crossZ);
      edge(bypass, turn); edge(turn, lobby); edge(lobby, stop);
      liftStops.push(stop);
    }
    for (const [i, entrance] of entrances.filter(e => e.level === floor.level).entries()) {
      const door = node(floor.level, `door${i}`, ...entrance.point);
      if (floor.level === "1F") door.kind = "exit";
      const front = Math.abs(entrance.point[1] - plan.bounds.front) < 0.1;
      const inward = entrance.inward ?? (front ? [0,1] : [-1,0]);
      // Marui Main's diagonal frontage needs a deeper turn to keep the cross-aisle inside its footprint.
      const depth = store.id === "shinjuku-marui-main" ? 4 : 2;
      const inside = node(floor.level, `inside${i}`, entrance.point[0] + inward[0]! * depth, entrance.point[1] + inward[1]! * depth);
      const insideZ = -inside.position.y;
      const east = inside.position.x > plan.aisleX && insideZ > plan.stair.from - 2 && insideZ < plan.stair.to + 2;
      const approach = node(floor.level, `approach${i}`, plan.aisleX + (east ? 4 : -4), insideZ);
      edge(door, inside); edge(inside, approach);
      if(east){
        const around = node(floor.level, `around${i}`, plan.aisleX + 4, plan.stair.to + 2);
        edge(approach, around); edge(around, bypass);
      }else edge(approach, bypass);
      edge(bundle.nodes.find(n => n.id === entrance.outsideNode)!, door);
    }
  }
  for (const stop of liftStops.slice(1)) edge(liftStops[0]!, stop, "elevator");
  const roof = plan.input.roof;
  if (roof) {
    const deck = node(roof.level, "roof", roof.edgeX + 3, plan.stair.to + 2);
    edge(nodes.find(n => n.id === id(roof.level, "upper"))!, deck);
  }
  for (const [i, lift] of (plan.input.lifts ?? []).entries()) {
    const stop = (level: string) => {
      const car = node(level, `lift-${i}`, lift.x, lift.z);
      car.kind = "elevator";
      const landing = roof && level === roof.level && lift.x > roof.edgeX ? "roof" : "upper";
      edge(nodes.find(n => n.id === id(level, landing))!, car);
      return car;
    };
    edge(stop(lift.from), stop(lift.to), "elevator", lift.source);
  }
  const goal = nodes.find(n => n.id === id(plan.floors[0]!.level, "aisle"))!;
  return { ...bundle,
    floors: [...bundle.floors, ...plan.floors.map((f, index) => ({ id: id(f.level, "floor"), operatorId: "public", sourceLabels: [],
      ordinal: odakyuOrKeio ? f.order : f.category === "rooftop" ? index - plan.floors.findIndex(row => row.level === "1F") : f.level.startsWith("M") ? f.order - 1 : f.level.startsWith("B") ? -Number(f.level.slice(1)) : Number(f.level.replace("F", "")) - 1,
      intermediate: f.level.startsWith("M"), elevationM: null, elevationSource: "unknown" as const, renderElevationM: plan.height(f.level), displayNames: [{ lang: "ja", text: `${store.name.ja} ${f.level}` }, { lang: "en", text: `${store.name.en} ${f.level}` }] }))],
    nodes: [...bundle.nodes, ...nodes], edges: [...bundle.edges, ...edges],
    pois: bundle.pois.map(p => p.id !== plan.input.poiId ? p : { ...p, floorId: goal.floorId, displayPosition: goal.position, connectorNodeIds: [goal.id], aliases: [...p.aliases, { lang: "ja", text: "デパ地下" }, { lang: "en", text: `${store.name.en} food hall` }], evidence, notes: [{ lang: "ja", text: "生成された店内プレビュー。通路・売場位置は実測ではありません。" }, { lang: "en", text: "Generated interior preview; aisles and tenant positions are illustrative." }] }),
  };
}
