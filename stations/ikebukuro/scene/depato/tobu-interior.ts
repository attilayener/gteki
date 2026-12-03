import type * as T from "three";
import type { InteractableSpec, SceneContext } from "@gteki/scene-api";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { buildEscalator } from "../../../../apps/web/src/explorer/greyboxConnectors.ts";
import { cutRegions, type PortalCutResources } from "../../../../apps/web/src/explorer/portalCut.ts";
import { buildCrowd, type Lane } from "../crowd.ts";
import { depatoFrontages, type DepatoLayout, type PlanPoint } from "./layout.ts";
import { buildTenantSigns } from "./tenant-signs.ts";
import { guardDepatoLoad } from "./load-interior.ts";
import { LANDMARK_FACADE, LANDMARK_STREET_BAND, LANDMARK_SIGN } from "../landmark-style.ts";

/** Tobu’s accepted tower plates, transfer and directory rendering (2026-11-28 JST). */
export function buildTobuInterior(ctx: SceneContext, plan: DepatoLayout, envMap?: T.Texture) {
  const THREE = ctx.THREE, root = new THREE.Group(), connectorRoot = new THREE.Group(); root.name = `depato-interior:${plan.input.store.id}`;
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
  const shape = (footprint: PlanPoint[], y: number, holes: PlanPoint[][], ceiling = false) => {
    const s = new THREE.Shape(footprint.map(([x,z]) => new THREE.Vector2(x,-z)));
    for (const hole of holes) s.holes.push(new THREE.Path(hole.map(([x,z]) => new THREE.Vector2(x,-z))));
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
  const walls = (footprint:PlanPoint[], level:string, y:number, clear:number) => {
    const pieces:T.BufferGeometry[]=[];
    for (let i=0;i<footprint.length;i++) {
      const a=footprint[i]!, b=footprint[(i+1)%footprint.length]!;
      const length=Math.hypot(b[0]-a[0],b[1]-a[1]);
      const cuts=plan.input.entrances.filter(e=>e.level===level).flatMap(e=>{
        const t=((e.point[0]-a[0])*(b[0]-a[0])+(e.point[1]-a[1])*(b[1]-a[1]))/length**2;
        return t>=0 && t<=1 && Math.hypot(e.point[0]-a[0]-t*(b[0]-a[0]),e.point[1]-a[1]-t*(b[1]-a[1]))<0.1 ? [t*length] : [];
      }).sort((a,b)=>a-b);
      const part=(from:number,to:number,bottom=y,height=clear)=>{
        const t=(from+to)/2/length;
        pieces.push(cube(a[0]+(b[0]-a[0])*t,bottom+height/2,a[1]+(b[1]-a[1])*t,to-from,height,0.16,-Math.atan2(b[1]-a[1],b[0]-a[0])));
      };
      let start=0;
      for(const door of cuts){part(start,door-2);part(door-2,door+2,y+2.8,clear-2.8);start=door+2;}
      part(start,length);
    }
    const merged=mergeGeometries(pieces); pieces.forEach(g=>g.dispose()); return merged;
  };
  const well = ({x,from,to,width}:typeof plan.stair):PlanPoint[] =>
    [[x-width/2,from],[x+width/2,from],[x+width/2,to],[x-width/2,to]];
  const lift = plan.input.tobuLift;
  const tobu = plan.input.store.id==="tobu-ikebukuro";
  const interactables:InteractableSpec[] = [];
  const levels=plan.floors.map((floor,index)=>{
    const y=plan.height(floor.level), food=floor.category==="food-hall" || floor.category==="sweets", clear=food?3.1:3.8;
    const plate=plan.plate(floor.level), bank=plan.bank(floor.level), below=plan.floors[index-1], above=plan.floors[index+1];
    const incoming=below && plan.bank(below.level), outgoing=above && bank;
    const wallHeight=above?plan.height(above.level)-y:clear;
    const roof:PlanPoint[]|undefined=plan.input.upperBank?.transfer===floor.level ?
      [[-114,-103],[-106,-103],[-106,-81],[-114,-81]] : undefined;
    const ceilingHoles=outgoing?[well(outgoing)]:[];
    if(roof)ceilingHoles.push(roof);
    const floorG=shape(plate.footprint,y,incoming?[well(incoming)]:[]);
    const ceilingMesh=new THREE.Mesh(shape(plate.footprint,y+clear,ceilingHoles,true));
    const wallG=walls(plate.footprint,floor.level,y,wallHeight);
    if(tobu && floor.level==="B1"){
      // The x18 station stairs cross Tobu's illustrative B1 ceiling.
      const left=-111, right=-90, front=-159.5, back=-148;
      const resources:PortalCutResources={geometries:[],materials:[],portalMeshes:new Map(),originals:new Map(),clippedMeshes:[],instances:[]};
      cutRegions(ceilingMesh,[{key:{},bounds:new THREE.Box3(new THREE.Vector3(left,y,front),new THREE.Vector3(right,y+clear+1,back)),clip:null,
        planes:[p=>p.x-left,p=>right-p.x,p=>p.z-front,p=>back-p.z],accepts:()=>true}],resources,new Set(),false);
      if(resources.geometries.length) resources.originals.get(ceilingMesh)!.geometry.dispose();
    }
    const ceilingG=ceilingMesh.geometry;
    physical(floorG.clone(),walkable); physical(ceilingG.clone(),colliders); physical(wallG.clone(),colliders);
    if(incoming){
      const {x,from,to,width}=incoming;
      // The follow boom must clear the upper floor even while its endpoint is over the well.
      physical(cube(x,y+0.08,(from+to)/2,width,0.16,to-from),cameraBlockers);
      cameraBlockers.at(-1)!.userData.gtekiCameraTargetOnly=true;
      for(const side of [-1,1])physical(cube(x+side*2.13,y+0.55,(from+to)/2,0.025,1.1,to-from),colliders);
    }
    const { width:counterWidth, counters, capacity } = depatoFrontages(plan,floor,ctx.bundle,plate.counters,
      ([x,z]) => !roof || x > -104 || z < -105 || z > -79);
    for(const {x,z} of counters) physical(cube(x,y+(food?0.29:0.475),z,1.1,food?0.58:0.95,counterWidth),colliders);
    if(lift && (floor.level===lift.entrance || lift.destinations.includes(floor.level))){
      const destinations=floor.level===lift.entrance?lift.destinations:[lift.entrance];
      destinations.forEach((level,i)=>{
        const x=lift.x+(i-(destinations.length-1)/2)*1.12;
        interactables.push({id:`${plan.input.store.id}-lift-${floor.level}-${level}`,kind:"lift",layer:"fictional",simulated:true,
          anchor:{x,y,z:lift.z-0.75},radiusM:0.55,steps:[],lift:{level,arrival:{x:lift.x,y:plan.height(level),z:lift.z-2}}});
      });
      physical(cube(lift.x,y+1.1,lift.z,2+(destinations.length-1)*1.12,2.2,0.12),colliders);
    }
    return {floor,index,y,food,clear,floorG,ceilingG,wallG,plate,bank,incoming,outgoing,roof,counters,counterWidth,capacity};
  });
  const flights=levels.slice(1).flatMap((upper,i)=>{
    const lower=levels[i]!, {x,from,to}=lower.bank;
    return [-1,1].map(side=>{
      const a=new THREE.Vector3(x+side*0.95,side<0?lower.y:upper.y,from);
      const b=new THREE.Vector3(x+side*0.95,side<0?upper.y:lower.y,to);
      const parts=buildEscalator(a,b,ctx.quality);
      for(const part of parts.filter(p=>p.role)) {
        const g=new THREE.BufferGeometry(); g.setAttribute("position",new THREE.Float32BufferAttribute(part.position,3)); g.computeVertexNormals();
        physical(g,part.role==="walkable"?walkable:colliders,part.walkableOnly===true);
        if(part.role==="walkable"){
          const mesh=walkable.at(-1)!; mesh.userData.gteki_role="escalator"; connectorRoot.add(mesh);
        }
      }
      // The shared family supplies steps, skirts, glass and rubber. Yellow nosings are store-neutral.
      return {lower:i,upper:i+1,a,b,parts};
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
  let groups:T.Group[]=[], shells:T.Mesh[][]=[], landingGroups:T.Group[]=[], flightGroups:T.Group[]=[], loaded=false;
  let avatar:{x:number;y:number;z:number}|null=null;
  const atlasPx=2048;
  let crowds:(ReturnType<typeof buildCrowd>|null)[]=[];
  const retain=<G extends T.BufferGeometry>(g:G)=>{geometries.push(g);return g;};
  const basic=(color:string)=>{const m=new THREE.MeshBasicMaterial({color,side:THREE.DoubleSide,fog:false});materials.push(m);return m;};
  const standard=(color:string,roughness:number,emissive=0)=>{
    const m=new THREE.MeshStandardMaterial({color,roughness,envMap,envMapIntensity:0.8,emissive:color,emissiveIntensity:emissive,side:THREE.DoubleSide,fog:false});materials.push(m);return m;
  };
  const glass=()=>{const m=standard("#b4c4c0",0.32);m.transparent=true;m.opacity=0.28;m.depthWrite=false;m.metalness=0.08;return m;};
  const load=()=>{
    const compactFoodCounters=ctx.quality==="low";
    const panel=(x:number,y:number,z:number,width:number,height:number,horizontal=false)=>{
      const g=new THREE.PlaneGeometry(width,height).toNonIndexed();
      g.rotateY(Math.PI/2);
      if(horizontal)g.rotateZ(Math.PI/2);
      return g.translate(x,y,z);
    };
    // Allowed interim baked gradient: same 4.4 m tile as the downlight grid, no runtime pool lights.
    const pixels=new Uint8Array(64*64*4);
    for(let z=0;z<64;z++)for(let x=0;x<64;x++){
      const pool=Math.exp(-((x-32)**2+(z-32)**2)/170), value=0.70+0.30*pool;
      const at=(z*64+x)*4;pixels.set([255*value,252*value,246*value,255],at);
    }
    const pool=new THREE.DataTexture(pixels,64,64);pool.colorSpace=THREE.SRGBColorSpace;pool.wrapS=pool.wrapT=THREE.RepeatWrapping;pool.repeat.set(1/4.4,1/4.4);pool.offset.set(0.5,0.5);pool.needsUpdate=true;textures.push(pool);
    const counterMat=basic("#e6ddcd"), glassMat=glass(), bronze=standard(LANDMARK_FACADE.F4_darkBronze,0.5,0.12), glow=basic(LANDMARK_STREET_BAND.glow);
    counterMat.color.multiplyScalar(0.9);
    const boards=levels.map(l=>({ja:`${plan.input.store.name.ja} ${l.floor.level}`,en:l.floor.label.en}));
    const directoryStart=boards.length;
    boards.push(...levels.map(({floor:f,capacity:{gap,incomplete}})=>({
      ja:`${f.level} ${f.label.ja}`+(gap?` / 未配置 ${gap} 件`:""),
      en:`${f.level} ${f.label.en}`+(gap?` / ${gap} without bays`:"")+(incomplete?" / Directory incomplete":""),
    })));
    const liftStart=boards.length;
    if(lift)boards.push(...[...lift.destinations,lift.entrance].map(level=>({ja:`1番地 エレベーター ${level}`,en:`No. 1 lift • ${level}`})));
    const roofRow=boards.length;
    if(levels.some(l=>l.roof))boards.push({ja:"8F 屋上 スカイデッキ広場",en:"8F Sky Deck"});
    const fontPx=18, rowHeight=40;
    const canvas=typeof document!=="undefined"?document.createElement("canvas"):null;
    const slots:{x:number;y:number;width:number;height:number}[]=[];
    let atlas:T.CanvasTexture|null=null;
    const parcoB1Row=plan.input.store.id==="ikebukuro-parco" ? levels.findIndex(l=>l.floor.level==="B1") : -1;
    if(canvas){
      canvas.width=canvas.height=atlasPx;const paint=canvas.getContext("2d")!;
      paint.fillStyle="#EFE9DD";paint.fillRect(0,0,atlasPx,atlasPx);paint.textAlign="center";
      let x=0,y=0,lineHeight=0;
      boards.forEach((b,i)=>{
        const nameBoard=i<directoryStart, large=i===parcoB1Row;
        const directory=lift && (nameBoard || i>=directoryStart);
        const px=large?36:directory?18:fontPx, height=large?80:directory?40:rowHeight;
        paint.font=`600 ${px}px "GTEki Sign JP"`;const ja=paint.measureText(b.ja).width;
        paint.font=`600 ${px*LANDMARK_SIGN.enScale}px "GTEki Sign JP"`;const en=paint.measureText(b.en).width;
        const width=Math.min(atlasPx,Math.ceil(Math.max(ja,en))+rowHeight*0.3);
        if(x+width>atlasPx){x=0;y+=lineHeight;lineHeight=0;}
        if(y+height>atlasPx)throw new Error(`Department-store board atlas exceeds ${atlasPx}px: ${plan.input.store.id}`);
        slots.push({x,y,width,height});lineHeight=Math.max(lineHeight,height);const door=nameBoard;
        paint.fillStyle=door?LANDMARK_SIGN.band:"#EFE9DD";paint.fillRect(x,y,width,height);paint.fillStyle=door?LANDMARK_SIGN.letters:LANDMARK_SIGN.band;
        paint.font=`600 ${px}px "GTEki Sign JP"`;paint.fillText(b.ja,x+width/2,y+height/2,width-rowHeight*0.3);
        paint.font=`600 ${px*LANDMARK_SIGN.enScale}px "GTEki Sign JP"`;paint.fillText(b.en,x+width/2,y+height*0.825,width-rowHeight*0.3);
        x+=width;
      });
      atlas=new THREE.CanvasTexture(canvas);atlas.colorSpace=THREE.SRGBColorSpace;textures.push(atlas);
    } else {
      boards.forEach(() => slots.push({x:0,y:0,width:80,height:40}));
    }
    const boardMaterial=basic("#ffffff");boardMaterial.map=atlas;boardMaterial.side=THREE.FrontSide;
    const instance=(group:T.Group,g:T.BufferGeometry,m:T.Material,positions:{x:number;y:number;z:number;scale?:[number,number,number]}[])=>{
      retain(g);const mesh=new THREE.InstancedMesh(g,m,positions.length),matrix=new THREE.Matrix4();
      positions.forEach((p,i)=>{matrix.compose(new THREE.Vector3(p.x,p.y,p.z),new THREE.Quaternion(),new THREE.Vector3(...(p.scale??[1,1,1])));mesh.setMatrixAt(i,matrix);});mesh.computeBoundingSphere();group.add(mesh);return mesh;
    };
    const matteNormal=new THREE.MeshNormalMaterial({side:THREE.DoubleSide,blending:THREE.NoBlending,transparent:true,opacity:0});
    matteNormal.allowOverride=false;
    materials.push(matteNormal);
    const matte=(mesh:T.Mesh)=>{depthTwins.push({mesh,twin:matteNormal,original:mesh.material as T.Material});return mesh;};
    for(const l of levels){
      const {bounds,footprint,contains}=l.plate, {x:aisleX}=l.bank;
      const {counters,counterWidth,index:label}=l;
      const group=new THREE.Group(), landing=new THREE.Group();groups.push(group);landingGroups.push(landing);root.add(group,landing);
      const fm=basic("#d6cfc2");fm.map=pool;
      const floorPositions=l.floorG.getAttribute("position");
      l.floorG.setAttribute("uv",new THREE.Float32BufferAttribute(Array.from({length:floorPositions.count},(_,i)=>[floorPositions.getX(i),floorPositions.getZ(i)]).flat(),2));
      const shell=[l.ceilingG.clone(),l.wallG.clone()];
      shell.forEach((g,i)=>{
        const positions=g.getAttribute("position"), normals=g.getAttribute("normal"), colors:number[]=[];
        for(let v=0;v<positions.count;v++){
          // Keep the concourse-facing portal wall at its original station value.
          const stationSide=i===1 && positions.getZ(v)<bounds.front && normals.getZ(v)<-0.9;
          const c=new THREE.Color(i===0?"#fff2dc":stationSide?"#9daaa7":"#776c60");colors.push(c.r,c.g,c.b);
        }
        g.setAttribute("color",new THREE.Float32BufferAttribute(colors,3));
      });
      // Finish the slab's well reveals between the lower ceiling and upper floor.
      if(l.outgoing){
        const top=levels[l.index+1]!.y,bottom=l.y+l.clear,h=top-bottom,{x,from,to,width}=l.outgoing;
        const reveals=[...[-1,1].map(side=>cube(x+side*(width/2+0.04),(top+bottom)/2,(from+to)/2,0.08,h,to-from)),
          ...[from-0.04,to+0.04].map(z=>cube(x,(top+bottom)/2,z,width+0.16,h,0.08))];
        for(const g of reveals){const c=new THREE.Color("#c1b9aa");g.setAttribute("color",new THREE.Float32BufferAttribute(Array.from({length:g.getAttribute("position").count},()=>[c.r,c.g,c.b]).flat(),3));shell.push(g);}
      }
      const shellG=retain(mergeGeometries(shell));shell.forEach(g=>g.dispose());const shellMat=basic("#ffffff");shellMat.vertexColors=true;
      shellMat.fog=false; // The station's 90 m fog must not turn the aisle end walls black.
      // Both store shells remain visible through the well and behind the landing camera.
      const floorMesh=matte(new THREE.Mesh(l.floorG,fm)),shellMesh=new THREE.Mesh(shellG,shellMat);
      floorMesh.name=`retail-floor-${l.floor.level}`;shellMesh.name=`retail-shell-${l.floor.level}`;
      shells.push([floorMesh,shellMesh]);
      root.add(floorMesh,shellMesh);
      const arrival=l.incoming??l.bank;
      const pad=cube(arrival.x,l.y-0.035,arrival.to+1,5,0.07,2);retain(pad);landing.add(matte(new THREE.Mesh(pad,fm)));
      const discs:{x:number;y:number;z:number}[]=[];
      for(let z=Math.ceil(bounds.front/4.4)*4.4;z<bounds.back;z+=4.4)for(let x=Math.ceil(bounds.left/4.4)*4.4;x<bounds.right;x+=4.4){
        const sky=l.roof && x>l.roof[0]![0] && x<l.roof[2]![0] && z>l.roof[0]![1] && z<l.roof[2]![1];
        if(!sky && contains([x,z]) && !(Math.abs(x-l.bank.x)<2.3 && z>l.bank.from && z<l.bank.to))discs.push({x,y:l.y+l.clear-0.025,z});
      }
      instance(group,compactFoodCounters?new THREE.CircleGeometry(0.12,8).rotateX(Math.PI/2):new THREE.CylinderGeometry(0.12,0.12,0.025,8),glow,discs);
      const positions=counters.map(({x,z})=>({x,y:l.y+0.475,z}));
      instance(group,new THREE.BoxGeometry(1.1,l.food?0.58:0.95,counterWidth),counterMat,positions.map(p=>({...p,y:l.y+(l.food?0.29:0.475)})));
      const detail:T.BufferGeometry[]=[], frames:T.BufferGeometry[]=[], signs:T.BufferGeometry[]=[], glassPieces:T.BufferGeometry[]=[], bays:T.BufferGeometry[]=[], lit:T.BufferGeometry[]=[];
      // Repeated shallow bays and a warm cove frame the main aisle without runtime lights.
      if(!plan.input.entrances.some(e=>e.inward)) {
      for(const axis of [0,1] as const){
        const cross=axis===0?1:0, lo=axis===0?plan.bounds.front:plan.bounds.left, hi=axis===0?plan.bounds.back:plan.bounds.right;
        for(let v=Math.ceil(lo/4.4)*4.4-2.2;v<hi;v+=4.4){
          if(v<=lo)continue;
          const ends=footprint.flatMap((a,i)=>{
            const b=footprint[(i+1)%footprint.length]!;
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
      const board=(x:number,y:number,z:number,row:number,yaw=0,width=3.8,height=0.6,backText=true)=>{
        // The B1 approach sees PARCO's header at a steep angle from the guide.
        const slot=slots[row]!, labelHeight=height*(row===parcoB1Row?0.9:0.6);
        const labelWidth=slot.width/slot.height*labelHeight, scale=Math.min(1,(width-0.1)/labelWidth);
        for(const face of backText?[0,1,-1]:[0,1]){
          const text=face!==0;
          const g=new THREE.PlaneGeometry(text?labelWidth*scale:width,text?labelHeight*scale:height).toNonIndexed(),uv=g.getAttribute("uv");
          for(let i=0;i<uv.count;i++){
            uv.setX(i,(slot.x+(text?uv.getX(i)*slot.width:1))/atlasPx);
            uv.setY(i,1-(slot.y+(text?(1-uv.getY(i))*slot.height:1))/atlasPx);
          }
          g.rotateY(yaw+(face<0?Math.PI:0));g.translate(x+Math.sin(yaw)*face*0.002,y,z+Math.cos(yaw)*face*0.002);signs.push(g);
        }
      };
      const contents:{x:number;y:number;z:number}[]=[];
      counters.forEach(({x,z,facing})=>{
        const side=-facing, front=x-side*0.56, span=counterWidth/4;
        if(l.food){
          if(compactFoodCounters){
            glassPieces.push(panel(front,l.y+0.76,z,counterWidth,0.38));
            detail.push(panel(x+side*0.48,l.y+1.2,z,counterWidth,2.4));
            lit.push(panel(x,l.y+0.59,z,counterWidth-0.04,1.06,true),panel(x+side*0.43,l.y+0.76,z,counterWidth-0.04,0.34),panel(front,l.y+0.95,z,counterWidth-0.04,0.06,true));
            for(let j=0;j<3;j++)contents.push({x:x-0.3+(j%2)*0.32,y:l.y+0.68,z:z+(-1.7+j*1.665)*span});
          }else{
            glassPieces.push(cube(front,l.y+0.76,z,0.025,0.38,counterWidth));
            detail.push(cube(x+side*0.48,l.y+1.2,z,0.12,2.4,counterWidth));
            lit.push(cube(x,l.y+0.58,z,1.06,0.025,counterWidth-0.04),cube(x+side*0.43,l.y+0.76,z,0.025,0.34,counterWidth-0.04),cube(front,l.y+0.95,z,0.06,0.035,counterWidth-0.04));
            const rows=ctx.quality==="low"?3:10;
            for(let j=0;j<rows;j++)for(let k=0;k<2;k++)contents.push({x:x-0.3+k*0.32,y:l.y+0.68,z:z+(-1.7+j*3.33/(rows-1))*span});
          }
        }else detail.push(cube(x+side*0.3,l.y+1.25,z,0.04,0.55,counterWidth*0.7));
      });
      for(const sign of buildTenantSigns(THREE,l.floor.level,l.y+(l.food?0.58:0.95),counters,l.floor.tenants)){
        retain(sign.geometry);materials.push(sign.material);
        if(sign.material.map)textures.push(sign.material.map);
        group.add(sign);
      }
      if(contents.length){
        const foodMesh=instance(group,ctx.quality==="low"?new THREE.BoxGeometry(0.13,0.12,0.13):new THREE.CapsuleGeometry(0.065,0.06,3,5),glow,contents.map(p=>({...p,scale:[1,0.7,1.4] as [number,number,number]})));
        const tones=["#d8c8a3","#b99b74","#8e745e","#9caa88"];
        contents.forEach((_,i)=>foodMesh.setColorAt(i,new THREE.Color(tones[i%4])));
      }
      for(const e of plan.input.entrances.filter(e=>e.level===l.floor.level)){
        if(e.inward){
          const [nx,nz]=e.inward,yaw=Math.atan2(nx,nz),tx=nz,tz=-nx;
          board(e.point[0],l.y+2.45,e.point[1],label,yaw,3.8,0.6);
          frames.push(cube(e.point[0],l.y+2.76,e.point[1],4,0.12,0.3,yaw));
          for(const side of [-1,1]){
            frames.push(cube(e.point[0]+tx*side*1.85,l.y+1.35,e.point[1]+tz*side*1.85,0.08,2.7,0.3,yaw));
            glassPieces.push(cube(e.point[0]+nx*0.65+tx*side*1.8,l.y+1.3,e.point[1]+nz*0.65+tz*side*1.8,0.025,2.6,1.3,yaw));
          }
          continue;
        }
        const front=e.point[1]===plan.bounds.front,yaw=front?0:Math.PI/2;
        board(e.point[0],l.y+2.45,e.point[1],label,yaw,3.8,0.6);
        // Identical bronze lintel/reveals on every entrance, inside and outside.
        frames.push(cube(e.point[0],l.y+2.76,e.point[1],front?4:0.3,0.12,front?0.3:4));
        // Bronze double doorway; clear centre remains walkable in either direction.
        for(const side of [-1,1])frames.push(cube(e.point[0]+(front?side*1.85:0),l.y+1.35,e.point[1]+(front?0:side*1.85),front?0.08:0.3,2.7,front?0.3:0.08));
        // Glazed leaves stand open against the jambs, never across the walk line.
        for(const side of [-1,1])glassPieces.push(cube(e.point[0]+(front?side*1.8:-0.65),l.y+1.3,e.point[1]+(front?0.65:side*1.8),front?0.025:1.3,2.6,front?1.3:0.025));
      }
      // Non-emissive floor directory.
      const directoryBanks=l.incoming && l.incoming!==l.bank?[l.incoming,l.bank]:[l.bank];
      for(const bank of directoryBanks)for(const [z,yaw] of [[bank.from-2,0],[bank.to+2,Math.PI]]){
        const x=bank.x-3,rowHeight=Math.min(1,2/plan.floors.length);
        plan.floors.forEach((_,i)=>board(x,l.y+2.3-i*rowHeight,z!,directoryStart+i,yaw!,3.8,0.95*rowHeight,!tobu));
        const bottom=2.3-(plan.floors.length-1)*rowHeight-0.475*rowHeight;
        for(const side of [-1,1])frames.push(cube(x+side*1.8,l.y+bottom/2,z!,0.055,bottom,0.08));
        const underline=l.y+2.3-(l.index+0.25)*rowHeight;
        if(tobu){
          const top=2.3+0.475*rowHeight, front=Math.cos(yaw!);
          // Close the gaps behind the plates, with the lower rail projecting past the back.
          detail.push(cube(x,l.y+(top+bottom)/2,z!-front*0.02,3.8,top-bottom,0.024));
          frames.push(cube(x,l.y+bottom+0.02,z!,3.66,0.04,0.13));
        }else frames.push(cube(x,underline,z!+0.01,3.6,0.025,0.025));
      }
      // Place the Tobu sign in the diagonal walk off the up escalator, below the HUD.
      const seibuB2=plan.input.store.id==="seibu-ikebukuro" && l.floor.level==="B2";
      for(const bank of directoryBanks){
        if(tobu && l.index>=3)board(bank.x+3.3,l.y+2.45,bank.to+7.2,label,0,3.4,0.45);
        else board(bank.x,l.y+l.clear-(seibuB2?0.83:0.48),bank.to+(seibuB2?6:5),label,0,3.4,0.45);
      }
      if(l.incoming){
        const {x,from,to}=l.incoming;
        for(const side of [-1,1])glassPieces.push(cube(x+side*2.13,l.y+0.55,(from+to)/2,0.025,1.1,to-from));
      }
      if(lift && (l.floor.level===lift.entrance || lift.destinations.includes(l.floor.level))){
        const entrance=l.floor.level===lift.entrance, doors=entrance?lift.destinations.length:1;
        for(let i=0;i<doors;i++){
          const x=lift.x+(i-(doors-1)/2)*1.12;
          frames.push(cube(x,l.y+1.1,lift.z,1.1,2.2,0.12));
          detail.push(cube(x,l.y+1.02,lift.z-0.065,0.009,2.04,0.01));
          board(x,l.y+2.4,lift.z-0.07,liftStart+(entrance?i:lift.destinations.length),Math.PI,1.1,0.38);
        }
      }
      if(l.roof){
        const [[left,front],,[right,back]]=l.roof as [PlanPoint,PlanPoint,PlanPoint,PlanPoint];
        const deck=retain(cube((left+right)/2,l.y,(front+back)/2,right-left,0.025,back-front));
        group.add(new THREE.Mesh(deck,basic("#aa9a85")));
        board((left+right)/2,l.y+2.2,front,roofRow,0,3.4,0.5);
      }
      if(bays.length){const g=retain(mergeGeometries(bays));bays.forEach(g=>g.dispose());group.add(new THREE.Mesh(g,basic("#e5d9c4")));}
      if(lit.length){const g=retain(mergeGeometries(lit));lit.forEach(g=>g.dispose());group.add(new THREE.Mesh(g,glow));}
      // Station whole-body people use short, narrow counter-side paths, away from circulation.
      const lanes:Record<string,Lane>={};
      const paths=counters.filter(({x})=>Math.abs(x-aisleX)>6).map(({x,z,facing},i)=>{
        const id=`retail-${i}`,px=x+facing*1.3;
        lanes[id]={stepM:3,left:[0.2],right:[0.2]};
        return {id,from:`${id}-a`,to:`${id}-b`,verification:"verified",geometry:[{x:px,y:-z+1.3,z:l.y},{x:px,y:-z-1.3,z:l.y}]};
      }).filter(p=>p.geometry.every(p=>contains([p.x,-p.y])));
      const crowd=compactFoodCounters?null:buildCrowd(THREE,paths,(x,y,z)=>new THREE.Vector3(x,z,-y),8,envMap!,lanes);
      crowds.push(crowd);if(crowd)group.add(crowd.group);
      if(detail.length){const g=mergeGeometries(detail);retain(g);detail.forEach(g=>g.dispose());group.add(new THREE.Mesh(g,counterMat));}
      if(frames.length){const g=mergeGeometries(frames);retain(g);frames.forEach(g=>g.dispose());group.add(new THREE.Mesh(g,bronze));}
      if(glassPieces.length){const g=mergeGeometries(glassPieces);retain(g);glassPieces.forEach(g=>g.dispose());group.add(new THREE.Mesh(g,glassMat));}
      if(signs.length){const g=mergeGeometries(signs);retain(g);signs.forEach(g=>g.dispose());group.add(new THREE.Mesh(g,boardMaterial));}
    }
    for(const lower of levels.slice(0,-1)){
      const pair=flights.filter(f=>f.lower===lower.index);
      const group=new THREE.Group();flightGroups.push(group);root.add(group);
      const solids:T.BufferGeometry[]=[], glasses:T.BufferGeometry[]=[];
      for(const flight of pair)for(const p of flight.parts.filter(p=>!p.walkableOnly&&!p.soffit)){
        const g=new THREE.BufferGeometry();g.setAttribute("position",new THREE.Float32BufferAttribute(p.position,3));g.setAttribute("normal",new THREE.Float32BufferAttribute(p.normal,3));
        const finish={tread:"#30383c",riser:"#30383c",nosing:"#f2c94c",escStep:"#30383c",rubber:"#2d3032",escTruss:"#a6b2b5",steel:"#889fa4",glass:"#b4ccd1",light:"#ffe0a1",lampOk:"#89a37b",lampNo:"#b27565"}[p.material];
        const c=new THREE.Color(finish),colors=Array.from({length:p.position.length/3},()=>[c.r,c.g,c.b]).flat();
        g.setAttribute("color",new THREE.Float32BufferAttribute(colors,3));(p.material==="glass"?glasses:solids).push(g);
      }
      // Closely spaced steel panel joints finish the underside, rather than isolated light rectangles.
      for(const flight of pair){
        const dz=flight.b.z-flight.a.z,dy=flight.b.y-flight.a.y,angle=Math.atan2(dy,dz),length=Math.hypot(dz,dy);
        for(let d=0.6;d<length;d+=0.9){
          const g=new THREE.BoxGeometry(1.5,0.018,0.025).toNonIndexed();g.rotateX(-angle);
          g.translate(flight.a.x,flight.a.y+Math.sin(angle)*d-1.15*Math.cos(angle)**2,flight.a.z+Math.cos(angle)*d+1.15*Math.cos(angle)*Math.sin(angle));
          g.deleteAttribute("uv");const c=new THREE.Color("#72878b");g.setAttribute("color",new THREE.Float32BufferAttribute(Array.from({length:g.getAttribute("position").count},()=>[c.r,c.g,c.b]).flat(),3));solids.push(g);
        }
      }
      for(const flight of pair)for(let i=0;i<=30;i++){
        const t=i/30,g=cube(flight.a.x,THREE.MathUtils.lerp(flight.a.y,flight.b.y,t)+0.012,THREE.MathUtils.lerp(flight.a.z,flight.b.z,t),0.98,0.015,0.025);
        g.deleteAttribute("uv");const color=new THREE.Color("#f2c94c");g.setAttribute("color",new THREE.Float32BufferAttribute(Array.from({length:g.getAttribute("position").count},()=>[color.r,color.g,color.b]).flat(),3));solids.push(g);
      }
      const solid=mergeGeometries(solids),glassG=mergeGeometries(glasses);retain(solid);retain(glassG);solids.forEach(g=>g.dispose());glasses.forEach(g=>g.dispose());
      const steel=basic("#ffffff");steel.vertexColors=true;const finishMesh=new THREE.Mesh(solid,steel);finishMesh.name=`retail-escalators-${lower.floor.level}`;
      group.add(finishMesh,new THREE.Mesh(glassG,glassMat));
    }
    bridges.forEach((g,i)=>groups[levels.findIndex(l=>l.floor.level===plan.input.entrances[i]!.level)]!.add(new THREE.Mesh(g,basic("#bdb5a7"))));
    root.userData.depato={atlasPx,boardContrast:10.625628349541163,floorRoughness:[0.85,0.85],clearHeights:levels.map(l=>l.clear),drawCallsPerFloor:groups.map((g,i)=>g.children.length+2*levels.slice(0,-1).filter(l=>l.index===i||l.index+1===i).length),font:'GTEki Sign JP',jaCapHeightM:0.15,capacity:levels.map(l=>l.capacity)};
  };
  const unload=()=>{depthTwins.length=0;crowds.forEach(c=>c?.dispose());crowds=[];root.clear();geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose());textures.forEach(t=>t.dispose());geometries=[];materials=[];textures=[];groups=[];shells=[];landingGroups=[];flightGroups=[];loaded=false;};
  const loadVisuals=guardDepatoLoad(root.name,load,unload);
  const occupies = ({x,y,z}:NonNullable<typeof avatar>) =>
    plan.contains([x,z]) && y>=levels[0]!.y-1 && y<=levels.at(-1)!.y+levels.at(-1)!.clear;
  const entranceDistance = ({x,y,z}:NonNullable<typeof avatar>) =>
    Math.min(...plan.input.entrances.map(e=>Math.hypot(x-e.point[0],z-e.point[1],y-plan.height(e.level))));
  return {root,connectorRoot,walkable,colliders,cameraBlockers,interactables,occupies,entranceDistance,setAvatar(p:typeof avatar){avatar=p;},
    update(camera:T.Camera,dt=0,elapsed=0,active=true){
      if(!active){if(loaded)unload();return;}
      const cameraP=camera.getWorldPosition(new THREE.Vector3()),p=avatar??{x:cameraP.x,y:cameraP.y-2,z:cameraP.z};
      const near=(plan.contains([p.x,p.z]) && p.y>=levels[0]!.y-1 && p.y<=levels.at(-1)!.y+levels.at(-1)!.clear) || plan.input.entrances.some(e=>Math.hypot(p.x-e.point[0],p.z-e.point[1],p.y-plan.height(e.level))<40);
      if(!near){if(loaded)unload();return;}
      if(!loaded){loaded=loadVisuals();if(!loaded)return;}
      let floor=0;for(const l of levels)if(l.y<=p.y+0.2)floor=l.index;
      groups.forEach((g,i)=>{g.visible=i===floor;if(g.visible)crowds[i]?.update(dt,elapsed);});landingGroups.forEach(g=>g.visible=false);
      const riding=p.y>levels[floor]!.y+0.25 && floor+1<levels.length;
      if(riding)landingGroups[floor+1]!.visible=true;
      if(plan.input.upperBank)shells.forEach((meshes,i)=>meshes.forEach(mesh=>{mesh.visible=Math.abs(i-floor)<=1;}));
      flightGroups.forEach((g,i)=>g.visible=i===floor || i+1===floor);
    },
    dispose(){unload();for(const g of physicalGeometry)g.dispose();for(const l of levels){l.floorG.dispose();l.ceilingG.dispose();l.wallG.dispose();}bridges.forEach(g=>g.dispose());collisionMaterial.dispose();},
  };
}
