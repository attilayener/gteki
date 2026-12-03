import type * as T from "three";
import type { SceneContext } from "@gteki/scene-api";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { buildEscalator, buildStairs } from "../../../../apps/web/src/explorer/greyboxConnectors.ts";
import { cutRegions, type PortalCutResources } from "../../../../apps/web/src/explorer/portalCut.ts";
import { buildCrowd, type Lane } from "../crowd.ts";
import { depatoFrontages, type DepatoLayout, type PlanPoint } from "./layout.ts";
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
  const walkable: T.Mesh[] = [], colliders: T.Mesh[] = [], cameraBlockers: T.Mesh[] = [];
  const physicalGeometry: T.BufferGeometry[] = [];
  const collisionMaterial = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const physical = (g: T.BufferGeometry, target: T.Mesh[], support = false) => {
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
    const { width:counterWidth, counters, capacity } = depatoFrontages(plan, floor, ctx.bundle,
      odakyuOrKeio&&rooftop?[]:plan.counters, allows);
    for(const {x,z} of counters) physical(cube(x,y+(food?0.29:0.475),z,1.1,food?0.58:0.95,counterWidth),colliders);
    for(const lift of plan.input.lifts??[]){
      if(floor.level===lift.from || floor.level===lift.to)physical(cube(lift.x,y+1.1,lift.z+0.85,1.8,2.2,0.1),colliders);
    }
    if(plan.input.lift)for(const z of directoryStops)physical(directoryStand(y,z),colliders);
    return {floor,index,y,food,clear,up,down,floorG,ceilingG,wallG,deck,rooftop,counters,counterWidth,capacity,rails};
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
    const counterMat=basic("#e6ddcd"), glassMat=glass(), bronze=standard(LANDMARK_FACADE.F4_darkBronze,0.5,0.12), glow=basic(LANDMARK_STREET_BAND.glow);
    glassMat.forceSinglePass=phone;
    counterMat.color.multiplyScalar((fullStore||fullIsetan||sunshine||luminePreview)?0.65:0.9);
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
    const wrap=(text:string,px:number,width:number)=>{
      const lines:string[]=[];
      let line="";
      for(const char of text){
        if(textWidth(line+char,px)>width){lines.push(line.trimEnd());line="";}
        line+=char;
      }
      if(line.trim())lines.push(line.trim());
      return lines;
    };
    const directoryPage=fullStore?newPage():null;
    const directoryWidth=odakyuOrKeio?960:atlasPx;
    let directoryHeight=odakyuOrKeio?27*levels.length+12:48;
    if(directoryPage?.paint&&odakyuOrKeio){
      const paint=directoryPage.paint;
      paint.fillStyle="#EFE9DD";paint.fillRect(0,0,directoryWidth,directoryHeight);
      paint.fillStyle=LANDMARK_SIGN.band;paint.textAlign="left";paint.font=signFont(21);
      levels.slice().reverse().forEach(({floor,capacity},i)=>{
        const y=25+i*27;
        paint.fillText(floor.level,16,y);
        paint.fillText(floor.label.ja,88,y,400);
        paint.fillText(floor.label.en+(capacity.gap?` / ${capacity.gap} without bays`:"")+(capacity.incomplete?" / Directory incomplete":""),512,y,430);
      });
    }else if(directoryPage?.paint){
      const paint=directoryPage.paint,half=Math.ceil(levels.length/2);
      paint.fillStyle="#EFE9DD";paint.fillRect(0,0,atlasPx,atlasPx);
      paint.fillStyle=LANDMARK_SIGN.band;paint.textAlign="left";
      for(const [column,rows] of [levels.slice(0,half),levels.slice(half)].entries()){
        let y=24;
        for(const {floor,capacity:{gap,incomplete}} of rows){
          const left=column*512+12;
          paint.font=signFont(18);paint.fillText(floor.level,left,y);
          const labels=[floor.label.ja+(gap?` / 未配置 ${gap} 件`:""),
            (floor.label.en===floor.label.ja?"":floor.label.en)+(gap?` / ${gap} listings without bays`:"")+(incomplete?" / Directory incomplete":"")];
          for(const [language,label] of labels.entries()){
            const px=language===0?17:13;
            paint.font=signFont(px);
            for(const line of wrap(label,px,440)){paint.fillText(line,left+48,y);y+=19;}
          }
          y+=6;
        }
        directoryHeight=Math.max(directoryHeight,y);
      }
      if(directoryHeight>atlasPx)throw new Error(`Department-store directory exceeds 1024px: ${plan.input.store.id}`);
    }
    const sharedAtlas=fullIsetan||luminePreview?newPage():null;
    const sharedSlots:{page:ReturnType<typeof newPage>;x:number;y:number;width:number;height:number}[]=[];
    if(sharedAtlas){
      const boards=levels.map(l=>({ja:`${plan.input.store.name.ja} ${l.floor.level}`,en:l.floor.label.en}));
      const fontPx=18, rowHeight=40;
      let page=sharedAtlas, paint=page.paint;
      if(paint){paint.fillStyle="#EFE9DD";paint.fillRect(0,0,atlasPx,atlasPx);}
      const width=luminePreview?768:512, line=32, height=levels.length*line;
      const directoryLeft=luminePreview?0:atlasPx-width, directoryTop=atlasPx-height;
      const rows=boards.map((_,i)=>i);
      let x=0,y=0,lineHeight=0;
      for(const i of rows){
        const b=boards[i]!, large=!luminePreview;
        const px=large?36:fontPx, enPx=px*LANDMARK_SIGN.enScale;
        const h=large?72:rowHeight;
        const w=large?320:Math.min(atlasPx,Math.ceil(Math.max(textWidth(b.ja,px),textWidth(b.en,enPx)))+rowHeight*0.3);
        const limit=()=>page===sharedAtlas&&y+h>directoryTop?(luminePreview?0:directoryLeft):atlasPx;
        if(x+w>limit()){x=0;y+=lineHeight;lineHeight=0;}
        if(y+h>atlasPx||w>limit()){
          page=newPage();paint=page.paint;
          if(paint){paint.fillStyle="#EFE9DD";paint.fillRect(0,0,atlasPx,atlasPx);}
          x=y=lineHeight=0;
        }
        sharedSlots[i]={page,x,y,width:w,height:h};
        lineHeight=Math.max(lineHeight,h);
        if(paint){
          paint.fillStyle=LANDMARK_SIGN.band;paint.fillRect(x,y,w,h);
          paint.fillStyle=LANDMARK_SIGN.letters;
          paint.font=signFont(px);paint.fillText(b.ja,x+w/2,y+h/2,w-rowHeight*0.3);
          paint.font=signFont(enPx);paint.fillText(b.en,x+w/2,y+h*0.825,w-rowHeight*0.3);
        }
        x+=w;
      }
      sharedSlots.push({page:sharedAtlas,x:directoryLeft,y:directoryTop,width,height});
      paint=sharedAtlas.paint;
      if(paint){
        paint.textAlign="left";
        [...levels].reverse().forEach(({floor,capacity:{gap,incomplete}},i)=>{
          const top=directoryTop+i*line;
          paint.fillStyle=i%2?"#EFE9DD":"#ded5c3";paint.fillRect(directoryLeft,top,width,line);
          paint.fillStyle=LANDMARK_SIGN.band;
          const labelX=luminePreview?72:66;
          paint.font=signFont(luminePreview?20:21);paint.fillText(floor.level,directoryLeft+(luminePreview?12:10),top+23);
          paint.font=signFont(16);paint.fillText(floor.label.ja,directoryLeft+labelX,top+14,width-labelX-(luminePreview?12:10));
          paint.font=signFont(12);paint.fillText(floor.label.en+(gap?` / ${gap} without bays`:"")+(incomplete?" / Directory incomplete":""),directoryLeft+labelX,top+27,width-labelX-(luminePreview?12:10));
        });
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
      const fm=basic("#d6cfc2");
      if(fullStore||fullIsetan||sunshine||luminePreview){
        fm.lightMap=pool;fm.lightMapIntensity=3.3;
      }else{
        fm.map=pool;
        const floorPositions=l.floorG.getAttribute("position");
        l.floorG.setAttribute("uv",new THREE.Float32BufferAttribute(Array.from({length:floorPositions.count},(_,i)=>[floorPositions.getX(i),floorPositions.getZ(i)]).flat(),2));
      }
      const shell=l.ceilingG?[l.ceilingG.clone(),l.wallG.clone()]:[l.wallG.clone()];
      shell.forEach((g,i)=>{
        const positions=g.getAttribute("position"), normals=g.getAttribute("normal"), colors:number[]=[];
        for(let v=0;v<positions.count;v++){
          // Keep the concourse-facing portal wall at its original station value.
          const stationSide=(l.rooftop || i===1) && positions.getZ(v)<plan.bounds.front && normals.getZ(v)<-0.9;
          const c=new THREE.Color(i===0&&!l.rooftop?"#fff2dc":stationSide?"#9daaa7":(fullStore||fullIsetan||luminePreview)?"#9e8c72":"#776c60");colors.push(c.r,c.g,c.b);
        }
        g.setAttribute("color",new THREE.Float32BufferAttribute(colors,3));
      });
      // Finish the slab's well reveals between the lower ceiling and upper floor.
      if(l.up){
        const top=levels[l.index+1]!.y,bottom=l.y+l.clear,h=top-bottom,{x,from,to,width}=plan.stair;
        const reveals=[...[-1,1].map(side=>cube(x+side*(width/2+0.04),(top+bottom)/2,(from+to)/2,0.08,h,to-from)),
          ...[from-0.04,to+0.04].map(z=>cube(x,(top+bottom)/2,z,width+0.16,h,0.08))];
        for(const g of reveals){const c=new THREE.Color("#c1b9aa");g.setAttribute("color",new THREE.Float32BufferAttribute(Array.from({length:g.getAttribute("position").count},()=>[c.r,c.g,c.b]).flat(),3));shell.push(g);}
      }
      const shellG=retain(mergeGeometries(shell));shell.forEach(g=>g.dispose());const shellMat=basic("#ffffff");shellMat.vertexColors=true;
      shellMat.fog=false; // The station's 90 m fog must not turn the aisle end walls black.
      // Both store shells remain visible through the well and behind the landing camera.
      const floorMesh=matte(new THREE.Mesh(l.floorG,fm)),shellMesh=new THREE.Mesh(shellG,shellMat);
      floorMesh.name=`retail-floor-${l.floor.level}`;shellMesh.name=`retail-shell-${l.floor.level}`;
      const shellGroup=new THREE.Group();shellGroups.push(shellGroup);shellGroup.add(floorMesh,shellMesh);root.add(shellGroup);
      const pad=cube(plan.aisleX,l.y-0.035,plan.stair.to+1,5,0.07,2);retain(pad);landing.add(matte(new THREE.Mesh(pad,fm)));
      const discs:{x:number;y:number;z:number}[]=[];
      if(!l.rooftop)for(let z=Math.ceil(plan.bounds.front/4.4)*4.4;z<plan.bounds.back;z+=4.4)for(let x=Math.ceil(plan.bounds.left/4.4)*4.4;x<plan.bounds.right;x+=4.4){
        if((!l.deck || x<l.deck.edgeX) && (!sunshine || (Math.abs(x-plan.aisleX)<16 && z>plan.stair.from-12 && z<plan.stair.to+16)) && plan.contains([x,z]) && !(Math.abs(x-plan.stair.x)<2.3 && z>plan.stair.from && z<plan.stair.to))discs.push({x,y:l.y+l.clear-0.025,z});
      }
      if(!l.rooftop){
        const downlight=phone?new THREE.CircleGeometry(0.12,8).rotateX(Math.PI/2):new THREE.CylinderGeometry(0.12,0.12,0.025,fullIsetan?6:8);
        instance(group,downlight,glow,discs);
      }
      const counters=l.counters.map(({x,z,facing})=>({x,z,side:-facing}));
      if(counters.length){
        instance(group,new THREE.BoxGeometry(1.1,l.food?0.58:0.95,l.counterWidth),counterMat,counters.map(({x,z})=>({x,z,y:l.y+(l.food?0.29:0.475)})));
        if(signs){
          instance(group,new THREE.BoxGeometry(1.13,0.045,l.counterWidth+0.03),bronze,
            counters.map(({x,z})=>({x,z,y:l.y+(l.food?0.58:0.95)})));
        }
        if(l.rooftop){
          const planter=fullIsetan||luminePreview?new THREE.BoxGeometry(0.9,0.22,l.counterWidth-0.2):new THREE.BoxGeometry(1.08,0.12,l.counterWidth-0.02);
          instance(group,planter,basic(fullIsetan||luminePreview?"#637a4f":"#587449"),counters.map(({x,z})=>({x,z,y:l.y+(fullIsetan||luminePreview?0.97:0.99)})));
        }else{
          const backHeight=l.food?(odakyuOrKeio?Math.min(2.4,l.clear-0.1):2.4):0.55;
          instance(group,new THREE.BoxGeometry(l.food?0.12:0.04,backHeight,l.food?l.counterWidth:l.counterWidth*0.7),counterMat,
            counters.map(({x,z,side})=>({x:x+side*(l.food?0.48:0.3),z,y:l.y+(l.food?backHeight/2:1.25)})));
        }
      }
      const frames:T.BufferGeometry[]=[], glassPieces:T.BufferGeometry[]=[], bays:T.BufferGeometry[]=[], lit:T.BufferGeometry[]=[];
      frames.push(...l.rails.map(g=>g.clone()));
      // Repeated shallow bays and a warm cove frame the main aisle without runtime lights.
      if(!plan.input.entrances.some(e=>e.inward)) {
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
            for(const [a,b] of spans)if(b!>a!)bays.push(cube(axis===0?(a!+b!)/2:v,l.y+l.clear-0.08,axis===0?v:(a!+b!)/2,axis===0?b!-a!:0.1,0.16,axis===0?0.1:b!-a!));
          }
        }
      }
      for(const side of [-1,1])for(const [from,to] of [[plan.bounds.front+0.5,plan.stair.from],[plan.stair.to,plan.bounds.back-0.5]]){
        bays.push(cube(plan.aisleX+side*1.6,l.y+l.clear-0.18,(from!+to!)/2,0.18,0.36,to!-from!));
        lit.push(cube(plan.aisleX+side*1.48,l.y+l.clear-0.13,(from!+to!)/2,0.08,0.05,to!-from!));
      }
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
        ja:fullStore&&!odakyuOrKeio&&l.floor.level!=="1F"?`${l.floor.level}  ${l.floor.label.ja}`:`${plan.input.store.name.ja} ${l.floor.level}`,
        en:fullStore&&l.floor.label.en===l.floor.label.ja?"":l.floor.label.en,
      };
      const wayfinding=(name:typeof storeName,header:boolean)=>{
        const ja=fullStore?18:36,en=ja*LANDMARK_SIGN.enScale,padding=12,height=fullStore?36:80;
        const s=slot(-1,Math.min(atlasPx,Math.ceil(Math.max(textWidth(name.ja,ja),textWidth(name.en,en)))+padding),height);
        const paint=s.page.paint;
        if(paint){
          paint.fillStyle=header?LANDMARK_SIGN.band:"#EFE9DD";paint.fillRect(s.x,s.y,s.width,s.height);
          paint.fillStyle=header?LANDMARK_SIGN.letters:LANDMARK_SIGN.band;
          paint.font=signFont(ja);paint.fillText(name.ja,s.x+s.width/2,s.y+height/2,s.width-padding);
          paint.font=signFont(en);paint.fillText(name.en,s.x+s.width/2,s.y+height*0.825,s.width-padding);
        }
        return s;
      };
      const sharedPages=new Map<ReturnType<typeof newPage>,ReturnType<typeof newPage>>();
      const sharedSlot=(row:number)=>{
        const s=sharedSlots[row]!;
        let page=sharedPages.get(s.page);
        if(!page){page={...s.page,pieces:[]};sharedPages.set(s.page,page);pages.push(page);}
        return {...s,page};
      };
      const sharedDirectory=sharedAtlas?sharedSlot(sharedSlots.length-1):null;
      const headerSlot=sharedAtlas?sharedSlot(l.index):wayfinding(storeName,true);
      const directorySlots=fullStore||fullIsetan||luminePreview?[]:levels.map(({floor:f,capacity})=>{
        const unplaced=capacity.gap;
        return wayfinding({
          ja:`${f.level} ${f.label.ja}`+(unplaced?` / 未配置 ${unplaced} 件`:""),
          en:`${f.level} ${f.label.en}`+(unplaced?` / ${unplaced} listings without bays`:"")+(capacity.incomplete?" / Directory incomplete":""),
        },false);
      });
      const directorySlot=directoryPage?{page:{...directoryPage,pieces:[] as T.BufferGeometry[]},x:0,y:0,width:directoryWidth,height:directoryHeight}:null;
      if(directorySlot)pages.push(directorySlot.page);
      const board=(x:number,y:number,z:number,s:typeof headerSlot,yaw=0,width=3.8,height=0.6)=>{
        // The B1 approach sees PARCO's header at a steep angle from the guide.
        const large=s===headerSlot&&plan.input.store.id==="ikebukuro-parco"&&l.floor.level==="B1";
        const labelHeight=height*(s===sharedDirectory?0.96:large||(odakyuOrKeio&&s===directorySlot)?0.9:0.6);
        const labelWidth=s.width/s.height*labelHeight, scale=Math.min(1,(width-0.1)/labelWidth);
        for(const face of [0,1,-1]){
          const text=face!==0;
          quad(s,x+Math.sin(yaw)*face*0.002,y,z+Math.cos(yaw)*face*0.002,yaw+(face<0?Math.PI:0),
            text?labelWidth*scale:width,text?labelHeight*scale:height,text);
        }
      };
      if(!signs)for(const sign of buildTenantSigns(THREE,l.floor.level,l.y+(l.food?0.58:0.95),l.counters,l.floor.tenants)){
        retain(sign.geometry);materials.push(sign.material);
        if(sign.material.map)textures.push(sign.material.map);
        group.add(sign);
      }
      const signScale=192;
      const panel=(section:number,lines:{text:string;px:number}[],back:string,ink:string)=>{
        const padding=16;
        const width=Math.ceil(Math.max(...lines.map(line=>textWidth(line.text,line.px))))+padding;
        const height=Math.ceil(lines.reduce((h,line)=>h+line.px*1.15,padding));
        const s=slot(section,width,height);
        const paint=s.page.paint;
        if(paint){
          paint.fillStyle=back;paint.fillRect(s.x,s.y,width,height);
          paint.fillStyle=ink;paint.textBaseline="middle";
          let top=s.y+padding/2;
          for(const {text,px} of lines){
            const step=px*1.15;
            paint.font=signFont(px);paint.fillText(text,s.x+width/2,top+step/2);
            top+=step;
          }
        }
        return s;
      };
      const signFace=(s:ReturnType<typeof slot>,x:number,y:number,z:number,yaw:number)=>{
        quad(s,x,y,z,yaw,s.width/signScale,s.height/signScale);
      };
      const hang=(s:ReturnType<typeof slot>,x:number,y:number,z:number)=>{
        const top=y+s.height/signScale/2,ceiling=l.y+l.clear;
        frames.push(cube(x,(top+ceiling)/2,z,0.04,ceiling-top,0.035));
      };
      const placed=signs?Math.min(l.floor.tenants.length,counters.length):0;
      for(let i=0;i<placed;i++){
        const name=l.floor.tenants[i]!,{x,z,side}=counters[Math.floor(i*counters.length/placed)]!;
        const front=x-side*0.58,yaw=-side*Math.PI/2,section=Math.floor((z-plan.bounds.front)/21);
        if(signs){
          const ja=32,en=ja*0.55,secondary=name.en!==name.ja?name.en:"";
          let primary=[name.ja];
          if(!secondary&&textWidth(name.ja,ja)>l.counterWidth*signScale-16){
            let best=textWidth(name.ja,ja);
            for(const {index} of name.ja.matchAll(/\s+|(?=[(（【「［])|(?<=[)）】」］])/gu)){
              const split=[name.ja.slice(0,index).trimEnd(),name.ja.slice(index).trimStart()];
              const widest=Math.max(...split.map(line=>textWidth(line,ja)));
              if(split.every(Boolean)&&widest<best){primary=split;best=widest;}
            }
          }
          const fascia=panel(section,[
            ...primary.map(text=>({text,px:ja})),
            ...(secondary?[{text:secondary,px:en}]:[]),
          ],"#EFE9DD",LANDMARK_SIGN.band);
          signFace(fascia,front,l.y+2.3,z,yaw);
          for(const dz of [-0.32,0.32]){
            frames.push(cube(front+side*0.025,l.y+1.61,z+dz,0.045,1.34,0.045));
          }
          if(name.ja===signs.landmark){
            const blade=panel(section,[{text:name.ja,px:58}], "#EFE9DD",LANDMARK_SIGN.band);
            const bladeX=front-side*blade.width/signScale/2;
            signFace(blade,bladeX,l.y+2.8,z,Math.PI);
            signFace(blade,bladeX,l.y+2.8,z+0.024,0);
            hang(blade,bladeX,l.y+2.8,z);
          }
          continue;
        }
      }
      const contents:{x:number;y:number;z:number}[]=[];
      if(l.food&&!l.rooftop)for(const {x,z,side} of counters){
        const front=x-side*0.56, span=l.counterWidth/4;
        lit.push(cube(x,l.y+0.58,z,1.06,0.025,l.counterWidth-0.04));
        if(!phone){
          glassPieces.push(cube(front,l.y+0.76,z,0.025,0.38,l.counterWidth));
          lit.push(cube(x+side*0.43,l.y+0.76,z,0.025,0.34,l.counterWidth-0.04),cube(front,l.y+0.95,z,0.06,0.035,l.counterWidth-0.04));
          if(fullIsetan)for(let j=0;j<3;j++)contents.push({x:x-0.13,y:l.y+0.68,z:z+(-1.2+j*1.2)*span});
          else{
            const rows=odakyuOrKeio?5:fullStore?3:luminePreview?5:10,spacing=odakyuOrKeio?3.7/5:fullStore?1.65:luminePreview?0.8:0.37;
            for(let j=0;j<rows;j++)for(let k=0;k<2;k++)contents.push({x:x-0.3+k*0.32,y:l.y+0.68,z:z+(-1.7+j*spacing)*span});
          }
        }else{
          for(let j=-1;j<=1;j++)contents.push({x,y:l.y+0.64,z:z+j*1.15*span});
        }
      }
      if(contents.length){
        const food=phone?new THREE.BoxGeometry(0.48,0.10,0.72):odakyuOrKeio?new THREE.BoxGeometry(0.13,0.12,0.13).scale(1,0.7,1.4):new THREE.CapsuleGeometry(0.065,0.06,fullIsetan||luminePreview?1:3,fullIsetan||luminePreview?4:5).scale(1,0.7,1.4);
        const foodMesh=instance(group,food,glow,contents);
        const tones=["#d8c8a3","#b99b74","#8e745e","#9caa88"];
        contents.forEach((_,i)=>foodMesh.setColorAt(i,new THREE.Color(tones[i%4])));
      }
      for(const e of plan.input.entrances.filter(e=>e.level===l.floor.level)){
        if(e.inward){
          const [nx,nz]=e.inward,yaw=Math.atan2(nx,nz),tx=nz,tz=-nx;
          board(e.point[0],l.y+2.45,e.point[1],headerSlot,yaw,3.8,0.6);
          frames.push(cube(e.point[0],l.y+2.76,e.point[1],4,0.12,0.3,yaw));
          for(const side of [-1,1]){
            frames.push(cube(e.point[0]+tx*side*1.85,l.y+1.35,e.point[1]+tz*side*1.85,0.08,2.7,0.3,yaw));
            glassPieces.push(cube(e.point[0]+nx*0.65+tx*side*1.8,l.y+1.3,e.point[1]+nz*0.65+tz*side*1.8,0.025,2.6,1.3,yaw));
          }
          continue;
        }
        const front=e.point[1]===plan.bounds.front,yaw=front?0:Math.PI/2;
        board(e.point[0],l.y+2.45,e.point[1],headerSlot,yaw,3.8,0.6);
        // Identical bronze lintel/reveals on every entrance, inside and outside.
        frames.push(cube(e.point[0],l.y+2.76,e.point[1],front?4:0.3,0.12,front?0.3:4));
        // Bronze double doorway; clear centre remains walkable in either direction.
        for(const side of [-1,1])frames.push(cube(e.point[0]+(front?side*1.85:0),l.y+1.35,e.point[1]+(front?0:side*1.85),front?0.08:0.3,2.7,front?0.3:0.08));
        // Glazed leaves stand open against the jambs, never across the walk line.
        for(const side of [-1,1])glassPieces.push(cube(e.point[0]+(front?side*1.8:-0.65),l.y+1.3,e.point[1]+(front?0.65:side*1.8),front?0.025:1.3,2.6,front?1.3:0.025));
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
      // Non-emissive floor directory; underline marks this floor without a colour code.
      for(const [i,z] of directoryStops.entries()){
        if(odakyuOrKeio){
          board(plan.aisleX-7,l.y+1.17,z,directorySlot!,i===0?0:Math.PI,4.6,1.72);
        }else if(sharedDirectory){
          // Keep the panel beside the bypass and turn it towards the aisle.
          board(plan.aisleX-5.5,l.y+(luminePreview?1.4:1.38),z,sharedDirectory,Math.PI/2,luminePreview?4:3.5,2.15);
          frames.push(cube(plan.aisleX-5.5,l.y+(luminePreview?0.18:0.17),z,0.1,luminePreview?0.36:0.34,0.85));
        }else if(fullStore){
          board(directoryX,l.y+1.05,z,directorySlot!,Math.PI/2,3.9,1.55);
          frames.push(directoryStand(l.y,z));
        }else if(sunshine){
          const yaw=i===0?0:Math.PI;
          directorySlots.forEach((s,row)=>board(plan.aisleX-3-Math.floor(row/8)*2.4,l.y+2.6-(row%8)*0.23,z,s,yaw,2.35,0.21));
        }else{
          const yaw=i===0?0:Math.PI, x=plan.aisleX-3,rowHeight=Math.min(1,2/plan.floors.length);
          plan.floors.forEach((_,row)=>board(x,l.y+2.3-row*rowHeight,z,directorySlots[row]!,yaw,3.8,0.95*rowHeight));
          const bottom=2.3-(plan.floors.length-1)*rowHeight-0.475*rowHeight;
          for(const side of [-1,1])frames.push(cube(x+side*1.8,l.y+bottom/2,z,0.055,bottom,0.08));
          frames.push(cube(x,l.y+2.3-(l.index+0.25)*rowHeight,z+0.01,3.6,0.025,0.025));
        }
      }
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
        const signY=l.y+(keio?2.1:luminePreview&&l.rooftop?1.8:l.clear-(seibuB2?0.83:0.48));
        board(plan.aisleX,signY,plan.stair.to+(seibuB2?6:5),headerSlot,0,3.4,0.45);
        if(keio&&l.floor.level==="8F")board(plan.aisleX-4,signY,plan.stair.to-4,headerSlot,0,3.4,0.45);
      }
      if(l.down)for(const side of [-1,1])glassPieces.push(cube(plan.aisleX+side*2.13,l.y+0.55,(plan.stair.from+plan.stair.to)/2,0.025,1.1,plan.stair.to-plan.stair.from));
      if(bays.length){const g=retain(mergeGeometries(bays));bays.forEach(g=>g.dispose());group.add(new THREE.Mesh(g,basic("#e5d9c4")));}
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
      if(frames.length){const g=mergeGeometries(frames);retain(g);frames.forEach(g=>g.dispose());group.add(new THREE.Mesh(g,bronze));}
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
