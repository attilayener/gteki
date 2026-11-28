/** Original street context. Geometry is merged per material; facade detail uses mipmaps.
 * Surface-only sun and haze are evaluated in these materials, so station lighting
 * and underground fog are untouched. Everything is explicitly render-only except
 * the exported obstacle segments, which the integration hook adds to WalkWorld.
 */
import * as THREE from "three";
import polygonClipping, { type Polygon } from "polygon-clipping";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { StationBundle } from "@gteki/schema";
import type { Layout, XY, XYZ } from "./layout.ts";
import type { SurfaceData } from "./surface-data.ts";
import { surfaceBuildingFootprints, surfaceColumns, surfaceEntrances, surfacePadWalls, surfaceCanopyWalls, surfaceRoofs, surfaceStairShafts, surfaceVisibleIn } from "./surface-layout.ts";
import { daylight, facadeTexture, hash, pavingTexture, skyMaterial } from "./surface-materials.ts";
import { inside, strip, surfaceKerbs, surfaceLampRails, surfacePaving, surfaceStreets } from "./surface-street.ts";
import { OEDO_MAGENTA } from "./palette.ts";
import { stableHypot } from "./stable-hypot.ts";
import { buildDepartmentStores } from "./department-stores.ts";
import departmentStores from "../data/department-stores.json";
export { surfaceWalls } from "./surface-layout.ts";
export type { SurfaceData } from "./surface-data.ts";

/** The legacy light batch spans all floors. Remove only its floating street
 * ceiling strips when replacing the generic level-0 cap with entrance roofs. */
export function trimSurfaceCeilingFixtures(root: THREE.Group, materials: THREE.Material[]) {
  for (const child of root.children) {
    if (!(child instanceof THREE.Mesh) || !materials.includes(child.material as THREE.Material)) continue;
    const g = child.geometry, index = g.index, positions = g.attributes.position!;
    if (!index) continue;
    const keep: number[] = [];
    for (let i = 0; i < index.count; i += 3) {
      const ids = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
      if (!ids.every(id => positions.getY(id) > 2.3)) keep.push(...ids);
    }
    g.setIndex(keep); g.computeBoundingBox(); g.computeBoundingSphere();
  }
}

const pos = (p: XY, z: number) => new THREE.Vector3(p.x, z, -p.y);
function shape(rings: number[][][]) {
  const s = new THREE.Shape(rings[0]!.map((p) => new THREE.Vector2(p[0]!, p[1]!)));
  for (const r of rings.slice(1)) s.holes.push(new THREE.Path(r.map((p) => new THREE.Vector2(p[0]!, p[1]!))));
  return s;
}
function flat(rings: number[][][], z: number) {
  const g = new THREE.ShapeGeometry(shape(rings));
  g.rotateX(-Math.PI / 2); g.translate(0, z, 0);
  return g;
}
function quad(a: XY, b: XY, bottom: number, top: number, inset = 0) {
  const g = new THREE.BufferGeometry();
  const dx = b.x - a.x, dy = b.y - a.y, L = stableHypot(dx, dy) || 1;
  const nx = dy / L * inset, ny = -dx / L * inset;
  g.setAttribute("position", new THREE.Float32BufferAttribute([a.x + nx, bottom, -a.y - ny, b.x + nx, bottom, -b.y - ny, b.x + nx, top, -b.y - ny, a.x + nx, top, -a.y - ny], 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, L, 0, L, top - bottom, 0, top - bottom], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]); g.computeVertexNormals();
  return g;
}
/**
 * One horizontal glazing sheet (a single polygon, not a thin box): the glass material is translucent, double
 * sided and non-depth-writing, so a 28 mm box showed its top and bottom faces stacked, a ghosted double
 * exposure from the follow camera below. A lone double-sided sheet composites exactly once from either side.
 */
function glazingSheet(center: XY, u: XY, halfWidth: number, halfLength: number, z: number) {
  const g = new THREE.PlaneGeometry(halfWidth * 2, halfLength * 2);
  g.rotateX(-Math.PI / 2); g.rotateY(Math.atan2(u.x, -u.y)); g.translate(center.x, z, -center.y);
  return g;
}
function beam(a: THREE.Vector3, b: THREE.Vector3, width: number, depth: number) {
  const d = b.clone().sub(a), g = new THREE.BoxGeometry(width, d.length(), depth);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  return g;
}

/** Cool, feathered spill on the treads below the canopy's lower pair of strips. */
function lightExitStairs(material: THREE.MeshStandardMaterial, left: THREE.Vector3, right: THREE.Vector3, gain: number) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.exitPoolLeft = { value: left };
    shader.uniforms.exitPoolRight = { value: right };
    shader.uniforms.exitPoolGain = { value: gain };
    shader.vertexShader = `varying vec3 exitStairWorld;\n${shader.vertexShader}`.replace("#include <project_vertex>", `
      exitStairWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
      #include <project_vertex>`);
    shader.fragmentShader = `varying vec3 exitStairWorld;
      uniform vec3 exitPoolLeft, exitPoolRight;
      uniform float exitPoolGain;
      ${shader.fragmentShader}`.replace("#include <opaque_fragment>", `
      vec3 left = (exitStairWorld - exitPoolLeft) * vec3(1.35, 1.0, 0.7);
      vec3 right = (exitStairWorld - exitPoolRight) * vec3(1.35, 1.0, 0.7);
      float spill = 1.0 - smoothstep(0.15, 2.5, min(length(left), length(right)));
      outgoingLight += vec3(0.49, 0.74, 1.0) * spill * exitPoolGain;
      #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => "shinjuku-exit-stair-spill";
}

function exitWallStrips() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader: `varying vec2 wallUV;
      void main() { wallUV = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec2 wallUV;
      float stripDistance(vec2 p, vec2 a, vec2 b) {
        vec2 d = b - a;
        return length(p - a - d * clamp(dot(p - a, d) / dot(d, d), 0.0, 1.0));
      }
      void main() {
        vec2 p = vec2(abs(wallUV.x - 0.5), wallUV.y);
        float upper = stripDistance(p, vec2(0.42, 0.91), vec2(0.34, 0.66));
        float lower = stripDistance(p, vec2(0.30, 0.59), vec2(0.18, 0.06));
        float d = min(upper, lower);
        float diffuser = 1.0 - smoothstep(0.008, 0.014, d);
        float spill = 1.0 - smoothstep(0.01, 0.16, d);
        gl_FragColor = vec4(mix(vec3(0.44, 0.61, 0.82), vec3(1.8, 2.0, 2.15), diffuser), max(diffuser, 0.62 * spill));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

type SurfaceOptions = { bundle: StationBundle; quality: "low" | "high"; previewNext?: boolean; stairFinishes?: { tread: THREE.MeshStandardMaterial; riser: THREE.MeshStandardMaterial } };
/** Builds the street layer and returns only what the live scene keeps. The construction lives in its own
 * function on purpose: any closure that survives (visibility update, setViewer, dispose, the sky hook)
 * keeps the whole scope it was defined in reachable, and this scope holds the street polygons, building
 * footprints and every source geometry (#72). The survivors are created in buildSurface, whose scope
 * holds nothing else. */
export function buildSurface(surface: SurfaceData, layout: Layout, opts: SurfaceOptions) {
  const { root, resources, visibility } = assembleSurface(surface, layout, opts);
  const dome = root.getObjectByName("surface-sky")!;
  dome.onBeforeRender = (_renderer, _scene, camera) => { dome.position.copy(camera.position); dome.updateMatrixWorld(); };
  let disposed = false, viewer: XYZ | null = null;
  // A host can veto the layer with root.userData.suppressed (the explorer's overview looks down on the
  // underground model, which the street would cover); every re-evaluation, including the per-render
  // setViewer from the viewer probe, honours it.
  const update = (_dt: number, _t: number) => { root.visible = root.userData.suppressed !== true && viewer !== null && surfaceVisibleIn(visibility, viewer); };
  return { root, update, setViewer(p: XYZ) { viewer = { ...p }; update(0, 0); }, dispose() { if (disposed) return; disposed = true; for (const r of resources) r.dispose(); resources.clear(); root.clear(); } };
}
function assembleSurface(surface: SurfaceData, layout: Layout, opts: SurfaceOptions) {
  const root = new THREE.Group(); root.name = "surface-render-only"; root.visible = false;
  root.userData.attribution = surface.attribution;
  const resources = new Set<{ dispose(): void }>();
  const track = <T extends { dispose(): void }>(r: T) => (resources.add(r), r);
  const mats = {
    ground: track(daylight("#f2eee5", track(pavingTexture()))), asphalt: track(daylight("#ffffff",track(pavingTexture(true)))),
    stone: track(daylight("#b7b8b2")), steel: track(daylight("#aebcc2",null,.25)),
    glass: track(daylight("#8aafb9",null,.8)), roof: track(daylight("#899493")),
    paint: track(daylight("#dfdfd2")), tactile: track(daylight("#c7a64c")),
    leaf: track(daylight("#60754b")),
    facades: Array.from({length:5},(_,i)=>{const m=track(daylight("#ffffff",track(facadeTexture(i)),i===0?.65:.24));m.vertexColors=true;return m;}),
  };
  if (opts.quality === "low") for (const material of mats.facades) {
    const source = material.map!.image as HTMLCanvasElement;
    const canvas = document.createElement("canvas");
    canvas.width = source.width / 2;
    canvas.height = source.height / 2;
    canvas.getContext("2d", { willReadFrequently: true })!.drawImage(source, 0, 0, canvas.width, canvas.height);
    material.map!.image = canvas;
  }
  mats.glass.transparent = true; mats.glass.opacity = .38; mats.glass.depthWrite = false;
  const batches = new Map<string, { material: THREE.Material; geometries: THREE.BufferGeometry[] }>();
  const add = (key: string, geometry: THREE.BufferGeometry, material: THREE.Material) => {
    let batch = batches.get(key); if (!batch) { batch = { material, geometries: [] }; batches.set(key, batch); } batch.geometries.push(geometry);
  };
  const texturedFlat=(rings:number[][][],z:number,scale:number)=>{const g=flat(rings,z),uv=g.attributes.uv!;for(let i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i)/scale,uv.getY(i)/scale);return g;};
  const streets=surfaceStreets(surface,layout,opts.bundle);
  // Adjacent road/paving polygons, not nearly coplanar overlays: avoids distant
  // depth fighting and gives the asphalt a small, deliberate kerb depression.
  const paving=surfacePaving(surface,layout,opts.bundle);
  for(const poly of paving)add("ground",texturedFlat(poly,-.012,3.2),mats.ground);
  for(const poly of streets.asphalt)add("asphalt",texturedFlat(poly,-.06,5),mats.asphalt);
  mats.paint.polygonOffset=true;mats.paint.polygonOffsetFactor=-1;mats.paint.polygonOffsetUnits=-1;
  for(const poly of streets.markings)add("paint",flat(poly,-.055),mats.paint);
  // Kerbs are context outside the evidence-limited pads, with breaks at openings.
  for(const {a,b} of surfaceKerbs(surface,layout,opts.bundle)){
    add("stone",quad(a,b,-.06,.11),mats.stone);
    add("stone",flat(strip(a,b,.13),.11),mats.stone);
  }
  for(const w of surfacePadWalls(layout,opts.bundle,opts.previewNext)){
    add("steel",beam(pos(w.a,1.04),pos(w.b,1.04),.042,.042),mats.steel);
    add("steel",beam(pos(w.a,.48),pos(w.b,.48),.028,.028),mats.steel);
    const count=Math.max(1,Math.ceil(stableHypot(w.b.x-w.a.x,w.b.y-w.a.y)/1.5));
    for(let i=0;i<=count;i++){
      const p={x:w.a.x+(w.b.x-w.a.x)*i/count,y:w.a.y+(w.b.y-w.a.y)*i/count};
      add("steel",beam(pos(p,0),pos(p,1.08),.045,.045),mats.steel);
    }
    add("stone",beam(pos(w.a,.05),pos(w.b,.05),.09,.1),mats.stone);
  }
  for(const w of surfaceColumns(layout,opts.bundle)){
    const p={x:(w.a.x+w.b.x)/2,y:(w.a.y+w.b.y)/2};
    add("steel",beam(pos(p,0),pos(p,w.zMax),.08,.08),mats.steel);
  }
  for(const w of surfaceCanopyWalls(layout,opts.bundle)){
    add("stone",quad(w.a,w.b,0,.28),mats.stone);
    add(w.canopyPart==="back"?"stone":"glass",quad(w.a,w.b,.28,2.94),w.canopyPart==="back"?mats.stone:mats.glass);
    add("steel",beam(pos(w.a,.95),pos(w.b,.95),.038,.038),mats.steel);
    add("steel",beam(pos(w.a,.28),pos(w.b,.28),.04,.04),mats.steel);
  }
  const entrances=surfaceEntrances(layout,opts.bundle);
  const atlas=document.createElement("canvas");atlas.width=2048;atlas.height=entrances.length*384;
  const ctx=atlas.getContext("2d", { willReadFrequently: true })!;
  entrances.forEach((e,index)=>{
    const y=index*384;
    ctx.fillStyle="#edf0ee";ctx.fillRect(0,y,2048,384);
    ctx.fillStyle=OEDO_MAGENTA;ctx.fillRect(0,y+356,2048,28);
    ctx.fillStyle="#2b3439";ctx.font="600 105px 'GTEki Sign JP',sans-serif";ctx.fillText("大江戸線 新宿駅",280,y+122);
    ctx.font="60px 'GTEki Sign JP',sans-serif";ctx.fillText("Oedo Line Shinjuku",280,y+204);
    ctx.font="48px 'GTEki Sign JP',sans-serif";ctx.fillText(e.labelJa,280,y+280);
    ctx.font="32px 'GTEki Sign JP',sans-serif";ctx.fillText(e.labelEn,280,y+330);
    ctx.fillStyle=OEDO_MAGENTA;ctx.fillRect(38,y+74,184,184);
    ctx.fillStyle="#ffffff";ctx.font="600 80px 'GTEki Sign JP',sans-serif";ctx.fillText("E27",53,y+193);
    const at=(along:number,across:number,z:number)=>new THREE.Vector3(e.center.x+e.u.x*along-e.u.y*across,z,-(e.center.y+e.u.y*along+e.u.x*across));
    add("glass",glazingSheet(e.center,e.u,e.halfWidth,e.halfLength,3.08),mats.glass);
    for(const side of [-1,1]){
      add("steel",beam(at(-e.halfLength,side*e.halfWidth,2.99),at(e.halfLength,side*e.halfWidth,2.99),.075,.09),mats.steel);
      add("steel",beam(at(side*e.halfLength,-e.halfWidth,2.99),at(side*e.halfLength,e.halfWidth,2.99),.075,.09),mats.steel);
    }
    for(let j=1;j<4;j++)add("steel",beam(at(-e.halfLength+e.halfLength*2*j/4,-e.halfWidth,3.08),at(-e.halfLength+e.halfLength*2*j/4,e.halfWidth,3.08),.038,.038),mats.steel);
    // Compact 0.60 m fascia above a 2.70 m entrance clearance, facing the street.
    const sign=new THREE.PlaneGeometry(e.halfWidth*2,.6),uv=sign.attributes.uv!;
    for(let i=0;i<uv.count;i++)uv.setY(i,1-(index+1-uv.getY(i))/entrances.length);
    if (e.id === "poi:exit:1") {
      ctx.fillStyle = "#2b3439";
      ctx.font = "700 136px 'GTEki Sign JP',sans-serif";
      ctx.fillText("出口", 1490, y + 171);
      ctx.font = "700 100px 'GTEki Sign JP',sans-serif";
      ctx.fillText("Exit", 1490, y + 286);
      const wallYaw = Math.atan2(e.u.x, -e.u.y);
      const wallSign = new THREE.PlaneGeometry(e.halfWidth * 1.35, 0.55);
      wallSign.setAttribute("uv", uv.clone());
      wallSign.rotateY(wallYaw).translate(...at(-e.halfLength + 0.05, 0, 2.18).toArray());
      add("signs", wallSign, null as unknown as THREE.Material);
      const strips = new THREE.PlaneGeometry(e.halfWidth * 2, 2.9);
      strips.rotateY(wallYaw).translate(...at(-e.halfLength + 0.025, 0, 1.45).toArray());
      add("exit-wall-strips", strips, track(exitWallStrips()));
      if (opts.stairFinishes) {
        const left = at(-e.halfLength + 1.9, -0.62, -1.3);
        const right = at(-e.halfLength + 1.9, 0.62, -1.3);
        lightExitStairs(opts.stairFinishes.tread, left, right, 0.44);
        lightExitStairs(opts.stairFinishes.riser, left, right, 0.20);
      }
    }
    sign.rotateY(Math.atan2(e.u.x,-e.u.y));const p=at(e.halfLength+.07,0,3.0);sign.translate(p.x,p.y,p.z);
    add("signs",sign,null as unknown as THREE.Material);
    const backing=new THREE.BoxGeometry(e.halfWidth*2,.6,.045);
    backing.rotateY(Math.atan2(e.u.x,-e.u.y));const back=at(e.halfLength,0,3);
    backing.translate(back.x,back.y,back.z);add("steel",backing,mats.steel);
    // Short decorative tactile approach; every stripe remains on existing ground.
    const a=at(e.halfLength+.4,0,0),b=at(e.halfLength+3.3,0,0);
    const stripPoly=strip({x:a.x,y:-a.z},{x:b.x,y:-b.z},.38);
    if(stripPoly[0]!.every(([x,y])=>inside({x,y},streets.pads)&&!inside({x,y},streets.holes))) {
      add("tactile",flat(stripPoly,.012),mats.tactile);
      for(const off of [-.12,0,.12]){const p=at(e.halfLength+.4,off,.018),q=at(e.halfLength+3.3,off,.018);add("tactile",beam(p,q,.017,.012),mats.tactile);}
    }
  });
  // Roofed (E27 roof = 2) runs open to the street beyond the canopies: plain glazing just under canopy height.
  const roofs=surfaceRoofs(layout,opts.bundle,entrances);
  // Flights and their landing share one glazing sheet, including their overlapping overhangs.
  const footprints: Polygon[]=[...roofs,...entrances].map(r=>[[[-1,-1],[1,-1],[1,1],[-1,1]].map(([along,across])=>[
    r.center.x+r.u.x*r.halfLength*along!-r.u.y*r.halfWidth*across!,
    r.center.y+r.u.y*r.halfLength*along!+r.u.x*r.halfWidth*across!,
  ] as [number,number])]);
  const roofPolys=footprints.slice(0,roofs.length);
  // Entrance glazing is slightly higher; keep its footprint out of this sheet too.
  if(roofPolys.length)for(const polygon of polygonClipping.difference(polygonClipping.union(roofPolys[0]!,...roofPolys.slice(1)),...footprints.slice(roofs.length)))add("glass",flat(polygon,3.05),mats.glass);
  for(const r of roofs){
    const at=(along:number,across:number,z:number)=>new THREE.Vector3(r.center.x+r.u.x*along-r.u.y*across,z,-(r.center.y+r.u.y*along+r.u.x*across));
    for(const side of [-1,1]){
      add("steel",beam(at(-r.halfLength,side*r.halfWidth,2.97),at(r.halfLength,side*r.halfWidth,2.97),.075,.09),mats.steel);
      add("steel",beam(at(side*r.halfLength,-r.halfWidth,2.97),at(side*r.halfLength,r.halfWidth,2.97),.075,.09),mats.steel);
    }
  }
  const signTexture=track(new THREE.CanvasTexture(atlas));signTexture.colorSpace=THREE.SRGBColorSpace;
  const signMaterial=track(daylight("#ffffff",signTexture,0,true));signMaterial.side=THREE.FrontSide;
  if(batches.has("signs"))batches.get("signs")!.material=signMaterial;

  const buildings=surfaceBuildingFootprints(surface,layout,opts.bundle);
  for(const b of buildings){
    if (opts.previewNext && departmentStores.buildings.some(store => b.id.startsWith(`${store.id}/`))) continue;
    const h=hash(b.id), style=b.height>65?0:b.usage==="401"?1:(h%4)+1;
    const tint=new THREE.Color().setRGB(.88+(h%9)/100,.88+((h>>>4)%8)/100,.87+((h>>>8)%9)/100);
    const storey=b.storeys&&b.storeys>0?Math.max(3.5,Math.min(4,b.height/b.storeys)):3.8;
    const paint=(g:THREE.BufferGeometry)=>{const n=g.attributes.position!.count,c=new Float32Array(n*3);for(let i=0;i<n;i++)tint.toArray(c,i*3);g.setAttribute("color",new THREE.Float32BufferAttribute(c,3));return g;};
    for(const ring of b.rings)for(let i=1;i<ring.length;i++){
      const a={x:ring[i-1]![0],y:ring[i-1]![1]},q={x:ring[i]![0],y:ring[i]![1]};
      const g=quad(a,q,0,b.height),uv=g.attributes.uv!;
      for(let j=0;j<uv.count;j++)uv.setXY(j,uv.getX(j)/11.2+(h%4)/4,uv.getY(j)/(storey*8)+(h%8)/8);
      add(`facade-${style}`,paint(g),mats.facades[style]!);
      // Slightly recessed-looking generic retail band, with no invented shop names.
      if(b.height>9){const band=quad(a,q,.3,3.5,.025),u=band.attributes.uv!;for(let j=0;j<u.count;j++)u.setXY(j,u.getX(j)/8,u.getY(j)/30.4);add("facade-0",paint(band),mats.facades[0]!);}
      add("roof",quad(a,q,b.height,b.height+.35),mats.roof);
    }
    add("roof",flat(b.rings,b.height+.015),mats.roof);
    if(b.height>35){
      const ring=b.rings[0]!,cx=ring.reduce((s,p)=>s+p[0],0)/ring.length,cy=ring.reduce((s,p)=>s+p[1],0)/ring.length;
      if(inside({x:cx,y:cy},[b.rings])){const g=new THREE.BoxGeometry(3.2,1.9,2.4);g.translate(cx,b.height+.95,-cy);add("roof",g,mats.roof);}
    }
  }
  if (opts.previewNext) root.add(buildDepartmentStores(track));
  // Repeated streetscape props use instances and remain outside every walk pad.
  const trees=streets.furniture.filter(f=>f.tree),lights=streets.furniture.filter(f=>!f.tree);
  const instance=(name:string,g:THREE.BufferGeometry,m:THREE.Material,matrices:THREE.Matrix4[],colors?:THREE.Color[])=>{
    if(!matrices.length){g.dispose();return;}
    const mesh=track(new THREE.InstancedMesh(track(g),m,matrices.length));mesh.name=name;
    matrices.forEach((matrix,i)=>{mesh.setMatrixAt(i,matrix);if(colors)mesh.setColorAt(i,colors[i]!);});mesh.instanceMatrix.needsUpdate=true;mesh.computeBoundingSphere();root.add(mesh);
  };
  const matrix=(p:XY,z:number,sx=1,sy=1,sz=1)=>new THREE.Matrix4().compose(pos(p,z),new THREE.Quaternion(),new THREE.Vector3(sx,sy,sz));
  const foliage:THREE.Matrix4[]=[];const treeColors:THREE.Color[]=[];
  trees.forEach(({p},i)=>{for(let j=0;j<3;j++){foliage.push(matrix({x:p.x+(j-1)*.7,y:p.y+(j%2)*.4},3.5+(j%2)*.6,1.25,1.6,1.25));treeColors.push(new THREE.Color().setRGB(.85+(i%3)*.05,.9,.8));}
    // Planter blocks are original visual context, safely outside walkable pads.
    const box=new THREE.BoxGeometry(1.8,.45,1.8);box.translate(p.x,.225,-p.y);add("stone",box,mats.stone);
  });
  instance("surface-tree-crowns",new THREE.IcosahedronGeometry(1,1),mats.leaf,foliage,treeColors);
  instance("surface-tree-trunks",new THREE.CylinderGeometry(.12,.17,3,6),mats.stone,trees.map(({p})=>matrix(p,1.6)),trees.map(()=>new THREE.Color("#75685b")));
  const lampParts=[new THREE.CylinderGeometry(.055,.095,6,8),new THREE.BoxGeometry(.85,.12,.28)];lampParts[0]!.translate(0,3,0);lampParts[1]!.translate(.32,6,0);
  const lamp=mergeGeometries(lampParts,false)!;lampParts.forEach(g=>g.dispose());instance("surface-streetlights",lamp,mats.steel,lights.map(({p})=>matrix(p,0)));
  for(const {a,b} of surfaceLampRails(surface,layout,opts.bundle,opts.previewNext)){
    add("steel",beam(pos(a,.85),pos(b,.85),.04,.04),mats.steel);
    for(const q of [a,b]){
      const bollard=new THREE.CylinderGeometry(.065,.065,.9,8);bollard.translate(q.x,.45,-q.y);add("steel",bollard,mats.steel);
      const cap=new THREE.CylinderGeometry(.067,.067,.08,8);cap.translate(q.x,.78,-q.y);add("paint",cap,mats.paint);
    }
  }

  for(const [name,batch] of batches){
    const gs=batch.geometries;if(!gs.length)continue;const color=name.startsWith("facade-");
    for(const g of gs){
      if(!g.index)g.setIndex(Array.from({length:g.attributes.position!.count},(_,i)=>i));
      for(const n of Object.keys(g.attributes))if(!["position","normal","uv",...(color?["color"]:[])].includes(n))g.deleteAttribute(n);
      if(!g.attributes.normal)g.computeVertexNormals();
      if(!g.attributes.uv)g.setAttribute("uv",new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position!.count*2),2));
    }
    const merged=mergeGeometries(gs,false)!;gs.forEach(g=>g.dispose());
    const mesh=new THREE.Mesh(track(merged),batch.material);mesh.name=`surface-${name}`;root.add(mesh);
    // The explorer's generic pavement would span the openings in this mesh.
    if (name === "ground") mesh.userData.gteki_street_surface = true;
  }
  const dome=new THREE.Mesh(track(new THREE.SphereGeometry(300,24,12)),track(skyMaterial()));dome.name="surface-sky";dome.frustumCulled=false;dome.renderOrder=-1000;root.add(dome);
  root.userData.drawCallBudget=batches.size+4;root.userData.buildingParts=buildings.length;
  batches.clear();
  return {root,resources,visibility:{entrances,openings:streets.holes,shafts:surfaceStairShafts(layout)}};
}
