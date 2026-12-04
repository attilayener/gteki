import type * as T from "three";
import type { SceneContext } from "@gteki/scene-api";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { buildEscalator, buildStairs } from "../../../../apps/web/src/explorer/greyboxConnectors.ts";
import { cutRegions, type PortalCutResources } from "../../../../apps/web/src/explorer/portalCut.ts";
import { buildCrowd, type Lane } from "../crowd.ts";
import { depatoFrontages, retailShell, type DepatoLayout, type PlanPoint } from "./layout.ts";
import { buildFrontageDisplay, fasciaHeight, retailStyle } from "./frontage-display.ts";
import { buildTenantSigns } from "./tenant-signs.ts";
import { guardDepatoLoad } from "./load-interior.ts";
import { LANDMARK_FACADE, LANDMARK_STREET_BAND, LANDMARK_SIGN } from "../landmark-style.ts";

/** AD 2026-11-22 JST: one neutral retail kit, baked pools, no scene lights. */
export function buildDepatoInterior(ctx: SceneContext, plan: DepatoLayout, envMap?: T.Texture, plaza?: {
  cutout: PlanPoint[];
  clearsCounter: (point: PlanPoint) => boolean;
}, signs?: {
  accent: string;
  doorZ: number;
  zone: { text: string; z: number };
  landmark: string;
}) {
  const THREE = ctx.THREE, root = new THREE.Group(), connectorRoot = new THREE.Group(); root.name = `depato-interior:${plan.input.store.id}`;
  const sunshine = plan.input.flights !== undefined;
  const fullIsetan = plan.input.store.id.startsWith("isetan-shinjuku-");
  const luminePreview = plan.input.store.id.startsWith("lumine-") || plan.input.store.id === "newoman-shinjuku";
  const isetanMain = plan.input.store.id === "isetan-shinjuku-main";
  const phone = ctx.quality === "low";
  const keio = plan.input.store.id === "keio-shinjuku";
  const odakyuOrKeio = keio || plan.input.store.id === "odakyu-shinjuku";
  const fullStore = plan.input.lift !== undefined || odakyuOrKeio;
  const directoryX = plan.aisleX - 6;
  const directoryStops = [plan.stair.from - 2, plan.stair.to + 2];
  const depthTwins:{mesh:T.Mesh;twin:T.Material;original:T.Material}[]=[];
  root.userData.gteki_gtao_depth_twins=depthTwins;
  const style=retailStyle(plan.input.store.id);
  const parcoMain=plan.input.store.id==="ikebukuro-parco";
  const pparco=plan.input.store.id==="ikebukuro-pparco";
  // Flank the cross-aisle beyond the directory.
  const parcoB1Tables:PlanPoint[]=[[82.15,-100.35],[86.1,-99.15]];
  const storePalette=plan.input.palette;
  const [storeAccent,,,signature,landmarkNames]=style;
  const accent=storePalette?.accent??storeAccent;
  const accentColor=new THREE.Color(accent);
  const accentInk=0.2126*accentColor.r+0.7152*accentColor.g+0.0722*accentColor.b<=0.183?"#ffffff":"#000000";
  const english=typeof document!=="undefined"&&document.documentElement?.lang==="en";
  const walkable: T.Mesh[] = [], colliders: T.Mesh[] = [], cameraBlockers: T.Mesh[] = [];
  const physicalGeometry: T.BufferGeometry[] = [];
  const collisionMaterial = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const physical = (g: T.BufferGeometry, target: T.Mesh[], support = false) => {
    // Reject rays outside narrow flights and floor plates before testing their triangles.
    if (target === walkable) g.computeBoundingBox();
    const mesh = new THREE.Mesh(g, collisionMaterial); mesh.visible = false;
    mesh.userData.gteki_role = target === walkable ? "floor" : "collider";
    if (support) mesh.userData.gtekiStairWalkSupport = true;
    physicalGeometry.push(g); target.push(mesh);
  };
  const shape = (y: number, hole: boolean, ceiling = false, footprint = plan.input.footprint, plazaHole = false) => {
    const s = new THREE.Shape(footprint.map(([x,z]) => new THREE.Vector2(x,-z)));
    if (hole) {
      const { x, from, to, width } = plan.stair;
      s.holes.push(new THREE.Path([[x-width/2,-from],[x+width/2,-from],[x+width/2,-to],[x-width/2,-to]].map(([x,z]) => new THREE.Vector2(x!,z!))));
    }
    if (plazaHole) s.holes.push(new THREE.Path(plaza!.cutout.map(([x,z]) => new THREE.Vector2(x,-z))));
    const g = new THREE.ShapeGeometry(s).toNonIndexed(); g.rotateX(-Math.PI/2); g.translate(0,y,0);
    if(ceiling){
      // GTAO's front-face depth pass must see the underside, just like the main render.
      g.setIndex(Array.from({length:g.getAttribute("position").count},(_,i)=>i%3===0?i:i%3===1?i+1:i-1));
      const down=g.toNonIndexed();g.dispose();down.computeVertexNormals();return down;
    }
    return g;
  };
  const cube = (x:number,y:number,z:number,w:number,h:number,d:number,yaw=0) => {
    const g = new THREE.BoxGeometry(w,h,d).toNonIndexed(); g.rotateY(yaw); g.translate(x,y,z); return g;
  };
  const roof = plan.input.roof;
  const footprint = plan.input.footprint;
  const covered = roof ? footprint.flatMap((a, i) => {
    const b = footprint[(i + 1) % footprint.length]!;
    const points = a[0] < roof.edgeX ? [a] : [];
    if ((a[0] < roof.edgeX) !== (b[0] < roof.edgeX)) {
      points.push([roof.edgeX, a[1] + (b[1] - a[1]) * (roof.edgeX - a[0]) / (b[0] - a[0])]);
    }
    return points;
  }) : footprint;
  const walls = (level:string, y:number, clear:number, deck:typeof roof) => {
    const pieces:T.BufferGeometry[]=[];
    const rails:T.BufferGeometry[]=[];
    for (let i=0;i<plan.input.footprint.length;i++) {
      const a=plan.input.footprint[i]!, b=plan.input.footprint[(i+1)%plan.input.footprint.length]!;
      const length=Math.hypot(b[0]-a[0],b[1]-a[1]);
      const cuts=plan.input.entrances.filter(e=>e.level===level).flatMap(e=>{
        const t=((e.point[0]-a[0])*(b[0]-a[0])+(e.point[1]-a[1])*(b[1]-a[1]))/length**2;
        return t>=0 && t<=1 && Math.hypot(e.point[0]-a[0]-t*(b[0]-a[0]),e.point[1]-a[1]-t*(b[1]-a[1]))<0.1 ? [t*length] : [];
      }).sort((a,b)=>a-b);
      const section=(from:number,to:number,bottom:number,height:number,depth=0.16)=>{
        const t=(from+to)/2/length;
        return cube(a[0]+(b[0]-a[0])*t,bottom+height/2,a[1]+(b[1]-a[1])*t,to-from,height,depth,-Math.atan2(b[1]-a[1],b[0]-a[0]));
      };
      const part=(from:number,to:number,bottom=y,height=clear)=>{
        pieces.push(section(from,to,bottom,height));
      };
      if(deck){
        const cut = (deck.edgeX - a[0]) / (b[0] - a[0]) * length;
        const points = cut > 0 && cut < length ? [0, cut, length] : [0, length];
        for (const [j, to] of points.slice(1).entries()) {
          const from = points[j]!;
          if (a[0] + (b[0] - a[0]) * (from + to) / (2 * length) < deck.edgeX) {
            part(from, to);
          } else {
            part(from, to, y, 0.2);
            rails.push(section(from,to,y+1.02,0.07,0.08),section(from,to,y+0.56,0.05,0.05));
            const posts = Math.ceil((to - from) / 4);
            for(let k=0;k<posts;k++){
              const d=from+(to-from)*(k+0.5)/posts;
              rails.push(section(d-0.045,d+0.045,y+0.2,0.84,0.08));
            }
            physical(section(from,to,y,1.1),colliders);
          }
        }
        continue;
      }
      let start=0;
      for(const door of cuts){part(start,door-2);part(door-2,door+2,y+2.8,clear-2.8);start=door+2;}
      part(start,length);
    }
    if(deck){
      const [front,back]=covered.filter(([x])=>x===deck.edgeX).map(([,z])=>z).sort((a,b)=>a-b);
      const passage = plan.stair.to + 2;
      for(const [a,b] of [[front!,passage-2],[passage+2,back!]]) {
        pieces.push(cube(deck.edgeX,y+clear/2,(a!+b!)/2,0.16,clear,b!-a!));
      }
    }
    const merged=mergeGeometries(pieces); pieces.forEach(g=>g.dispose()); return {wallG:merged,rails};
  };
  const levels=plan.floors.map((floor,index)=>{
    const y=plan.height(floor.level), food=floor.category==="food-hall" || floor.category==="sweets";
    // Keep the 7F ceiling below the modeled 30.61m terrace.
    const rise=plan.floors[index+1] ? plan.height(plan.floors[index+1]!.level)-y : Infinity;
    const clear=Math.min(food?3.1:isetanMain&&floor.level==="7F"?3.4:3.8,odakyuOrKeio?rise-0.12:luminePreview?rise-0.2:Infinity);
    const rooftop=(fullIsetan || fullStore || luminePreview) && floor.category==="rooftop";
    const deck = floor.level === roof?.level ? roof : undefined;
    const next=plan.floors[index+1], up=next && plan.flight(next.level), down=index>0 && plan.flight(floor.level);
    const wallHeight=rooftop?(fullIsetan||luminePreview?1.15:1.1):up?plan.height(next.level)-y:clear;
    const plazaHole=Boolean(plaza && index<=3);
    const floorG=shape(y,Boolean(down),false,footprint,plazaHole);
    const ceilingMesh=rooftop?null:new THREE.Mesh(shape(y+clear,Boolean(up),true,deck?covered:footprint,plazaHole));
    const {wallG,rails}=walls(floor.level,y,wallHeight,deck);
    if(plan.input.store.id==="tobu-ikebukuro" && floor.level==="B1"){
      // The x18 station stairs cross Tobu's illustrative B1 ceiling.
      const left=-111, right=-90, front=-159.5, back=-148;
      const resources:PortalCutResources={geometries:[],materials:[],portalMeshes:new Map(),originals:new Map(),clippedMeshes:[],instances:[]};
      cutRegions(ceilingMesh!,[{key:{},bounds:new THREE.Box3(new THREE.Vector3(left,y,front),new THREE.Vector3(right,y+clear+1,back)),clip:null,
        planes:[p=>p.x-left,p=>right-p.x,p=>p.z-front,p=>back-p.z],accepts:()=>true}],resources,new Set(),false);
      if(resources.geometries.length) resources.originals.get(ceilingMesh!)!.geometry.dispose();
    }
    const ceilingG=ceilingMesh?.geometry;
    physical(floorG.clone(),walkable); if(ceilingG)physical(ceilingG.clone(),colliders); physical(wallG.clone(),colliders);
    if(down){
      // The follow boom must clear the upper floor even while its endpoint is over the well.
      physical(cube(plan.stair.x,y+0.08,(plan.stair.from+plan.stair.to)/2,plan.stair.width,0.16,plan.stair.to-plan.stair.from),cameraBlockers);
      cameraBlockers.at(-1)!.userData.gtekiCameraTargetOnly=true;
    }
    if(down)for(const side of [-1,1])physical(cube(plan.aisleX+side*2.13,y+0.55,(plan.stair.from+plan.stair.to)/2,0.025,1.1,plan.stair.to-plan.stair.from),colliders);
    const plazaBounds = plazaHole ? new THREE.Box2().setFromPoints(plaza!.cutout.map(([x,z])=>new THREE.Vector2(x,z))).expandByScalar(2) : null;
    const allows = (point:PlanPoint) => (!deck || point[0]+0.6<deck.edgeX) &&
      (!plazaBounds || !plazaBounds.containsPoint(new THREE.Vector2(...point))) &&
      (floor.level!=="B1" || !plaza?.clearsCounter(point));
    const { width, counters, capacity } = depatoFrontages(plan, floor, ctx.bundle,
      odakyuOrKeio&&rooftop?[]:plan.counters, allows);
    const counterWidth=signs?1.5:width;
    for(const {x,z,facing,showcaseWidth,kind} of counters){
      const span=showcaseWidth??counterWidth;
      if(kind==="boutique" || kind==="accessories"){
        physical(cube(x-facing*1.49,y+1.17,z,0.16,2.34,span-0.16),colliders);
        for(const side of [-1,1])physical(cube(x-facing*0.5,y+1.17,z+side*(span/2-0.135),2.02,2.34,0.11),colliders);
      }else physical(cube(x,y+(kind==="fragrance"?0.55:0.475),z,1.1,kind==="fragrance"?1.1:0.95,span),colliders);
    }
    const treatment=plan.input.floorTreatments?.[floor.level];
    const tables=treatment?.tables??(parcoMain&&floor.level==="B1"?parcoB1Tables:[]);
    const racks=treatment?.racks??[], figures=treatment?.figures??[], seating=treatment?.seating??[];
    for(const [x,z] of seating){
      physical(cube(x,y+0.36,z,0.65,0.72,0.65),colliders);
      for(const side of [-1,1])physical(cube(x,y+0.40,z+side*0.55,0.37,0.80,0.40),colliders);
    }
    for(const [x,z] of tables){
      physical(cube(x,y+0.32,z,0.85,0.64,1.25),colliders);
    }
    for(const [x,z] of racks)physical(cube(x,y+0.905,z,0.68,1.81,2.50),colliders);
    for(const [x,z] of figures)physical(cube(x,y+0.85,z,0.94,1.70,1.02),colliders);
    for(const lift of plan.input.lifts??[]){
      if(floor.level===lift.from || floor.level===lift.to)physical(cube(lift.x,y+1.1,lift.z+0.85,1.8,2.2,0.1),colliders);
    }
    if(plan.input.lift)for(const z of directoryStops)physical(directoryStand(y,z),colliders);
    return {floor,index,y,food,clear,up,down,floorG,ceilingG,wallG,deck,rooftop,counters,counterWidth,capacity,rails,tables,racks,figures,seating};
  });
  function directoryStand(y:number,z:number) {
    return cube(directoryX-0.17,y+0.925,z,0.32,1.85,4);
  }
  const flights=levels.slice(1).flatMap((upper,i)=>{
    if(!upper.down)return [];
    const lower=levels[i]!, {x,from,to}=plan.stair;
    return [-1,1].map(side=>{
      const a=new THREE.Vector3(x+side*0.95,side<0?lower.y:upper.y,from);
      const b=new THREE.Vector3(x+side*0.95,side<0?upper.y:lower.y,to);
      const mode=upper.down;
      const parts=mode==="stairs"?buildStairs(a,b,1,ctx.quality):buildEscalator(a,b,ctx.quality);
      if(fullIsetan && upper.rooftop && side>0){
        // The walk support is excluded from camera casts. Stop the uphill boom on the rendered treads.
        const treads=parts.filter(p=>p.material==="escStep"&&!p.walkableOnly);
        const g=new THREE.BufferGeometry();g.setAttribute("position",new THREE.Float32BufferAttribute(treads.flatMap(p=>p.position),3));
        physical(g,cameraBlockers);
        cameraBlockers.at(-1)!.userData.gtekiCameraTargetOnly=true;
      }
      for(const part of parts.filter(p=>p.role)) {
        const g=new THREE.BufferGeometry(); g.setAttribute("position",new THREE.Float32BufferAttribute(part.position,3)); g.computeVertexNormals();
        physical(g,part.role==="walkable"?walkable:colliders,part.walkableOnly===true);
        if(part.role==="walkable"){
          const mesh=walkable.at(-1)!; mesh.userData.gteki_role=mode; connectorRoot.add(mesh);
        }
      }
      // The shared family supplies steps, skirts, glass and rubber. Yellow nosings are store-neutral.
      return {lower:i,upper:i+1,a,b,parts,mode};
    });
  });
  const bridges:T.BufferGeometry[]=[];
  for(const e of plan.input.entrances){
    const n=ctx.bundle.nodes.find(n=>n.id===e.outsideNode)!;
    const a=new THREE.Vector3(...ctx.enuToRenderer({...n.position,z:n.position.z!})), b=new THREE.Vector3(e.point[0],plan.height(e.level),e.point[1]);
    // Overlap the footprint: an entrance point rounded off the sloping edge must not leave a floor crack.
    b.add(new THREE.Vector3(b.x-a.x,0,b.z-a.z).normalize().multiplyScalar(0.5));
    const normal=new THREE.Vector3(b.z-a.z,0,a.x-b.x).normalize().multiplyScalar(2);
    const corners=[a.clone().add(normal),a.clone().sub(normal),b.clone().sub(normal),b.clone().add(normal)];
    const g=new THREE.BufferGeometry();g.setAttribute("position",new THREE.Float32BufferAttribute([0,1,2,0,2,3].flatMap(i=>corners[i]!.toArray()),3));g.computeVertexNormals();
    physical(g.clone(),walkable);bridges.push(g);
  }
  let geometries:T.BufferGeometry[]=[], materials:T.Material[]=[], textures:T.Texture[]=[];
  let groups:T.Group[]=[], shellGroups:T.Group[]=[], landingGroups:T.Group[]=[], flightGroups:T.Group[]=[], loaded=false;
  let avatar:{x:number;y:number;z:number}|null=null;
  let crowds:(ReturnType<typeof buildCrowd>|null)[]=[];
  const retain=<G extends T.BufferGeometry>(g:G)=>{geometries.push(g);return g;};
  const basic=(color:string)=>{const m=new THREE.MeshBasicMaterial({color,side:THREE.DoubleSide,fog:false});materials.push(m);return m;};
  const standard=(color:string,roughness:number,emissive=0)=>{
    const m=new THREE.MeshStandardMaterial({color,roughness,envMap,envMapIntensity:0.8,emissive:color,emissiveIntensity:emissive,side:THREE.DoubleSide,fog:false});materials.push(m);return m;
  };
  const glass=()=>{const m=standard("#b4c4c0",0.32);m.transparent=true;m.opacity=0.28;m.depthWrite=false;m.metalness=0.08;return m;};
  const load=()=>{
    // Allowed interim baked gradient: same 4.4 m tile as the downlight grid, no runtime pool lights.
    const pixels=new Uint8Array(64*64*4);
    for(let z=0;z<64;z++)for(let x=0;x<64;x++){
      const pool=Math.exp(-((x-32)**2+(z-32)**2)/170), value=0.70+0.30*pool;
      const at=(z*64+x)*4;pixels.set([255*value,252*value,246*value,255],at);
    }
    const pool=new THREE.DataTexture(pixels,64,64);pool.colorSpace=THREE.SRGBColorSpace;pool.wrapS=pool.wrapT=THREE.RepeatWrapping;pool.repeat.set(1/4.4,1/4.4);pool.offset.set(0.5,0.5);pool.needsUpdate=true;textures.push(pool);
    const glassMat=glass(), bronze=standard(storePalette?.accent??LANDMARK_FACADE.F4_darkBronze,0.5,0.12), glow=basic(LANDMARK_STREET_BAND.glow);
    glassMat.forceSinglePass=phone;
    const entranceGlass=basic("#879e9e");
    entranceGlass.transparent=true;entranceGlass.opacity=0.28;entranceGlass.depthWrite=false;entranceGlass.forceSinglePass=true;
    const atlasPx=1024, signFont=(px:number)=>`600 ${px}px "GTEki Sign JP"`;
    const measure=typeof document==="undefined"?null:document.createElement("canvas").getContext("2d")!;
    const newPage=()=>{
      const canvas=typeof document==="undefined"?null:document.createElement("canvas");
      const material=basic("#ffffff");
      material.side=THREE.FrontSide;
      if(canvas){
        canvas.width=canvas.height=atlasPx;
        const texture=new THREE.CanvasTexture(canvas);
        texture.colorSpace=THREE.SRGBColorSpace;
        material.map=texture;textures.push(texture);
      }
      const paint=canvas?.getContext("2d");
      if(paint)paint.textAlign="center";
      return {material,paint,pieces:[] as T.BufferGeometry[],x:0,y:0,lineHeight:0};
    };
    const textWidth=(text:string,px:number)=>{
      if(!measure)return text.length*px;
      measure.font=signFont(px);
      return measure.measureText(text).width;
    };
    const directoryPage=newPage();
    const directoryWidth=512, rowHeight=39, headerHeight=45;
    const rows=[...levels].reverse().map(({floor,capacity})=>({...floor.label,...capacity}));
    if(roof)rows.unshift({level:"RF",ja:roof.label.ja.replace(/^RF /,""),en:roof.label.en.replace(/^RF /,""),
      floorId:"RF",listings:0,bays:0,gap:0,reason:"",incomplete:false});
    const directoryHeight=headerHeight+rows.length*rowHeight;
    const directoryPaint=directoryPage.paint;
    if(directoryPaint){
      directoryPaint.textAlign="left";
      directoryPaint.fillStyle=accent;directoryPaint.fillRect(0,0,directoryWidth,headerHeight);
      directoryPaint.fillStyle=accentInk;directoryPaint.font=signFont(22);
      directoryPaint.fillText(english?plan.input.store.name.en:plan.input.store.name.ja,12,29,directoryWidth-24);
      for(const [i,{level,ja,en,gap,incomplete}] of rows.entries()){
        const y=headerHeight+i*rowHeight;
        directoryPaint.fillStyle=i%2?"#EFE9DD":"#ded5c3";directoryPaint.fillRect(0,y,directoryWidth,rowHeight);
        directoryPaint.fillStyle=LANDMARK_SIGN.band;directoryPaint.font=signFont(22);
        directoryPaint.fillText(level,11,y+25,64);
        directoryPaint.font=signFont(18);
        directoryPaint.fillText(ja+(gap?` / 未配置 ${gap} 件`:"")+(incomplete?" / 一部のみ":""),80,y+15,directoryWidth-117);
        directoryPaint.font=signFont(15);
        directoryPaint.fillText(en+(gap?` / ${gap} without bays`:"")+(incomplete?" / Directory incomplete":""),80,y+32,directoryWidth-117);
        if(signature==="attractions"){
          directoryPaint.font="600 22px system-ui";
          directoryPaint.fillText(level.startsWith("B")?"↓":level==="1F"?"→":"↑",478,y+24);
        }
      }
    }
    const instance=(group:T.Group,g:T.BufferGeometry,m:T.Material,positions:{x:number;y:number;z:number}[])=>{
      retain(g);const mesh=new THREE.InstancedMesh(g,m,positions.length),matrix=new THREE.Matrix4();
      positions.forEach(({x,y,z},i)=>mesh.setMatrixAt(i,matrix.makeTranslation(x,y,z)));mesh.computeBoundingSphere();group.add(mesh);return mesh;
    };
    const matteNormal=new THREE.MeshNormalMaterial({side:THREE.DoubleSide,blending:THREE.NoBlending,transparent:true,opacity:0});
    matteNormal.allowOverride=false;
    materials.push(matteNormal);
    const matte=(mesh:T.Mesh)=>{depthTwins.push({mesh,twin:matteNormal,original:mesh.material as T.Material});return mesh;};
    for(const l of levels){
      const group=new THREE.Group(), landing=new THREE.Group();groups.push(group);landingGroups.push(landing);root.add(group,landing);
      const firstSight=l.floor.level==="1F"?signature:undefined;
      const treatment=plan.input.floorTreatments?.[l.floor.level];
      const lumine=plan.input.store.id==="lumine-ikebukuro";
      const newoman=plan.input.store.id==="newoman-shinjuku" && l.floor.level==="1F";
      const palette=treatment?.palette??storePalette;
      const floorColor=palette&&retailShell.floors[palette.floor], wallColor=palette&&retailShell.wall;
      const retailHall=treatment?.finish==="retail-tile";
      const wallMarker=treatment?.wallMarker;
      const framedDirectory=treatment?.directory==="framed";
      const fm=basic(floorColor??(retailHall?"#fff9ef":firstSight==="arcade"?"#fffaf3":firstSight==="observatory"?"#575356":firstSight==="concourse"?"#efe2c6":"#d6cfc2"));
      const worldFloorUV=(geometry:T.BufferGeometry)=>{
        const positions=geometry.getAttribute("position");
        geometry.setAttribute("uv",new THREE.Float32BufferAttribute(Array.from({length:positions.count},(_,i)=>[positions.getX(i),positions.getZ(i)]).flat(),2));
      };
      if(treatment?.finish){
        worldFloorUV(l.floorG);
        // Bake the tile joints into the existing floor draw. Repeat along the hall.
        const {left,right}=plan.bounds, span=right-left, width=2048, height=176;
        const data=new Uint8Array(width*height*4);
        const aisleLeft=plan.aisleX-2;
        const groutDistance=(coordinate:number,tile:number)=>Math.abs(coordinate-Math.round(coordinate/tile)*tile);
        // A 1.8 cm joint is narrower than one texel. Bake its coverage to avoid broken lines.
        const jointCoverage=(distance:number,texel:number)=>Math.min(0.018/texel,Math.max(0,(0.009+texel/2-distance)/texel));
        for(let x=0;x<width;x++){
          const worldX=left+(x+0.5)*span/width, across=worldX-aisleLeft;
          const stone=palette?[255,255,255]:retailHall?[235,225,209]:across>=0&&across<4?[211,185,151]:[181,179,174];
          const poolX=groutDistance(worldX,4.4)*64/4.4;
          const jointX=jointCoverage(groutDistance(worldX-plan.aisleX+0.7,1.4),span/width);
          for(let z=0;z<height;z++){
            const worldZ=(z+0.5)*4.4/height, poolZ=groutDistance(worldZ,4.4)*64/4.4;
            const grout=retailHall
              ? 1-(parcoMain?0.26:0.14)*Math.max(jointX,jointCoverage(groutDistance(worldZ+0.375,1.1),4.4/height))
              : groutDistance(across,1)<0.018 || groutDistance(worldZ,1.1)<0.018 ? 0.74 : 1;
            const softPools=lumine||luminePreview;
            const ambient=softPools?0.82:0.70;
            const shade=(ambient+(softPools?0.18:0.30)*Math.exp(-(poolX**2+poolZ**2)/170))*grout;
            const at=(z*width+x)*4;
            data[at]=stone[0]!*shade;data[at+1]=stone[1]!*shade;data[at+2]=stone[2]!*shade;data[at+3]=255;
          }
        }
        const tile=new THREE.DataTexture(data,width,height);
        tile.colorSpace=THREE.SRGBColorSpace;
        tile.wrapT=THREE.RepeatWrapping;
        tile.repeat.set(1/span,1/4.4);tile.offset.x=-left/span;
        tile.magFilter=THREE.LinearFilter;tile.minFilter=THREE.LinearMipmapLinearFilter;
        tile.generateMipmaps=true;tile.anisotropy=4;tile.needsUpdate=true;textures.push(tile);
        fm.color.set(floorColor??"#ffffff");fm.map=tile;
      }else if(!lumine && (fullStore||fullIsetan||sunshine||luminePreview)){
        fm.lightMap=pool;fm.lightMapIntensity=3.3;
      }else{
        fm.map=pool;
        worldFloorUV(l.floorG);
      }
      // Preserve the floor contrast under the shared next grade.
      if(parcoMain||pparco||lumine)fm.color.multiplyScalar(0.7);
      const shell=l.ceilingG?[l.ceilingG.clone(),l.wallG.clone()]:[l.wallG.clone()];
      shell.forEach((g,i)=>{
        const positions=g.getAttribute("position"), normals=g.getAttribute("normal"), colors:number[]=[];
        for(let v=0;v<positions.count;v++){
          // Keep the concourse-facing portal wall at its original station value.
          const stationSide=!newoman && (l.rooftop || i===1) && positions.getZ(v)<plan.bounds.front && normals.getZ(v)<-0.9;
          const warmEnd=wallMarker && positions.getZ(v)>wallMarker[1]-1;
          const c=new THREE.Color(stationSide?"#9daaa7":wallColor??(i===0&&!l.rooftop?retailHall?"#fffcf4":"#fff2dc":retailHall?"#d5c8b8":warmEnd?"#baa183":(fullStore||fullIsetan||luminePreview)?"#9e8c72":"#776c60"));colors.push(c.r,c.g,c.b);
        }
        g.setAttribute("color",new THREE.Float32BufferAttribute(colors,3));
      });
      // Finish the slab's well reveals between the lower ceiling and upper floor.
      if(l.up){
        const top=levels[l.index+1]!.y,bottom=l.y+l.clear,h=top-bottom,{x,from,to,width}=plan.stair;
        const reveals=[...[-1,1].map(side=>cube(x+side*(width/2+0.04),(top+bottom)/2,(from+to)/2,0.08,h,to-from)),
          ...[from-0.04,to+0.04].map(z=>cube(x,(top+bottom)/2,z,width+0.16,h,0.08))];
        for(const g of reveals){const c=new THREE.Color(wallColor??"#c1b9aa");g.setAttribute("color",new THREE.Float32BufferAttribute(Array.from({length:g.getAttribute("position").count},()=>[c.r,c.g,c.b]).flat(),3));shell.push(g);}
      }
      const shellG=retain(mergeGeometries(shell));shell.forEach(g=>g.dispose());const shellMat=basic("#ffffff");shellMat.vertexColors=true;
      shellMat.fog=false; // The station's 90 m fog must not turn the aisle end walls black.
      // Both store shells remain visible through the well and behind the landing camera.
      const floorMesh=matte(new THREE.Mesh(l.floorG,fm)),shellMesh=new THREE.Mesh(shellG,shellMat);
      floorMesh.name=`retail-floor-${l.floor.level}`;shellMesh.name=`retail-shell-${l.floor.level}`;
      const shellGroup=new THREE.Group();shellGroups.push(shellGroup);shellGroup.add(floorMesh,shellMesh);root.add(shellGroup);
      const pad=cube(plan.aisleX,l.y-0.035,plan.stair.to+1,5,0.07,2);
      if(treatment?.finish)worldFloorUV(pad);
      retain(pad);landing.add(matte(new THREE.Mesh(pad,fm)));
      const discs:{x:number;y:number;z:number}[]=[];
      if(!l.rooftop)for(let z=Math.ceil(plan.bounds.front/4.4)*4.4;z<plan.bounds.back;z+=4.4)for(let x=Math.ceil(plan.bounds.left/4.4)*4.4;x<plan.bounds.right;x+=4.4){
        if((!l.deck || x<l.deck.edgeX) && (!sunshine || (Math.abs(x-plan.aisleX)<16 && z>plan.stair.from-12 && z<plan.stair.to+16)) && plan.contains([x,z]) && !(Math.abs(x-plan.stair.x)<2.3 && z>plan.stair.from && z<plan.stair.to))discs.push({x,y:l.y+l.clear-0.025,z});
      }
      if(!l.rooftop){
        const downlight=phone?new THREE.CircleGeometry(0.12,8).rotateX(Math.PI/2):new THREE.CylinderGeometry(0.12,0.12,0.025,fullIsetan?6:8);
        instance(group,downlight,glow,discs);
      }
      if(l.counters.length){
        const display=buildFrontageDisplay(THREE,style,l.floor,l.y,l.clear,l.counterWidth,l.counters,phone,palette,parcoMain,l.tables,l.racks,l.figures,lumine,l.seating,newoman);
        retain(display.geometry);materials.push(display.material);group.add(display);
      }
      const accents:T.BufferGeometry[]=[], frames:T.BufferGeometry[]=[], glassPieces:T.BufferGeometry[]=[], bays:T.BufferGeometry[]=[], lit:T.BufferGeometry[]=[];
      for(const {x,z,facing,kind,showcaseWidth,listing,goods} of l.counters){
        if(kind==="accessories" && goods && l.floor.tenants[listing!]!.category==="Jewelry"){
          const span=showcaseWidth!-0.66;
          glassPieces.push(cube(x-facing*0.44,l.y+0.94,z,1.16,0.018,span));
          glassPieces.push(cube(x+facing*0.154,l.y+0.74,z,0.018,0.38,span));
          for(const side of [-1,1])glassPieces.push(cube(x-facing*0.44,l.y+0.74,z+side*span/2,1.16,0.38,0.018));
        }
        if(kind!=="fragrance")continue;
        const span=(showcaseWidth??l.counterWidth)-0.22;
        glassPieces.push(cube(x+facing*0.06,l.y+1.08,z,0.9,0.024,span));
        glassPieces.push(cube(x+facing*0.51,l.y+0.90,z,0.018,0.326,span));
        for(const side of [-1,1])glassPieces.push(cube(x+facing*0.06,l.y+0.90,z+side*span/2,0.9,0.326,0.018));
      }
      frames.push(...l.rails.map(g=>g.clone()));
      // Repeated shallow bays and a warm cove frame the main aisle without runtime lights.
      const squareDoors=!plan.input.entrances.some(e=>e.inward);
      if(palette || squareDoors) {
      for(const axis of [0,1] as const){
        const cross=axis===0?1:0, lo=axis===0?plan.bounds.front:plan.bounds.left, hi=axis===0?plan.bounds.back:plan.bounds.right;
        for(let v=Math.ceil(lo/4.4)*4.4-2.2;v<hi;v+=4.4){
          if(v<=lo)continue;
          const ends=plan.input.footprint.flatMap((a,i)=>{
            const b=plan.input.footprint[(i+1)%plan.input.footprint.length]!;
            return (a[cross]<=v&&b[cross]>v)||(b[cross]<=v&&a[cross]>v)?[a[axis]+(b[axis]-a[axis])*(v-a[cross])/(b[cross]-a[cross])]:[];
          }).sort((a,b)=>a-b);
          for(let i=0;i<ends.length;i+=2){
            const from=ends[i]!,to=ends[i+1]!, cut=axis===0?[plan.stair.x-plan.stair.width/2,plan.stair.x+plan.stair.width/2]:[plan.stair.from,plan.stair.to];
            const overWell=axis===0?v>plan.stair.from&&v<plan.stair.to:Math.abs(v-plan.stair.x)<plan.stair.width/2;
            const spans=l.index+1<levels.length&&overWell?[[from,Math.min(to,cut[0]!)],[Math.max(from,cut[1]!),to]]:[[from,to]];
            const depth=palette ? 0.04 : 0.16;
            for(const [a,b] of spans)if(b!>a!)bays.push(cube(axis===0?(a!+b!)/2:v,l.y+l.clear-depth/2,axis===0?v:(a!+b!)/2,axis===0?b!-a!:0.1,depth,axis===0?0.1:b!-a!));
          }
        }
      }
      }
      if(squareDoors)for(const side of [-1,1])for(const [from,to] of [[plan.bounds.front+0.5,plan.stair.from],[plan.stair.to,plan.bounds.back-0.5]]){
        bays.push(cube(plan.aisleX+side*1.6,l.y+l.clear-0.18,(from!+to!)/2,0.18,0.36,to!-from!));
        lit.push(cube(plan.aisleX+side*1.48,l.y+l.clear-0.13,(from!+to!)/2,0.08,0.05,to!-from!));
      }
      const pages:ReturnType<typeof newPage>[]=[];
      const sections=new Map<number,ReturnType<typeof newPage>>();
      const slot=(section:number,width:number,height:number)=>{
        let page=sections.get(section);
        if(page && page.x+width>atlasPx){page.x=0;page.y+=page.lineHeight;page.lineHeight=0;}
        if(!page || page.y+height>atlasPx){
          page=newPage();pages.push(page);sections.set(section,page);
        }
        const x=page.x,y=page.y;
        page.x+=width;page.lineHeight=Math.max(page.lineHeight,height);
        return {page,x,y,width,height};
      };
      const quad=(s:ReturnType<typeof slot>,x:number,y:number,z:number,yaw:number,width:number,height:number,text=true)=>{
        const g=new THREE.PlaneGeometry(width,height).toNonIndexed(),uv=g.getAttribute("uv");
        for(let i=0;i<uv.count;i++){
          uv.setX(i,(s.x+(text?1+uv.getX(i)*(s.width-2):1))/atlasPx);
          uv.setY(i,1-(s.y+(text?1+(1-uv.getY(i))*(s.height-2):1))/atlasPx);
        }
        g.rotateY(yaw);g.translate(x,y,z);s.page.pieces.push(g);
      };
      const storeName={
        ja:english?`${plan.input.store.name.en} ${l.floor.level}`:`${plan.input.store.name.ja} ${l.floor.level}`,
        en:english?l.floor.label.en:"",
      };
      const wayfinding=(name:typeof storeName,header:boolean)=>{
        const ja=header?32:24,en=ja*LANDMARK_SIGN.enScale,padding=12,height=name.en?68:49;
        const s=slot(-1,Math.min(atlasPx,Math.ceil(Math.max(textWidth(name.ja,ja),textWidth(name.en,en)))+padding),height);
        const paint=s.page.paint;
        if(paint){
          paint.fillStyle=header?LANDMARK_SIGN.band:"#EFE9DD";paint.fillRect(s.x,s.y,s.width,s.height);
          paint.fillStyle=header?LANDMARK_SIGN.letters:LANDMARK_SIGN.band;paint.textBaseline="middle";
          paint.font=signFont(ja);paint.fillText(name.ja,s.x+s.width/2,s.y+height*(name.en?0.34:0.5),s.width-padding);
          if(name.en){paint.font=signFont(en);paint.fillText(name.en,s.x+s.width/2,s.y+height*0.74,s.width-padding);}
        }
        return s;
      };
      const headerSlot=wayfinding(storeName,true);
      const directorySlot={page:{...directoryPage,pieces:[] as T.BufferGeometry[]},x:0,y:0,width:directoryWidth,height:directoryHeight};
      const board=(x:number,y:number,z:number,s:typeof headerSlot,yaw=0,width=3.8,height=0.6)=>{
        const labelHeight=height*0.88;
        const labelWidth=s.width/s.height*labelHeight, scale=Math.min(1,(width-0.1)/labelWidth);
        for(const face of [0,1,-1]){
          const text=face!==0;
          quad(s,x+Math.sin(yaw)*face*0.002,y,z+Math.cos(yaw)*face*0.002,yaw+(face<0?Math.PI:0),
            text?labelWidth*scale:width,text?labelHeight*scale:height,text);
        }
      };
      for(const sign of buildTenantSigns(THREE,l.floor.level,l.y+fasciaHeight(l.clear),l.counterWidth,l.counters,l.floor.tenants,
        l.y+fasciaHeight(l.clear,true),l.y+fasciaHeight(l.clear,true,true),palette!==undefined,lumine,newoman)){
        sign.traverse(object=>{if(object instanceof THREE.Mesh)retain(object.geometry);});
        materials.push(sign.material);
        if(sign.material.map)textures.push(sign.material.map);
        group.add(sign);
      }
      const signScale=192;
      const panel=(section:number,lines:{text:string;px:number}[],back:string,ink:string)=>{
        const padding=16;
        const width=Math.min(440,Math.ceil(Math.max(...lines.map(line=>textWidth(line.text,line.px))))+padding);
        const height=Math.ceil(lines.reduce((h,line)=>h+line.px*1.15,padding));
        const s=slot(section,width,height);
        const paint=s.page.paint;
        if(paint){
          paint.fillStyle=back;paint.fillRect(s.x,s.y,width,height);
          paint.fillStyle=ink;paint.textBaseline="middle";
          let top=s.y+padding/2;
          for(const {text,px} of lines){
            const step=px*1.15;
            paint.font=signFont(px);paint.fillText(text,s.x+width/2,top+step/2,width-padding);
            top+=step;
          }
        }
        return s;
      };
      const signFace=(s:ReturnType<typeof slot>,x:number,y:number,z:number,yaw:number)=>{
        quad(s,x,y,z,yaw,s.width/signScale,s.height/signScale);
      };
      if(wallMarker){
        const [x,z]=wallMarker;
        const marker=panel(-1,[{text:l.floor.level,px:48}],accent,accentInk);
        signFace(marker,x,l.y+2.2,z,Math.PI);
      }
      if(!phone && l.counters.some(bay=>bay.dressed)){
        const panels=l.counters.filter(bay=>bay.dressed).flatMap(({x,z,facing,showcaseWidth=l.counterWidth})=>[
          cube(x+facing*0.52,l.y+0.745,z,0.014,0.35,showcaseWidth-0.16),
          ...[-1,1].map(side=>cube(x,l.y+0.745,z+side*(showcaseWidth-0.18)/2,1.04,0.35,0.014)),
        ]);
        const glazing=basic("#e9f6f3");glazing.transparent=true;glazing.opacity=0.12;glazing.depthWrite=false;glazing.forceSinglePass=true;
        group.add(new THREE.Mesh(retain(mergeGeometries(panels)),glazing));
        panels.forEach(g=>g.dispose());
      }
      const hang=(s:ReturnType<typeof slot>,x:number,y:number,z:number)=>{
        const top=y+s.height/signScale/2,ceiling=l.y+l.clear;
        frames.push(cube(x,(top+ceiling)/2,z,0.04,ceiling-top,0.035));
      };
      const tenantBlade=(text:string,x:number,z:number,yaw:number)=>{
        const blade=panel(-1,[{text,px:58}],"#EFE9DD",LANDMARK_SIGN.band),y=l.y+2.8;
        signFace(blade,x,y,z,yaw);
        signFace(blade,x-Math.sin(yaw)*0.024,y,z-Math.cos(yaw)*0.024,yaw+Math.PI);
        hang(blade,x,y,z);
      };
      if(signs){
        const index=l.floor.tenants.findIndex(name=>name.ja===signs.landmark);
        const bay=l.counters.find(c=>c.listing===index)!;
        const blade=panel(-1,[{text:signs.landmark,px:58}],"#EFE9DD",LANDMARK_SIGN.band);
        const bladeX=bay.x+bay.facing*(0.475+blade.width/signScale/2);
        signFace(blade,bladeX,l.y+2.8,bay.z,Math.PI);
        signFace(blade,bladeX,l.y+2.8,bay.z+0.024,0);
        hang(blade,bladeX,l.y+2.8,bay.z);
      }
      const leaves:T.BufferGeometry[]=[];
      const leaf=(x:number,z:number,yaw:number)=>leaves.push(new THREE.PlaneGeometry(1.3,2.6).toNonIndexed().rotateY(yaw).translate(x,l.y+1.3,z));
      for(const e of plan.input.entrances.filter(e=>e.level===l.floor.level)){
        if(e.inward){
          const [nx,nz]=e.inward,yaw=Math.atan2(nx,nz),tx=nz,tz=-nx;
          const [x,z]=e.point, facing=yaw+Math.PI;
          board(e.point[0],l.y+2.45,e.point[1],headerSlot,yaw,3.8,0.6);
          accents.push(cube(x,l.y+2.76,z,4,0.12,0.3,yaw));
          for(const side of [-1,1]){
            frames.push(cube(e.point[0]+tx*side*1.85,l.y+1.35,e.point[1]+tz*side*1.85,0.08,2.7,0.3,yaw));
            leaf(e.point[0]+nx*0.65+tx*side*1.8,e.point[1]+nz*0.65+tz*side*1.8,yaw+Math.PI/2);
          }
          if(firstSight==="cosmetics"||firstSight==="concourse"){
            const half=firstSight==="concourse"?3:2;
            for(const side of [-1,1]){
              accents.push(cube(x+nx*5+tx*side*half,l.y+0.012,z+nz*5+tz*side*half,0.09,0.012,9,yaw));
              accents.push(cube(x+nx*5+tx*side*half,l.y+l.clear-0.12,z+nz*5+tz*side*half,0.13,0.12,9,yaw));
            }
            const zoneText=firstSight==="cosmetics"?(english?"Cosmetics":"化粧品"):(english?"Shops":"専門店街");
            const zone=panel(-1,[{text:zoneText,px:48}],accent,accentInk);
            const zx=x+nx*5.2+tx*1.15,zz=z+nz*5.2+tz*1.15,zy=l.y+Math.min(l.clear-0.37,3.05);
            signFace(zone,zx,zy,zz,facing);hang(zone,zx,zy,zz);
          }
          if(landmarkNames){
            const landmarks=l.counters.filter(c=>c.listing!==undefined&&landmarkNames.includes(l.floor.tenants[c.listing]!.ja))
              .sort((a,b)=>Math.hypot(a.x-x,a.z-z)-Math.hypot(b.x-x,b.z-z));
            const [doorLandmark,aisleLandmark]=firstSight?landmarks:[];
            if(doorLandmark){
              tenantBlade(l.floor.tenants[doorLandmark.listing!]!.ja,x+nx*4-tx*0.45,z+nz*4-tz*0.45,facing);
            }
            if(aisleLandmark&&firstSight==="cosmetics"){
              tenantBlade(l.floor.tenants[aisleLandmark.listing!]!.ja,aisleLandmark.x+aisleLandmark.facing*1.3,aisleLandmark.z,0);
            }
          }
          if(firstSight==="observatory"){
            const lx=x+nx*8+tx*2.5,lz=z+nz*8+tz*2.5;
            accents.push(cube(lx,l.y+1.55,lz,3.9,3.1,0.12,yaw));
            for(const offset of [-1.25,0,1.25]){
              const dx=lx+tx*offset-nx*0.08,dz=lz+tz*offset-nz*0.08;
              bays.push(cube(dx,l.y+1.13,dz,0.99,2.25,0.035,yaw));
              frames.push(cube(dx-nx*0.025,l.y+1.13,dz-nz*0.025,0.021,2.2,0.025,yaw));
            }
            const destination=panel(-1,[{text:english?"Observatory ↓ B1":"展望台 ↓ B1",px:48}],accent,accentInk);
            signFace(destination,lx-nx*0.075,l.y+2.68,lz-nz*0.075,facing);
          }
          continue;
        }
        const front=e.point[1]===plan.bounds.front,yaw=front?0:Math.PI/2;
        board(e.point[0],l.y+2.45,e.point[1],headerSlot,yaw,3.8,0.6);
        // Identical bronze lintel/reveals on every entrance, inside and outside.
        accents.push(cube(e.point[0],l.y+2.76,e.point[1],front?4:0.3,0.12,front?0.3:4));
        // Bronze double doorway; clear centre remains walkable in either direction.
        for(const side of [-1,1])frames.push(cube(e.point[0]+(front?side*1.85:0),l.y+1.35,e.point[1]+(front?0:side*1.85),front?0.08:0.3,2.7,front?0.3:0.08));
        // Glazed leaves stand open against the jambs, never across the walk line.
        for(const side of [-1,1])leaf(e.point[0]+(front?side*1.8:-0.65),e.point[1]+(front?0.65:side*1.8),front?Math.PI/2:0);
      }
      if(leaves.length){const g=retain(mergeGeometries(leaves));leaves.forEach(leaf=>leaf.dispose());group.add(new THREE.Mesh(g,entranceGlass));}
      if(firstSight==="concourse"){
        for(const {x,z,facing} of l.counters){
          glassPieces.push(cube(x-facing*0.34,l.y+1.58,z,0.032,1.22,l.counterWidth-0.2));
        }
      }
      for(const lift of plan.input.lifts??[]){
        if(l.floor.level!==lift.from && l.floor.level!==lift.to)continue;
        const destination=l.floor.level===lift.from?lift.to:lift.from;
        const level=roof && destination===roof.level && lift.x>roof.edgeX?"RF":destination;
        for(const side of [-1,1])frames.push(cube(lift.x+side*0.46,l.y+1.1,lift.z+0.85,0.88,2.2,0.1));
        board(lift.x,l.y+2.55,lift.z+0.79,wayfinding({ja:`${lift.label.ja} ${level}`,en:`${lift.label.en} ${level}`},false),Math.PI,2.3,0.56);
        // The floor marker faces arriving riders at eye level, below the phone HUD.
        const roofStop = l.deck && lift.x > l.deck.edgeX;
        const markerZ = lift.z - 7.5;
        board(lift.x,l.y+1.68,markerZ,roofStop?wayfinding(l.deck!.label,false):headerSlot,0,2.3,0.56);
        for(const side of [-1,1])frames.push(cube(lift.x+side*1.05,l.y+0.7,markerZ,0.04,1.4,0.04));
      }
      // Keep the complete directory within a single phone reading frame.
      const bodyX=544, bodyWidth=128, bodyHeight=160, edge=4;
      if(framedDirectory && directoryPaint){
        directoryPaint.fillStyle=palette?.accent??"#49413a";
        directoryPaint.fillRect(bodyX,0,bodyWidth,bodyHeight);
        directoryPaint.fillStyle=floorColor??"#e7ddcc";
        directoryPaint.fillRect(bodyX+edge,edge,bodyWidth-2*edge,bodyHeight-2*edge);
      }
      const directory=(x:number,z:number,yaw:number)=>{
        const width=1.56,height=Math.max(0.78,Math.min(1.73,width*directoryHeight/directoryWidth));
        quad(directorySlot,x,l.y+1.35,z,yaw,framedDirectory?width-0.11:width,height);
        const backX=x-Math.sin(yaw)*0.055, backZ=z-Math.cos(yaw)*0.055;
        if(framedDirectory){
          const body=new THREE.BoxGeometry(width,1.96,0.085).toNonIndexed();
          const uv=body.getAttribute("uv"), normal=body.getAttribute("normal");
          for(let i=0;i<uv.count;i++){
            const panel=Math.abs(normal.getZ(i))===1;
            uv.setXY(i,(bodyX+1+(panel?uv.getX(i)*(bodyWidth-2):0))/atlasPx,
              1-(1+(panel?(1-uv.getY(i))*(bodyHeight-2):0))/atlasPx);
          }
          body.rotateY(yaw);body.translate(backX,l.y+0.98,backZ);
          directorySlot.page.pieces.push(body);
          if(pparco)quad(directorySlot,x-Math.sin(yaw)*0.1,l.y+1.35,z-Math.cos(yaw)*0.1,yaw+Math.PI,width-0.11,height);
        }else frames.push(cube(backX,l.y+0.98,backZ,width,1.96,0.085,yaw));
      };
      const entry=plan.input.entrances.find(e=>e.level===l.floor.level&&e.inward);
      if(firstSight==="attractions"&&entry?.inward){
        const [x,z]=entry.point,[nx,nz]=entry.inward;
        directory(x+nx*5+nz*1.05,z+nz*5-nx*1.05,Math.atan2(-nx,-nz));
      }else{
        for(const [i,z] of directoryStops.entries()){
          if(plan.input.lift)directory(directoryX,z,Math.PI/2);
          else directory(plan.aisleX-3,z,i===0?0:Math.PI);
        }
      }
      pages.push(directorySlot.page);
      // Keep Seibu's B2 arrival sign below the HUD in the follow-camera view.
      const seibuB2=plan.input.store.id==="seibu-ikebukuro" && l.floor.level==="B2";
      if(signs){
        const zone=panel(-1,[{text:signs.zone.text,px:48}],signs.accent,LANDMARK_SIGN.letters);
        signFace(zone,plan.aisleX,l.y+3.05,signs.zone.z,Math.PI);
        hang(zone,plan.aisleX,l.y+3.05,signs.zone.z);
        const header=panel(-1,[{text:`${plan.input.store.name.ja} ${l.floor.level}`,px:30}],LANDMARK_SIGN.band,LANDMARK_SIGN.letters);
        signFace(header,plan.aisleX,l.y+3.22,signs.doorZ,Math.PI);
        hang(header,plan.aisleX,l.y+3.22,signs.doorZ);
      }else if(odakyuOrKeio&&l.rooftop){
        board(plan.aisleX,l.y+1.4,plan.stair.to+5,headerSlot,0,3.4,0.6);
        for(const dx of [-1.55,1.55])frames.push(cube(plan.aisleX+dx,l.y+0.6,plan.stair.to+5,0.08,1.2,0.1));
      }else{
        const signY=l.y+(firstSight?2.17:keio?2.1:luminePreview&&l.rooftop?1.8:l.clear-(seibuB2?0.83:0.48));
        const signWidth=firstSight?2.35:3.4,signZ=plan.stair.to+(seibuB2?6:5);
        const acrossAisle=pparco&&l.floor.level==="1F";
        board(plan.aisleX,signY,signZ,headerSlot,acrossAisle?Math.PI/2:0,signWidth,0.45);
        accents.push(cube(plan.aisleX,signY+0.26,signZ,acrossAisle?0.075:signWidth,0.08,acrossAisle?signWidth:0.075));
        if(keio&&l.floor.level==="8F")board(plan.aisleX-4,signY,plan.stair.to-4,headerSlot,0,3.4,0.45);
      }
      if(l.down)for(const side of [-1,1])glassPieces.push(cube(plan.aisleX+side*2.13,l.y+0.55,(plan.stair.from+plan.stair.to)/2,0.025,1.1,plan.stair.to-plan.stair.from));
      if(bays.length){const g=retain(mergeGeometries(bays));bays.forEach(g=>g.dispose());group.add(new THREE.Mesh(g,basic(palette?retailShell.grid:"#e5d9c4")));}
      if(accents.length){const g=retain(mergeGeometries(accents));accents.forEach(g=>g.dispose());group.add(new THREE.Mesh(g,basic(palette?.accent??accent)));}
      if(lit.length){const g=retain(mergeGeometries(lit));lit.forEach(g=>g.dispose());group.add(new THREE.Mesh(g,glow));}
      let crowd:ReturnType<typeof buildCrowd>|null=null;
      if(!phone){
        // Station whole-body people use short, narrow counter-side paths, away from circulation.
        const lanes:Record<string,Lane>={};
        const paths=l.counters.filter(({x})=>Math.abs(x-plan.aisleX)>6).map(({x,z,facing},i)=>{
          const id=`retail-${i}`,px=x+facing*1.3;
          lanes[id]={stepM:3,left:[0.2],right:[0.2]};
          return {id,from:`${id}-a`,to:`${id}-b`,verification:"verified",geometry:[{x:px,y:-z+1.3,z:l.y},{x:px,y:-z-1.3,z:l.y}]};
        }).filter(p=>p.geometry.every(p=>plan.contains([p.x,-p.y])));
        if(paths.length){
          crowd=buildCrowd(THREE,paths,(x,y,z)=>new THREE.Vector3(x,z,-y),8,envMap!,lanes);
          group.add(crowd.group);
        }
      }
      crowds.push(crowd);
      if(frames.length){const g=mergeGeometries(frames);retain(g);frames.forEach(g=>g.dispose());group.add(new THREE.Mesh(g,treatment?.palette?standard(treatment.palette.accent,0.5,0.12):bronze));}
      if(glassPieces.length){const g=mergeGeometries(glassPieces);retain(g);glassPieces.forEach(g=>g.dispose());group.add(new THREE.Mesh(g,glassMat));}
      for(const page of pages){
        const g=retain(mergeGeometries(page.pieces));page.pieces.forEach(g=>g.dispose());
        const mesh=new THREE.Mesh(g,page.material);mesh.name=`retail-signs-${l.floor.level}`;group.add(mesh);
      }
    }
    const rubber=(fullIsetan||odakyuOrKeio)&&ctx.quality==="high"?"#242c32":"#14191b";
    for(const lower of levels.slice(0,-1)){
      const pair=flights.filter(f=>f.lower===lower.index);
      const group=new THREE.Group();flightGroups.push(group);root.add(group);
      if(!pair.length)continue;
      const solids:T.BufferGeometry[]=[], glasses:T.BufferGeometry[]=[];
      for(const flight of pair)for(const p of flight.parts.filter(p=>!p.walkableOnly&&!p.soffit)){
        const g=new THREE.BufferGeometry();g.setAttribute("position",new THREE.Float32BufferAttribute(p.position,3));g.setAttribute("normal",new THREE.Float32BufferAttribute(p.normal,3));
        const finish={tread:"#30383c",riser:"#30383c",nosing:"#f2c94c",escStep:"#30383c",rubber:luminePreview?"#242c32":fullIsetan||odakyuOrKeio?rubber:fullStore?"#283136":"#2d3032",escTruss:(fullStore||fullIsetan||luminePreview)?"#b49e7e":"#a6b2b5",steel:"#889fa4",glass:"#b4ccd1",light:"#ffe0a1",lampOk:"#89a37b",lampNo:"#b27565"}[p.material];
        const c=new THREE.Color(finish),colors=Array.from({length:p.position.length/3},()=>[c.r,c.g,c.b]).flat();
        g.setAttribute("color",new THREE.Float32BufferAttribute(colors,3));(p.material==="glass"?glasses:solids).push(g);
      }
      // Closely spaced steel panel joints finish the underside, rather than isolated light rectangles.
      for(const flight of pair.filter(f=>f.mode==="escalator")){
        const dz=flight.b.z-flight.a.z,dy=flight.b.y-flight.a.y,angle=Math.atan2(dy,dz),length=Math.hypot(dz,dy);
        for(let d=0.6;d<length;d+=0.9){
          const g=new THREE.BoxGeometry(1.5,0.018,0.025).toNonIndexed();g.rotateX(-angle);
          g.translate(flight.a.x,flight.a.y+Math.sin(angle)*d-1.15*Math.cos(angle)**2,flight.a.z+Math.cos(angle)*d+1.15*Math.cos(angle)*Math.sin(angle));
          g.deleteAttribute("uv");const c=new THREE.Color("#72878b");g.setAttribute("color",new THREE.Float32BufferAttribute(Array.from({length:g.getAttribute("position").count},()=>[c.r,c.g,c.b]).flat(),3));solids.push(g);
        }
      }
      for(const flight of pair.filter(f=>f.mode==="escalator"))for(let i=0;i<=30;i++){
        const t=i/30,g=cube(flight.a.x,THREE.MathUtils.lerp(flight.a.y,flight.b.y,t)+0.012,THREE.MathUtils.lerp(flight.a.z,flight.b.z,t),0.98,0.015,0.025);
        g.deleteAttribute("uv");const color=new THREE.Color("#f2c94c");g.setAttribute("color",new THREE.Float32BufferAttribute(Array.from({length:g.getAttribute("position").count},()=>[color.r,color.g,color.b]).flat(),3));solids.push(g);
      }
      const solid=mergeGeometries(solids);retain(solid);solids.forEach(g=>g.dispose());
      const steel=basic("#ffffff");steel.vertexColors=true;const finishMesh=new THREE.Mesh(solid,steel);finishMesh.name=`retail-escalators-${lower.floor.level}`;
      group.add(finishMesh);
      if(glasses.length){const glassG=retain(mergeGeometries(glasses));glasses.forEach(g=>g.dispose());group.add(new THREE.Mesh(glassG,glassMat));}
    }
    bridges.forEach((g,i)=>groups[levels.findIndex(l=>l.floor.level===plan.input.entrances[i]!.level)]!.add(new THREE.Mesh(g,basic("#bdb5a7"))));
    root.userData.depato={atlasPx,boardContrast:10.625628349541163,floorRoughness:[0.85,0.85],clearHeights:levels.map(l=>l.clear),drawCallsPerFloor:groups.map((g,i)=>g.children.length+flightGroups.slice(Math.max(i-1,0),i+1).reduce((n,flight)=>n+flight.children.length,0)),font:'GTEki Sign JP',jaCapHeightM:0.15,
      capacity:levels.map(l=>l.capacity)};
  };
  const unload=()=>{depthTwins.length=0;crowds.forEach(c=>c?.dispose());crowds=[];root.clear();geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose());textures.forEach(t=>t.dispose());geometries=[];materials=[];textures=[];groups=[];shellGroups=[];landingGroups=[];flightGroups=[];loaded=false;};
  const loadVisuals=guardDepatoLoad(root.name,load,unload);
  const occupies = ({ x, y, z }: NonNullable<typeof avatar>) =>
    plan.contains([x, z]) && y >= levels[0]!.y - 1 && y <= levels.at(-1)!.y + levels.at(-1)!.clear;
  const entranceDistance = ({ x, y, z }: NonNullable<typeof avatar>) =>
    Math.min(...plan.input.entrances.map(e => Math.hypot(x - e.point[0], y - plan.height(e.level), z - e.point[1])));
  return {root,connectorRoot,walkable,colliders,cameraBlockers,occupies,entranceDistance,setAvatar(p:typeof avatar){avatar=p;},
    update(camera:T.Camera,dt=0,elapsed=0,active=true){
      if(!active){if(loaded)unload();return;}
      const cameraP=camera.getWorldPosition(new THREE.Vector3()),p=avatar??{x:cameraP.x,y:cameraP.y-2,z:cameraP.z};
      const near=occupies(p) || entranceDistance(p)<40;
      if(!near){if(loaded)unload();return;}
      if(!loaded){loaded=loadVisuals();if(!loaded)return;}
      let floor=0;for(const l of levels)if(l.y<=p.y+0.2)floor=l.index;
      groups.forEach((g,i)=>{g.visible=i===floor;if(g.visible)crowds[i]?.update(dt,elapsed);});landingGroups.forEach(g=>g.visible=false);
      if(sunshine){
        const current=levels[floor]!;
        shellGroups.forEach((g,i)=>{g.visible=i===floor || (i===floor-1 && Boolean(current.down)) || (i===floor+1 && Boolean(current.up));});
      }else if(fullStore||fullIsetan||luminePreview)shellGroups.forEach((g,i)=>{g.visible=Math.abs(i-floor)<=1;});
      const riding=p.y>levels[floor]!.y+0.25 && levels[floor]!.up;
      if(riding)landingGroups[floor+1]!.visible=true;
      flightGroups.forEach((g,i)=>g.visible=i===floor || i+1===floor);
    },
    dispose(){unload();for(const g of physicalGeometry)g.dispose();for(const l of levels){l.floorG.dispose();l.ceilingG?.dispose();l.wallG.dispose();l.rails.forEach(g=>g.dispose());}bridges.forEach(g=>g.dispose());collisionMaterial.dispose();},
  };
}
