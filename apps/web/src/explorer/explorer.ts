import { goldenPixels, goldenPixelDiff } from "./goldenPixels";
import { SceneQuery } from "./sceneQuery.ts";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { CSS2DObject, CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { ASSET_SCHEME, fencedUrlResolver, stationDir } from "./assetFence.ts";
import { fetchGlb } from "./fetchGlb.ts";
import { enuToRenderer } from "@gteki/geo";
import type { Router, PolylinePoint, RouteStep } from "@gteki/navigation";
import { DEFAULT_PROFILE, nodeDisplayZ } from "@gteki/navigation";
import type { Poi, StationBundle } from "@gteki/schema";
import type { NavmeshPaths, SceneContext, StationLook, StationScene } from "@gteki/scene-api";
import { WALKER_BODY, WALKER_SPEED, glbPrimitivePlugin, seeThroughMeshes } from "@gteki/scene-api";
import type { LoadedStation } from "../registry.ts";
import { loadSignFont } from "../signFont.ts";
import { anySampleClear, faceEligible, insideCameraCut, minimapYield, overlapSamples, rayOnQuad, type FaceEligibility, type YieldRect } from "./minimapYield.ts";
import { R, ROUTE_CHEVRON_PITCH_OVERVIEW, ROUTE_CHEVRON_PITCH_WALK, ROUTE_RIBBON_WIDTH_OVERVIEW, ROUTE_RIBBON_WIDTH_WALK, chevronTexture, dashTexture, ribbonGeometry, routeRunsOutsideSpans, routeNearFade, routeSegmentProfile } from "./geometry.ts";
import { floorProbe, unmodelledRuns } from "./routeGaps.ts";
import { buildConnectors, skippedConnectorPath, withinGreyboxBudget } from "./greyboxConnectors.ts";
import { cutPortals, disposePortalCuts, type PortalCutResources } from "./portalCut.ts";
import { type StairwellCut, type StairwellStats } from "./stairwellCut.ts";
import { decodeRecipe, type CutRecipe } from "./cutRecipe.ts";
import { buildGreybox, portalWidthAxis, unmodelledRunsByEdge, type Box, type GreyboxStats } from "./greybox.ts";
import { buildLiveScene } from "./liveScene.ts";
import { greyboxPathSegments, greyboxSceneProbes, insideGreyboxOpening, nearGreybox, routeUsesGreybox, type GreyboxSegment } from "./greyboxScene.ts";
import { darkSampleDistances, routeGroundCounts, sceneMeshNear } from "./routeGroundQa.ts";
import { bodyBlock, hitNormal, pushOut, slideAlong, type BodyBlock, type CastFn } from "./bodyCollision.ts";
import { CameraCut } from "./cameraCut.ts";
import { manifestScene, type LoadedAsset } from "./manifestScene.ts";
import { castAll, castCamera, cuttableSigns, explorerTargets, hasClippedPortals, portalWallNormal } from "./raycast.ts";
import { DEFAULT_GUIDE_TIER, escalatorSpanAt, guideOnEscalator, guideOnStairs, guideStairCamera, pacedDistance, type GuideTierId, type PaceSpan } from "./guidePace.ts";
import { advanceGuide, seekGuideState } from "./guideStops.ts";
import { POSTFX_NEXT, POSTFX_SHINJUKU_V2, PostFx, qaPostFxSettings, type PostFxSettings } from "./postfx.ts";
import { applyBakedAo, type BakedAoCounts } from "./bakedAo.ts";
import { resolveLighting, type LightingEnv } from "./lighting.ts";
import { ZONE_LOOK, backdropOutdoors, classifyZone, zoneAnchors, type StationZone, type ZoneAnchor } from "./zones.ts";
import { CAT_RAISE_AIM, CAT_SCALE, OPENING_SHOTS, openingShotState, ARRIVAL_SHOTS, ESCALATOR_SHOT, arrivalShotState, CAT_NPC_FADE, guideSignInView, FOLLOW, FOLLOW_CAT, FOLLOW_CAT_NEXT, escalatorPose, followLens, stepEscalatorLock, FOV, NO_SLOPE, SLOPE, aimAtRaisedCat, cameraGateConstraint, approachBoom, approachFov, avatarFade, catShoulder, boomSqueezed, descentAimDrop, easeRaise, fadeHold, followDistance, followPose, patchCameraHold, solveRaisedBoom, stepAvatarFade, stepSlope, steerYaw, type CameraHold, type SlopeState } from "./followCamera.ts";
import { OverviewLook } from "./overviewLook.ts";
import { CAMERA_FAR_M, OVERVIEW_MIN_VIEWPORT_SHARE, OVERVIEW_OFFSET, boxCorners, extentShare, frameBounds, freeAreas, overviewFar, pointsBounds, routablePoints, screenBox, type ViewRect } from "./overviewFraming.ts";
import { DECLUTTER_PAD_PX, LABEL_CLASS, placeOverviewChip, declutter, estimateLabelBox, labelClass, revealedUnmeasured, type DeclutterItem, type LabelClass } from "./labelDeclutter.ts";
import { collectIdentityBoards, identityBoardObjects, identityFront, identityNameBehind, identityNameCentre, identityNameCorners, identityNameSamples, identityRegionRect, intersectsRect, protectIdentityChip, withinObject, type IdentityBoard, type ScreenRect } from "./identityBoards.ts";
import { IDENTITY_RANGE_M, LOOK_PITCH, identityFraming, type FramingRig } from "./identityFraming.ts";
import { StationCaches, shouldRelease } from "./stationCaches.ts";
import { releaseSceneTextures } from "./releaseTextures.ts";
import { STREET, STREET_SURFACE_FLAG, StreetBackdrop, atStreetTop, footingLevel, isOutdoors, roleOf } from "./streetBackdrop.ts";
import { CAT_AVATAR_HEIGHT_M, createAvatarRig, type AvatarKind, type AvatarSelection, type CatGaitChoice } from "./avatarSelection.ts";
import { avatarMotion, CAT_TURN_RATE, stepCatBodyPitch } from "./avatarMotion.ts";
import { CAT_VERB_SECONDS, catTapHit, type CatPose } from "./catMeow.ts";
import { advancePaws, pawSurface, playCatGesture, playCatMeow, playEscalatorAccent, playPawStep } from "./catSound.ts";
import { takesWalkKey } from "./inputGuard.ts";
import { contactShadow, placePawShadows } from "./contactShadow.ts";
import { followShadow, type FollowShadowInfo } from "./followShadow.ts";
import { SHADOW_HALF_EXTENT_M, SHADOW_MAP_SIZE, SHADOW_NORMAL_BIAS, SHADOW_RADIUS, applyStationShadows, needsCasterRetune, setCasters, shadowFitRange, type ShadowCandidate } from "./shadows.ts";
import { buildGraphView, type GraphView } from "./graphView.ts";
import { Input } from "./input.ts";
import { InteractionController, type InteractionState } from "./interaction.ts";
import { headingFromYaw } from "./pose.ts";
import { DEFAULT_GROUND, acceptGround, angleDelta, cumulativeLengths, resolveWalls, samplePolyline, wallToRenderer, type Segment2 } from "./walker.ts";
import { OcclusionSweep, SIGN_BACKDROP_M, labelState, onFocusFloor, type LabelOcclusion, type LabelState } from "./labelVisibility.ts";
import { TriangleBvh, segmentHitsBox, type Cull } from "./triangleBvh.ts";
import { cacheBvh, currentBvh, prepareRayTrees } from "./meshBvh.ts";
import { occludedLineStyle, type OccludedLineStyle } from "./occludedLine.ts";
import { BLOOM_HEADROOM, OVERLAY_INPUT_MIN, compensate, linearToSrgb, type Vec3 } from "./toneComp.ts";

const CAT_VERB_PHONE = "(max-width: 720px), (pointer: coarse) and (max-height: 720px)";

export type ExplorerMode = "overview" | "walk" | "guide";

export interface ExplorerPose { east: number; north: number; up: number; headingDeg: number; mode: ExplorerMode; guideStepIndex?: number }

export interface ExplorerOptions {
  avatarGlbUrl?: string;
  /** Cat protagonist (#854 stage 1): proportions and follow-camera framing change; the human stays default. */
  avatarKind?: AvatarKind;
  catGait?: CatGaitChoice;
  /** Preview channel (`?next=1`): turns on v1.0 journey changes that are not the default yet (docs/release/journey.md). */
  previewNext?: boolean;
  look?: StationLook;
  maxPixelRatio?: number;
}

/** The walker-following sun shadow's fixed inputs (set at attach) and what it currently holds. */
interface ShadowFit {
  /** World Y span of the station's drawn meshes, padded. */
  yRange: [number, number];
  /** Walking half-extent of the frustum. */
  walkHalf: number;
  /** Casting candidates (fixed at attach), how many cast now, and the floor Y that mask was computed at (NaN: never). */
  candidates: ShadowCandidate[];
  /** Candidates taller than TALL_CANDIDATE_SPAN_M (merged meshes spanning several levels); a diagnostic. */
  tallCandidates: number;
  casters: number;
  castFloorY: number;
  receivers: number;
  /** "follow": the frustum tracks the walker; "off": overview, sun not casting (fit untouched); null: not fitted yet. */
  fitted: "follow" | "off" | null;
  /** Pinned focus and floor Y (QA harness) instead of the walker's position and feet. */
  focus: THREE.Vector3 | null;
  floorY: number | null;
}

export interface ExplorerEvents {
  onInteraction?(state: InteractionState): void;
  onMode?(mode: ExplorerMode): void;
  onWalkStart?(): void;
  onGreyboxLegend?(visible: boolean): void;
  onGuideProgress?(p: { s: number; total: number; stepIndex: number; done: boolean }): void;
  /** The guide stopped (and paused) at `stops[index]` given to startGuide. */
  onGuideStop?(index: number): void;
  onPoiClick?(poiId: string): void;
}

const EYE = WALKER_BODY.eyeM;
const STAIR_POSE = { lift: 0.218, desktop: { distance: 2.25, lens: 55, feetNdc: 0.66 }, phone: { distance: 2.4, lens: 65 } } as const;
const RADIUS = WALKER_BODY.radiusM;
const WALK = WALKER_SPEED.walkMps;
const RUN = WALKER_SPEED.runMps;
/** Zone lighting (#861): re-classify every half metre walked, and ease the preset with a ~1.2 s time constant. */
const ZONE_RECHECK_M2 = 0.25;
const ZONE_DAMP = 1 / 1.2;
const ZONE_EPS = 1e-3;
const CAT_TREAD_RIM = new THREE.Color("#abc9ed").multiplyScalar(0.18);
/** POI labels float this high above their entrance. */
const LABEL_LIFT = 2.4;
/** Same reach as the streamed Shinjuku storefront approach. */
const DEPATO_LABEL_RANGE_SQ = 32 ** 2;

/** Per-frame occlusion budget: at most this many label rays, and stop once this time (ms) is spent. */
const LABEL_RAYS = { low: { count: 6, ms: 0.6 }, high: { count: 16, ms: 1.5 } } as const;
/**
 * Labels are re-checked this often (ms) even with a still camera, so moving parts (doors, escalator
 * steps) and render-state changes (hidden, faded or relayered meshes) are followed.
 */
const LABEL_RECHECK_MS = 1000;
/** A revealed label that still cannot be measured (never laid out) is re-checked this many times. */
const MEASURE_TRIES = 5;
/** Let the initial station identity framing remain readable before guide yaw steering resumes. */
const IDENTITY_HOLD_S = 4;
/** The guide hold stops following the framed board once the look would turn this far from the route heading. */
const IDENTITY_TRACK_MAX_RAD = THREE.MathUtils.degToRad(100);
/** Instanced meshes with more instances than this occlude only as registered proxies. */
const MAX_OCCLUDER_INSTANCES = 1024;
/** The phone layout's breakpoint (CSS px) in styles.css (`@media (max-width: 720px)`); #109 uses it for framing. */
const PHONE_MAX_PX = 720;

/** A mesh that can hide labels behind it. */
interface Occluder {
  mesh: THREE.Mesh;
  depato: boolean;
  /** The geometry at load; the mesh stops occluding while it shows any other one. */
  geometry: THREE.BufferGeometry;
  /** World bounds (all instances), recomputed before each sweep frame when the mesh or its instances moved. */
  box: THREE.Box3;
  /** Mesh-space bounds (all instances). */
  localBox: THREE.Box3;
  /** Instanced meshes: each instance's mesh-space bounds (min xyz, max xyz). */
  instanceBoxes: Float32Array | null;
  seenMatrix: THREE.Matrix4;
  /** Instance buffer, its version and the count the bounds were computed for. */
  seenInstanceMatrix: THREE.InstancedBufferAttribute | null;
  seenInstances: string;
}

/** The chevron texture's dominant texel colour, linear (geometry.ts chevronTexture default). */
const CHEVRON = new THREE.Color(0x5ef0ff);

/** A `toneMapped: false` overlay: authored (uncompensated) colour, its map's texel colour, and the display sRGB it should show. */
interface OverlayTint { mat: THREE.MeshBasicMaterial | THREE.LineBasicMaterial; authored: THREE.Color; texel: THREE.Color; target: Vec3 }

/** A drawn part of a mesh: its material and the index (or vertex) range it draws. */
interface MeshPart { material: THREE.Material; start: number; count: number }

/**
 * The triangles each material draws, as three's renderer picks them (groups only with a material
 * array). Resolved per query, so swapped materials and changed draw ranges count; BVHs stay cached.
 */
function meshParts(mesh: THREE.Mesh): MeshPart[] {
  const range = mesh.geometry.drawRange;
  const clip = (material: THREE.Material, start: number, count: number): MeshPart => {
    const s = Math.max(start, range.start);
    return { material, start: s, count: Math.max(0, Math.min(start + count, range.start + range.count) - s) };
  };
  if (!Array.isArray(mesh.material)) return [clip(mesh.material, 0, Infinity)];
  const parts: MeshPart[] = [];
  for (const group of mesh.geometry.groups) {
    const material = mesh.material[group.materialIndex ?? 0];
    if (material) parts.push(clip(material, group.start, group.count));
  }
  return parts;
}

/** Geometry the GPU deforms or assembles per draw, which a static triangle BVH cannot follow. */
function deforming(mesh: THREE.Mesh): boolean {
  return Boolean((mesh as THREE.SkinnedMesh).isSkinnedMesh || (mesh as THREE.BatchedMesh).isBatchedMesh
    || mesh.morphTargetInfluences?.length || (mesh as THREE.InstancedMesh).morphTexture);
}

function addOccluder(occluders: Occluder[], object: THREE.Object3D, depato = false): void {
  const mesh = object as THREE.Mesh;
  if (!mesh.isMesh || !mesh.geometry?.getAttribute("position") || deforming(mesh)) return;
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  cacheBvh(mesh.geometry);
  occluders.push({
    mesh, depato, geometry: mesh.geometry,
    box: new THREE.Box3(), localBox: new THREE.Box3(), instanceBoxes: null,
    seenMatrix: new THREE.Matrix4().set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
    seenInstanceMatrix: null, seenInstances: "",
  });
}

interface PoiLabel {
  poiId: string;
  connectorNodeIds: readonly string[];
  obj: CSS2DObject;
  category: string;
  doorway?: THREE.Vector3;
  depatoOccluded?: LabelOcclusion;
  /** Floor height under the label (renderer Y). */
  groundY: number;
  selected: boolean;
  occluded: LabelOcclusion;
  state: LabelState;
  /** Dropped by the screen-space layout after applying `state`. */
  decluttered: boolean;
  /** Null until first shown, then the end of the current re-show window (ms). */
  reshownUntil: number | null;
  klass: LabelClass;
  /** Backed by a graph node (not search-only). */
  routable: boolean;
  /** Measured box of the label element (px), cached; null until it has been laid out. */
  size: { w: number; h: number } | null;
  /** Identity-board passes that tried to measure this chip. */
  measureTries: number;
  identityHidden: boolean;
  identityOffsetY: number;
}

export function clearWalkElevation(low: number, high: number, clear: (elevation: number) => boolean): number {
  if (clear(high)) return high;
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2;
    if (clear(mid)) low = mid;
    else high = mid;
  }
  return low;
}

export class Explorer {
  readonly renderer: THREE.WebGLRenderer;
  private readonly gl: WebGL2RenderingContext;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(FOV.overview, 1, 0.05, CAMERA_FAR_M);
  private readonly labels = new CSS2DRenderer();
  private readonly orbit: OrbitControls;
  private composer: PostFx | null = null;
  private composerPreset: PostFxSettings | undefined;
  private readonly overviewLook = new OverviewLook();
  /** Vertical-speed detection plus explicit guide stair/escalator spans; widens the follow lens (see targetFov). */
  private slope: SlopeState = NO_SLOPE;
  /** Extra downward aim while descending; the boom and ordinary pose stay unchanged. */
  private descentDrop = 0;
  /** Last measured free-walk descent angle, retained across its short landings. */
  private walkStairAngle = 0;
  private escalatorProgress = 0;
  private escalatorWeight = 0;
  private escalatorAxis = new THREE.Vector3(0, 0, -1);
  /** The boom is squeezed under its comfortable distance (walls, ceilings); also widens the follow lens (see boomSqueezed). */
  private squeezed = false;
  private slopeY = 0;
  private readonly street = new StreetBackdrop();
  /** Render height of the station's street floor when it is an underground (scene-lit) station, else null. */
  private streetY: number | null = null;
  /** Set by each discrete placement (walkFrom, startGuide, seekGuide); consumed by the next frame outside overview. */
  private teleported = false;
  /** prefers-reduced-motion: the follow camera and orbit damping cut instead of gliding, and decorative route motion stops. */
  private reducedMotion = false;
  private readonly streetProbe = { at: new THREE.Vector3(Infinity, 0, 0), wait: 0, outdoors: false, level: true };
  coldOpenStreet = false;
  coldOpenStreetEnding = false;
  private readonly probeDown = new THREE.Vector3(0, -1, 0);
  private readonly probeNormal = new THREE.Vector3();
  private readonly probeNormalMatrix = new THREE.Matrix3();
  /** Street-level graph nodes (exit tops) in renderer space. */
  private streetTops: THREE.Vector3[] = [];
  private readonly probeOrigin = new THREE.Vector3();
  private readonly probeUp = new THREE.Vector3(0, 1, 0);
  private readonly timer = new THREE.Timer();
  private simT = 0;
  private readonly input: Input;
  private readonly ray = new THREE.Raycaster();
  private readonly qaSignBounds = new THREE.Box3();
  private readonly qaSignExpanded = new THREE.Box3();
  private qaSignCount = 0;
  private qaSignInside = false;
  private qaSignNearestName = "";
  private qaSignNearestGap = Infinity;

  private station: LoadedStation | null = null;
  private stationScene: StationScene | null = null;
  /** Shinjuku's street surface layer, looked up once per station scene; overview suppresses it (see tick). */
  private surfaceLayer: { scene: StationScene; obj: THREE.Object3D | undefined } | null = null;
  private interactionController = new InteractionController([]);
  private interactionSnapshot = "";
  /** Reaction objects by interactable id, and the station's decorative wall-prop mesh (#858 item 12). */
  private interactionVisuals: Map<string, THREE.Object3D> | undefined;
  private wallProps: THREE.Object3D | undefined;
  private navmeshPaths: NavmeshPaths | null = null;
  /** What the last station switch freed from the previous scene (for the e2e log). */
  private releasedTextures: { textures: number; canvases: number } | null = null;
  private greybox: ReturnType<typeof buildGreybox> | null = null;
  private connectors: ReturnType<typeof buildConnectors> | null = null;
  /** Stair and escalator edges whose connector was skipped: routed as unmodelled, like sceneGap edges. */
  private skippedEdgeIds = new Set<string>();
  private greyboxOpenings: Box[] = [];
  private portalCutResources: PortalCutResources = { geometries: [], materials: [], portalMeshes: new Map(), originals: new Map(), clippedMeshes: [], instances: [] };
  private portalExemptions = 0;
  private portalCutStats: ReturnType<typeof cutPortals> | null = null;
  private stairwellCut: StairwellCut | null = null;
  private stairwellStats: StairwellStats | null = null;
  private sceneColliderTargets = new Set<THREE.Object3D>();
  private greyboxSegments: GreyboxSegment[] = [];
  private greyboxLegendVisible = false;
  private sceneGroundTargets: THREE.Object3D[] = [];
  private graph: GraphView | null = null;
  private readonly world = new THREE.Group();
  private readonly overlays = new THREE.Group();
  private readonly routeGroup = new THREE.Group();
  private readonly poiGroup = new THREE.Group();
  private walkable: THREE.Object3D[] = [];
  /** Meshes actually ray-tested for ground, walls and the follow camera (see explorerTargets). */
  private groundTargets: THREE.Object3D[] = [];
  private colliderTargets: THREE.Object3D[] = [];
  private cameraTargets: THREE.Object3D[] = [];
  /** All camera surfaces collide from both sides, independent of source winding. Rebuilt with the targets. */
  private cameraSides: ReadonlySet<THREE.Object3D> = new Set();
  /** Walls and floors only: the street probe's sky test (camera-only blockers such as signs never hide the sky). */
  private skyTargets: THREE.Object3D[] = [];
  private blockerTargets: ReadonlySet<THREE.Object3D> = new Set();
  /** What the ray targets' trees cost to build at load (see prepareRayTrees). */
  private rayTrees = { trees: 0, triangles: 0, bytes: 0, buildMs: 0 };
  /** Milliseconds each step of the last station load took, in order (#650). */
  private loadTimings: Record<string, number> = {};
  private colliders: THREE.Object3D[] = [];
  /** Camera-only blockers (ceilings): stop the follow camera, never the walker. */
  private cameraBlockers: THREE.Object3D[] = [];
  private walls: Segment2[] = [];
  /** Visual-only signage the follow camera sees through (never walkable or a collider), as actually cut. */
  private seeThrough: THREE.Object3D[] = [];
  private bakedAo: BakedAoCounts = { materials: 0, scaled: 0, disabled: 0, textureBytes: 0 };
  /** Manifest assets as loaded (tier variant and uri); empty for scene-module stations, which load their own GLBs. */
  private loadedAssets: LoadedAsset[] = [];
  private readonly cameraCut = new CameraCut();
  private routeTexture: THREE.CanvasTexture | null = null;
  private routeLines: OccludedLineStyle | null = null;
  private readonly routeStairCat = new THREE.Vector4();
  /** Shared by every route's "no model" bands; kept for the explorer's lifetime. */
  private noModelTexture: THREE.CanvasTexture | null = null;
  /** QA hook state: the start/destination beacons follow it, including across route recomputes. */
  private routeMarkersVisible = true;
  private routeQuiet = false;
  /** `toneMapped: false` overlays whose colour is pre-compensated for the high tier's OutputPass (see applyOverlayTone). */
  private overlayTints: OverlayTint[] = [];
  /** Max modelled display error (0..255) over the compensated overlays; null on the low tier or with no overlays. */
  private overlayResidual: number | null = null;

  private readonly avatar = new THREE.Group();
  private readonly avatarMarkerGroup = new THREE.Group();
  private readonly catFocusAnchor = Object.assign(new THREE.Vector3(), { halfWidthX: 0, halfWidthZ: 0, halfHeight: 0 });
  private avatarRig: AvatarSelection | null = null;
  /** `?next=1` preview channel: journey changes that are not the default yet branch on this (docs/release/journey.md). */
  readonly previewNext: boolean;
  readonly requestedLook: StationLook | undefined;
  private readonly catLight = { rim: { value: new THREE.Color(0) }, fur: { value: 1 } };
  private levelGrade: SVGFEColorMatrixElement | null = null;
  private gradeY = NaN;
  private get look(): StationLook | undefined {
    return this.station?.key === "shinjuku" ? this.requestedLook : undefined;
  }
  /** Cat protagonist: lower follow pivot, shorter boom and a smaller marker ring. */
  private catAvatar: boolean;
  private avatarMarker: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[] | null = null;
  private pawShadows: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[] = [];
  /** Where the body faces (it turns toward travel; the camera keeps `yaw`). */
  private bodyYaw = 0;
  private catBodyPitch = 0;
  private readonly lastAvatarPos = new THREE.Vector3();
  /** Core hemisphere + sun; hidden when a scene declares `environment.lighting: "scene"`. */
  private readonly coreLights: THREE.Light[] = [];
  private hemi: THREE.HemisphereLight | null = null;
  /** PMREM of RoomEnvironment, built lazily on first use: `scene.environment` on the high tier, the avatar's envMap in scene lighting. */
  private coreEnvMap: THREE.Texture | null = null;
  /** Low tier: precomputed diffuse lighting from the same RoomEnvironment. */
  private readonly envProbe = new THREE.LightProbe();
  private lighting: "default" | "scene" = "default";
  private sun: THREE.DirectionalLight | null = null;
  /** Zone lighting (#861): the loaded station's anchors, and the values eased from ZONE_LOOK. */
  private zoneAnchors: readonly ZoneAnchor[] = [];
  private zone: StationZone = "passage";
  private zoneHeard: StationZone | null = null;
  private readonly zoneAt = new THREE.Vector3(Infinity, 0, 0);
  private previewShaft: THREE.Line3 | undefined;
  private readonly shaftPoint = new THREE.Vector3();
  /** The station's own fog object, mutated in place; its authored colour and near/far are kept for restores. */
  private zoneFog: THREE.Fog | null = null;
  private readonly zoneFogBase = new THREE.Color();
  private zoneFogNear = 0;
  private zoneFogFar = 0;
  private readonly zoneHemiBase = new THREE.Color(1, 1, 1);
  /** The current plan's exposure before the zone multiplier (see applyLighting). */
  private zonePlanExposure = 1;
  private zoneExposure = 1;
  private zoneFogFarMul = 1;
  private readonly zoneTint = new THREE.Color(1, 1, 1);
  /** Set when walking resumes after the overview: the next zone check classifies and applies at once. */
  private zoneSnap = false;
  /**
   * The walker-following sun shadow (high tier, default lighting, a station attached); null leaves the sun's
   * default ±150 m frustum. `fitted` is what the frustum currently holds, so overview can switch it off without losing the follow fit.
   */
  private shadowFit: ShadowFit | null = null;
  private readonly shadowOut: FollowShadowInfo = { texelM: 0, near: 0, far: 0, centre: new THREE.Vector3() };
  private bloomThreshold = resolveLighting().bloomThreshold;
  /** Host-owned WebAudio for station scenes; created lazily, resumed on the first user gesture. */
  private audio: { context: AudioContext; master: GainNode; output: AudioNode } | null = null;
  /**
   * Per-load bus between a station scene and the master gain. Cancelling or clearing a station
   * disconnects its bus at once, so a superseded (even still-building) scene can never stay audible.
   */
  private stationAudio: GainNode | null = null;
  /** Shinjuku preview recordings wait for the first ready frame or cold-open poster lift. */
  private stationAudioDeferred = false;
  private audioUnlock: (() => void) | null = null;
  private catMeowSound: ((context: AudioContext, destination: AudioNode) => void) | null = playCatMeow;
  private readonly catVerbBar: HTMLElement | null;
  private swatButton?: HTMLButtonElement;
  private readonly catVerbPhone = matchMedia(CAT_VERB_PHONE);
  private catStillSeconds = 0;
  private catPose: { kind: CatPose; seconds: number; toward?: THREE.Vector3; swat?: ReturnType<NonNullable<StationScene["startSwat"]>>; rub?: { yaw: number; side: number; shin: THREE.Vector3; inPlace: boolean }; cameraSide?: number } | null = null;
  private readonly catScreen = new THREE.Vector3();
  /** The synth for the cat's meow; plays through the master bus, so mute applies. */
  setCatMeowSound(play: ((context: AudioContext, destination: AudioNode) => void) | null): void { this.catMeowSound = play; }
  /** Ground left over from the last paw step, under PAW_STEP_M. */
  private pawCarriedM = 0;
  private muted = readMuted();
  private readonly pos = new THREE.Vector3();
  private yaw = 0; // radians; 0 = facing north (-Z)
  private guideYawRate = 0; // rad/s
  private firstEscalatorStep = -1;
  private pitch = -0.12;
  private camDistance: number = FOLLOW.defaultDistance;
  private stairsFraming = { progress: 0, weight: 0 };
  private stairsLens = false;
  /** Previous descending-stair look angle, released with the boom's damping on a landing. */
  private stairAimElevation?: number;
  /** Smoothed extra boom elevation (radians) raised over a wall/slab squeeze; see constrainedPitch. */
  private boomRaise = 0;
  private gateAimHeld = false;
  private readonly bodyRaiseHold = { seconds: 0, target: 0 };
  private boomActual = 0;
  private cameraFade = 1;
  /** Set when the follow camera resumes after the overview: the fade left from before it is stale, so it snaps once. */
  private fadeStale = false;
  /** Empty/null until the QA hooks are explicitly called. */
  private qaCamera: CameraHold = {};
  private qaCameraSnap = false;
  private qaSceneTarget: THREE.Vector3 | null = null;
  private qaAvatarFade: number | null = null;
  private firstPerson = false;
  private mode: ExplorerMode = "overview";
  private moving = false;
  private guide: { pts: THREE.Vector3[]; cum: number[]; steps: number[]; s: number; paused: boolean; stops: { s: number; index: number }[]; holding: boolean; spans: readonly PaceSpan[]; routeNodes?: readonly string[]; nextLabelNode?: string; modeledEndDestination: string | null } | null = null;
  /** Every stop of the running guide (`guide.stops` is consumed as they are reached; a seek restores the ones still ahead). */
  private openingState: "waiting" | "active" | "ended" = "waiting";
  private openingOrigin: string | null = null;
  private openingFrameFence: WebGLSync | null = null;
  private cameraOpeningHold = false;
  private openingElapsed = 0;
  private openingRelease: { position: THREE.Vector3; quaternion: THREE.Quaternion; fov: number } | null = null;
  private arrivalState: "waiting" | "active" | "ended" = "waiting";
  private arrivalRearm = false;
  private arrivalDestination: string | null = null;
  private arrivalElapsed = 0;
  private arrivalStart = { yaw: 0, pitch: 0, distance: 0 };
  private guideAllStops: { s: number; index: number }[] = [];
  private guideIdentityHoldS = 0;
  private cameraFocus: THREE.Vector3 | null = null;
  private cameraAvatar: THREE.Vector3 | null = null;
  private cameraSignFocus: (THREE.Vector3 & { halfWidthX: number; halfWidthZ: number; halfHeight: number }) | null = null;
  private guideSigns: { s: number; anchor: THREE.Vector3 & { halfWidthX: number; halfWidthZ: number; halfHeight: number } }[] = [];
  /** The framed board's name centre, and the framed look's offset from that board's bearing: the hold keeps the board in view. */
  private readonly guideIdentityCentre = new THREE.Vector3();
  private readonly guideIdentityOffset = { yaw: 0, pitch: 0 };
  private readonly identityToward = new THREE.Vector3();
  /** The user's guide speed tier; kept across instruction changes and later guides. */
  private tier: GuideTierId = DEFAULT_GUIDE_TIER;
  private poiLabels: PoiLabel[] = [];
  private labelDestination: string | undefined;
  private depatoLabelsActive = false;
  private readonly labelSweep = new OcclusionSweep();
  private occluders: Occluder[] = [];
  /** The walker's wall and floor ray targets used by pill sightlines. */
  private proxies = new Set<THREE.Object3D>();
  private labelSweepDoneAt = -Infinity;
  /** Scratch for a label's world position each frame. */
  private readonly labelAt = new THREE.Vector3();
  /** The station's sign meshes (see-through role, not solid): a label they alone block hides instead of fading. */
  private signMeshes: ReadonlySet<THREE.Object3D> = new Set();
  private identityBoards: IdentityBoard[] = [];
  /** Consumed by the first successful walker placement, including when no board qualifies. */
  private identityPlaced = false;
  private identityLabelsDirty = true;
  private identityRegions: ScreenRect[] = [];
  private identityOverlap = 0;
  private labelMode: ExplorerMode | null = null;
  private labelCamFov = NaN;
  private labelCamAspect = NaN;
  /** Camera pose at the last occlusion sweep. */
  private readonly labelCamPos = new THREE.Vector3(Infinity, 0, 0);
  private readonly labelCamQuat = new THREE.Quaternion();
  /** Screen-space layout runs when the view, label states or sizes change. */
  private declutterDirty = true;
  private declutterView?: THREE.Matrix4;
  private declutterVerbDock?: DOMRect;
  private subjectLabelTime = 0;
  private subjectLabelHold?: Map<string, number>;
  private readonly viewSize = { w: 1, h: 1 };
  /** The routable slice's bounds (renderer frame), or null when the bundle has no usable edge. */
  private routableBox: THREE.Box3 | null = null;
  /** The routable network's points (the bounds' source), for the overviewFrame QA hook. */
  private routablePts: THREE.Vector3[] = [];
  /** What the overview is framed on, so a resize can refit; cleared by the user's own orbit/zoom/pan. */
  private framed: THREE.Box3 | null = null;
  /**
   * The points the fit sizes itself on: the routable network (the set `overviewFrame().bbox` measures), so
   * the reported extent is what the fit targeted. Null when an explicit box is framed (its 8 corners).
   */
  private framedPts: readonly THREE.Vector3[] | null = null;
  /** The HUD/search panel the overview must not frame under; its rect is read, never drawn. */
  private panelEl: HTMLElement | null = null;
  /** The persistent credit line along the canvas bottom; the overview keeps clear of it too. */
  private creditEl: HTMLElement | null = null;
  /** The greybox disclaimer badge; no POI label is drawn over it (#838). */
  private legendEl: HTMLElement | null = null;
  /** The route sheet: a full-width bottom sheet on a phone, so the overview keeps clear of it there (#385). */
  private sheetEl: HTMLElement | null = null;
  private minimapEl: HTMLElement | null = null;
  private minimapSigns: { mesh: THREE.Object3D; corners: THREE.Vector3[]; face: FaceEligibility }[] = [];
  private minimapSignRects: YieldRect[] = [];
  private minimapYieldState = { lastOverlap: -Infinity };
  private readonly minimapSignPoint = new THREE.Vector3();
  private readonly minimapSignDirection = new THREE.Vector3();
  private minimapSampleSign = 0;
  private readonly minimapQuadScreen = Array.from({ length: 4 }, () => ({ x: 0, y: 0 }));
  private readonly minimapScreenSamples = Array.from({ length: 9 }, () => ({ x: 0, y: 0 }));
  private readonly minimapSamples = Array.from({ length: 9 }, () => new THREE.Vector3());
  private readonly minimapSampleBlocked = (i: number): boolean => {
    const sign = this.minimapSigns[this.minimapSampleSign]!;
    const direction = this.minimapSignDirection.subVectors(this.minimapSamples[i]!, this.camera.position);
    const distance = direction.length();
    this.ray.set(this.camera.position, direction.divideScalar(distance));
    this.ray.near = 0;
    this.ray.far = distance;
    const hit = castCamera(this.ray, this.cameraTargets, this.cameraSides)[0];
    return !!hit && hit.distance < distance - 0.05 && hit.object !== sign.mesh;
  };
  /** Refits the overview when an occluder's size changes: the panel collapsing, the credit line wrapping. */
  private occluderResize: ResizeObserver | null = null;
  private quality: "low" | "high";
  /** A station load is mid-flight: keep the station's full step pose until its connector coverage finishes. */
  private stepsPaused = false;
  /** Why the station's own scene could not be shown (L0 fallback is in use), if any. */
  sceneError: string | null = null;
  private disposed = false;

  constructor(private readonly host: HTMLElement, private readonly events: ExplorerEvents = {}, options: ExplorerOptions = {}) {
    this.quality = matchMedia("(pointer: coarse)").matches || Math.min(screen.width, screen.height) < 700 ? "low" : "high";
    this.previewNext = options.previewNext === true;
    this.requestedLook = this.previewNext ? undefined : options.look;
    this.catAvatar = options.avatarKind === "cat";
    if (this.catAvatar) { const framing = this.previewNext ? CAT_SCALE : FOLLOW_CAT; this.camDistance = framing.distance; this.pitch = framing.pitch; }
    // Mesh callbacks run after Three uploads instance matrices: the station packs its shared low-tier step
    // batch from this scene hook instead (StationScene.beforeRender; the standalone app installs it too).
    if (this.quality === "low") {
      this.scene.onBeforeRender = (renderer, _scene, camera) => {
        if (!this.stepsPaused) this.stationScene?.beforeRender?.(renderer, camera);
      };
      // Three.js runs this at the end of render, after the frame that hid level groups; restore them so
      // every other path (raycasts, walker, overview probes) keeps seeing the whole station (#1023).
      this.scene.onAfterRender = () => {
        if (!this.stepsPaused) this.stationScene?.afterRender?.();
      };
    }
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    // Three's renderer requires WebGL 2, though getContext() is typed for both versions.
    this.gl = this.renderer.getContext() as WebGL2RenderingContext;
    // High-tier DPR 2 measured 33 ms on M2 Pro (#42); the 1.5 cap measured 16.7 ms median.
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, options.maxPixelRatio ?? 1.5));
    // Set before any material compiles. The high tier's OutputPass reads it; the low tier tone-maps in the material shaders.
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = resolveLighting().toneMappingExposure;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = this.quality === "high";
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    host.appendChild(this.renderer.domElement);
    this.renderer.domElement.classList.add("gteki-canvas");
    this.labels.domElement.classList.add("gteki-labels");
    host.appendChild(this.labels.domElement);

    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.enableDamping = true;
    this.orbit.maxPolarAngle = Math.PI * 0.49;
    this.orbit.screenSpacePanning = false;
    // Any user orbit, pan or zoom ends automatic refitting on resize.
    this.orbit.addEventListener("start", () => { this.framed = null; this.framedPts = null; });

    this.catVerbBar = this.previewNext && this.catAvatar ? this.buildCatVerbBar() : null;
    this.input = new Input(this.renderer.domElement, host, this.catVerbBar ? (event) => {
      this.catStillSeconds = 0;
      if (this.catPose?.kind === "idle") this.catPose = null;
      if (event instanceof KeyboardEvent && event.type === "keydown" && !event.repeat &&
          !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey &&
          (takesWalkKey(event.target as HTMLElement | null, event.code) || this.catVerbBar?.contains(event.target as Node))) {
        if (event.code === "KeyM") this.catVerb("meow");
        if (event.code === "KeyG") this.catVerb("sit");
        if (event.code === "KeyR") this.catVerb("rub");
        if (event.code === "KeyF") this.swat();
      }
    } : undefined);
    this.envProbe.visible = false;
    this.scene.add(this.world, this.overlays, this.avatar, this.street.group, this.envProbe);
    this.overlays.add(this.routeGroup, this.poiGroup);
    this.avatar.add(this.avatarMarkerGroup);
    this.buildAvatar(options);
    this.defaultEnvironment();
    this.applyLighting();

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.audioUnlock = () => {
      if (this.ensureAudio()) void this.audio!.context.resume();
      this.removeAudioUnlock();
    };
    for (const type of AUDIO_UNLOCK_EVENTS) window.addEventListener(type, this.audioUnlock, { capture: true });
    this.renderer.setAnimationLoop(this.animate);
  }

  get currentMode(): ExplorerMode {
    return this.mode;
  }

  /** Follow-camera diagnostics for the QA hook. Angles are radians, distances metres. */
  cameraInfo(): { lock: number; fov: number; far: number; slopeOn: boolean; boomWanted: number; boomActual: number; raise: number; pitch: number; yaw: number; avatarFade: number; reflections: boolean; mode: ExplorerMode } {
    return {
      lock: this.previewNext ? this.escalatorWeight : 0, fov: this.camera.fov, far: this.camera.far, slopeOn: this.slope.on,
      boomWanted: this.camDistance, boomActual: this.boomActual, raise: this.boomRaise,
      pitch: this.pitch, yaw: this.yaw, avatarFade: this.cameraFade,
      reflections: this.composer?.settings.reflections ?? false, mode: this.mode,
    };
  }

  /** QA-only: hold supplied controls across guide steering/input; null releases all held controls. */
  setCamera(patch: CameraHold | null): void {
    this.qaCamera = patchCameraHold(this.qaCamera, patch);
    this.qaCameraSnap = patch !== null;
  }

  /** QA-only: hold the shared body/postprocessing fade; null restores the automatic value. */
  holdAvatarFade(value: number | null): void {
    this.qaAvatarFade = fadeHold(value);
    this.applyAvatarFade(0, true);
  }

  private applyAvatarFade(dt: number, snap: boolean): void {
    const fadeDistance = this.previewNext && this.catAvatar && !this.firstPerson ? this.boomActual + 0.50 : this.boomActual;
    this.cameraFade = this.qaAvatarFade ?? stepAvatarFade(this.cameraFade, avatarFade(fadeDistance), dt, snap || this.fadeStale || this.reducedMotion);
    this.fadeStale = false;
    this.avatarRig?.setFade(this.cameraFade);
    this.composer?.setAvatarFade(this.avatarRig?.root ?? null, this.cameraFade);
  }

  get qualityLevel(): "low" | "high" {
    return this.quality;
  }

  /** QA-only: renderer counters around captures, including shader-program variants. */
  goldenRenderState() {
    return {
      quality: this.qualityLevel, shadows: this.renderer.shadowMap.enabled,
      shadowAutoUpdate: this.renderer.shadowMap.autoUpdate,
      programs: this.renderer.info.programs?.length ?? 0,
      calls: this.renderer.info.render.calls, triangles: this.renderer.info.render.triangles,
    };
  }

  /** QA-only: stop automatic frames while a capture explicitly renders its camera. */
  holdFrames(hold: boolean): void {
    this.renderer.setAnimationLoop(hold ? null : this.animate);
  }

  /** QA-only: render exactly one displayed frame while automatic frames are held. */
  goldenFrame() {
    const before = this.goldenRenderState(), started = performance.now();
    this.frame();
    return { before, after: this.goldenRenderState(), ms: performance.now() - started };
  }

  /** QA-only: reuse displayed-frame programs by probing the default framebuffer. */
  goldenProbe(overview: boolean, features: { name: string; match: { namePrefix?: string; contains?: string; role?: string; withinM?: number }; minPixels: number }[] = [], options: { hideBeforeShown?: string[] } = {}) {
    const root = this.stationScene?.root;
    if (!root) throw new Error("Station scene is not loaded");
    const renderer = this.renderer, gl = renderer.getContext();
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const width = Math.min(320, size.x), height = Math.min(200, size.y);
    const shown = new Uint8Array(width * height * 4), hidden = new Uint8Array(shown.length);
    const oldTarget = renderer.getRenderTarget(), background = this.scene.background;
    const viewport = renderer.getViewport(new THREE.Vector4()), scissor = renderer.getScissor(new THREE.Vector4());
    const scissorTest = renderer.getScissorTest(), autoUpdate = renderer.shadowMap.autoUpdate;
    const visible = root.visible;
    const renders: { label: string; before: ReturnType<Explorer["goldenRenderState"]>; after: ReturnType<Explorer["goldenRenderState"]>; ms: number }[] = [];
    const capture = (label: string, pixels: Uint8Array) => {
      const before = this.goldenRenderState(), started = performance.now();
      renderer.render(this.scene, this.camera);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const after = this.goldenRenderState(), ms = performance.now() - started;
      renders.push({ label, before, after, ms });
      console.log(`[golden] probe ${label}: ${JSON.stringify({ before, after, ms })}`);
    };
    const signMeshes: THREE.Mesh[] = [];
    root.traverse((object) => {
      if ((object as THREE.Mesh).isMesh && (object.name.startsWith("sign-faces:") || object.name.startsWith("sign-faces-"))) signMeshes.push(object as THREE.Mesh);
    });
    const signRects = features.map((feature) => {
      if (feature.match.namePrefix !== "sign:") return null;
      const corners: THREE.Vector3[] = [];
      let faces = 0;
      root.traverse((object) => {
        if (object.userData.gteki_role !== "sign" || !Array.isArray(object.userData.faces)) return;
        for (const face of object.userData.faces) {
          if (typeof face.id !== "string" || !face.id.includes(feature.match.contains ?? "") || !Array.isArray(face.corners)) continue;
          faces++;
          for (const corner of face.corners) corners.push(new THREE.Vector3().fromArray(corner).applyMatrix4(root.matrixWorld));
        }
      });
      this.camera.updateMatrixWorld();
      const projected = corners.map((point) => ({ behind: point.clone().applyMatrix4(this.camera.matrixWorldInverse).z >= 0, point: point.project(this.camera) }));
      const front = projected.filter((p) => !p.behind);
      if (!front.length) return { faces, rect: null };
      const xs = front.map(({ point }) => (point.x + 1) * width / 2);
      const ys = front.map(({ point }) => (point.y + 1) * height / 2);
      const x0 = Math.max(0, Math.floor(Math.min(...xs) - 4)), x1 = Math.min(width, Math.ceil(Math.max(...xs) + 4));
      const y0 = Math.max(0, Math.floor(Math.min(...ys) - 4)), y1 = Math.min(height, Math.ceil(Math.max(...ys) + 4));
      return { faces, rect: x0 < x1 && y0 < y1 ? { x0, x1, y0, y1 } : null };
    });
    const matches = features.map((feature, i) => {
      if (signRects[i]) return signMeshes;
      const meshes: THREE.Mesh[] = [];
      root.traverse((object) => {
        if (!(object as THREE.Mesh).isMesh) return;
        let matched = false;
        for (let parent: THREE.Object3D | null = object; parent && parent !== root; parent = parent.parent) {
          if ((!feature.match.namePrefix || parent.name.startsWith(feature.match.namePrefix)) &&
              (!feature.match.contains || parent.name.includes(feature.match.contains)) &&
              (!feature.match.role || parent.userData.gteki_role === feature.match.role || parent.userData.goldenRole === feature.match.role)) { matched = true; break; }
        }
        if (matched && feature.match.withinM !== undefined) {
          const bounds = new THREE.Box3().setFromObject(object);
          matched = bounds.distanceToPoint(this.camera.position) <= feature.match.withinM;
        }
        if (matched) meshes.push(object as THREE.Mesh);
      });
      return meshes;
    });
    const visibility = new Map<THREE.Mesh, boolean>();
    for (const meshes of matches) for (const mesh of meshes) visibility.set(mesh, mesh.visible);
    const crowd: THREE.Object3D[] = [];
    if (features.length) this.scene.traverse((object) => { if (object.visible && object.userData.gteki_role === "ambient_crowd") crowd.push(object); });
    try {
      this.scene.background = new THREE.Color(0xff00ff);
      renderer.shadowMap.autoUpdate = false;
      renderer.setRenderTarget(null);
      const ratio = renderer.getPixelRatio();
      renderer.setViewport(0, 0, width / ratio, height / ratio);
      renderer.setScissor(0, 0, width / ratio, height / ratio);
      renderer.setScissorTest(true);
      features.forEach((feature, i) => {
        if (options.hideBeforeShown?.includes(feature.name)) for (const mesh of matches[i]!) mesh.visible = false;
      });
      capture("shown", shown);
      if (overview) {
        root.visible = false;
        capture("hidden", hidden);
      }
      root.visible = visible;
      // People walking in front of a sign are not breakage: feature pixels are counted without the crowd.
      const clear = crowd.length ? new Uint8Array(shown.length) : shown;
      if (crowd.length) {
        for (const object of crowd) object.visible = false;
        capture("shown:no-crowd", clear);
      }
      const featureResults = features.map((feature, i) => {
        const meshes = matches[i]!;
        const before = meshes.map(mesh => mesh.visible);
        for (const mesh of meshes) mesh.visible = false;
        try {
          if (meshes.length) capture(`feature:${feature.name}`, hidden);
          const sign = signRects[i];
          let pixels = meshes.length ? goldenPixelDiff(clear, hidden) : 0;
          if (sign) {
            pixels = 0;
            if (sign.rect) for (let y = sign.rect.y0; y < sign.rect.y1; y++) for (let x = sign.rect.x0; x < sign.rect.x1; x++) {
              const offset = (y * width + x) * 4;
              if (Math.abs(clear[offset]! - hidden[offset]!) > 3 || Math.abs(clear[offset + 1]! - hidden[offset + 1]!) > 3 || Math.abs(clear[offset + 2]! - hidden[offset + 2]!) > 3) pixels++;
            }
          }
          return { name: feature.name, pixels, meshes: sign ? (sign.faces ? meshes.length : 0) : meshes.length };
        } finally { meshes.forEach((mesh, j) => { mesh.visible = before[j]!; }); }
      });
      let black = 0;
      for (let i = 0; i < shown.length; i += 4) {
        if (0.2126 * shown[i]! + 0.7152 * shown[i + 1]! + 0.0722 * shown[i + 2]! <= 12) black++;
      }
      return { ...goldenPixels(shown, overview ? hidden : null), nearBlack: black / (width * height), features: featureResults, renders };
    } finally {
      root.visible = visible;
      for (const [mesh, wasVisible] of visibility) mesh.visible = wasVisible;
      for (const object of crowd) object.visible = true;
      this.scene.background = background;
      renderer.shadowMap.autoUpdate = autoUpdate;
      renderer.setRenderTarget(oldTarget);
      renderer.setViewport(viewport);
      renderer.setScissor(scissor);
      renderer.setScissorTest(scissorTest);
    }
  }

  /** QA-only: count actual station and surface mesh draws over three animation frames. */
  async overviewDraws(): Promise<{ surfaceMeshes: number; surface: number; station: number }> {
    const root = this.stationScene?.root;
    const surface = root?.getObjectByName("surface-render-only");
    if (!root || !surface) return { surfaceMeshes: 0, surface: 0, station: 0 };
    const counts = { surfaceMeshes: 0, surface: 0, station: 0 };
    const restore: (() => void)[] = [];
    root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      let parent: THREE.Object3D | null = mesh;
      while (parent && parent !== surface) parent = parent.parent;
      const isSurface = parent === surface;
      if (isSurface) counts.surfaceMeshes++;
      const previous = mesh.onAfterRender;
      mesh.onAfterRender = function (...args) {
        previous.apply(this, args);
        if (args[2] === camera) counts[isSurface ? "surface" : "station"]++;
      };
      restore.push(() => { mesh.onAfterRender = previous; });
    });
    const camera = this.camera;
    try {
      for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      return counts;
    } finally {
      for (const undo of restore) undo();
    }
  }

  /** Bounding boxes (renderer frame) for automated visual sanity checks. */
  sceneInfo(): { loadTimings: Record<string, number>; greybox: (GreyboxStats & { connectors: { escalator: number; stairs: number }; visualSuppressed: number; colliderExemptions: number; portalCut: ReturnType<typeof cutPortals> | null; stairwells: StairwellStats | null }) | null; world: number[]; route: number[]; routeChildren: number; walkable: number; colliders: number; cameraBlockers: number; seeThrough: number; rayTrees: { trees: number; triangles: number; bytes: number; buildMs: number }; camera: number[]; cameraDirection: number[]; fov: number; far: number; aspect: number; mode: ExplorerMode; lighting: "default" | "scene"; coreLightsOn: number; environment: "envMap" | "probe" | null; environmentIntensity: number | null; exposure: number; zone: StationZone; overlayToneResidual: number | null; bakedAo: BakedAoCounts; assets: LoadedAsset[]; street: { active: boolean; opacity: number }; shadows: { following: boolean; fit: "follow" | "off" | null; texelM: number; halfExtent: number; casters: number; candidates: number; tallCandidates: number; receivers: number }; releasedTextures?: { textures: number; canvases: number } | null } {
    const box = (o: THREE.Object3D) => { const b = new THREE.Box3().setFromObject(o); return b.isEmpty() ? [] : [...b.min.toArray(), ...b.max.toArray()].map((v) => Math.round(v * 10) / 10); };
    return {
      greybox: this.greybox ? { ...this.greybox.stats, overBudget: this.connectors?.stats.overBudget ?? this.greybox.stats.overBudget, connectors: this.connectors?.stats.connectors ?? { escalator: 0, stairs: 0 }, visualSuppressed: this.connectors?.stats.visualSuppressed ?? 0, colliderExemptions: this.portalExemptions, portalCut: this.portalCutStats, stairwells: this.stairwellStats } : null, world: box(this.world), route: box(this.routeGroup), routeChildren: this.routeGroup.children.length,
      walkable: this.walkable.length, colliders: this.colliders.length, cameraBlockers: this.cameraBlockers.length, seeThrough: this.seeThrough.length,
      rayTrees: { ...this.rayTrees, buildMs: Math.round(this.rayTrees.buildMs * 10) / 10 }, loadTimings: { ...this.loadTimings },
      bakedAo: { ...this.bakedAo }, assets: this.loadedAssets.map((a) => ({ ...a })),
      camera: this.camera.position.toArray(), cameraDirection: this.camera.getWorldDirection(new THREE.Vector3()).toArray(), fov: Math.round(this.camera.fov * 100) / 100, far: this.camera.far, aspect: Math.round(this.camera.aspect * 1000) / 1000, mode: this.mode,
      lighting: this.lighting, coreLightsOn: this.coreLights.filter((l) => l.visible).length,
      environment: this.envProbe.visible ? "probe" : this.scene.environment ? "envMap" : null,
      environmentIntensity: this.envProbe.visible || this.scene.environment ? this.scene.environmentIntensity : null, exposure: this.renderer.toneMappingExposure, zone: this.zone, overlayToneResidual: this.overlayResidual === null ? null : Math.round(this.overlayResidual * 100) / 100,
      street: { active: this.street.active, opacity: Math.round(this.street.opacity * 1000) / 1000 },
      shadows: { following: this.shadowFit !== null, fit: this.shadowFit?.fitted ?? null, texelM: this.shadowFit?.fitted === "follow" ? this.shadowOut.texelM : 0, halfExtent: this.shadowFit?.walkHalf ?? 0, casters: this.shadowFit?.casters ?? 0, candidates: this.shadowFit?.candidates.length ?? 0, tallCandidates: this.shadowFit?.tallCandidates ?? 0, receivers: this.shadowFit?.receivers ?? 0 },
      releasedTextures: this.releasedTextures,
    };
  }

  /** QA-only: count a named layer's resources, optionally changing only its local visibility. */
  layer(name: string, visible?: boolean): { found: number; visible: boolean; meshes: number; triangles: number; textures: number; textureBytesEst: number } {
    const matches: THREE.Object3D[] = [];
    this.scene.traverse((object) => { if (object.name === name) matches.push(object); });
    const meshes = new Set<THREE.Mesh>();
    const textures = new Set<THREE.Texture>();
    for (const object of matches) {
      if (visible !== undefined) object.visible = visible;
      object.traverse((child) => { if ((child as THREE.Mesh).isMesh) meshes.add(child as THREE.Mesh); });
    }
    let triangles = 0, textureBytesEst = 0;
    for (const mesh of meshes) {
      const geometry = mesh.geometry;
      triangles += (geometry.index?.count ?? geometry.getAttribute("position")?.count ?? 0) / 3 *
        ((mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh).count : 1);
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        for (const value of Object.values(material)) {
          if ((value as THREE.Texture | null)?.isTexture) textures.add(value as THREE.Texture);
        }
      }
    }
    for (const texture of textures) {
      const image = texture.image as { width?: number; height?: number } | undefined;
      textureBytesEst += (image?.width ?? 0) * (image?.height ?? 0) * 4 *
        (texture.generateMipmaps || texture.mipmaps.length > 1 ? 4 / 3 : 1);
    }
    return { found: matches.length, visible: matches.length > 0 && matches.every((object) => object.visible), meshes: meshes.size, triangles, textures: textures.size, textureBytesEst };
  }

  /** QA probe: project station-ENU points to canvas CSS pixels with the camera as last rendered. `behind`: not in front of the camera. */
  projectEnu(points: { x: number; y: number; z: number }[]): { x: number; y: number; behind: boolean }[] {
    this.camera.updateMatrixWorld();
    const el = this.renderer.domElement;
    const w = el.clientWidth, h = el.clientHeight;
    return points.map((p) => {
      const world = R(p.x, p.y, p.z);
      const behind = world.clone().applyMatrix4(this.camera.matrixWorldInverse).z >= 0;
      const v = world.project(this.camera);
      return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, behind };
    });
  }

  /** QA probe: face sizes recorded by the sign builder (empty when the station has no signs). */
  signFaces(): unknown[] {
    const out: unknown[] = [];
    this.scene.traverse((o) => {
      const faces = o.userData?.faces;
      if (o.userData?.gteki_role === "sign" && Array.isArray(faces)) out.push(...faces);
    });
    return out;
  }

  /** Hold the landmark composition until the guide or visitor takes over. */
  setOpeningShot(origin: string | null): void {
    if (origin === null) {
      if (this.openingState !== "active") return;
      if (!(this.previewNext && this.catAvatar)) this.openingRelease = { position: this.camera.position.clone(), quaternion: this.camera.quaternion.clone(), fov: this.camera.fov };
      this.openingElapsed = 0;
      this.openingState = openingShotState(this.openingState, true, this.openingOrigin, true, false);
      this.setCameraFocus(this.cameraFocus, this.cameraSignFocus);
    } else {
      if (!OPENING_SHOTS[origin]) return;
      this.openingOrigin = origin;
      this.openingState = openingShotState("waiting", true, origin, false, false);
      this.openingRelease = null;
      this.placeCamera(0, true);
    }
    this.poiGroup.visible = this.openingState !== "active";
    if (this.avatarMarker?.[1]) this.avatarMarker[1].visible = this.openingState !== "active";
    this.setRouteMarkersVisible(this.routeMarkersVisible);
  }

  openingFrame() {
    this.camera.updateMatrixWorld(true);
    this.avatar.updateWorldMatrix(true, true);
    const corners = boxCorners(new THREE.Box3().setFromObject(this.avatarRig?.root ?? this.avatar)).map((p) => p.project(this.camera));
    const xs = corners.map((p) => (p.x + 1) / 2);
    const ys = corners.map((p) => (1 - p.y) / 2);
    const direction = this.camera.getWorldDirection(new THREE.Vector3());
    const pitch = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1));
    const visible = (o: THREE.Object3D): boolean => {
      for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
      return true;
    };
    const markers = this.routeGroup.children.filter((g) => g.userData.routeMarker).reduce((n, g) => n + g.children.filter(visible).length, 0)
      + Number(Boolean(this.avatarMarker?.[1] && visible(this.avatarMarker[1])));
    return { shot: this.openingState === "active", cat: { x: (Math.min(...xs) + Math.max(...xs)) / 2, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }, horizonY: 0.5 + Math.tan(pitch) / Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2) * 0.5, markers,
      camera: { heading: headingFromYaw(Math.atan2(-direction.x, -direction.z)), pitch: THREE.MathUtils.radToDeg(pitch), height: this.camera.position.y - this.pos.y, distance: Math.hypot(this.camera.position.x - this.pos.x, this.camera.position.z - this.pos.z), fov: this.camera.fov } };
  }

  /** Live recognition-proxy evidence in page CSS pixels; no renderer or label state is changed. */
  /** Measurements for the authored platform arrival, in normalised device coordinates. */
  arrivalFrame() {
    this.camera.updateMatrixWorld(true);
    const board = this.identityBoards.find((b) => b.object.name === "identity:platform:poi:platform:oedo");
    const rects = board?.regions.filter((r) => r.kind === "name").map((r) => identityRegionRect(r.box, board.object, this.camera, this.viewSize.w, this.viewSize.h)).filter((r): r is ScreenRect => r !== null) ?? [];
    const boardRect = rects.length ? { x0: Math.min(...rects.map((r) => r.x0)) / this.viewSize.w * 2 - 1, x1: Math.max(...rects.map((r) => r.x1)) / this.viewSize.w * 2 - 1, y0: 1 - Math.max(...rects.map((r) => r.y1)) / this.viewSize.h * 2, y1: 1 - Math.min(...rects.map((r) => r.y0)) / this.viewSize.h * 2 } : null;
    const box = new THREE.Box3().setFromObject(this.avatarRig?.root ?? this.avatar);
    const corners = boxCorners(box).map((p) => p.project(this.camera));
    const cat = { x0: Math.min(...corners.map((p) => p.x)), x1: Math.max(...corners.map((p) => p.x)), y0: Math.min(...corners.map((p) => p.y)), y1: Math.max(...corners.map((p) => p.y)) };
    const edges = (this.stationScene?.root.userData.platformEdges ?? []) as { a: number[]; b: number[] }[];
    const nearest = edges.map((e) => ({ a: new THREE.Vector3().fromArray(e.a), b: new THREE.Vector3().fromArray(e.b) })).filter((e) => Math.abs(e.a.y - this.pos.y) < 1).sort((a, b) => new THREE.Line3(a.a, a.b).closestPointToPoint(this.pos, true, new THREE.Vector3()).distanceToSquared(this.pos) - new THREE.Line3(b.a, b.b).closestPointToPoint(this.pos, true, new THREE.Vector3()).distanceToSquared(this.pos))[0];
    let edgeLength = 0, doorsOrStripWidth = 0;
    if (nearest) {
      const matrix = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
      const a = new THREE.Vector4(nearest.a.x, nearest.a.y, nearest.a.z, 1).applyMatrix4(matrix), b = new THREE.Vector4(nearest.b.x, nearest.b.y, nearest.b.z, 1).applyMatrix4(matrix);
      let lo = 0, hi = 1;
      for (const [u, v] of [[a.w + a.x, b.w + b.x], [a.w - a.x, b.w - b.x], [a.w + a.y, b.w + b.y], [a.w - a.y, b.w - b.y], [a.w + a.z, b.w + b.z], [a.w - a.z, b.w - b.z]] as const) {
        if (u < 0 && v < 0) { hi = -1; break; }
        if (u < 0) lo = Math.max(lo, u / (u - v));
        if (v < 0) hi = Math.min(hi, u / (u - v));
      }
      edgeLength = Math.max(0, hi - lo) * nearest.a.distanceTo(nearest.b);
      const closest = new THREE.Line3(nearest.a, nearest.b).closestPointToPoint(this.pos, true, new THREE.Vector3());
      const inward = this.pos.clone().sub(closest).setY(0).normalize();
      this.refreshOccluders();
      for (const [offset, height] of [[0.04, 1], [0.64, 0.02]] as const) {
        const xs: number[] = [];
        const count = Math.ceil(nearest.a.distanceTo(nearest.b) / 0.25);
        for (let i = 0; i <= count; i++) {
          const point = new THREE.Vector3().lerpVectors(nearest.a, nearest.b, i / count).addScaledVector(inward, offset).add(new THREE.Vector3(0, height, 0));
          const projected = point.clone().project(this.camera);
          if (Math.abs(projected.x) <= 1 && Math.abs(projected.y) <= 1 && Math.abs(projected.z) <= 1 && this.labelOccluded({ obj: { getWorldPosition: (target) => target.copy(point) }, occluded: "none" }, { segmentOnly: true }) === "none") xs.push(projected.x);
        }
        if (xs.length > 1) doorsOrStripWidth = Math.max(doorsOrStripWidth, (Math.max(...xs) - Math.min(...xs)) / 2);
      }
    }
    const direction = this.camera.getWorldDirection(new THREE.Vector3());
    return { boardRect, edgeLength, edgeInFrame: edgeLength >= 1, doorsOrStripWidth, cat, shot: this.arrivalState === "active", camera: { heading: headingFromYaw(Math.atan2(-direction.x, -direction.z)), pitch: THREE.MathUtils.radToDeg(Math.asin(direction.y)), height: this.camera.position.y - this.pos.y, distance: Math.hypot(this.camera.position.x - this.pos.x, this.camera.position.z - this.pos.z) } };
  }

  rideFrame() {
    const g = this.guide;
    const span = g && escalatorSpanAt(g.s, g.spans, ESCALATOR_SHOT.leadM);
    if (!g || !span || this.escalatorWeight <= 0) return null;
    this.camera.updateMatrixWorld(true);
    const end = samplePolyline(g.pts, g.cum, span.toS);
    const farEndY = (1 - new THREE.Vector3(end.x, end.y, end.z).project(this.camera).y) / 2;
    const box = this.catScreenBox();
    const cat = box ? { x: (box.left + box.right) / 2 / innerWidth, y0: box.top / innerHeight, y1: box.bottom / innerHeight } : null;
    return { farEndY, leftM: span.toS - g.s, cat };
  }

  identity(): { id: string; worldPosition: number[]; cameraDirection: number[]; cameraFov: number; inFrame: boolean; frontFacing: boolean; facingDeg: number; nameRect: ScreenRect | null; nameHeightPx: number | null; coveredByChip: boolean; occluded: LabelOcclusion }[] {
    this.camera.updateMatrixWorld();
    this.refreshOccluders();
    const host = this.host.getBoundingClientRect();
    const { w, h } = this.viewSize;
    return this.identityBoards.map((board) => {
      board.object.updateWorldMatrix(true, false);
      const centre = identityNameCentre(board);
      const facing = THREE.MathUtils.clamp(identityFront(board).dot(this.camera.position.clone().sub(centre).normalize()), -1, 1);
      const visible = inScene(board.object, this.scene) && objectVisible(board.object);
      const rects = board.regions.map((region) => ({ kind: region.kind, rect: visible ? identityRegionRect(region.box, board.object, this.camera, w, h) : null }));
      const names = rects.filter((r) => r.kind === "name");
      const visibleNames = names.flatMap((r) => r.rect ? [r.rect] : []);
      const name = visibleNames.length ? {
        x0: Math.min(...visibleNames.map((r) => r.x0)), y0: Math.min(...visibleNames.map((r) => r.y0)),
        x1: Math.max(...visibleNames.map((r) => r.x1)), y1: Math.max(...visibleNames.map((r) => r.y1)),
      } : null;
      const pageRect = (r: ScreenRect): ScreenRect => ({ x0: r.x0 + host.left, y0: r.y0 + host.top, x1: r.x1 + host.left, y1: r.y1 + host.top });
      const coveredByChip = this.poiLabels.some((l) => {
        if (!l.obj.visible || l.obj.element.style.display === "none") return false;
        const chip = l.obj.element.getBoundingClientRect();
        if (!chip.width || !chip.height) return false;
        return rects.some((r) => r.rect && intersectsRect(pageRect(r.rect), { x0: chip.left, y0: chip.top, x1: chip.right, y1: chip.bottom }));
      });
      // A name corner behind the camera projects to a meaningless rect; report no size then.
      const inFrame = !identityNameBehind(board, this.camera) &&
        names.length === visibleNames.length && name !== null && name.x0 >= 0 && name.y0 >= 0 && name.x1 <= w && name.y1 <= h;
      return {
        id: board.object.name || board.object.uuid,
        worldPosition: board.object.getWorldPosition(new THREE.Vector3()).toArray(),
        cameraDirection: this.camera.getWorldDirection(new THREE.Vector3()).toArray(), cameraFov: this.camera.fov,
        inFrame,
        frontFacing: facing > 0.2, facingDeg: THREE.MathUtils.radToDeg(Math.acos(facing)),
        nameRect: inFrame && name ? pageRect(name) : null, nameHeightPx: inFrame && name ? name.y1 - name.y0 : null, coveredByChip,
        occluded: this.identityOccluded(identityNameSamples(board, this.camera.getWorldPosition(new THREE.Vector3())), identityBoardObjects(board, this.identityBoards)),
      };
    });
  }

  /**
   * Identity occlusion over the name rect: the centre ray decides, else a majority (3 of 4) of the inset
   * corner rays; among the rays that block, geometry beats sign. Each ray stops at the name's visible face.
   */
  private identityOccluded(samples: readonly THREE.Vector3[], ignore: readonly THREE.Object3D[]): LabelOcclusion {
    const at = (p: THREE.Vector3) => this.labelOccluded({ obj: { getWorldPosition: (target) => target.copy(p) }, occluded: "none" }, { ignore, segmentOnly: true });
    const centre = at(samples[0]!);
    if (centre !== "none") return centre;
    const corners = samples.slice(1).map(at).filter((r) => r !== "none");
    if (corners.length < 3) return "none";
    return corners.includes("geometry") ? "geometry" : "sign";
  }

  /**
   * Whether the camera actually sees the board's name face. Only a visible board reserves room on screen;
   * one behind a wall must not displace POI chips that the user can read (#342).
   */
  private identityBoardVisible(board: IdentityBoard): boolean {
    return this.identityOccluded(identityNameSamples(board, this.camera.getWorldPosition(new THREE.Vector3())), identityBoardObjects(board, this.identityBoards)) === "none";
  }

  /** POI label states for automated visual checks. */
  labelInfo(): { shown: number; faded: number; hidden: number; decluttered: number; identityOverlap: number } {
    const n = { shown: 0, faded: 0, hidden: 0, decluttered: 0, identityOverlap: this.mode === "overview" ? this.identityOverlap : 0 };
    // A label dropped by screen-space layout is counted separately from shown and faded labels.
    for (const l of this.poiLabels) { if (l.decluttered && l.state !== "hidden") n.decluttered++; else n[l.state]++; }
    return n;
  }

  /**
   * Where the routable network sits on screen now (CSS px, page coordinates like label rects) and how
   * big it is, measured against the FREE area — the part of the canvas neither the search panel nor the
   * credit line covers: `extentShare` = larger bbox side / the free area's shorter side (about 0.65 right
   * after the fit: the fit sizes the same network points). `viewportShare` is the same larger side over
   * the VIEWPORT's shorter side — #109's acceptance measure: on an occluded phone the fit deliberately
   * reaches past the free band, so `extentShare` then reads over 1 while `viewportShare` stays at half.
   * `fitShare` is the share of the AABB of those points, which is what the fit is fed; its 8 corners
   * project outside a diagonal point band, so it can read larger than `extentShare`. `visibleRect` is
   * that free area itself (page CSS px, so it excludes the panel and the credit strip), so a spec can
   * check `bbox` lies outside both. Null outside overview or without a routable network.
   */
  overviewFrame(): { extentShare: number; viewportShare: number; fitShare: number | null; bbox: { x0: number; y0: number; x1: number; y1: number }; visibleRect: { x: number; y: number; w: number; h: number } } | null {
    if (this.mode !== "overview" || this.routablePts.length === 0) return null;
    const { w, h } = this.viewSize;
    this.camera.updateMatrixWorld();
    const net = screenBox(this.routablePts, this.camera, w, h);
    if (!net) return null;
    const slice = this.framed ?? this.routableBox;
    const fit = slice ? screenBox(boxCorners({ min: slice.min, max: slice.max }), this.camera, w, h) : null;
    const free = this.freeRect();
    const at = this.host.getBoundingClientRect();
    return {
      extentShare: extentShare(net, free.w, free.h),
      viewportShare: extentShare(net, w, h),
      fitShare: fit ? extentShare(fit, free.w, free.h) : null,
      bbox: { x0: net.x0 + at.left, y0: net.y0 + at.top, x1: net.x1 + at.left, y1: net.y1 + at.top },
      visibleRect: { x: free.x + at.left, y: free.y + at.top, w: free.w, h: free.h },
    };
  }

  /** Avatar position in station ENU (a virtual position, never the user's real location). */
  get avatarEnu(): { x: number; y: number; z: number } {
    return { x: this.pos.x, y: -this.pos.z, z: this.pos.y };
  }

  /** Read-only walker pose for 2D HUD overlays (ENU metres, body heading clockwise from north). Null before a station loads. */
  getPose(): ExplorerPose | null {
    if (!this.station) return null;
    const { x, y, z } = this.avatarEnu;
    const guide = this.mode === "guide" ? this.guide : null;
    return {
      east: x, north: y, up: z, headingDeg: headingFromYaw(this.bodyYaw), mode: this.mode,
      ...(guide && { guideStepIndex: guide.steps[samplePolyline(guide.pts, guide.cum, guide.s).segment + 1] }),
    };
  }

  /** Opted-in scene diagnostics. Route steps are resolved when the probe runs. */
  sceneQuery(routeSteps: () => readonly RouteStep[]) {
    const query = new SceneQuery(this.scene, this.camera, this.avatar, () => this.renderer.domElement.getBoundingClientRect());
    const target = this.qaSceneTarget = new THREE.Vector3();
    const player = (sample?: { nearClip: number; voidRatio: number; nearBlack: number }) => {
      const bundle = this.station?.bundle;
      if (!bundle || this.phase !== "ready") return null;
      const g = this.mode === "guide" ? this.guide : null;
      const stepIndex = g ? g.steps[samplePolyline(g.pts, g.cum, g.s).segment + 1]! : null;
      const leg = stepIndex === null ? null : routeSteps()[stepIndex] ?? null;
      const floors = new Map(bundle.floors.map(floor => [floor.id, floor]));
      let node: StationBundle["nodes"][number] | null = null;
      let best = Infinity;
      for (const candidate of bundle.nodes) {
        if (leg && candidate.id !== leg.fromNodeId && candidate.id !== leg.toNodeId) continue;
        const p = candidate.position;
        const distance = this.pos.distanceToSquared(R(p.x, p.y, nodeDisplayZ(candidate, floors.get(candidate.floorId)).z));
        if (distance < best) { node = candidate; best = distance; }
      }
      const camera = this.camera.position;
      const look = this.mode === "overview" ? this.orbit.target : target;
      const cameraTarget = this.openingRelease && this.mode !== "overview"
        ? this.camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(camera.distanceTo(look)).add(camera)
        : look;
      const metrics = sample ?? { nearClip: query.nearClip().ratio, ...this.goldenProbe(false) };
      return {
        position: this.pos.toArray(), stationId: bundle.station.id, zoneId: this.zone, floorId: node?.floorId ?? null,
        nodeId: node?.id ?? null, leg: leg && { ...leg, index: stepIndex, distanceM: g!.s },
        camera: { position: camera.toArray(), target: cameraTarget.toArray() },
        nearClip: metrics.nearClip, voidRatio: metrics.voidRatio, nearBlack: metrics.nearBlack,
      };
    };
    return {
      query, player,
      pick: (point: Parameters<SceneQuery["pick"]>[0]) => query.pick(point),
      near: (radiusM: number) => query.near(radiusM),
    };
  }

  /** Render and copy in the same task: WebGL's drawing buffer is not preserved between frames. */
  captureFeedback() {
    this.render(0);
    const source = this.renderer.domElement;
    const canvas = document.createElement("canvas");
    let scale = Math.min(1, 960 / Math.max(source.width, source.height));
    let screenshot: string;
    do {
      canvas.width = Math.max(1, Math.round(source.width * scale));
      canvas.height = Math.max(1, Math.round(source.height * scale));
      canvas.getContext("2d")!.drawImage(source, 0, 0, canvas.width, canvas.height);
      screenshot = canvas.toDataURL("image/jpeg", 0.65);
      scale *= 0.8;
    } while (atob(screenshot.split(",")[1]!).length > 200_000);
    return { pose: this.getPose(), simT: this.simT, screenshot };
  }

  private defaultEnvironment(): void {
    this.scene.background = new THREE.Color(0x0b1018);
    this.scene.fog = new THREE.Fog(0x0b1018, 60, 420);
    const hemi = new THREE.HemisphereLight(0xcfe3ff, 0x1a1e26, resolveLighting().hemiIntensity);
    this.hemi = hemi;
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.castShadow = this.quality === "high";
    sun.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    sun.shadow.radius = SHADOW_RADIUS;
    sun.shadow.normalBias = SHADOW_NORMAL_BIAS;
    this.sun = sun;
    this.resetSun();
    this.scene.add(hemi, sun);
    this.coreLights.push(hemi, sun);
  }

  /** The sun as the L0 graph view (and any scene-lit or low-tier station) has it: one fixed ±150 m shadow frustum. */
  private resetSun(): void {
    const sun = this.sun;
    if (!sun) return;
    sun.position.set(40, 120, 60);
    sun.target.position.set(0, 0, 0);
    Object.assign(sun.shadow.camera, { left: -150, right: 150, top: 150, bottom: -150, near: 0.5, far: 400 });
    sun.shadow.camera.updateProjectionMatrix();
    sun.target.updateMatrixWorld();
    sun.updateMatrixWorld();
  }

  /**
   * Sets cast/receive on the station's drawn meshes (shadows.ts) and, if any take part, starts the sun's shadow
   * following the walker over the station's floor-to-roof height. Once per attach; `updateShadows` does the per-frame fit.
   * `focus` and `floorY` pin the frustum and the caster floor to a point instead of the walker (the QA harness has none).
   */
  private attachShadows(root: THREE.Object3D, focus: THREE.Vector3 | null = null, halfExtentM = SHADOW_HALF_EXTENT_M, floorY: number | null = focus ? focus.y : null): { casters: number; receivers: number } {
    this.shadowFit = null;
    // The caster mask is applied at attach (shadows.ts), with the walker's feet: no frame has the ceilings casting.
    const feetY = floorY ?? this.pos.y;
    const r = applyStationShadows(root, this.quality, this.lighting, feetY);
    const yRange = shadowFitRange(r.bounds);
    // Nothing to fit (no drawn geometry), or a non-finite box (a mesh with NaN positions): following it would throw every frame.
    if (!yRange) return r;
    this.shadowFit = { yRange, candidates: r.candidates, tallCandidates: r.tallCandidates, casters: r.casters, castFloorY: feetY, receivers: r.receivers, fitted: null, walkHalf: halfExtentM, focus, floorY };
    return r;
  }

  /**
   * QA harness only (apps/web/qa/look.ts): shadows for `root` outside any loaded station, framed on `focus`
   * in place of the walker. Same policy and frustum as a station; returns the cast/receive counts.
   */
  devShadows(root: THREE.Object3D, focus: THREE.Vector3, halfExtentM = SHADOW_HALF_EXTENT_M, floorY = focus.y): { casters: number; receivers: number } {
    return this.attachShadows(root, focus.clone(), halfExtentM, floorY);
  }

  /**
   * Per frame: keep the sun's shadow frustum on the walker (or the pinned focus), texel-snapped and allocation-free.
   * Overview renders no sun shadows: a 300 m half-extent at 2048 px is ~29 cm texels, and the cutaway removes
   * geometry only from the colour pass, so cut geometry would still cast into the slice. It clears the caster mask
   * rather than the sun's castShadow, which is in three's lights hash and would recompile every material on each
   * switch (mesh castShadow is not); leaving overview recomputes the mask and the next frame refits.
   */
  private updateShadows(): void {
    if (!this.sun) return;
    const f = this.shadowFit;
    if (!f) return;
    if (this.mode === "overview") {
      if (f.fitted !== "off") { f.casters = setCasters(f.candidates, -Infinity); f.castFloorY = NaN; f.fitted = "off"; }
      return;
    }
    // Only geometry starting below the walker's head casts (shadows.ts). Recomputed on a floor change, not per frame.
    const floorY = f.floorY ?? this.pos.y; // pos is the feet
    // A non-finite feet Y would retune the mask to "nothing casts" every frame; skip the frame instead.
    if (!Number.isFinite(floorY)) return;
    if (needsCasterRetune(floorY, f.castFloorY)) { f.castFloorY = floorY; f.casters = setCasters(f.candidates, floorY); }
    f.fitted = "follow";
    const at = f.focus ?? this.pos;
    // followShadow throws on a non-finite target; skip the frame rather than throw every frame.
    if (!Number.isFinite(at.x) || !Number.isFinite(at.y) || !Number.isFinite(at.z)) return;
    followShadow(this.sun, at, f.walkHalf, SHADOW_MAP_SIZE, f.yRange, this.shadowOut);
  }

  /**
   * Applies `resolveLighting(env)`. "scene": the station's baked/own lights are the only scene lights (no
   * double lighting of lightmaps) and `scene.environment` stays unset unless the station sets `envIntensity`.
   * Three.js lights cannot be masked per object, so the avatar then keeps a per-material environment map.
   * Called with no env for the L0 graph view, which gets default lighting.
   */
  private applyLighting(env?: LightingEnv): void {
    const plan = resolveLighting(env, this.quality);
    this.lighting = plan.mode;
    for (const l of this.coreLights) l.visible = plan.coreLights;
    if (this.hemi) this.hemi.intensity = plan.hemiIntensity;
    this.zonePlanExposure = plan.toneMappingExposure;
    this.renderer.toneMappingExposure = plan.toneMappingExposure;
    this.bloomThreshold = plan.bloomThreshold;
    this.composer?.setBloomThreshold(plan.bloomThreshold);
    this.applyOverlayTone();
    // The PMREM is only built when something samples it: the high tier's scene.environment, or a scene-lit station's avatar.
    const envMap = plan.environmentVia === "envMap" || plan.avatarEnvMap ? this.coreEnv() : null;
    this.scene.environment = plan.environmentVia === "envMap" ? envMap : null;
    this.scene.environmentIntensity = plan.environmentIntensity;
    this.envProbe.intensity = plan.environmentIntensity;
    this.envProbe.visible = plan.environmentVia === "probe";
    if (this.envProbe.visible) this.envProbe.sh.fromArray(ROOM_ENV_SH);
    this.avatarRig?.setEnvMap(plan.avatarEnvMap ? envMap : null);
  }

  /**
   * Zone lighting (#861 slice A): captures the station's own fog and hemisphere colour as the base the
   * presets multiply, and the platform/ticket-gate anchors to classify against.
   */
  private attachZone(bundle: StationBundle): void {
    this.zoneHeard = null;
    this.zoneAnchors = zoneAnchors(bundle.nodes, bundle.floors);
    if (this.previewNext) {
      // B3–B6 shaft. Grade it after bloom so walls and treads can stay below the glow threshold.
      const shaft = bundle.edges.find(({ id }) => id === "e:ac906cd95e89401b9b11858e02f20895");
      if (shaft) {
        const endpoint = (id: string) => {
          const node = bundle.nodes.find((n) => n.id === id)!;
          return R(node.position.x, node.position.y, nodeDisplayZ(node, bundle.floors.find((f) => f.id === node.floorId)).z);
        };
        this.previewShaft = new THREE.Line3(endpoint(shaft.from), endpoint(shaft.to));
      }
    }
    this.zoneFog = this.scene.fog instanceof THREE.Fog ? this.scene.fog : null;
    if (!this.zoneFog) return;
    this.zoneFogBase.copy(this.zoneFog.color);
    this.zoneFogNear = this.zoneFog.near;
    this.zoneFogFar = this.zoneFog.far;
    if (this.hemi) this.zoneHemiBase.copy(this.hemi.color);
    this.zoneExposure = 1;
    this.zoneFogFarMul = 1;
    this.zoneTint.setRGB(1, 1, 1);
    this.zoneAt.set(Infinity, 0, 0);
  }

  /** Back to the station's own look at once (overview, unload): exposure x1, the base fog object and hemisphere colour. */
  private restoreZone(snap = false): void {
    if (!this.zoneFog) return;
    this.zoneExposure = 1;
    this.zoneFogFarMul = 1;
    this.zoneTint.setRGB(1, 1, 1);
    this.renderer.toneMappingExposure = this.zonePlanExposure;
    this.zoneFog.color.copy(this.zoneFogBase);
    this.zoneFog.near = this.zoneFogNear;
    this.zoneFog.far = this.zoneFogFar;
    if (this.hemi) this.hemi.color.copy(this.zoneHemiBase);
    this.zoneSnap = snap;
    this.zoneAt.set(Infinity, 0, 0);
    this.applyOverlayTone();
  }

  /**
   * Re-classify when the walker moved half a metre or snapped, before updating the street backdrop.
   */
  private classify(snap: boolean): void {
    if (!this.zoneFog) return;
    if (snap || this.zoneAt.distanceToSquared(this.pos) >= ZONE_RECHECK_M2) {
      this.zoneAt.copy(this.pos);
      this.zone = classifyZone(this.pos, this.streetProbe.outdoors, this.zoneAnchors);
      if (this.zone !== this.zoneHeard) {
        this.zoneHeard = this.zone;
        this.stationScene?.setAcousticZone?.(this.zone);
      }
    }
  }

  /** Ease the zone look after the backdrop; outdoors the backdrop owns fog. */
  private updateZone(dt: number, snap: boolean): void {
    const fog = this.zoneFog;
    if (!fog) return;
    if (this.look) {
      const indoors = 1 - THREE.MathUtils.smoothstep(this.pos.y, -2.2, -.25);
      // The short B1–B3 escalator has dark treads behind the descending cat.
      // Its surrounding walls and the deeper well use the unlit edge.
      const treads = THREE.MathUtils.smoothstep(this.pos.y, -18, -15)
        * (1 - THREE.MathUtils.smoothstep(this.pos.y, -10, -7));
      const { x, z } = this.camera.position;
      const towardTreads = THREE.MathUtils.smoothstep(x - this.pos.x, 0.8, 1.3)
        * THREE.MathUtils.smoothstep(this.pos.z - z, 0.2, 0.5);
      this.catLight.rim.value.copy(CAT_TREAD_RIM).multiplyScalar(treads * towardTreads);
      const indoorFur = THREE.MathUtils.lerp(0.53, 0.59, 1 - THREE.MathUtils.smoothstep(this.pos.y, -40, -33));
      this.catLight.fur.value = THREE.MathUtils.lerp(this.look === "day" ? 0.94 : 0.73, THREE.MathUtils.lerp(indoorFur, 0.052, treads * towardTreads), indoors);
    }
    const look = ZONE_LOOK[this.look ? "outdoor" : this.zone];
    const tinted = !this.look && this.zone !== "outdoor";
    const shaftWeight = this.previewShaft && this.zone === "passage"
      ? 1 - THREE.MathUtils.smoothstep(this.previewShaft.closestPointToPoint(this.pos, true, this.shaftPoint).distanceToSquared(this.pos), 9, 25)
      : 0;
    const platformWeight = this.previewShaft && this.zone === "platform"
      ? 1 - THREE.MathUtils.smoothstep(this.pos.y, -41, -39)
      : 0;
    const desktop = this.quality === "high";
    const shaftExposure = desktop ? .439 : .473;
    const platformExposure = desktop ? .69 : .87;
    const exposure = THREE.MathUtils.lerp(look.exposure, shaftExposure, shaftWeight)
      * THREE.MathUtils.lerp(1, platformExposure, platformWeight);
    const near = (a: number, b: number) => Math.abs(a - b) <= ZONE_EPS;
    const atTarget = () => near(this.zoneExposure, exposure)
      && (!tinted || (near(this.zoneFogFarMul, look.fogFar) && near(this.zoneTint.r, look.tint[0]) && near(this.zoneTint.g, look.tint[1]) && near(this.zoneTint.b, look.tint[2])));
    if (atTarget()) return;
    const damp = (current: number, target: number) => snap ? target : THREE.MathUtils.damp(current, target, ZONE_DAMP, dt);
    this.zoneExposure = damp(this.zoneExposure, exposure);
    if (tinted) {
      this.zoneFogFarMul = damp(this.zoneFogFarMul, look.fogFar);
      this.zoneTint.setRGB(damp(this.zoneTint.r, look.tint[0]), damp(this.zoneTint.g, look.tint[1]), damp(this.zoneTint.b, look.tint[2]));
    }
    const settled = atTarget();
    if (settled) {
      this.zoneExposure = exposure;
      if (tinted) {
        this.zoneFogFarMul = look.fogFar;
        this.zoneTint.setRGB(look.tint[0], look.tint[1], look.tint[2]);
      }
    }
    this.renderer.toneMappingExposure = this.zonePlanExposure * this.zoneExposure;
    if (tinted) {
      fog.color.copy(this.zoneFogBase).multiply(this.zoneTint);
      fog.far = this.zoneFogFar * this.zoneFogFarMul;
      // Near follows the base value unless the zone's far would swallow it.
      fog.near = Math.min(this.zoneFogNear, fog.far);
      if (this.hemi?.visible) this.hemi.color.copy(this.zoneHemiBase).multiply(this.zoneTint);
    }
    // The high tier's overlays follow exposure; one pass when the transition settles, never per frame.
    if (settled) this.applyOverlayTone();
  }

  /** Grade the displayed canvas on both tiers without changing the scene's lights or bakes. */
  private updateLevelGrade(): void {
    const canvas = this.renderer.domElement;
    const y = this.pos.y;
    const walkingV2 = this.look && this.stationScene && this.mode !== "overview";
    const underground = y < -.25;
    if (walkingV2) this.scene.fog = underground ? null : this.zoneFog;
    if (!walkingV2 || !underground) {
      canvas.style.removeProperty("filter");
      this.gradeY = NaN;
      return;
    }
    if (y === this.gradeY) return;
    this.gradeY = y;
    if (!this.levelGrade) {
      const ns = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(ns, "svg");
      svg.style.cssText = "position:absolute;width:0;height:0";
      const filter = document.createElementNS(ns, "filter");
      filter.id = "gteki-level-grade";
      filter.setAttribute("color-interpolation-filters", "sRGB");
      this.levelGrade = document.createElementNS(ns, "feColorMatrix");
      filter.append(this.levelGrade);
      svg.append(filter);
      canvas.after(svg);
    }
    const indoors = 1 - THREE.MathUtils.smoothstep(y, -2.2, -.25);
    const platform = 1 - THREE.MathUtils.smoothstep(y, -42.8, -34);
    const warm = THREE.MathUtils.lerp(.039, .015, platform) * indoors;
    const blue = THREE.MathUtils.lerp(-.065, -.024, platform) * indoors;
    // Weight the tint by green to keep the saturated magenta wayfinding stripe close to its authored colour.
    this.levelGrade.setAttribute("values", `1 ${warm} 0 0 0  0 ${1 - .2973 * warm - .101 * blue} 0 0 0  0 ${blue} 1 0 0  0 0 0 1 0`);
    canvas.style.filter = "url(#gteki-level-grade)";
  }

  private coreEnv(): THREE.Texture {
    if (!this.coreEnvMap) {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      const room = new RoomEnvironment();
      this.coreEnvMap = pmrem.fromScene(room, 0.04).texture;
      room.dispose();
      pmrem.dispose();
    }
    return this.coreEnvMap;
  }

  private disposeComposer(): void {
    this.composer?.dispose();
    this.composer = null;
    this.applyOverlayTone();
  }

  /** Tracks `mat` (a `toneMapped: false` overlay) so the high tier can pre-compensate its colour; `texel` is the map's dominant colour. */
  private trackOverlay<M extends THREE.MeshBasicMaterial | THREE.LineBasicMaterial>(mat: M, texel?: THREE.Color): M {
    const authored = mat.color.clone();
    const tex = texel ?? new THREE.Color(1, 1, 1);
    // What the overlay should read as on screen: authored colour x map texel, in display sRGB.
    const target = [authored.r * tex.r, authored.g * tex.g, authored.b * tex.b].map(linearToSrgb) as Vec3;
    this.overlayTints.push({ mat, authored, texel: tex, target });
    this.applyOverlayTone();
    return mat;
  }

  /**
   * High tier only: OutputPass AgX-tone-maps and grades the whole frame, `toneMapped: false` or not, which
   * desaturates the overlays. Writes into each material the linear colour whose pipeline output is its authored
   * display colour (toneComp.ts). Always derived from the stored authored colour, never from the current one, so
   * repeated calls do not compound; the low tier honours `toneMapped: false`, so there it restores the authored colours.
   * A mapped overlay (the route ribbon) gets compensated / texel per channel: exact for the texel colour only.
   * Each colour's luma is capped below the bloom threshold (a lit overlay must not glow); the cap follows the lighting plan.
   * Runs on exposure/composer/plan changes and route creation, never per frame.
   */
  private applyOverlayTone(): void {
    const comp = this.composer;
    let worst = 0;
    for (const t of this.overlayTints) {
      if (!comp) { t.mat.color.copy(t.authored); continue; }
      const c = compensate(t.target, this.renderer.toneMappingExposure, { grade: comp.settings.grade, min: OVERLAY_INPUT_MIN, maxLuma: BLOOM_HEADROOM * this.bloomThreshold });
      t.mat.color.setRGB(c.linear[0] / Math.max(t.texel.r, 1e-3), c.linear[1] / Math.max(t.texel.g, 1e-3), c.linear[2] / Math.max(t.texel.b, 1e-3));
      worst = Math.max(worst, c.residual);
    }
    this.overlayResidual = comp && this.overlayTints.length > 0 ? worst : null;
  }

  /** Stations share the composer when they use the same post-processing. */
  private setupComposer(): void {
    if (this.quality !== "high") return;
    const preset = this.previewNext ? POSTFX_NEXT : this.look && this.stationScene ? POSTFX_SHINJUKU_V2 : undefined;
    if (this.composer && this.composerPreset === preset) return;
    this.composer?.dispose();
    this.composerPreset = preset;
    this.composer = new PostFx(this.renderer, this.scene, this.camera, qaPostFxSettings(location.search, preset));
    // The GTAO override would render the transparent marker and shadow planes as solid geometry.
    this.composer.setOcclusionExcluded(this.routeGroup, this.avatarMarkerGroup);
    // The composer is built after the station scene is attached, so the cat's depth twins are registered here
    // on the first load; later loads register them in the scene step.
    if (this.catAvatar) this.composer.setDepthTwins(this.stationScene?.root ?? null);
    this.composer.setBloomThreshold(this.bloomThreshold);
    this.applyOverlayTone();
  }

  private buildAvatar(options: ExplorerOptions): void {
    this.avatarRig = createAvatarRig({ quality: this.quality, glbUrl: options.avatarGlbUrl, kind: options.avatarKind, catGait: options.catGait, catLight: this.requestedLook && this.catAvatar ? this.catLight : undefined, onCatFallback: () => this.fallBackToHumanAvatar() });
    this.avatar.add(this.avatarRig.root);
    this.buildAvatarMarker();
    this.avatar.visible = false;
  }

  private buildAvatarMarker(): void {
    if (this.avatarMarker) {
      for (const mesh of this.avatarMarker) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
        mesh.material.map?.dispose();
        mesh.material.dispose();
      }
      this.avatarMarker = null;
      this.pawShadows = [];
    }
    if (this.quality === "high" || (this.catAvatar && (this.look || this.previewNext))) {
      // A slim marker ring keeps "this is you" readable without outshining the character.
      const quietCatMarker = this.catAvatar && (this.previewNext || this.look);
      const inner = quietCatMarker ? 0.24 : this.catAvatar ? 0.3 : 0.46;
      const outer = quietCatMarker ? 0.255 : this.catAvatar ? 0.33 : 0.5;
      const ring = new THREE.Mesh(new THREE.RingGeometry(inner, outer, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: quietCatMarker ? 0x83adae : 0x5ef0ff, transparent: true, opacity: quietCatMarker ? 0.18 : 0.38, depthWrite: false }));
      ring.position.y = 0.02;
      this.pawShadows = this.catAvatar ? Array.from({ length: 4 }, () => contactShadow(0.055, 0)) : [];
      const shadow = this.catAvatar ? contactShadow(0.3, this.look ? 0.82 : 0.28) : contactShadow(0.42);
      if (this.catAvatar && this.look) {
        // Narrow the soft footprint across the body while keeping the same depth geometry.
        shadow.material.map!.repeat.x = 1.35;
        shadow.material.map!.offset.x = -0.175;
      }
      this.avatarMarker = [shadow, ring, ...this.pawShadows];
      this.avatarMarkerGroup.add(...this.avatarMarker);
    }
  }

  private fallBackToHumanAvatar(): void {
    this.catBodyPitch = 0;
    this.catAvatar = false;
    this.camDistance = FOLLOW.defaultDistance;
    this.pitch = -0.12;
    this.stationScene?.setCameraNearFade?.(0, 0);
    this.composer?.setDepthTwins(null);
    this.buildAvatarMarker();
  }

  /** Loading phase, exposed for diagnosing stalled station scenes. */
  phase = "idle";

  private loadGeneration = 0;
  private exitWarmupGeneration: number | null = null;

  /** The station module whose retained caches must be dropped when the explorer leaves it (see StationCaches). */
  private readonly stationCaches = new StationCaches();

  /** Run the previous station's cache-release hook when `nextId` is a different station (null: disposing). */
  private releaseStationCaches(nextId: string | null): void {
    this.stationCaches.releaseFor(nextId);
  }

  /**
   * Abandon any in-flight load and show nothing: called as soon as another station is selected, so a
   * slow previous station can never appear under the new selection (even if the new one fails to load).
   */
  cancelPendingLoad(nextId: string): void {
    this.loadGeneration++;
    const leaving = shouldRelease(this.station?.key ?? null, nextId);
    this.releaseStationCaches(nextId);
    this.clearStation(leaving);
    this.station = null;
    this.phase = "idle";
  }

  /** Resolves false when a later loadStation call superseded this one (its scene is disposed, nothing shown). */
  async loadStation(station: LoadedStation, router: Router): Promise<boolean> {
    const generation = ++this.loadGeneration;
    this.phase = "graph";
    const timings: Record<string, number> = {};
    const loadStart = performance.now();
    let lapStart = loadStart;
    const lap = (name: string) => { const now = performance.now(); timings[name] = Math.round(now - lapStart); lapStart = now; };
    // Leaving another station drops its retained caches first; the same station reopening keeps them.
    const leaving = shouldRelease(this.station?.key ?? null, station.key);
    this.releaseStationCaches(station.key);
    this.clearStation(leaving);
    void this.avatarRig?.loadGlb();
    this.station = station;
    this.stationAudioDeferred = this.previewNext && station.key === "shinjuku";
    if (this.requestedLook && this.catAvatar) this.buildAvatarMarker();
    this.catLight.rim.value.set(0);
    this.catLight.fur.value = 1;
    this.stationCaches.remember(station.key, station.scene);
    const bundle = station.bundle;
    this.graph = buildGraphView(bundle, router, station.privateRegions);
    this.routablePts = routablePoints(bundle, (e) => router.isTraversable(e, DEFAULT_PROFILE));
    this.routableBox = toBox3(pointsBounds(this.routablePts));
    lap("graph");
    // One loading manager per station: every request (GLB, its external buffers/images, textures)
    // must resolve through this station's fenced asset map.
    const refused: string[] = [];
    const manager = new THREE.LoadingManager();
    manager.setURLModifier(fencedUrlResolver(station.assetUrls, refused));
    const fenceError = (err: unknown) => refused.length ? new Error(`blocked asset request outside station folder: ${refused.join(", ")}`) : err;
    const resolveAssetUrl = async (uri: string) => {
      const url = station.assetUrls.get(uri) ?? await station.lazyAssetUrls?.get(uri)?.();
      if (!url) throw new Error(`asset not found in station folder: ${uri}`);
      station.assetUrls.set(uri, url);
      return url;
    };
    const audioBus = this.audio && !this.stationAudioDeferred ? this.newStationAudioBus() : null;
    const ctx: SceneContext = {
      THREE,
      bundle,
      baseBundle: station.baseBundle,
      previewNext: this.previewNext,
      ...(this.look ? { look: this.look } : {}),
      mountChunk: (chunk) => {
        if (generation !== this.loadGeneration || this.disposed) return;
        this.walkable.push(...chunk.walkable);
        this.colliders.push(...(chunk.colliders ?? []));
        this.cameraBlockers.push(...(chunk.cameraBlockers ?? []));
        const targets = explorerTargets(chunk.walkable, chunk.colliders ?? [], chunk.cameraBlockers);
        this.sceneGroundTargets.push(...targets.ground);
        for (const object of targets.collider) this.sceneColliderTargets.add(object);
        this.refreshRayTargets();
        this.rayTrees = prepareRayTrees(this.cameraTargets);
        if (chunk.labelOccluders?.length) {
          for (const mesh of chunk.labelOccluders) {
            this.proxies.add(mesh);
            addOccluder(this.occluders, mesh, true);
          }
          for (const label of this.poiLabels) label.depatoOccluded = undefined;
          this.labelSweep.invalidate(0);
          this.labelSweepDoneAt = -Infinity;
        }
      },
      enuToRenderer: (p) => enuToRenderer(p),
      assetUrl: (uri) => station.assetUrls.get(uri) ?? null,
      loadGlb: async (uri) => {
        const url = await resolveAssetUrl(uri);
        const loader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder).setResourcePath(`${ASSET_SCHEME}${stationDir(uri)}/`).register(glbPrimitivePlugin);
        const gltf = fetchGlb(loader, url).catch((err: unknown) => { throw fenceError(err); });
        if (!this.qaSceneTarget) return gltf;
        return gltf.then(model => {
          const asset = bundle.assets?.find(asset => asset.uri === uri || asset.uriMobile === uri);
          model.scene.userData.dataId = asset?.id ?? uri;
          if (asset?.floorIds.length === 1) model.scene.userData.floorId = asset.floorIds[0];
          return model;
        });
      },
      loadTexture: async (uri, opts = {}) => {
        const url = await resolveAssetUrl(uri);
        const tex = await new THREE.TextureLoader(manager).loadAsync(url);
        tex.colorSpace = opts.colorSpace === "linear" ? THREE.LinearSRGBColorSpace : THREE.SRGBColorSpace;
        tex.flipY = opts.flipY ?? true;
        tex.needsUpdate = true;
        return tex;
      },
      quality: this.quality,
      renderer: this.renderer,
      ...(audioBus ? { audio: { context: this.audio!.context, destination: audioBus, isMuted: () => this.muted } } : {}),
    };

    this.sceneError = null;
    this.phase = "scene";
    // The baked stairwell recipe (#650) loads alongside the scene build; a missing or failed one means the live cut.
    const stairwellRecipe = this.loadStairwellRecipe(station, this.quality);
    // Baked navmesh walk paths for the guide; a missing or failed file keeps the graph polylines.
    const navmeshPaths = station.scene?.navmeshPaths?.().catch((err) => { console.warn("[gteki] navmesh paths failed to load", err); return null; }) ?? Promise.resolve(null);
    let built: StationScene | null = null;
    let sceneError: string | null = null;
    try {
      built = await this.buildStationScene(station, ctx);
    } catch (err) {
      // A broken visual scene never hides valid routing data: fall back to the L0 graph view.
      console.warn("[gteki] station scene failed; using L0 graph view", err);
      sceneError = err instanceof Error ? err.message : String(err);
      // A failed build returns no disposer, so silence anything it already connected.
      if (audioBus) { audioBus.disconnect(); if (this.stationAudio === audioBus) this.stationAudio = null; }
    }
    // A failed build still ends the scene step, so its time is not counted against later steps.
    lap("scene");
    if (generation !== this.loadGeneration || this.disposed) {
      built?.dispose();
      return false;
    }
    this.stationScene = built;
    if (this.audio) this.startStationAudio();
    if (this.catAvatar) {
      built?.setCameraNearFade?.(CAT_NPC_FADE.startM, CAT_NPC_FADE.endM);
      // The crowd's distance fade must reach GTAO's depth/normal buffers too (high tier only).
      this.composer?.setDepthTwins(built?.root ?? null);
    }
    this.interactionController.setSpecs(built?.interactables ?? []);
    this.interactionSnapshot = "";
    this.interactionVisuals = new Map();
    this.wallProps = undefined;
    built?.root.traverse((object) => {
      const id = object.userData.gtekiInteractionId;
      if (typeof id === "string" && id) this.interactionVisuals!.set(id, object);
      if (object.userData.gtekiWallProps === true) this.wallProps = object;
    });
    this.sceneError = sceneError;
    // Connector coverage reads every run after an async recipe load; keep the full step pose until it finishes.
    this.stepsPaused = this.stationScene?.beforeRender !== undefined;

    // Overview may have been entered while loading (against an empty world): restore first, so the new
    // scene's fog and materials are the ones saved, then re-apply once the scene is attached.
    this.overviewLook.set(this.scene, this.world, false);
    this.street.restore(this.scene);
    if (this.stationScene) {
      this.world.add(this.stationScene.root);
      this.overlays.add(this.graph.overlay);
      this.graph.overlay.visible = false;
      this.graph.setXray(this.mode === "overview");
      this.walkable = this.stationScene.walkable;
      this.colliders = this.stationScene.colliders ?? [];
      this.cameraBlockers = this.stationScene.cameraBlockers ?? [];
      this.walls = (this.stationScene.walls ?? []).map(wallToRenderer);
      const env = this.stationScene.environment;
      if (env?.background !== undefined) this.scene.background = new THREE.Color(env.background);
      if (env?.fog) this.scene.fog = new THREE.Fog(env.fog.color, env.fog.near, env.fog.far);
      this.applyLighting(env);
      this.attachZone(station.bundle);
      const streets = station.bundle.floors.filter((f) => f.ordinal === 0 && !f.intermediate);
      this.streetY = env?.lighting === "scene" && streets.length ? Math.max(...streets.map((f) => f.renderElevationM)) : null;
      this.streetTops = station.bundle.nodes
        .filter((n) => streets.some((f) => f.id === n.floorId))
        .map((n) => R(n.position.x, n.position.y, nodeDisplayZ(n, streets.find((f) => f.id === n.floorId)).z));
      this.stationScene.root.updateMatrixWorld(true);
      this.street.attach(this.stationScene.root);
      this.world.updateMatrixWorld(true);
      const originalTargets = explorerTargets(this.walkable, this.colliders, this.cameraBlockers);
      lap("attach");
      prepareRayTrees(originalTargets.camera);
      lap("sceneRayTrees");
      this.sceneGroundTargets = originalTargets.ground;
      const scene = greyboxSceneProbes(originalTargets.collider, this.walls);
      const probe = floorProbe(new THREE.Raycaster(), originalTargets.ground, true);
      const floorCache = new Map<string, boolean>();
      const hasFloor = (p: { x: number; y: number; z: number }) => {
        const key = `${Math.round(p.x * 100)},${Math.round(p.y * 100)},${Math.round(p.z * 100)}`;
        let value = floorCache.get(key);
        if (value === undefined) { value = probe(p); floorCache.set(key, value); }
        return value;
      };
      const traversable = (edge: StationBundle["edges"][number]) =>
        edge.attributes?.deferredScene !== true && router.isTraversable(edge, DEFAULT_PROFILE);
      this.greybox = buildGreybox(bundle, traversable, hasFloor, scene, this.quality, false, station.privateRegions);
      lap("greybox");
      this.greyboxSegments = greyboxPathSegments(unmodelledRunsByEdge(bundle, traversable, hasFloor));
      lap("greyboxSegments");
      this.greyboxOpenings = this.stationScene.openings
        ? [...this.greybox.openings, ...this.stationScene.openings]
        : this.greybox.openings;
      this.sceneColliderTargets = new Set(originalTargets.collider);
      this.portalCutStats = cutPortals(this.stationScene.root, this.greyboxOpenings, this.portalCutResources, new Set(originalTargets.ground));
      lap("portalCut");
      // The portal cut is the step before this one, so this lap is only the wait for the recipe.
      const recipe = await stairwellRecipe;
      lap("stairwellRecipe");
      // Superseded or disposed while the recipe loaded: clearStation already released this load's scene, greybox and cuts.
      if (generation !== this.loadGeneration || this.disposed || !this.stationScene) return false;
      // The live scene: stairwell cut, instance retarget, greybox and connectors — shared with the navmesh bake and audit (#676).
      const live = buildLiveScene({
        root: this.stationScene.root, bundle, traversable, hasFloor, greybox: this.greybox, openings: this.greyboxOpenings,
        originalTargets, walkable: this.walkable, colliders: this.colliders, cameraBlockers: this.cameraBlockers, walls: this.walls,
        tier: this.quality, recipe, replayCompatibleMeshes: station.key === "shinjuku" && this.previewNext,
        portalInstances: this.portalCutResources.instances,
        envMap: this.stationScene.generatedMeshEnvMap ?? null,
      });
      // Reset the outer lap after the synchronous build; its internal boundaries separate cut and connectors.
      lap("liveScene");
      Object.assign(timings, live.timings);
      this.stairwellCut = live.stairwellCut;
      this.stairwellStats = live.stairwellCut.stats;
      this.greybox.stats.triangles += live.stairwellCut.bandTriangles;
      if (live.stairwellCut.finish) this.greybox.root.add(live.stairwellCut.finish);
      this.stationScene.styleGeneratedShell?.(this.greybox.root);
      this.sceneGroundTargets = live.sceneGroundTargets;
      this.sceneColliderTargets = live.sceneColliderTargets;
      this.renderer.localClippingEnabled = true;
      this.world.add(this.greybox.root);
      this.walkable = live.walkable;
      this.colliders = live.colliders;
      this.cameraBlockers = live.cameraBlockers;
      this.connectors = live.connectors;
      lap("attachGreybox");
      this.greyboxSegments.push(...live.connectors.segments);
      this.skippedEdgeIds = new Set(live.connectors.skippedEdgeIds);
      this.greyboxSegments.push(...greyboxPathSegments(unmodelledRunsByEdge(bundle, (edge) => traversable(edge) && this.skippedEdgeIds.has(edge.id), hasFloor, this.skippedEdgeIds)));
      withinGreyboxBudget(this.greybox.stats, live.connectors.stats, this.quality);
      this.world.add(live.connectors.root);
      this.walls = live.walls;
    } else {
      this.world.add(this.graph.root);
      this.walkable = this.graph.walkable;
      if (station.privateRegions?.length) {
        // Join traversable graph corridors to private floors so their shared boundary has no wall.
        const traversable = (edge: StationBundle["edges"][number]) => router.isTraversable(edge, DEFAULT_PROFILE);
        this.greybox = buildGreybox(bundle, traversable, () => false, { colliderNear: () => false, wallHit: () => null }, this.quality, false, station.privateRegions);
        this.world.add(this.greybox.root);
        this.walkable = [...this.walkable, ...this.greybox.walkable];
        this.colliders = this.greybox.colliders;
        this.walls = this.greybox.wallSegments;
        this.greyboxOpenings = this.greybox.openings;
      }
    }
    this.world.updateMatrixWorld(true);
    this.refreshRayTargets();
    lap("walls");
    this.rayTrees = prepareRayTrees(this.cameraTargets);
    lap("rayTrees");
    if (this.stationScene) {
      // A sign that stands, or sits under a listed group, among the walkable/collider/camera targets is never cut:
      // a mesh that is both a sign and a camera blocker stops the camera and stays solid.
      const signs = cuttableSigns(seeThroughMeshes(this.stationScene.root), [this.walkable, this.colliders, this.cameraBlockers, this.cameraTargets]);
      this.seeThrough = this.cameraCut.apply(this.stationScene.root, signs);
      this.signMeshes = new Set(signs);
      this.identityBoards = collectIdentityBoards(this.stationScene.root);
      this.stationScene.root.traverse((object) => {
        if (!object.name.startsWith("sign-faces:") && !object.name.startsWith("sign-faces-")) return;
        const position = (object as THREE.Mesh).geometry.getAttribute("position");
        for (let i = 0; i + 3 < position.count; i += 4) {
          const corners: THREE.Vector3[] = [];
          for (let j = 0; j < 4; j++) corners.push(new THREE.Vector3().fromBufferAttribute(position, i + j).applyMatrix4(object.matrixWorld));
          const centre = new THREE.Vector3();
          for (const corner of corners) centre.add(corner);
          centre.multiplyScalar(0.25);
          const normal = new THREE.Vector3().subVectors(corners[2]!, corners[0]!).cross(new THREE.Vector3().subVectors(corners[1]!, corners[0]!)).normalize();
          this.minimapSigns.push({ mesh: object, corners, face: { centre, normal, cameraPos: this.camera.position, viewZ: [0, 0, 0, 0], near: this.camera.near, maxDistance: 15 } });
          this.minimapSignRects.push({ left: 0, right: 0, top: 0, bottom: 0, behind: false, distance: 0 });
        }
      });
      // After the cut: shadows read the materials as they will be drawn. Frustum fit runs in the next step().
      this.attachShadows(this.stationScene.root);
    }
    this.buildOccluders(this.stationScene?.root ?? this.graph.root);
    // Baked aoMaps (kit GLBs and stations' own): per-tier intensity, once per attach (idempotent per material).
    this.bakedAo = this.stationScene ? applyBakedAo(this.stationScene.root, this.quality) : { materials: 0, scaled: 0, disabled: 0, textureBytes: 0 };
    this.loadedAssets = [];
    this.stationScene?.root.traverse((o) => { if (o.userData.gtekiAsset) this.loadedAssets.push(o.userData.gtekiAsset as LoadedAsset); });
    lap("signsShadowsAo");
    // Only over the station's own scene: the L0 graph view keeps the graph polylines.
    const paths = await navmeshPaths;
    if (generation !== this.loadGeneration || this.disposed) return false;
    this.navmeshPaths = this.stationScene && paths?.station === station.key ? paths : null;
    lap("navmeshPaths");
    this.phase = "composer";
    this.setupComposer();
    this.frameAll();
    lap("composer");
    timings.startAt = Math.round(loadStart);
    timings.total = Math.round(performance.now() - loadStart);
    this.loadTimings = timings;
    this.overviewLook.set(this.scene, this.world, this.mode === "overview");
    this.stepsPaused = false;
    this.phase = "ready";
    return true;
  }

  /** The station's baked stairwell recipe for this tier, or null: no recipe, a failed fetch or a malformed file all mean the live cut. */
  private async loadStairwellRecipe(station: LoadedStation, tier: "high" | "low"): Promise<CutRecipe | null> {
    try {
      const url = await station.scene?.stairwellRecipeUrl?.(tier, this.look);
      if (!url) return null;
      const response = await fetch(url);
      if (!response.ok) return null;
      return decodeRecipe(await response.arrayBuffer());
    } catch {
      return null;
    }
  }

  private async buildStationScene(station: LoadedStation, ctx: SceneContext): Promise<StationScene | null> {
    if (station.sceneImportError) throw new Error(`scene module failed to load: ${station.sceneImportError}`);
    await loadSignFont(ctx.previewNext);
    if (station.scene) return await station.scene.buildScene(ctx);
    const assets = station.bundle.assets ?? [];
    if (assets.length === 0) return null;
    // No scene module: load manifest GLBs and classify by gteki_role.
    return await manifestScene(assets, ctx);
  }

  private refreshRayTargets(): void {
    const targets = explorerTargets(this.walkable, this.colliders, this.cameraBlockers);
    this.groundTargets = targets.ground;
    this.colliderTargets = targets.collider;
    this.skyTargets = targets.sky;
    this.cameraTargets = targets.camera;
    this.cameraSides = new Set(targets.camera);
    this.blockerTargets = targets.blockers;
  }

  /** `leaving`: the explorer is switching to a different station (or disposing), so the previous station's GPU textures are freed. */
  private clearStation(leaving = false): void {
    this.interactionController.setSpecs([]);
    this.interactionSnapshot = "";
    this.interactionVisuals = undefined;
    this.wallProps = undefined;
    this.avatarRig?.setHold?.(null);
    this.publishInteraction(this.interactionController.state);
    // The first open reuses the avatar already loading from the constructor.
    if (this.station) this.avatarRig?.cancelPendingLoad();
    this.street.restore(this.scene);
    this.street.attach(null);
    this.streetY = null;
    this.streetTops = [];
    this.streetProbe.at.set(Infinity, 0, 0);
    this.overviewLook.set(this.scene, this.world, false);
    this.stationAudioDeferred = false;
    this.disconnectStationAudio();
    this.stopGuide();
    this.clearRoute();
    this.clearPois();
    if (this.greybox) {
      this.world.remove(this.greybox.root);
      const materials = new Set<THREE.Material>();
      this.greybox.root.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) materials.add(material);
      });
      for (const material of materials) material.dispose();
      this.greybox = null;
    }
    this.navmeshPaths = null;
    this.stairwellCut?.dispose();
    this.stairwellCut = null;
    this.stairwellStats = null;
    if (this.connectors) {
      this.world.remove(this.connectors.root);
      const materials = new Set<THREE.Material>(), meshes = new Set<THREE.Mesh>();
      const dispose = (object: THREE.Object3D) => { const mesh = object as THREE.Mesh; if (!mesh.isMesh || meshes.has(mesh)) return; meshes.add(mesh); mesh.geometry.dispose(); for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) materials.add(material); };
      this.connectors.root.traverse(dispose);
      for (const object of [...this.connectors.walkable, ...this.connectors.colliders]) object.traverse(dispose);
      for (const material of materials) material.dispose();
      this.connectors = null;
    }
    disposePortalCuts(this.portalCutResources);
    this.portalCutResources = { geometries: [], materials: [], portalMeshes: new Map(), originals: new Map(), clippedMeshes: [], instances: [] };
    this.portalCutStats = null;
    this.portalExemptions = 0;
    this.greyboxOpenings = [];
    this.sceneColliderTargets = new Set();
    this.greyboxSegments = [];
    this.skippedEdgeIds = new Set();
    this.sceneGroundTargets = [];
    this.updateGreyboxLegend();
    if (this.stationScene) {
      this.world.remove(this.stationScene.root);
      if (leaving) this.releasedTextures = releaseSceneTextures(this.stationScene.root, { freeCanvases: true });
      this.stationScene.dispose();
      this.stationScene = null;
    }
    if (this.graph) { this.world.remove(this.graph.root); this.overlays.remove(this.graph.overlay); this.graph.dispose(); this.graph = null; }
    this.routableBox = null;
    this.routablePts = [];
    this.framed = null;
    this.framedPts = null;
    this.walkable = [];
    this.colliders = [];
    this.cameraBlockers = [];
    this.groundTargets = [];
    this.colliderTargets = [];
    this.cameraTargets = [];
    this.cameraSides = new Set();
    this.skyTargets = [];
    this.blockerTargets = new Set();
    this.rayTrees = { trees: 0, triangles: 0, bytes: 0, buildMs: 0 };
    this.walls = [];
    this.seeThrough = [];
    this.signMeshes = new Set();
    this.minimapSigns = [];
    this.minimapSignRects = [];
    this.minimapYieldState = { lastOverlap: -Infinity };
    if (this.minimapEl) delete this.minimapEl.dataset.yield;
    this.identityBoards = [];
    this.identityPlaced = false;
    this.cameraFocus = null;
    this.cameraAvatar = null;
    this.cameraSignFocus = null;
    this.guideSigns = [];
    this.identityLabelsDirty = true;
    this.cameraCut.clear();
    this.occluders = [];
    this.proxies.clear();
    this.loadedAssets = [];
    this.shadowFit = null;
    this.resetSun();
    this.restoreZone();
    this.zoneAnchors = [];
    this.previewShaft = undefined;
    this.zoneFog = null;
    this.zone = "passage";
    this.scene.background = new THREE.Color(0x0b1018);
    this.scene.fog = new THREE.Fog(0x0b1018, 60, 420);
    this.applyLighting();
  }

  setGraphOverlay(visible: boolean): void {
    if (this.graph && this.stationScene) this.graph.overlay.visible = visible;
  }

  get graphOverlayOn(): boolean {
    return Boolean(this.graph && this.stationScene && this.graph.overlay.visible);
  }

  /**
   * Frame a box (default: the routable slice, else the station scene without the street surfaces it
   * draws) in overview mode, so it fills about OVERVIEW_FILL of the viewport's shorter side (see
   * overviewFraming.ts). The viewing direction is kept; a resize refits until the user moves the camera.
   */
  frameAll(box?: THREE.Box3): void {
    const b = (box ?? this.routableBox ?? this.contextBox()).clone();
    if (b.isEmpty()) b.set(new THREE.Vector3(-50, -10, -50), new THREE.Vector3(50, 10, 50));
    this.setMode("overview");
    this.framed = b;
    this.framedPts = box ? null : this.routablePts;
    this.camera.near = 0.1;
    this.fitOverview();
  }

  /**
   * Bounds of the station scene without the street surfaces it draws itself (#109): those describe the
   * roads around the station (hundreds of metres across here), so framing them would shrink the station
   * into a speck on the routeless fallback. Objects carrying STREET_SURFACE_FLAG are skipped whole.
   */
  private contextBox(): THREE.Box3 {
    const box = new THREE.Box3();
    this.world.updateMatrixWorld(true);
    const visit = (o: THREE.Object3D): void => {
      if (o.userData[STREET_SURFACE_FLAG] === true) return;
      // Per object, the maths Box3.setFromObject does: the geometry's bounds through the world matrix, or
      // an InstancedMesh's own bounds over every instance (an instance can sit outside its geometry's box).
      // Only the walk differs — a flagged subtree is skipped instead of added to the union.
      const instanced = o as THREE.InstancedMesh;
      const geometry = (o as Partial<THREE.Mesh>).geometry;
      if (instanced.isInstancedMesh) {
        if (!instanced.boundingBox) instanced.computeBoundingBox();
        if (instanced.boundingBox) box.union(instanced.boundingBox.clone().applyMatrix4(o.matrixWorld));
      } else if (geometry) {
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        if (geometry.boundingBox) box.union(geometry.boundingBox.clone().applyMatrix4(o.matrixWorld));
      }
      for (const c of o.children) visit(c);
    };
    visit(this.world);
    return box;
  }

  /**
   * Name the UI panel the overview must stay clear of (the app's search panel). The fit then fills the
   * unobstructed area — below the panel on a phone, to the right of it on a desktop — and a panel that
   * collapses, expands or changes size refits an overview the user has not moved. Null: the whole view.
   */
  setPanel(el: HTMLElement | null): void {
    this.panelEl = el;
    this.watchOccluders();
    this.refitOverview();
  }

  /**
   * Name the persistent credit line along the canvas bottom (the app's `.credit-line` footer, shown when
   * `.app` has `has-credit`). It blocks the whole width, so the free area ends above it: the overview keeps
   * clear of it, and its height changes (a longer string wrapping) refit a user-untouched overview. Null
   * while there is no credit line: the whole viewport height is free.
   */
  setCreditLine(el: HTMLElement | null): void {
    this.creditEl = el;
    this.declutterDirty = true;
    this.watchOccluders();
    this.refitOverview();
  }

  /**
   * Name the route sheet. On a phone it opens as a bottom sheet spanning the canvas width, so the overview
   * must keep clear of it (#385); a desktop sheet is a left column narrower than the canvas and is ignored,
   * and while it is closed (or transparent in walk/guide) it blocks nothing. A resize of it refits too.
   */
  setSheet(el: HTMLElement | null): void {
    this.sheetEl = el;
    this.watchOccluders();
    this.refitOverview();
  }

  /**
   * Name the greybox disclaimer badge (the app's `.greybox-legend`). The overview declutter drops a POI
   * label that would land on it or on the credit line (#838). Null: the element is ignored.
   */
  setLegend(el: HTMLElement | null): void {
    this.legendEl = el;
    this.declutterDirty = true;
  }

  /** Name the top-right minimap occluder; hidden maps leave the canvas free. */
  setMinimap(el: HTMLElement | null): void {
    this.minimapEl = el;
    this.watchOccluders();
    this.refitOverview();
  }

  /** Observe the occluders on one observer, so size changes refit through the same path. */
  private watchOccluders(): void {
    this.occluderResize?.disconnect();
    this.occluderResize = null;
    const els = [this.panelEl, this.creditEl, this.sheetEl, this.minimapEl].filter((e): e is HTMLElement => e !== null);
    if (els.length === 0 || typeof ResizeObserver === "undefined") return;
    this.occluderResize = new ResizeObserver(() => this.refitOverview());
    for (const e of els) this.occluderResize.observe(e);
  }

  /** Re-measure the occluders and refit an automatic overview (never a camera the user has moved). */
  refitOverview(): void {
    if (this.mode === "overview" && this.framed) this.fitOverview();
  }

  /**
   * The canvas area no UI covers (CSS px, canvas-relative): panel, the bottom band (credit line and the
   * phone's open route sheet) and minimap. Their page rects are measured here, on a resize or an occluder
   * change — never per frame.
   */
  /** Canvas-relative rects of the occluders freeRect measures (#1074 trace); null when not rendered. */
  private occluderRects(): Record<string, { x: number; y: number; w: number; h: number } | null> {
    // Headless fixtures build the Explorer without a host element.
    const host = this.host?.getBoundingClientRect();
    if (!host) return {};
    const rect = (el: HTMLElement | null) => {
      if (!el || el.getClientRects().length === 0) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left - host.left), y: Math.round(r.top - host.top), w: Math.round(r.width), h: Math.round(r.height) };
    };
    return { panel: rect(this.panelEl), minimap: rect(this.minimapEl), sheet: rect(this.sheetEl), credit: rect(this.creditEl) };
  }

  private freeRect(): ViewRect {
    return this.freeRects()[0]!;
  }

  private freeRects(): ViewRect[] {
    const { w, h } = this.viewSize;
    const el = this.panelEl;
    // display:none (walk/guide on a phone), a collapsed element or none at all leaves the canvas free.
    const measured = el && el.getClientRects().length > 0 ? el.getBoundingClientRect() : null;
    const cornerRect = this.minimapEl && this.minimapEl.getClientRects().length > 0 ? this.minimapEl.getBoundingClientRect() : null;
    const host = (measured || this.creditEl || this.sheetEl || cornerRect) ? this.host.getBoundingClientRect() : null;
    const panel = measured && host ? { x: measured.left - host.left, y: measured.top - host.top, w: measured.width, h: measured.height } : null;
    const corner = cornerRect && host ? { x: cornerRect.left - host.left, y: cornerRect.top - host.top, w: cornerRect.width, h: cornerRect.height } : null;
    // Both are full-width bands along the same canvas bottom: the taller one sets where the free area ends.
    const bottom = Math.max(this.creditInset(host), this.sheetInset(host));
    return freeAreas({ w, h }, panel, bottom, corner);
  }

  /** The canvas-bottom band the credit line blocks (CSS px): it spans the width, so only its top edge counts. */
  private creditInset(host: DOMRect | null): number {
    const el = this.creditEl;
    if (!host || !el || el.getClientRects().length === 0) return 0;
    const p = el.getBoundingClientRect();
    return Math.min(this.viewSize.h, Math.max(0, host.bottom - Math.max(host.top, p.top)));
  }

  /**
   * The canvas-bottom band the route sheet blocks (CSS px), by the same rule as the credit line. Only an open
   * sheet in overview counts (walk and guide hide it), and only when it spans the canvas width — the phone's
   * bottom sheet. A desktop sheet is a narrow left column, so desktop framing is unchanged.
   */
  private sheetInset(host: DOMRect | null): number {
    const el = this.sheetEl;
    if (!host || !el || this.mode !== "overview" || el.getClientRects().length === 0) return 0;
    const p = el.getBoundingClientRect();
    // 1 px of slack for sub-pixel layout: left:0/right:0 still rounds to the canvas width.
    if (p.width < host.width - 1) return 0;
    return Math.min(this.viewSize.h, Math.max(0, host.bottom - Math.max(host.top, p.top)));
  }

  /** Put the camera on the fit of `framed` for the current aspect, inside the panel-free area. */
  private fitOverview(): void {
    if (!this.framed) return;
    const { w, h } = this.viewSize;
    const free = this.freeRect();
    // #109: keep the map readable below the phone panel. An open route sheet leaves a much shorter band;
    // there the free-area fit wins, otherwise this minimum grows the network underneath the sheet (#385).
    const sheetOpen = this.sheetInset(this.host.getBoundingClientRect()) > 0;
    const share = w <= PHONE_MAX_PX && !sheetOpen && (free.w < w || free.h < h) ? OVERVIEW_MIN_VIEWPORT_SHARE : 0;
    const pose = frameBounds(
      this.framed,
      { fovDeg: this.camera.fov, aspect: this.camera.aspect, near: this.camera.near, viewport: { w, h }, free, points: this.framedPts ?? undefined, minViewportShare: share },
      undefined,
      OVERVIEW_OFFSET,
    );
    this.orbit.target.copy(pose.target);
    this.camera.position.copy(pose.position);
    // A short free area (a phone below its sheet and credit line) puts the pose kilometres out: deepen the
    // far plane so the slice is not culled, or the overview would show nothing.
    this.camera.far = overviewFar(pose.distance, this.framed.getSize(new THREE.Vector3()).length() / 2);
    this.camera.updateProjectionMatrix();
    this.orbit.update();
  }

  setMode(mode: ExplorerMode): void {
    if (this.mode === mode) return;
    if (mode === "overview" && this.openingOrigin === "c_g2") this.setOpeningShot(null);
    const previous = this.mode;
    this.arrivalState = "ended";
    this.arrivalRearm = false;
    this.arrivalElapsed = 0;
    this.arrivalDestination = null;
    this.guideIdentityHoldS = 0;
    if (this.mode === "overview") this.fadeStale = true;
    this.mode = mode;
    this.catPose = null;
    this.catStillSeconds = 0;
    this.moving = false;
    // Zone lighting (#861): overview shows the station exactly as before; walking resumes with a snapped re-classify.
    if (mode === "overview") { this.stairsLens = false; this.restoreZone(); }
    else if (previous === "overview") this.zoneSnap = true;
    this.labelSweepDoneAt = -Infinity;
    // The overview may have deepened the far plane for its pose; the walking camera keeps its own.
    if (mode !== "overview" && this.camera.far !== CAMERA_FAR_M) { this.camera.far = CAMERA_FAR_M; this.camera.updateProjectionMatrix(); }
    this.orbit.enabled = mode === "overview";
    this.avatar.visible = mode !== "overview" && !this.firstPerson;
    this.input.enabled = mode !== "overview";
    if (mode === "overview") { this.orbit.target.copy(this.pos); this.setCameraFocus(null); }
    const xray = this.routeGroup.getObjectByName("route-xray");
    if (xray) xray.visible = mode === "overview";
    const walkRibbon = this.routeGroup.getObjectByName("route-ribbon");
    if (walkRibbon) walkRibbon.visible = mode !== "overview";
    const overviewRibbon = this.routeGroup.getObjectByName("route-ribbon-overview");
    if (overviewRibbon) overviewRibbon.visible = mode === "overview";
    const routeGlow = this.routeGroup.getObjectByName("route-glow");
    if (routeGlow) routeGlow.visible = mode === "overview";
    const routeGlowOccluded = this.routeGroup.getObjectByName("route-glow-occluded");
    if (routeGlowOccluded) routeGlowOccluded.visible = mode === "overview";
    this.setRouteMarkersVisible(this.routeMarkersVisible);
    this.routeLines?.setXray(mode === "overview");
    this.graph?.setXray(mode === "overview");
    if (mode === "overview") { this.street.restore(this.scene); this.setFov(FOV.overview, true); }
    this.overviewLook.set(this.scene, this.world, mode === "overview");
    this.events.onMode?.(mode);
    this.updateGreyboxLegend();
  }

  get firstPersonOn(): boolean {
    return this.firstPerson;
  }

  toggleFirstPerson(): boolean {
    this.firstPerson = !this.firstPerson;
    this.avatar.visible = this.mode !== "overview" && !this.firstPerson;
    return this.firstPerson;
  }

  private followHead(): THREE.Vector3 {
    return this.pos.clone().add(new THREE.Vector3(0, this.catAvatar ? FOLLOW_CAT.pivotY : EYE, 0));
  }

  /** Initial placement only: camera look changes, never the body heading or subsequent seeks. */
  private frameInitialIdentity(guideHeading?: number): boolean {
    if (this.identityPlaced) return false;
    this.identityPlaced = true;
    const head = this.followHead();
    // Signs stay transparent to this placement probe, including solid sign materials.
    const signs = new Set(this.stationScene ? seeThroughMeshes(this.stationScene.root) : []);
    let notInScene = 0, notVisible = 0;
    const boardRecords: { id: string; distanceM: number; blocked: "range" | "ray" | null; reason: string | null }[] = [];
    const boards = this.identityBoards.filter((b) => {
      if (!inScene(b.object, this.scene)) { notInScene++; return false; }
      if (!objectVisible(b.object)) { notVisible++; return false; }
      return true;
    }).map((board) => {
      board.object.updateWorldMatrix(true, false);
      const centre = identityNameCentre(board);
      const targets = this.cameraTargets.filter((o) => !signs.has(o) && !withinObject(o, board.object));
      const visible = (from: THREE.Vector3, to: THREE.Vector3): boolean => {
        const direction = to.clone().sub(from);
        this.ray.set(from, direction.clone().normalize());
        this.ray.near = 0;
        this.ray.far = Math.max(0, direction.length() - 0.05);
        return castAll(this.ray, targets).length === 0;
      };
      const distance = head.distanceTo(centre);
      const blocked = distance > IDENTITY_RANGE_M ? "range" : !visible(head, centre) ? "ray" : null;
      const id = board.object.name || `board-${this.identityBoards.indexOf(board)}`;
      boardRecords.push({ id, distanceM: Math.round(distance * 100) / 100, blocked, reason: null });
      return { id, centre, front: identityFront(board), nameCorners: identityNameCorners(board), blocked: blocked !== null, visible };
    });
    if (boards.length === 0) {
      console.info("[identity-framing]", JSON.stringify({ boardsTotal: this.identityBoards.length, notInScene, notVisible, boards: [], framed: false }));
      return false;
    }
    const { w, h } = this.viewSize;
    const rects = this.freeRects(), free = rects[0]!;
    const toNdc = (r: ViewRect) => ({ x0: 2 * r.x / w - 1, x1: 2 * (r.x + r.w) / w - 1, y0: 1 - 2 * (r.y + r.h) / h, y1: 1 - 2 * r.y / h });
    let ndcFree = toNdc(free), tried = 0;
    // The cat's low boom meets the floor on a look-up, so only its framing checks the walker and the settled boom.
    const framing = this.previewNext ? FOLLOW_CAT_NEXT : FOLLOW_CAT;
    const lens = this.previewNext && !this.firstPerson ? followLens("walk", false, false, true, this.camera.aspect) : FOV.follow;
    let rig: FramingRig | undefined;
    if (this.catAvatar) {
      const feet = this.pos.clone(), top = feet.clone().add(new THREE.Vector3(0, CAT_AVATAR_HEIGHT_M, 0));
      const walkerTargets = this.cameraTargets.filter((o) => !signs.has(o));
      rig = {
        shoulder: catShoulder(this.camera.aspect), lift: framing.lift, drop: framing.drop, distance: framing.distance,
        body: [feet, top],
        clear: (cameraPos, pivot) => {
          // The live rig raises its boom over the floor, so judge the pose it would really settle on.
          const cast = (back: THREE.Vector3) => {
            this.ray.set(pivot, back);
            this.ray.near = 0;
            this.ray.far = framing.distance + FOLLOW.clearance;
            return castCamera(this.ray, this.cameraTargets, this.cameraSides).map((h) => ({ distance: h.distance, cameraOnly: this.blockerTargets.has(h.object), stairwellBand: h.faceIndex != null && h.faceIndex >= h.object.userData.stairwellBandFaceStart }));
          };
          const solved = solveRaisedBoom(framing.distance, cameraPos.clone().sub(pivot).normalize(), cast, 0, 0, true);
          if (solved.distance < FOLLOW.comfortDistance) return false;
          const settled = pivot.clone().addScaledVector(solved.back, solved.distance);
          const direction = feet.clone().lerp(top, 0.5).sub(settled);
          this.ray.set(settled, direction.clone().normalize());
          this.ray.near = 0;
          this.ray.far = Math.max(0, direction.length() - 0.05);
          return castAll(this.ray, walkerTargets).length === 0;
        },
      };
    }
    let look: ReturnType<typeof identityFraming> = null;
    if (boards.length) for (const rect of rects) {
      const ndc = toNdc(rect);
      tried++;
      for (const record of boardRecords) record.reason = null;
      look = identityFraming(head, this.yaw, this.pitch, boards, this.camera.aspect, lens, guideHeading, ndc, rig, (board, reason) => {
        boardRecords[boards.indexOf(board as typeof boards[number])]!.reason = reason;
      });
      if (look) { ndcFree = ndc; break; }
    }
    const round = (n: number) => Math.round(n * 100) / 100;
    console.info("[identity-framing]", JSON.stringify({ boardsTotal: this.identityBoards.length, notInScene, notVisible, boards: boardRecords, aspect: round(this.camera.aspect), ndcFree: { x0: round(ndcFree.x0), x1: round(ndcFree.x1), y0: round(ndcFree.y0), y1: round(ndcFree.y1) }, tried, catRig: !!this.catAvatar, framed: !!look, view: { w, h }, free, occluders: this.occluderRects() }));
    if (!look) return false;
    this.yaw = look.yaw;
    this.guideYawRate = 0;
    this.pitch = look.pitch;
    // The framed look lands as a snap on the next frame: the camera and slope must not pan from the old pose.
    this.teleported = true;
    const toward = look.centre.clone().sub(head);
    this.guideIdentityCentre.copy(look.centre);
    this.guideIdentityOffset.yaw = angleDelta(Math.atan2(-toward.x, -toward.z), look.yaw);
    this.guideIdentityOffset.pitch = look.pitch - Math.atan2(toward.y, Math.hypot(toward.x, toward.z));
    return true;
  }

  /** Start free walking at a station ENU point (nearest walkable ground below/above it). */
  walkFrom(enu: { x: number; y: number; z: number }, headingDeg = 0): boolean {
    const p = R(enu.x, enu.y, enu.z);
    const ground = this.groundAt(p.x, p.y + 1.5, p.z, 4);
    if (ground === null) return false;
    this.pos.set(p.x, ground, p.z);
    if (this.colliders.length || this.walls.length) {
      const pushed = pushOut(this.pos, (origin, dir, far) => this.colliderCast(origin, dir, far), RADIUS);
      const clear = resolveWalls(pushed.x, pushed.z, RADIUS, ground, WALKER_BODY.bodyTopM, this.walls);
      const clearGround = this.groundAt(clear.x, ground + 1.5, clear.z, 4);
      if (clearGround !== null) this.pos.set(clear.x, clearGround, clear.z);
    }
    this.teleported = true;
    this.yaw = (-headingDeg * Math.PI) / 180;
    this.guideYawRate = 0;
    // The avatar appears at the new spot facing the new heading (no run blend from the old one).
    this.lastAvatarPos.copy(this.pos);
    this.bodyYaw = this.yaw;
    this.catPose = null;
    this.stopGuide();
    this.setMode("walk");
    this.frameInitialIdentity();
    return true;
  }

  walkFromNode(bundle: StationBundle, nodeId: string, headingDeg: number): boolean {
    const n = bundle.nodes.find((x) => x.id === nodeId);
    if (!n) return false;
    const z = nodeDisplayZ(n, bundle.floors.find((f) => f.id === n.floorId)).z;
    return this.walkFrom({ x: n.position.x, y: n.position.y, z }, headingDeg);
  }

  /** Warm the programs first exposed by the Exit 1 descent after the opening view has rendered. */
  async warmExitDescent(): Promise<void> {
    const stationScene = this.stationScene;
    if (!stationScene) return;
    const generation = this.loadGeneration;
    const { camera, renderer, scene } = this;
    this.exitWarmupGeneration = generation;
    try {
      const programs = new Set(renderer.info.programs);
      const target = renderer.getRenderTarget();
      const compiles: Promise<unknown>[] = [];
      try {
        if (this.composer) renderer.setRenderTarget(this.composer.composer.readBuffer);
        // Low-tier floor culling changes the light count in the shader key. Compile the
        // scene with the opening view's lights, then with the full set used on the stair.
        if (stationScene.beforeRender) {
          stationScene.beforeRender(null, camera);
          try { compiles.push(renderer.compileAsync(scene, camera)); }
          finally { stationScene.afterRender?.(); }
        }
        compiles.push(renderer.compileAsync(scene, camera));
      } finally {
        renderer.setRenderTarget(target);
      }
      await Promise.all(compiles);
      if (generation !== this.loadGeneration || this.disposed) return;
      // compileAsync links the shaders. First use still reads diagnostics and uniform locations.
      for (const program of renderer.info.programs!) if (!programs.has(program)) program.getUniforms();
    } finally {
      if (this.exitWarmupGeneration === generation) this.exitWarmupGeneration = null;
    }
  }

  /** QA-only: place the walker and snap the follow camera to an absolute heading. */
  setView(bundle: StationBundle, nodeId: string, headingDeg: number): { placed: boolean; placeMs: number; turnMs: number } {
    const start = performance.now();
    const placed = this.walkFromNode(bundle, nodeId, headingDeg);
    const afterPlace = performance.now();
    if (placed) {
      this.yaw = -THREE.MathUtils.degToRad(headingDeg);
      this.guideYawRate = 0;
      this.bodyYaw = this.yaw;
      this.placeCamera(0, true);
    }
    return { placed, placeMs: afterPlace - start, turnMs: performance.now() - afterPlace };
  }

  private groundAt(x: number, fromY: number, z: number, maxDrop: number): number | null {
    if (this.walkable.length === 0) return null;
    this.ray.set(new THREE.Vector3(x, fromY, z), new THREE.Vector3(0, -1, 0));
    this.ray.far = maxDrop;
    const hit = castAll(this.ray, this.groundTargets)[0];
    return hit ? hit.point.y : null;
  }

  /** Connector centre lines converted from renderer coordinates to station ENU. */
  /** The station's baked navmesh walk paths per edge (ENU), or null: no file, a failed load or the L0 graph view. */
  navmeshRoutePaths(): NavmeshPaths | null {
    if (this.navmeshPaths) return this.navmeshPaths;
    // A failed public bake load is a missing guide, not permission to walk graph geometry.
    return this.stationScene && this.station?.scene?.navmeshPaths
      ? { version:1, station:this.station.key, frame:"ENU", edges:{} }
      : null;
  }

  connectorRoutePaths(): Map<string, { x: number; y: number; z: number }[]> {
    const paths = new Map([...(this.connectors?.pathByEdge ?? [])].map(([id, path]) => [id, path.map((p) => ({ x: p.x, y: -p.z, z: p.y }))]));
    // A skipped stair has no connector path: its own points stand in, flagged as unmodelled in the route.
    if (this.station) {
      for (const edge of this.station.bundle.edges) {
        if (this.skippedEdgeIds.has(edge.id)) paths.set(edge.id, skippedConnectorPath(this.station.bundle, edge));
      }
    }
    return paths;
  }

  /** QA for the current route: the same ground ray used by the walker, plus connector and image checks. */
  routeGroundCheck(polyline: readonly PolylinePoint[], steps: readonly RouteStep[], guideStopsM: readonly number[] = []) {
    const roots = [this.stationScene?.root, this.greybox?.root, this.connectors?.root].filter((root): root is THREE.Object3D => Boolean(root));
    const counts = routeGroundCounts(polyline, (p) => this.groundAt(p.x, p.y + DEFAULT_GROUND.stepUp + 0.05, p.z, DEFAULT_GROUND.stepUp + DEFAULT_GROUND.stepDown + 0.1), steps, this.station?.bundle ?? null, (p, radius, edgeId) => sceneMeshNear(roots, p, radius, edgeId), this.connectors?.pathByEdge);
    return { ...counts, darkShare: async (stops?: readonly number[]): Promise<number> => {
      const points = polyline.map((p) => R(p.x, p.y, p.z));
      if (points.length < 2) return 0;
      const cum = cumulativeLengths(points), total = cum.at(-1)!;
      const positions = darkSampleDistances(total, stops ?? guideStopsM);
      const cameraPosition = this.camera.position.clone(), cameraRotation = this.camera.quaternion.clone(), cameraFov = this.camera.fov;
      const avatarPosition = this.avatar.position.clone(), avatarVisible = this.avatar.visible;
      const gl = this.renderer.getContext(), width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
      const x = Math.floor(width * 0.2), y = Math.floor(height * 0.2), w = Math.max(1, Math.floor(width * 0.6)), h = Math.max(1, Math.floor(height * 0.6));
      const pixels = new Uint8Array(w * h * 4);
      let dark = 0, count = 0;
      const overview = this.mode === "overview";
      const xray = this.routeGroup.getObjectByName("route-xray");
      const xrayVisible = xray?.visible;
      try {
        if (overview) {
          this.overviewLook.set(this.scene, this.world, false);
          this.graph?.setXray(false); this.routeLines?.setXray(false);
          if (xray) xray.visible = false;
        }
        this.avatar.visible = true;
        this.camera.fov = FOV.follow; this.camera.updateProjectionMatrix();
        for (const distance of positions) {
          const p = samplePolyline(points, cum, distance);
          const head = new THREE.Vector3(p.x, p.y + EYE, p.z);
          const direction = p.tx || p.tz ? new THREE.Vector3(p.tx, 0, p.tz).normalize() : new THREE.Vector3(0, 0, -1);
          this.avatar.position.set(p.x, p.y, p.z);
          const cameraOffset = direction.clone().multiplyScalar(-this.camDistance).add(new THREE.Vector3(0, 0.3, 0));
          const length = cameraOffset.length();
          this.ray.set(head, cameraOffset.clone().divideScalar(length)); this.ray.far = length;
          const hit = castCamera(this.ray, this.cameraTargets, this.cameraSides)[0];
          this.camera.position.copy(head).addScaledVector(cameraOffset, hit ? Math.max(0, hit.distance - FOLLOW.clearance) / length : 1);
          this.camera.lookAt(head.clone().add(direction)); this.camera.updateMatrixWorld();
          if (this.composer) this.composer.render(0); else this.renderer.render(this.scene, this.camera);
          gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          for (let i = 0; i < pixels.length; i += 4) {
            if ((0.2126 * pixels[i]! + 0.7152 * pixels[i + 1]! + 0.0722 * pixels[i + 2]!) / 255 < 0.06) dark++;
            count++;
          }
        }
      } finally {
        if (overview) {
          this.overviewLook.set(this.scene, this.world, true);
          this.graph?.setXray(true); this.routeLines?.setXray(true);
          if (xray && xrayVisible !== undefined) xray.visible = xrayVisible;
        }
        this.avatar.position.copy(avatarPosition); this.avatar.visible = avatarVisible;
        this.camera.position.copy(cameraPosition); this.camera.quaternion.copy(cameraRotation); this.camera.fov = cameraFov;
        this.camera.updateProjectionMatrix(); this.camera.updateMatrixWorld();
        if (this.composer) this.composer.render(0); else this.renderer.render(this.scene, this.camera);
      }
      return count ? dark / count : 0;
    } };
  }

  /** Sample the opening and render its intersecting scene meshes as an ID mask. */
  portalView(): { throughShare: number; meanLuminance: number }[] {
    const renderer = this.renderer, camera = this.camera;
    const target = new THREE.WebGLRenderTarget(512, 512);
    const oldTarget = renderer.getRenderTarget();
    const position = camera.position.clone(), rotation = camera.quaternion.clone();
    const fov = camera.fov, aspect = camera.aspect, avatarVisible = this.avatar.visible;
    const pixels = new Uint8Array(512 * 512 * 4), mask = new Uint8Array(pixels.length);
    const result: { throughShare: number; meanLuminance: number }[] = [];
    try {
      this.avatar.visible = false;
      camera.fov = FOV.follow; camera.aspect = 1; camera.updateProjectionMatrix();
      renderer.setRenderTarget(target);
      for (const box of this.greyboxOpenings) {
        const midpoint = box.center.clone().add(new THREE.Vector3(0, box.height / 2, 0));
        camera.position.copy(midpoint).addScaledVector(box.along, -2);
        camera.lookAt(midpoint); camera.updateMatrixWorld();
        renderer.render(this.scene, camera);
        renderer.readRenderTargetPixels(target, 0, 0, 512, 512, pixels);
        const corners = [-0.4, 0.4].flatMap(x => [0.1, 0.9].map(y => box.center.clone().addScaledVector(portalWidthAxis(box), x * box.width).add(new THREE.Vector3(0, y * box.height, 0)).project(camera)));
        const minX = Math.max(0, Math.floor((Math.min(...corners.map(p => p.x)) + 1) * 256));
        const maxX = Math.min(512, Math.ceil((Math.max(...corners.map(p => p.x)) + 1) * 256));
        const minY = Math.max(0, Math.floor((Math.min(...corners.map(p => p.y)) + 1) * 256));
        const maxY = Math.min(512, Math.ceil((Math.max(...corners.map(p => p.y)) + 1) * 256));
        const idScene = new THREE.Scene(); idScene.background = new THREE.Color(0);
        const idMaterials: THREE.Material[] = [];
        for (const mesh of this.portalCutResources.portalMeshes.get(box) ?? []) {
          const clone = mesh.clone(false);
          clone.matrixAutoUpdate = false; clone.matrix.copy(mesh.matrixWorld); clone.matrixWorld.copy(mesh.matrixWorld);
          const id = (source: THREE.Material) => {
            const material = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, toneMapped: false });
            material.clippingPlanes = source.clippingPlanes; material.clipIntersection = source.clipIntersection;
            idMaterials.push(material); return material;
          };
          clone.material = Array.isArray(mesh.material) ? mesh.material.map(id) : id(mesh.material);
          idScene.add(clone);
        }
        renderer.render(idScene, camera);
        renderer.readRenderTargetPixels(target, 0, 0, 512, 512, mask);
        idMaterials.forEach(material => material.dispose());
        let count = 0, through = 0, luminance = 0;
        for (let y = minY; y < maxY; y++) for (let x = minX; x < maxX; x++) {
          const i = (y * 512 + x) * 4;
          count++; if (mask[i]! < 128) through++;
          luminance += (0.2126 * pixels[i]! + 0.7152 * pixels[i + 1]! + 0.0722 * pixels[i + 2]!) / 255;
        }
        result.push({ throughShare: count ? through / count : 0, meanLuminance: count ? luminance / count : 0 });
      }
    } finally {
      renderer.setRenderTarget(oldTarget); target.dispose(); this.avatar.visible = avatarVisible;
      camera.position.copy(position); camera.quaternion.copy(rotation); camera.fov = fov; camera.aspect = aspect;
      camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    }
    return result;
  }

  private colliderCast(origin: THREE.Vector3, dir: THREE.Vector3, far: number): ReturnType<CastFn> {
      this.ray.set(origin, dir);
      this.ray.far = far;
      const hit = castAll(this.ray, this.colliderTargets).find((h) => {
        if (h.object.userData.greybox || !h.face) return true;
        const normal = hitNormal(h, dir);
        const exempt = this.greyboxOpenings.some((box) => this.sceneColliderTargets.has(h.object) && insideGreyboxOpening(h.point, box) && portalWallNormal(normal, box));
        if (exempt) this.portalExemptions++;
        return !exempt;
      });
      return hit ? { distance: hit.distance, normal: hitNormal(hit, dir) } : null;
  }

  /** The collider surface that stops the walker's body going from `from` to `to`, or null when the move is free. */
  private blockedByColliders(from: THREE.Vector3, to: THREE.Vector3): BodyBlock | null {
    if (this.colliders.length === 0) return null;
    return bodyBlock(from, to, (origin, dir, far) => this.colliderCast(origin, dir, far), RADIUS);
  }

  /** Admit an authored preview leg only if the walker's ground and collision checks pass along it. */
  previewWalkLeg(start: PolylinePoint, waypoints: readonly PolylinePoint[]): PolylinePoint[] | null {
    let previous = R(start.x, start.y, start.z);
    const points: PolylinePoint[] = [];
    for (const waypoint of waypoints) {
      const from = previous.clone();
      const to = R(waypoint.x, waypoint.y, waypoint.z);
      const samples = Math.ceil(Math.hypot(to.x - from.x, to.z - from.z) / 0.25);
      for (let i = 1; i <= samples; i++) {
        const p = from.clone().lerp(to, i / samples);
        const ground = this.groundAt(p.x, previous.y + DEFAULT_GROUND.stepUp + 0.05, p.z, DEFAULT_GROUND.stepUp + DEFAULT_GROUND.stepDown + 0.1);
        if (ground === null || !acceptGround(previous.y, ground)) return null;
        p.y = ground;
        const clear = resolveWalls(p.x, p.z, RADIUS, p.y, WALKER_BODY.bodyTopM, this.walls);
        if (clear.x !== p.x || clear.z !== p.z || this.blockedByColliders(previous, p)) return null;
        points.push({ ...waypoint, x: p.x, y: -p.z, z: p.y });
        previous = p;
      }
    }
    return points;
  }

  // ---- Routes & POIs -------------------------------------------------------------

  showRoute(polyline: PolylinePoint[], escalators: readonly { fromS: number; toS: number }[] = []): void {
    this.clearRoute();
    const pts = polyline.map((p) => R(p.x, p.y, p.z));
    if (pts.length < 2) return;
    const routeGround = this.stationScene ? this.sceneGroundTargets : this.groundTargets;
    // The overview and walking ribbons sample the same steep stretches, except
    // where the walking ribbon is split at a gap or skips a moving tread.
    const heights = new Map<string, number | undefined>();
    const groundHeight = (p: THREE.Vector3) => {
      const key = `${p.x},${p.y},${p.z}`;
      if (heights.has(key)) return heights.get(key);
      this.ray.set(p.clone().add(new THREE.Vector3(0, 0.6, 0)), new THREE.Vector3(0, -1, 0));
      this.ray.far = 1.2;
      const hit = castAll(this.ray, routeGround).find((h) => {
        const material = (h.object as THREE.Mesh).material;
        return (Array.isArray(material) ? material[h.face?.materialIndex ?? 0] : material)?.visible !== false;
      });
      heights.set(key, hit?.point.y);
      return hit?.point.y;
    };
    const profile = (points: readonly THREE.Vector3[], fromS?: number): THREE.Vector3[] => {
    const ribbonPoints = [points[0]!];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!, b = points[i]!;
      let movingTreads = false;
      if (fromS !== undefined) {
        const length = a.distanceTo(b);
        const midpoint = fromS + length / 2;
        movingTreads = escalators.some(span => midpoint >= span.fromS && midpoint < span.toS);
        fromS += length;
      }
      const segment = movingTreads ? [a, b] : routeSegmentProfile(a, b, groundHeight);
      ribbonPoints.pop();
      ribbonPoints.push(...segment);
    }
    return ribbonPoints;
    };
    const ribbonPoints = profile(pts);
    const gapSpans: { fromS: number; toS: number }[] = [];
    // The authored Alpa B1 walk is outside the public bake. Use the live floor probe for its ribbon.
    const alpaB1 = "depato-sunshine-city-alpa-B1-floor";
    const floorChecked = this.previewNext ? polyline.map((p, i) =>
      p.sceneGap && p.floorId === alpaB1 && polyline[i - 1]?.floorId === alpaB1 ? { ...p, sceneGap: undefined } : p,
    ) : polyline;
    const gaps = routeGround.length === 0 ? [] : unmodelledRuns(floorChecked, floorProbe(this.ray, routeGround), span => gapSpans.push(span));
    this.routeTexture = chevronTexture();
    this.routeTexture.repeat.set(1 / ROUTE_CHEVRON_PITCH_OVERVIEW, 1);
    const nextGuideColor = 0xcfc5b2;
    const nextGuideWidth = 0.075;
    // Walk and guide draw a narrow, faint band that fades out under the camera; the overview keeps today's wide, opaque ribbon.
    const walkMat = this.trackOverlay(new THREE.MeshBasicMaterial({
      ...(this.previewNext ? { color: nextGuideColor } : { map: this.routeTexture }),
      opacity: 0.45, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    }), this.previewNext ? undefined : CHEVRON);
    const ribbon = new THREE.Group();
    if (this.previewNext) {
      // Follow stationary treads, leave moving treads on the guide's path, and reserve gaps for the dashed band.
      routeNearFade(walkMat, 0.25, 1.1, this.routeStairCat);
      for (const run of routeRunsOutsideSpans(pts, gapSpans, 0, profile)) {
        const line = new THREE.Mesh(ribbonGeometry(run, nextGuideWidth, 0.15), walkMat);
        line.renderOrder = 5;
        ribbon.add(line);
      }
    } else {
      routeNearFade(walkMat);
      for (const run of routeRunsOutsideSpans(pts, escalators)) {
        const mesh = new THREE.Mesh(ribbonGeometry(profile(run), ROUTE_RIBBON_WIDTH_WALK, 0.07, ROUTE_CHEVRON_PITCH_OVERVIEW / ROUTE_CHEVRON_PITCH_WALK), walkMat);
        mesh.renderOrder = 5;
        ribbon.add(mesh);
      }
    }
    ribbon.renderOrder = 5;
    ribbon.name = "route-ribbon";
    ribbon.visible = this.mode !== "overview";
    const overviewMat = this.trackOverlay(new THREE.MeshBasicMaterial({ map: this.routeTexture, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }), CHEVRON);
    const overviewRibbon = new THREE.Mesh(ribbonGeometry(ribbonPoints, ROUTE_RIBBON_WIDTH_OVERVIEW, 0.07), overviewMat);
    overviewRibbon.renderOrder = 5;
    overviewRibbon.name = "route-ribbon-overview";
    overviewRibbon.visible = this.mode === "overview";
    // Depth-tested glow plus a faint dashed pass where a wall hides it; overview keeps the always-on-top look.
    this.routeLines = occludedLineStyle(0x5ef0ff, 0.9);
    this.trackOverlay(this.routeLines.visible);
    this.trackOverlay(this.routeLines.occluded);
    this.routeLines.setXray(this.mode === "overview");
    const glow = this.routeLines.lines(new THREE.BufferGeometry().setFromPoints(pts.map((p) => p.clone().add(new THREE.Vector3(0, 0.12, 0)))), 6);
    glow[0]!.name = "route-glow-occluded";
    glow[1]!.name = "route-glow";
    for (const line of glow) line.visible = this.mode === "overview";
    // Symbolic (unknown) heights are drawn dashed above the ribbon so they read as approximate.
    const symbolic = polyline.some((p) => !p.zKnown);
    // X-ray copy so the route stays readable through ceilings/slabs in overview.
    const xrayMat = this.trackOverlay(new THREE.MeshBasicMaterial({ map: this.routeTexture, color: 0xb8f8ff, transparent: true, opacity: 0.6, depthTest: false, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }), CHEVRON);
    const xray = new THREE.Mesh(overviewRibbon.geometry, xrayMat);
    xray.renderOrder = 20;
    xray.name = "route-xray";
    xray.visible = this.mode === "overview";
    this.routeGroup.add(ribbon, overviewRibbon, ...glow, xray);
    // Stretches with no scene floor under them (the graph runs through space the scene doesn't model):
    // an always-on-top dashed amber band, so they read as "not modelled" rather than as a route in the void.
    if (gaps.length > 0) {
      this.noModelTexture ??= dashTexture();
      this.noModelTexture.repeat.set(1 / 1.6, 1);
      // Preview store floors are modelled: their slabs must occlude approximate guide segments above.
      const gapMat = this.trackOverlay(new THREE.MeshBasicMaterial({ map: this.noModelTexture, color: this.previewNext ? nextGuideColor : 0xffb547, transparent: true, opacity: this.previewNext ? 0.5 : 0.95, depthTest: polyline.some(p => p.floorId.startsWith("depato-")), depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
      if (this.previewNext) routeNearFade(gapMat, 0.25, 1.1, this.routeStairCat);
      for (const run of gaps) {
        const band = new THREE.Mesh(ribbonGeometry(run.map((p) => R(p.x, p.y, p.z)), this.previewNext ? nextGuideWidth : 0.5, 0.15), gapMat);
        band.renderOrder = 21;
        band.name = "route-no-model";
        this.routeGroup.add(band);
      }
    }
    const start = this.beacon(pts[0]!, 0x7dffa0, 2.2);
    start.userData.routeStart = true;
    this.routeGroup.add(start, this.beacon(pts[pts.length - 1]!, 0xffc857, 5));
    this.setRouteMarkersVisible(this.routeMarkersVisible);
    this.routeGroup.userData = { symbolicHeights: symbolic, noModelRuns: gaps.length, greybox: routeUsesGreybox(polyline, this.greyboxSegments) };
    this.updateGreyboxLegend();
  }

  private beacon(at: THREE.Vector3, color: number, height: number): THREE.Group {
    const g = new THREE.Group();
    const radius = this.look ? .19 : .35;
    if (this.look) height *= .45;
    const col = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 20, 1, true), this.trackOverlay(new THREE.MeshBasicMaterial({ color, transparent: true, opacity: this.look ? 0.14 : 0.28, depthWrite: false, side: THREE.FrontSide, toneMapped: false })));
    col.position.y = height / 2;
    const ring = new THREE.Mesh(new THREE.RingGeometry(this.look ? .34 : 0.6, this.look ? .44 : 0.8, 40).rotateX(-Math.PI / 2), this.trackOverlay(new THREE.MeshBasicMaterial({ color, transparent: true, opacity: this.look ? .5 : 0.85, toneMapped: false })));
    ring.position.y = 0.08;
    g.add(col, ring);
    g.position.copy(at);
    g.userData = { pulse: ring, routeMarker: true };
    g.visible = this.routeMarkersVisible;
    return g;
  }

  private arrivalBeaconTime: number | null = null;

  private hideCatArrivalBeacon(): boolean {
    return this.mode === "guide" && this.arrivalBeaconTime !== null && this.catAvatar
      && Boolean(this.look || this.previewNext) && this.arrivalDestination === "poi:platform:oedo";
  }

  setArrivalBeacon(arrived: boolean): void {
    if (arrived === (this.arrivalBeaconTime !== null)) return;
    this.arrivalBeaconTime = arrived ? 0 : null;
    const quiet = this.look;
    for (const g of this.routeGroup.children) {
      if (!g.userData.routeMarker || g.userData.routeStart) continue;
      const ring = g.userData.pulse as THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
      ring.geometry.dispose();
      ring.geometry = new THREE.RingGeometry(this.look ? .34 : 0.6,
        arrived ? (this.look ? .66 : 1.2) : (this.look ? .44 : 0.8), 40).rotateX(-Math.PI / 2);
      ring.material.opacity = arrived ? (quiet ? .26 : 0.4) : (this.look ? .5 : 0.85);
      (g.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = quiet ? .14 : 0.28;
      g.visible = this.routeMarkersVisible && !this.routeQuiet && !this.hideCatArrivalBeacon();
    }
  }

  private catWorldBox(): THREE.Box3 {
    this.avatar.updateWorldMatrix(true, true);
    const box = new THREE.Box3();
    this.avatar.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      for (let parent: THREE.Object3D | null = object; parent; parent = parent.parent) if (!parent.visible) return;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) box.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
    });
    return box;
  }

  catScreenBox(): { left: number; right: number; top: number; bottom: number } | null {
    const box = this.catWorldBox();
    this.camera.updateWorldMatrix(true, false);
    if (box.isEmpty()) return null;
    const points: THREE.Vector3[] = [];
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) points.push(new THREE.Vector3(x, y, z).project(this.camera));
    return { left: (Math.min(...points.map(p => p.x)) + 1) * innerWidth / 2, right: (Math.max(...points.map(p => p.x)) + 1) * innerWidth / 2, top: (1 - Math.max(...points.map(p => p.y))) * innerHeight / 2, bottom: (1 - Math.min(...points.map(p => p.y))) * innerHeight / 2 };
  }

  routeRibbonOpacity(): number | null {
    let opacity: number | null = null;
    this.routeGroup.getObjectByName("route-ribbon")?.traverse((node) => {
      const material = (node as THREE.Mesh).material;
      if (material && !Array.isArray(material)) opacity = material.opacity;
    });
    return opacity;
  }

  setRouteQuiet(quiet: boolean): void {
    if (this.routeQuiet === quiet) return;
    this.routeQuiet = quiet;
    this.setRouteMarkersVisible(this.routeMarkersVisible);
    const ribbon = this.routeGroup.getObjectByName("route-ribbon");
    const materials = new Set<THREE.Material>();
    ribbon?.traverse((node) => { const mat = (node as THREE.Mesh).material; if (mat && !Array.isArray(mat)) materials.add(mat); });
    const start = performance.now();
    for (const material of materials) {
      const from = material.opacity;
      const tick = (now: number): void => {
        if (this.routeQuiet !== quiet) return;
        const t = Math.min(1, (now - start) / 300);
        material.opacity = from + ((quiet ? 0 : 0.45) - from) * t;
        if (t < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
  }

  /** QA hook: show or hide the route's start/destination beacons; the route and guidance are untouched. */
  setRouteMarkersVisible(visible: boolean): void {
    this.routeMarkersVisible = visible;
    for (const g of this.routeGroup.children) if (g.userData.routeMarker) {
      const quiet = this.mode !== "overview";
      g.visible = visible && this.openingState !== "active" && !this.routeQuiet && !(quiet && g.userData.routeStart);
      if (!g.userData.routeStart && this.hideCatArrivalBeacon()) g.visible = false;
      g.children[0]!.visible = !quiet;
    }
  }

  /** Removing the route also ends any guidance along it: a recomputed or failed route never keeps the old guide. */
  clearRoute(): void {
    this.stopGuide();
    for (const child of [...this.routeGroup.children]) {
      this.routeGroup.remove(child);
      child.traverse((o) => { (o as THREE.Mesh).geometry?.dispose(); const m = (o as THREE.Mesh).material; if (m && !Array.isArray(m)) m.dispose(); });
    }
    this.routeTexture?.dispose();
    this.routeTexture = null;
    this.routeLines = null;
    this.overlayTints = [];
    this.overlayResidual = null;
    this.routeGroup.userData = {};
    this.updateGreyboxLegend();
  }

  private updateGreyboxLegend(): void {
    const insideIllustrativeInterior = this.previewNext && this.mode !== "overview" && this.stationScene?.insideIllustrativeInterior?.(this.pos);
    const visible = Boolean(insideIllustrativeInterior || this.routeGroup.userData.greybox) || (this.mode === "overview" && this.greyboxSegments.length > 0) || (this.mode === "walk" && nearGreybox(this.pos, this.greyboxSegments, 15));
    if (visible !== this.greyboxLegendVisible) {
      this.greyboxLegendVisible = visible;
      this.events.onGreyboxLegend?.(visible);
      // A badge that just appeared must push labels off itself on the next overview pass (#838).
      this.declutterDirty = true;
    }
  }

  /** Floating labels at each POI's verified entrance (or display position when search-only). */
  showPois(bundle: StationBundle, label: (poi: Poi) => string, selected: string[] = [], destination?: string): void {
    // Rebuilt labels keep their last occlusion result until re-checked, so they do not flash.
    const wasOccluded = new Map(this.poiLabels.map((l) => [l.poiId, l.occluded]));
    this.clearPois();
    this.labelDestination = destination;
    const nodes = new Map(bundle.nodes.map((n) => [n.id, n]));
    const floors = new Map(bundle.floors.map((f) => [f.id, f]));
    for (const poi of bundle.pois) {
      const node = poi.connectorNodeIds.map((id) => nodes.get(id)).find(Boolean);
      let at: THREE.Vector3 | null = null;
      if (node) at = R(node.position.x, node.position.y, nodeDisplayZ(node, floors.get(node.floorId)).z);
      else if (poi.displayPosition) at = R(poi.displayPosition.x, poi.displayPosition.y, poi.displayPosition.z ?? floors.get(poi.floorId ?? "")?.renderElevationM ?? 0);
      if (!at) continue;
      const isSelected = selected.includes(poi.id);
      const el = document.createElement("button");
      el.className = `poi-label cat-${poi.category}${isSelected ? " selected" : ""}${node ? "" : " search-only"}`;
      el.dataset.poi = poi.id;
      el.textContent = label(poi);
      el.addEventListener("click", (ev) => { ev.stopPropagation(); this.events.onPoiClick?.(poi.id); });
      const obj = new CSS2DObject(el);
      // Shinjuku preview stores have a display anchor above the doorway header.
      const display = this.station?.key === "shinjuku" && node?.id.startsWith("depato-") ? poi.displayPosition : null;
      const doorway = display ? R(display.x, display.y, display.z ?? at.y) : undefined;
      obj.position.copy(doorway ?? at);
      obj.position.y += LABEL_LIFT;
      this.poiGroup.add(obj);
      this.poiLabels.push({ poiId: poi.id, connectorNodeIds: poi.connectorNodeIds, obj, category: poi.category, doorway, groundY: at.y, selected: isSelected, occluded: wasOccluded.get(poi.id) ?? "none", state: "shown", decluttered: false, reshownUntil: null, klass: labelClass(isSelected, poi.category), routable: Boolean(node), size: null, measureTries: 0, identityHidden: false, identityOffsetY: 0 });
    }
    this.poiGroup.updateMatrixWorld(true);
    this.identityLabelsDirty = true;
    this.labelSweep.invalidate(this.poiLabels.length);
    this.declutterDirty = true;
  }

  clearPois(): void {
    for (const c of [...this.poiGroup.children]) { this.poiGroup.remove(c); (c as CSS2DObject).element?.remove(); }
    this.poiLabels = [];
  }

  /**
   * Candidate occluders: every station mesh plus the walkable/collider meshes. Trees are cached at
   * station load and streamed depato mount. Whether each one blocks is decided per sweep frame:
   * - proxies (the walkable/collider meshes the walker ray-tests, see explorerTargets; never camera-only
   *   blockers) block even when hidden or detached, from either side;
   * - other meshes block while drawn under this scene with an opaque, filled material;
   * - deforming meshes (skinned, morphed, batched) never block, since a static BVH cannot follow them;
   * - instanced crowds (DynamicDrawUsage) and instance sets above MAX_OCCLUDER_INSTANCES block only as
   *   proxies. Nothing outside the station root (route, avatar) is a candidate.
   */
  private buildOccluders(root: THREE.Object3D): void {
    const seen = new Set<THREE.Object3D>();
    const add = (o: THREE.Object3D) => {
      if (seen.has(o)) return;
      seen.add(o);
      addOccluder(this.occluders, o);
    };
    root.traverse(add);
    // Walls and floors only: a camera-only blocker is hidden geometry and never hides a label (a drawn one
    // still occludes as a visual mesh above).
    this.proxies = new Set(this.skyTargets);
    for (const p of this.proxies) add(p);
    this.labelSweepDoneAt = -Infinity;
  }

  /** Bring occluder bounds up to date with mesh and instance transforms. */
  private refreshOccluders(): void {
    const m = new THREE.Matrix4();
    const box = new THREE.Box3();
    for (const o of this.occluders) {
      const proxy = this.proxies.has(o.mesh);
      // The renderer only updates attached objects; a detached proxy keeps its own transform current here.
      if (proxy && !inScene(o.mesh, this.scene)) o.mesh.updateWorldMatrix(true, false);
      const inst = o.mesh as THREE.InstancedMesh;
      const instancedOut = inst.isInstancedMesh && !proxy && (inst.count > MAX_OCCLUDER_INSTANCES || inst.instanceMatrix.usage === THREE.DynamicDrawUsage);
      if (o.mesh.geometry !== o.geometry || !currentBvh(o.geometry) || !o.geometry.boundingBox || instancedOut) {
        // Not an occluder now (geometry swapped or edited after load, a crowd, too many instances): an
        // empty box keeps every ray, and any further bounds work, away.
        o.box.makeEmpty();
        o.localBox.makeEmpty();
        o.instanceBoxes = null;
        o.seenInstanceMatrix = null;
        o.seenInstances = "";
        continue;
      }
      const instances = inst.isInstancedMesh ? `${inst.instanceMatrix.version}:${inst.count}` : "";
      const instancesMoved = inst.isInstancedMesh &&
        (o.seenInstanceMatrix !== inst.instanceMatrix || o.seenInstances !== instances || !o.instanceBoxes);
      if (o.seenMatrix.equals(o.mesh.matrixWorld) && !instancesMoved && !o.localBox.isEmpty()) continue;
      if (!inst.isInstancedMesh) o.localBox.copy(o.geometry.boundingBox!);
      else if (instancesMoved || o.localBox.isEmpty()) {
        o.instanceBoxes = new Float32Array(inst.count * 6);
        o.localBox.makeEmpty();
        for (let i = 0; i < inst.count; i++) {
          inst.getMatrixAt(i, m);
          box.copy(o.geometry.boundingBox!).applyMatrix4(m);
          box.min.toArray(o.instanceBoxes, i * 6);
          box.max.toArray(o.instanceBoxes, i * 6 + 3);
          o.localBox.union(box);
        }
      }
      o.seenMatrix.copy(o.mesh.matrixWorld);
      o.seenInstanceMatrix = inst.isInstancedMesh ? inst.instanceMatrix : null;
      o.seenInstances = instances;
      o.box.copy(o.localBox).applyMatrix4(o.mesh.matrixWorld);
    }
  }

  /**
   * Fade labels behind floors/walls and, while walking or guided, hide labels on other floors. Rays
   * are budgeted per frame (count and time): a sweep runs when the camera moves, and otherwise once
   * every LABEL_RECHECK_MS.
   */
  private updateLabels(dt: number): void {
    const labels = this.poiLabels;
    if (labels.length === 0) return;
    const cam = this.camera;
    const focusY = this.mode === "overview" ? null : this.pos.y;
    const depato = Boolean(this.previewNext && this.station?.key === "shinjuku" && focusY !== null &&
      (this.stationScene?.insideIllustrativeInterior?.(this.pos) ||
        labels.some(l => l.doorway && l.doorway.distanceToSquared(this.pos) <= DEPATO_LABEL_RANGE_SQ)));
    const depatoChanged = depato !== Boolean(this.depatoLabelsActive);
    this.depatoLabelsActive = depato;
    const destination = depato ? labels.find(l => l.poiId === this.labelDestination) : undefined;
    const depatoItems = depato ? new Map<PoiLabel, { klass: LabelClass; distance: number }>() : undefined;
    if (depatoItems) {
      const goal = destination?.doorway ?? destination?.obj.position;
      const nextNode = this.mode === "guide" ? this.guide?.nextLabelNode : undefined;
      for (const l of labels) {
        if (depatoChanged) l.depatoOccluded = undefined;
        const at = l.doorway ?? l.obj.position;
        const dx = at.x - this.pos.x, dz = at.z - this.pos.z;
        const distance = dx * dx + dz * dz;
        const next = nextNode !== undefined && l.connectorNodeIds.includes(nextNode);
        const passedOrigin = l.selected && goal && dx * (goal.x - at.x) + dz * (goal.z - at.z) < 0;
        if (l !== destination) {
          if (!l.selected && !onFocusFloor(l.groundY, focusY)) continue;
          if (!next && (distance > DEPATO_LABEL_RANGE_SQ || passedOrigin)) continue;
        }
        const klass = l === destination ? LABEL_CLASS.endpoint : next ? LABEL_CLASS.nextStep
          : l.category === "exit" ? LABEL_CLASS.exit : LABEL_CLASS.other;
        depatoItems.set(l, { klass, distance });
      }
    }
    const sweepLabels = depatoItems ? [...depatoItems.keys()] : labels;
    const camMoved = cam.position.distanceToSquared(this.labelCamPos) > 1e-4 || cam.quaternion.angleTo(this.labelCamQuat) > 1e-3 || cam.fov !== this.labelCamFov || cam.aspect !== this.labelCamAspect || this.labelMode !== this.mode;
    if (camMoved) {
      this.labelCamPos.copy(cam.position);
      this.labelCamQuat.copy(cam.quaternion);
      this.labelMode = this.mode;
      this.labelCamFov = cam.fov;
      this.labelCamAspect = cam.aspect;
      this.declutterDirty = true;
    }
    const now = performance.now();
    // The periodic re-check waits LABEL_RECHECK_MS after the previous sweep completed.
    const recheck = camMoved || depatoChanged || (!this.labelSweep.pending && now - this.labelSweepDoneAt >= LABEL_RECHECK_MS);
    if (recheck) this.labelSweep.invalidate(sweepLabels.length);
    if (recheck || this.identityLabelsDirty) this.updateIdentityLabels();
    if (this.labelSweep.pending && sweepLabels.length) {
      this.refreshOccluders();
      const budget = LABEL_RAYS[this.quality];
      const deadline = now + budget.ms;
      cam.updateMatrixWorld();
      for (let k = 0; k < budget.count && this.labelSweep.pending; k++) {
        const l = sweepLabels[this.labelSweep.take(sweepLabels.length)]!;
        if (depato) {
          l.depatoOccluded = this.labelOccluded({ obj: l.obj, occluded: l.depatoOccluded ?? "geometry" },
            { depato, segmentOnly: true, target: l === destination ? l.doorway : undefined });
        } else l.occluded = l.selected ? "none" : this.labelOccluded(l);
        if (performance.now() > deadline) break;
      }
      if (!this.labelSweep.pending) this.labelSweepDoneAt = performance.now();
    }
    for (const l of labels) {
      if (l.reshownUntil && l.reshownUntil <= now) {
        l.reshownUntil = 0;
        this.declutterDirty = true;
      }
      const distance = this.labelAt.setFromMatrixPosition(l.obj.matrixWorld).distanceTo(cam.position);
      const arrivalDestination = (this.previewNext || this.arrivalState === "active") && this.mode === "guide" && this.arrivalBeaconTime !== null && l.poiId === this.arrivalDestination;
      const focused = onFocusFloor(l.groundY, focusY);
      const blockedDepatoLabel = depatoItems && (!depatoItems.has(l) || l.depatoOccluded !== "none");
      const holdFade = !depato && this.mode === "guide" && l.reshownUntil && l.occluded === "geometry" && focused && !l.selected;
      const modeledEnd = this.previewNext && this.mode === "guide" && l.poiId === this.guide?.modeledEndDestination;
      const state = l.identityHidden || arrivalDestination || blockedDepatoLabel ? "hidden" : holdFade ? "faded"
        : labelState({ occluded: depato ? "none" : l.occluded, distance, onFocusFloor: focused, selected: l.selected, overview: this.mode === "overview", modeledEnd });
      if (state === l.state) continue;
      l.state = state;
      l.obj.element.classList.toggle("occluded", state === "faded");
      this.declutterDirty = true;
    }
    this.updateDeclutter(dt, depatoItems);
    for (const l of labels) {
      const shown = l.state !== "hidden" && !l.decluttered;
      if (shown && l.size && !l.reshownUntil && (l.reshownUntil === null || !l.obj.visible)) {
        l.reshownUntil = l.reshownUntil === null || this.mode !== "guide" ? 0 : now + 500;
      } else if (!shown && l.reshownUntil) {
        l.reshownUntil = 0;
      }
      if (l.obj.visible !== shown) l.obj.visible = shown;
    }
  }

  /** CSS2D's transform stays renderer-owned; the separate CSS translate is the chip's pixel offset. */
  private updateIdentityLabels(): void {
    this.identityLabelsDirty = false;
    const { w, h } = this.viewSize;
    this.camera.updateMatrixWorld();
    const regions: ScreenRect[] = [];
    if (this.identityBoards.length) {
      // Visibility rays read occluder bounds: bring them current even when no POI sweep is pending.
      this.refreshOccluders();
      for (const board of this.identityBoards) {
        if (!inScene(board.object, this.scene) || !objectVisible(board.object)) continue;
        board.object.updateWorldMatrix(true, false);
        // A name that faces away is not readable, so it reserves no screen (#400).
        if (identityFront(board).dot(this.camera.position.clone().sub(identityNameCentre(board))) <= 0) continue;
        const rects = board.regions.map((region) => identityRegionRect(region.box, board.object, this.camera, w, h)).filter((r): r is ScreenRect => r !== null);
        // A board no ray reaches still projects a rect, but it protects empty screen: skip it (#342).
        if (!rects.length || !this.identityBoardVisible(board)) continue;
        regions.push(...rects);
      }
    }
    regions.sort((a, b) => a.y0 - b.y0);
    this.identityRegions = regions;
    this.declutterDirty = true;
    // Measure unmeasured labels in one read-only batch before changing any chip's translate.
    if (regions.length) for (const l of this.poiLabels) {
      const el = l.obj.element;
      if (l.size || !el.isConnected || el.style.display === "none") continue;
      const { width: w, height: h } = el.getBoundingClientRect();
      if (w > 0 && h > 0) l.size = { w, h };
    }
    for (const l of this.poiLabels) {
      const el = l.obj.element;
      if (!regions.length) {
        if (l.identityHidden) l.identityHidden = false;
        if (l.identityOffsetY) { l.identityOffsetY = 0; el.style.translate = ""; this.declutterDirty = true; }
        continue;
      }
      if (!l.size && l.measureTries++ < MEASURE_TRIES) this.identityLabelsDirty = true;
      const size = l.size ?? estimateLabelBox(el.textContent ?? "");
      const p = l.obj.getWorldPosition(new THREE.Vector3()).project(this.camera);
      const x = (p.x + 1) * w / 2, y = (1 - p.y) * h / 2;
      const chip = { x0: x - size.w / 2, x1: x + size.w / 2, y0: y - size.h / 2, y1: y + size.h / 2 };
      const result = Math.abs(p.z) <= 1 ? protectIdentityChip(chip, l.selected, regions, h) : { hidden: false, offsetY: 0 };
      if (l.identityHidden !== result.hidden) l.identityHidden = result.hidden;
      if (l.identityOffsetY !== result.offsetY) {
        l.identityOffsetY = result.offsetY;
        this.declutterDirty = true;
        el.style.translate = result.offsetY ? `0 ${result.offsetY}px` : "";
      }
    }
  }

  private poiSubjects(includeCat = true): { kind: "cat" | "commuter"; instance: number; box: ScreenRect }[] {
    const { w, h } = this.viewSize;
    const camera = this.camera;
    const point = new THREE.Vector3();
    const world = new THREE.Vector3();
    const viewProjection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const frustum = new THREE.Frustum().setFromProjectionMatrix(viewProjection);
    const sphere = new THREE.Sphere(new THREE.Vector3(), 0.85);
    const torso = new THREE.Box3();
    const project = (p: THREE.Vector3) => {
      point.copy(p).applyMatrix4(viewProjection);
      if (Math.abs(point.z) <= 1) return { x: (1 + point.x) * w / 2, y: (1 - point.y) * h / 2, world: p.clone() };
    };
    const clear = (p: THREE.Vector3) =>
      this.labelOccluded({ obj: { getWorldPosition: target => target.copy(p) }, occluded: "none" }, { segmentOnly: true, visualOnly: true }) === "none";
    type Vertex = NonNullable<ReturnType<typeof project>>;
    // Most edges need one ray. If an edge is hidden, work inward to the first visible posed vertex.
    const visibleBounds = (vertices: Vertex[]): ScreenRect | null => {
      if (!vertices.length) return null;
      const checked = new Map<Vertex, boolean>();
      const visible = (p: Vertex) => {
        if (!checked.has(p)) checked.set(p, clear(p.world));
        return checked.get(p);
      };
      const edge = (axis: "x" | "y", direction: number, limit: number) => {
        const first = vertices.reduce((a, b) => direction * a[axis] < direction * b[axis] ? a : b);
        const clamp = (n: number) => Math.max(0, Math.min(limit, n));
        if (visible(first)) return clamp(first[axis]);
        vertices.sort((a, b) => direction * (a[axis] - b[axis]));
        const nearest = vertices.find(visible);
        return nearest && clamp(nearest[axis]);
      };
      const x0 = edge("x", 1, w), x1 = edge("x", -1, w);
      const y0 = edge("y", 1, h), y1 = edge("y", -1, h);
      return x0 !== undefined && x1 !== undefined && y0 !== undefined && y1 !== undefined ? { x0, x1, y0, y1 } : null;
    };
    const subjects = new Map<number, ReturnType<Explorer["poiSubjects"]>[number]>();
    const view = { x0: 0, y0: 0, x1: w, y1: h };
    const add = (kind: "cat" | "commuter", instance: number, vertices: Vertex[]) => {
      const box = visibleBounds(vertices);
      if (!box || !intersectsRect(view, box)) return;
      const subject = subjects.get(instance);
      if (subject) {
        subject.box.x0 = Math.min(subject.box.x0, box.x0);
        subject.box.y0 = Math.min(subject.box.y0, box.y0);
        subject.box.x1 = Math.max(subject.box.x1, box.x1);
        subject.box.y1 = Math.max(subject.box.y1, box.y1);
      } else subjects.set(instance, { kind, instance, box });
    };
    this.stationScene?.forEachCommuterUpperBody?.((vertices, matrix, instance) => {
      // Cull each posed body part before projecting its vertices.
      sphere.center.copy(vertices[0]!).applyMatrix4(matrix);
      if (!frustum.intersectsSphere(sphere)) return;
      const points: Vertex[] = [];
      for (const vertex of vertices) {
        const p = project(world.copy(vertex).applyMatrix4(matrix));
        if (p) points.push(p);
      }
      const inView = points.filter(p => p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h);
      if (!points.length) return;
      if (!inView.length) {
        // A body part can cross an edge of the viewport with every vertex outside it.
        torso.makeEmpty();
        for (const vertex of vertices) torso.expandByPoint(vertex);
        const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
        for (const x of [torso.min.x, torso.max.x]) for (const y of [torso.min.y, torso.max.y]) for (const z of [torso.min.z, torso.max.z]) {
          world.set(x, y, z).applyMatrix4(matrix).applyMatrix4(camera.matrixWorldInverse);
          world.z = Math.min(world.z, -camera.near);
          world.applyMatrix4(camera.projectionMatrix);
          const px = (1 + world.x) * w / 2, py = (1 - world.y) * h / 2;
          box.x0 = Math.min(box.x0, px); box.x1 = Math.max(box.x1, px);
          box.y0 = Math.min(box.y0, py); box.y1 = Math.max(box.y1, py);
        }
        if (!intersectsRect(view, box)) return;
      }
      const samples = inView.length ? inView : points;
      const centre = world.set(0, 0, 0);
      for (const p of samples) centre.add(p.world);
      centre.multiplyScalar(1 / samples.length);
      // Fully hidden people are common behind the hall walls. Check the centre and four edges first.
      const silhouette = [samples.reduce((a, b) => a.x < b.x ? a : b), samples.reduce((a, b) => a.x > b.x ? a : b),
        samples.reduce((a, b) => a.y < b.y ? a : b), samples.reduce((a, b) => a.y > b.y ? a : b)];
      if (clear(centre) || silhouette.some(p => clear(p.world))) add("commuter", instance, points);
    });
    if (includeCat) {
      const cat: Vertex[] = [];
      this.avatar.traverseVisible(object => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh || !mesh.layers.test(camera.layers)) return;
        for (let i = 0; i < mesh.geometry.attributes.position!.count; i++) {
          const p = project(mesh.getVertexPosition(i, world).applyMatrix4(mesh.matrixWorld));
          if (p) cat.push(p);
        }
      });
      add("cat", -1, cat);
    }
    return [...subjects.values()];
  }

  /**
   * Keep labels within the viewport and clear of higher-priority labels after floor and occlusion checks.
   * CSS2D moves the chips every frame with the camera, so their layout follows the same view matrix.
   * Label boxes are measured once in a batched read and cached.
   */
  private updateDeclutter(dt: number, depatoItems?: ReadonlyMap<PoiLabel, { klass: LabelClass; distance: number }>): void {
    const labels = this.poiLabels;
    const view = this.camera.matrixWorld;
    const { w: vw, h: vh } = this.viewSize;
    const bar = this.catVerbBar;
    const dock = this.mode === "guide" && vw < vh && bar && !bar.hidden && this.catVerbPhone.matches
      ? bar.getBoundingClientRect() : undefined;
    const b1 = this.mode === "guide" && vw < vh && this.station?.key === "shinjuku" && matchMedia("(max-width: 720px), (pointer: coarse)").matches
      ? this.station.bundle.floors.find((floor) => floor.id === "toei-nwd-m1") : undefined;
    const protectCat = b1 !== undefined && onFocusFloor(b1.renderElevationM, this.pos.y);
    const hold = (this.mode !== "overview" && this.stationScene?.forEachCommuterUpperBody) || protectCat
      ? (this.subjectLabelHold ??= new Map()) : undefined;
    this.subjectLabelHold = hold;
    if (hold) this.subjectLabelTime += dt;
    const lastDock = this.declutterVerbDock;
    if (dock?.x !== lastDock?.x || dock?.y !== lastDock?.y || dock?.width !== lastDock?.width || dock?.height !== lastDock?.height) {
      this.declutterDirty = true;
      this.declutterVerbDock = dock;
    }
    // A paused camera can still have people walking through its frame.
    if (!hold && !this.declutterDirty && this.declutterView?.equals(view)) return;
    this.declutterDirty = false;
    (this.declutterView ??= new THREE.Matrix4()).copy(view);
    // Measure labels the browser has laid out and not yet measured: reads only, so one layout at most.
    for (const l of labels) {
      const el = l.obj.element;
      if (l.size || !el.isConnected || el.style.display === "none") continue;
      const { width: w, height: h } = el.getBoundingClientRect();
      if (w > 0 && h > 0) { l.size = { w, h }; this.declutterDirty = true; }
    }
    const items: DeclutterItem[] = [];
    const byId = new Map<string, { label: PoiLabel; anchorX: number; anchorY: number }>();
    // Keep chips off the top bar (#1072), credit footer and disclaimer badge (#838).
    const overview = this.mode === "overview";
    let blocked: ScreenRect[] = [];
    if (overview || dock || this.creditEl) {
      const host = this.host.getBoundingClientRect();
      const rects = dock ? [dock] : overview ? [this.host.parentElement?.querySelector<HTMLElement>(".topbar"), this.legendEl]
        .filter((el): el is HTMLElement => el != null && el.getClientRects().length > 0)
        .map((el) => el.getBoundingClientRect()) : [];
      blocked = rects.map((q) => ({ x0: q.left - host.left, y0: q.top - host.top, x1: q.right - host.left, y1: q.bottom - host.top }));
      const credit = this.creditInset(host);
      if (credit > 0) blocked.push({ x0: 0, y0: vh - credit, x1: vw, y1: vh });
    }
    const p = new THREE.Vector3();
    const nextLabelNode = this.mode === "guide" ? this.guide?.nextLabelNode : undefined;
    for (const l of labels) {
      l.decluttered = false;
      if (l.state === "hidden") continue;
      p.setFromMatrixPosition(l.obj.matrixWorld).project(this.camera);
      if (p.z < -1 || p.z > 1) continue; // behind the camera or past far: the CSS2D renderer hides it
      const el = l.obj.element;
      const size = l.size ?? estimateLabelBox(el.textContent ?? "");
      // The chip is drawn nudged off identity boards, so declutter must use where it actually lands.
      const anchorX = (p.x * 0.5 + 0.5) * vw, anchorY = (-p.y * 0.5 + 0.5) * vh;
      const y = anchorY + l.identityOffsetY;
      const placement = placeOverviewChip({ x: anchorX, y, ...size }, { allowPartial: !overview || l.klass === LABEL_CLASS.endpoint, selected: l.selected, vw, vh, identityRegions: this.identityRegions, anchorY });
      if (placement.hidden) { l.decluttered = true; continue; }
      const { dx, dy } = placement;
      // Let CSS2D attach unmeasured chips without painting the estimated boxes.
      el.style.visibility = l.size ? "" : "hidden";
      const depatoItem = depatoItems?.get(l);
      const klass = depatoItem?.klass ?? (!l.selected && nextLabelNode !== undefined && l.connectorNodeIds.includes(nextLabelNode) ? LABEL_CLASS.nextStep : l.klass);
      items.push({ id: l.poiId, x: anchorX + dx, y: y + dy, w: size.w, h: size.h, klass, distance: depatoItem?.distance, routable: l.routable, faded: l.state === "faded", wasVisible: l.obj.visible, holdVisible: !depatoItems && this.mode === "guide" && Boolean(l.reshownUntil), measured: l.size !== null });
      byId.set(l.poiId, { label: l, anchorX, anchorY });
    }
    const subjects = hold && items.length ? this.poiSubjects(protectCat).map(({ box }) => box).sort((a, b) => a.y0 - b.y0) : [];
    for (const item of items) {
      if (!subjects.length) break;
      const { x, y, w, h } = item;
      const rect = { x0: x - w / 2, x1: x + w / 2, y0: y - h / 2, y1: y + h / 2 };
      if (!subjects.some(r => intersectsRect(r, rect))) continue;
      const { hidden, offsetY } = protectIdentityChip(rect, false, subjects, vh);
      const available = (dx: number, dy: number) => {
        const moved = { x0: rect.x0 + dx, x1: rect.x1 + dx, y0: rect.y0 + dy, y1: rect.y1 + dy };
        return !blocked.some(r => intersectsRect(r, moved)) && !this.identityRegions.some(r => intersectsRect(r, moved));
      };
      if (!hidden && offsetY && available(0, offsetY)) {
        item.y += offsetY;
      } else {
        const transpose = (r: ScreenRect) => ({ x0: r.y0, x1: r.y1, y0: r.x0, y1: r.x1 });
        const sideways = protectIdentityChip(transpose(rect), false, subjects.map(transpose).sort((a, b) => a.y0 - b.y0), vw);
        if (!sideways.hidden && sideways.offsetY && available(sideways.offsetY, 0)) item.x += sideways.offsetY;
      }
    }
    blocked.push(...subjects);
    this.separateEndpointLabels(items, vw, vh, blocked);
    const available = hold ? items.filter(item => {
      const { x, y, w, h, id } = item;
      if (subjects.some(box => intersectsRect(box, { x0: x - w / 2, x1: x + w / 2, y0: y - h / 2, y1: y + h / 2 }))) {
        // A short clear interval between crossing subjects must not flash the pill back on.
        hold.set(id, this.subjectLabelTime + 0.55);
      }
      return (hold.get(id) ?? 0) <= this.subjectLabelTime;
    }) : items;
    const keep = declutter(available, { blocked, depato: Boolean(depatoItems) });
    for (const { id, x, y } of items) {
      const { label, anchorX, anchorY } = byId.get(id)!;
      label.decluttered = !keep.has(id);
      label.obj.element.style.translate = `${x - anchorX}px ${y - anchorY}px`;
    }
    this.identityOverlap = overview ? items.filter((item) => {
      const { label } = byId.get(item.id)!;
      if (!keep.has(item.id) || label.selected || label.state === "hidden") return false;
      const rect = { x0: item.x - item.w / 2, x1: item.x + item.w / 2, y0: item.y - item.h / 2, y1: item.y + item.h / 2 };
      return this.identityRegions.some((region) => intersectsRect(rect, region));
    }).length : 0;
    // Measure newly attached chips on the next pass, even if identity-board checks ran earlier.
    for (const id of revealedUnmeasured(items, keep)) {
      const el = byId.get(id)!.label.obj.element;
      if (!el.isConnected || el.style.display === "none") this.declutterDirty = true;
    }
  }

  private separateEndpointLabels(items: DeclutterItem[], vw: number, vh: number, blocked: readonly ScreenRect[]): void {
    const [first, second] = items.filter((item) => item.klass === LABEL_CLASS.endpoint);
    if (!first || !second) return;
    const rect = ({ x, y, w, h }: DeclutterItem): ScreenRect => ({ x0: x - w / 2, x1: x + w / 2, y0: y - h / 2, y1: y + h / 2 });
    if (!intersectsRect(rect(first), rect(second))) return;
    const obstacles = [...blocked, ...this.identityRegions];
    // Keep one chip at its anchor and try the other above, below, or beside it.
    for (const [fixed, moving] of [[first, second], [second, first]] as const) {
      const box = rect(fixed);
      if (blocked.some((region) => intersectsRect(box, region))) continue;
      const candidates = [
        { x: moving.x, y: box.y0 - moving.h / 2 - DECLUTTER_PAD_PX },
        { x: moving.x, y: box.y1 + moving.h / 2 + DECLUTTER_PAD_PX },
        { x: box.x0 - moving.w / 2 - DECLUTTER_PAD_PX, y: moving.y },
        { x: box.x1 + moving.w / 2 + DECLUTTER_PAD_PX, y: moving.y },
      ];
      for (const { x, y } of candidates) {
        const next = rect({ ...moving, x, y });
        if (next.x0 < 0 || next.y0 < 0 || next.x1 > vw || next.y1 > vh || obstacles.some((region) => intersectsRect(next, region))) continue;
        moving.x = x;
        moving.y = y;
        return;
      }
    }
  }

  /**
   * What blocks the camera's view of `label`: "geometry" when any non-sign occluder does, "sign" when only
   * signs do, including a backdrop within SIGN_BACKDROP_M behind the anchor or inside its 0.3 m margin,
   * else "none". Identity probes only the name rect (`identityOccluded`), stopping at its visible face,
   * and ignores all faces of the same board.
   */
  private labelOccluded(label: { obj: Pick<THREE.Object3D, "getWorldPosition">; occluded: LabelOcclusion }, options: { ignore?: readonly THREE.Object3D[]; segmentOnly?: boolean; visualOnly?: boolean; depato?: boolean; target?: THREE.Vector3 } = {}): LabelOcclusion {
    if (this.occluders.length === 0) return "none";
    const anchor = label.obj.getWorldPosition(new THREE.Vector3());
    // Labels behind the camera or past its far plane are hidden by the CSS2D renderer; keep their last
    // result. One whose anchor is just off the screen's side can still show part of its text, so it counts.
    if (Math.abs(anchor.clone().project(this.camera).z) > 1) return label.occluded;
    const at = options.target?.clone() ?? anchor;
    const from = this.camera.getWorldPosition(new THREE.Vector3());
    const dist = from.distanceTo(at);
    if (dist < (options.segmentOnly ? 1e-6 : 0.5)) return "none";
    // POI geometry stops short of its anchor; identity probes the full camera-to-name segment.
    const margin = options.segmentOnly ? 0 : 0.3;
    const to = at.lerp(from, margin / dist);
    const ray = new THREE.Ray(from, to.clone().sub(from).normalize());
    let far = dist - margin;
    const entry = new THREE.Vector3();
    const toLocal = new THREE.Matrix4();
    const instance = new THREE.Matrix4();
    const a = new THREE.Vector3();
    const d = new THREE.Vector3();
    const p0 = new THREE.Vector3();
    const p1 = new THREE.Vector3();
    /** Puts the part t0..t1 of the segment into the space `m` maps world points to, as a (start) and d (direction). */
    const segmentIn = (m: THREE.Matrix4, t0 = 0, t1 = 1) => {
      a.copy(p0.lerpVectors(from, to, t0)).applyMatrix4(m);
      d.copy(p1.lerpVectors(from, to, t1)).applyMatrix4(m).sub(a);
    };
    // Sign materials the follow camera cuts open (cameraCut) only block where they are still drawn.
    const whole: [number, number][] = [[0, 1]];
    let drawn = this.cameraCut.drawnSpans(from, to);
    const blocks = (proxy: boolean, bvh: TriangleBvh, parts: MeshPart[], m: THREE.Matrix4, mirrored = false) =>
      parts.some((p) => (proxy || blocksView(p.material)) && (proxy || !this.cameraCut.cuts(p.material) ? whole : drawn).some(([t0, t1]) => {
        segmentIn(m, t0, t1);
        return bvh.anyHit(a.x, a.y, a.z, d.x, d.y, d.z, proxy ? "both" : cullOf(p.material, mirrored), p.start, p.count);
      }));
    for (let pass = 0; pass < 2; pass++) {
      if (pass === 1 && this.signMeshes.size === 0) break;
      if (pass === 1) {
        // POI signs include the backdrop; identity signs stop exactly at the name.
        far = dist + (options.segmentOnly ? 0 : SIGN_BACKDROP_M);
        to.copy(from).addScaledVector(ray.direction, far);
        drawn = this.cameraCut.drawnSpans(from, to);
      }
      for (const o of this.occluders) {
        if (o.depato && !options.depato) continue;
        if (options.ignore?.some((root) => withinObject(o.mesh, root))) continue;
        if (this.signMeshes.has(o.mesh) !== (pass === 1)) continue;
        // World-box prefilter: skip meshes the segment does not reach.
        if (!o.box.containsPoint(from) && !(ray.intersectBox(o.box, entry) && entry.distanceTo(from) <= far)) continue;
        // Proxies always count, as for the walker (they need not hang under the station root); visual meshes only
        // while drawn under this scene.
        const proxy = !options.visualOnly && this.proxies.has(o.mesh);
        if (deforming(o.mesh) || (!proxy && (!inScene(o.mesh, this.scene) || !meshDrawn(o.mesh, this.camera)))) continue;
        const inst = o.mesh as THREE.InstancedMesh;
        if (o.mesh.geometry !== o.geometry || (inst.isInstancedMesh && !o.instanceBoxes)) continue;
        // No tree is ever built mid-frame (see bvhCache).
        const bvh = currentBvh(o.geometry);
        if (!bvh) continue;
        const parts = meshParts(o.mesh);
        if (hasClippedPortals(o.mesh)) {
          const raycaster = new THREE.Raycaster(from, ray.direction, 0, far);
          const visibleHit = castCamera(raycaster, [o.mesh], proxy ? new Set([o.mesh]) : new Set()).some(hit => {
            const part = parts.find(p => hit.faceIndex !== undefined && hit.faceIndex !== null && hit.faceIndex * 3 >= p.start && hit.faceIndex * 3 < p.start + p.count);
            if (!part || (!proxy && !blocksView(part.material))) return false;
            const spans = proxy || !this.cameraCut.cuts(part.material) ? whole : drawn;
            return spans.some(([t0, t1]) => hit.distance >= t0 * far && hit.distance <= t1 * far);
          });
          if (visibleHit) return pass === 0 ? "geometry" : "sign";
          continue;
        }
        toLocal.copy(o.mesh.matrixWorld).invert();
        segmentIn(toLocal);
        if (!inst.isInstancedMesh) {
          if (blocks(proxy, bvh, parts, toLocal)) return pass === 0 ? "geometry" : "sign";
          continue;
        }
        // Per-instance mesh-space bounds first: only instances the segment reaches pay for a BVH query.
        const boxes = o.instanceBoxes!;
        const n = Math.min(inst.count, boxes.length / 6);
        const ax = a.x, ay = a.y, az = a.z, dx = d.x, dy = d.y, dz = d.z;
        for (let i = 0; i < n; i++) {
          if (!segmentHitsBox(ax, ay, az, dx, dy, dz, boxes, i * 6)) continue;
          inst.getMatrixAt(i, instance);
          // The renderer offsets a mirrored matrixWorld (gl.frontFace) but not a mirrored instance matrix,
          // whose local back faces are then drawn as front faces.
          const mirrored = instance.determinant() < 0;
          if (blocks(proxy, bvh, parts, instance.invert().multiply(toLocal), mirrored)) return pass === 0 ? "geometry" : "sign";
        }
      }
    }
    return "none";
  }

  // ---- Guide ---------------------------------------------------------------------

  /**
   * Walk the polyline. `stopAtPoints` are polyline point indices where the guide must stop and pause (waits
   * for opening hours): it never moves past one before being resumed, including several at one spot.
   * `paceSpans` cap speed and carry connector modes for the stair lens (see guidePace.ts).
   */
  startGuide(polyline: PolylinePoint[], fromS = 0, stopAtPoints: readonly number[] = [], paceSpans: readonly PaceSpan[] = [], routeNodes: readonly string[] = [], destination: string | null = null, modeledEndDestination: string | null = null): void {
    const pts = polyline.map((p) => R(p.x, p.y, p.z));
    if (pts.length < 2) return;
    this.ensureAudio();
    this.setOpeningShot(null);
    const cum = cumulativeLengths(pts);
    const stops = stopAtPoints.map((point, index) => ({ s: cum[point] ?? 0, index })).filter((x) => x.s >= fromS).sort((a, b) => a.s - b.s || a.index - b.index);
    this.guide = { pts, cum, steps: polyline.map((p) => p.stepIndex), s: fromS, paused: false, stops, holding: false, spans: paceSpans, routeNodes, modeledEndDestination };
    // J5: only the first Shinjuku ride gets the authored axis shot in default mode.
    this.firstEscalatorStep = this.station?.key === "shinjuku" ? routeNodes.findIndex((id, i) =>
      id === "n:e4365ef27b14448eb770343c8a024f80" && routeNodes[i + 1] === "n:ea71c5f746934d0a934c43782d861da5") : -1;
    this.guideAllStops = stops.slice();
    this.guideSigns = routeNodes.flatMap((id, index) => {
      const sign = this.stationScene?.root.getObjectByName(`sign:${id}`);
      const pointIndex = index === 0 ? 0 : polyline.findLastIndex((point) => point.stepIndex === index - 1);
      return sign && pointIndex >= 0 ? [{ s: cum[pointIndex]!, anchor: Object.assign(sign.getWorldPosition(new THREE.Vector3()), { halfWidthX: sign.userData.signHalfWidthX as number, halfWidthZ: sign.userData.signHalfWidthZ as number, halfHeight: sign.userData.signHalfHeight as number }) }] : [];
    });
    const first = samplePolyline(pts, this.guide.cum, fromS);
    this.pos.set(first.x, first.y, first.z);
    this.teleported = true;
    if (first.tx || first.tz) this.yaw = Math.atan2(-first.tx, -first.tz);
    this.guideYawRate = 0;
    this.lastAvatarPos.copy(this.pos);
    this.bodyYaw = this.yaw;
    this.setMode("guide");
    this.arrivalState = "waiting";
    this.arrivalRearm = false;
    this.arrivalDestination = destination;
    this.arrivalElapsed = 0;
    this.guideIdentityHoldS = this.frameInitialIdentity(this.yaw) ? IDENTITY_HOLD_S : 0;
  }

  /**
   * Jump the running guide to distance `s` (m) along its path as a teleport: stepGuide places the avatar there and the
   * follow camera snaps with it, as for any placement made while guiding. Pause state is kept. Stops numbered below
   * `firstStop` count as passed; the others (including one at `s`) apply, again if they were reached before.
   */
  seekGuide(s: number, firstStop = 0): void {
    this.guideIdentityHoldS = 0;
    const g = this.guide;
    if (!g) return;
    const total = g.cum[g.cum.length - 1]!;
    seekGuideState(g, this.guideAllStops, total, s, firstStop);
    if ((this.previewNext || this.look) && g.s < total && this.arrivalState !== "waiting") {
      this.arrivalRearm = true;
      if (this.arrivalState === "active") this.arrivalState = "ended";
    }
    const p = samplePolyline(g.pts, g.cum, g.s);
    this.pos.set(p.x, p.y, p.z);
    this.stationScene?.carryWalker?.(this.pos, 0, true);
    this.teleported = true;
    if (p.tx || p.tz) this.yaw = Math.atan2(-p.tx, -p.tz);
    this.guideYawRate = 0;
    this.lastAvatarPos.copy(this.pos);
    this.bodyYaw = this.yaw;
  }

  setGuidePaused(paused: boolean): void {
    if (!this.guide) return;
    this.guide.paused = paused;
    if (!paused) this.guide.holding = false;
  }

  get guidePaused(): boolean {
    return this.guide?.paused ?? false;
  }

  setGuideTier(id: GuideTierId): void {
    this.tier = id;
  }

  setReducedMotion(on: boolean): void {
    this.reducedMotion = on;
    this.orbit.enableDamping = !on;
  }

  /** The user's guide speed tier, so a re-rendered HUD shows the real state. */
  get guideTier(): GuideTierId {
    return this.tier;
  }

  stopGuide(): void {
    this.guideIdentityHoldS = 0;
    this.arrivalState = "ended";
    this.arrivalRearm = false;
    this.arrivalElapsed = 0;
    this.arrivalDestination = null;
    this.guide = null;
    if (this.mode === "guide") this.setMode("walk");
  }

  /** Fly the overview camera to a polyline index range (instruction preview). */
  focusPoints(polyline: PolylinePoint[]): void {
    if (polyline.length === 0) return;
    const box = new THREE.Box3();
    for (const p of polyline) box.expandByPoint(R(p.x, p.y, p.z));
    box.expandByScalar(6);
    this.frameAll(box);
  }

  // ---- Loop ----------------------------------------------------------------------

  private resize(): void {
    const w = this.host.clientWidth || 1;
    const h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.labels.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.composer?.setSize(w, h);
    this.viewSize.w = w;
    this.viewSize.h = h;
    this.declutterDirty = true;
    if (this.mode === "overview") this.fitOverview();
    // A new aspect brings other labels on screen without the camera moving.
    this.labelSweep.invalidate(this.poiLabels.length);
  }

  /**
   * Deterministic stepping for automation: hold `keys` for `seconds` at a fixed 60 Hz timestep,
   * then render once. Independent of requestAnimationFrame (works in hidden/background tabs).
   */
  simulate(seconds: number, keys: string[] = []): { x: number; y: number; z: number } {
    this.input.virtualKeys.clear();
    for (const k of keys) this.input.virtualKeys.add(k);
    const steps = Math.round(seconds * 60);
    const t0 = this.timer.getElapsed();
    for (let i = 0; i < steps; i++) this.step(1 / 60, t0 + i / 60);
    this.input.virtualKeys.clear();
    this.render(1 / 60);
    return this.avatarEnu;
  }

  /**
   * Walk renderer-space points (x/z, optional y in metres) in the explorer world frame, through normal walk input.
   * A point is reached when its horizontal distance is within 0.05 m and, if it carries `y`, the feet are within 0.6 m of it vertically.
   * stuck: no waypoint advanced and under 0.1 m of 3D displacement over the last second. timedOut: maxSeconds ran out while still moving.
   */
  walkPath(
    points: { x: number; z: number; y?: number }[],
    opts: { speed?: "walk" | "run"; dt?: number; maxSeconds?: number; onStep?: (i: number) => void } = {},
  ): { done: boolean; stuck: boolean; timedOut: boolean; steps: number } {
    if (this.mode !== "walk") return { done: false, stuck: false, timedOut: false, steps: 0 };
    const dt = opts.dt ?? 1 / 60;
    const maxSeconds = opts.maxSeconds ?? 60;
    if (!(dt > 0) || !Number.isFinite(dt) || !(maxSeconds >= 0) || !Number.isFinite(maxSeconds)) {
      throw new RangeError("walkPath dt must be positive and maxSeconds must be non-negative");
    }
    if (points.length === 0) return { done: true, stuck: false, timedOut: false, steps: 0 };
    this.input.virtualKeys.clear();
    // Reach the turn before steering to the next leg; early advancement cuts into stairwell corners.
    const reached = (p: { x: number; z: number; y?: number }): boolean =>
      Math.hypot(p.x - this.pos.x, p.z - this.pos.z) <= 0.05 && (p.y === undefined || Math.abs(this.pos.y - p.y) <= 0.6);
    const checkpointPos = this.pos.clone();
    let point = 0;
    let steps = 0;
    let elapsed = 0;
    let checkpointT = 0;
    let done = false;
    let stuck = false;
    let timedOut = false;
    const maxSteps = Math.floor(maxSeconds / dt + 1e-9);
    const t0 = this.timer.getElapsed();
    // Moves past every waypoint already reached; true once the last one is reached.
    const advance = (): boolean => {
      while (reached(points[point]!)) {
        if (point === points.length - 1) return true;
        point++;
        checkpointT = elapsed;
        checkpointPos.copy(this.pos);
      }
      return false;
    };
    try {
      for (;;) {
        if (advance()) { done = true; break; }
        if (elapsed - checkpointT >= 1 - 1e-9) {
          if (this.pos.distanceTo(checkpointPos) < 0.1) { stuck = true; break; }
          checkpointT = elapsed;
          checkpointPos.copy(this.pos);
        }
        if (steps >= maxSteps) { timedOut = true; break; }
        const target = points[point]!;
        const dx = target.x - this.pos.x;
        const dz = target.z - this.pos.z;
        this.yaw = Math.atan2(-dx, -dz);
        this.input.virtualKeys.add("KeyW");
        if (opts.speed === "run") this.input.virtualKeys.add("ShiftLeft");
        this.step(dt, t0 + elapsed);
        steps++;
        elapsed += dt;
        opts.onStep?.(steps - 1);
      }
    } finally {
      this.input.virtualKeys.clear();
    }
    this.render(dt);
    return { done, stuck, timedOut, steps };
  }

  /**
   * QA sign clearance around the camera, by box distance (not a frustum test). Counts camera blockers and cuttable sign boxes
   * within radiusM horizontally whose top reaches 0.3 m below the camera or higher (hanging signs; floor props are ignored).
   * gapM = box bottom minus camera Y (positive means above the camera). inside = camera within the box grown by near plane + 0.05 m.
   */
  signClearance(radiusM = 6): { nearest: { name: string; gapM: number } | null; inside: boolean; count: number } {
    this.qaSignCount = 0;
    this.qaSignInside = false;
    this.qaSignNearestName = "";
    this.qaSignNearestGap = Infinity;
    const camera = this.camera.position;
    for (const mesh of this.blockerTargets) this.measureSignClearance(mesh, camera, radiusM);
    for (const mesh of this.signMeshes) if (!this.blockerTargets.has(mesh)) this.measureSignClearance(mesh, camera, radiusM);
    return {
      nearest: this.qaSignCount ? { name: this.qaSignNearestName, gapM: this.qaSignNearestGap } : null,
      inside: this.qaSignInside,
      count: this.qaSignCount,
    };
  }

  private measureSignClearance(mesh: THREE.Object3D, camera: THREE.Vector3, radiusM: number): void {
    this.qaSignBounds.setFromObject(mesh);
    const dx = Math.max(this.qaSignBounds.min.x - camera.x, 0, camera.x - this.qaSignBounds.max.x);
    const dz = Math.max(this.qaSignBounds.min.z - camera.z, 0, camera.z - this.qaSignBounds.max.z);
    // Only boxes reaching into the band the near plane can touch when pitched down are clearance; floor-standing props are not.
    if (Math.hypot(dx, dz) > radiusM || this.qaSignBounds.max.y <= camera.y - 0.3) return;
    this.qaSignCount++;
    if (!this.qaSignInside) {
      this.qaSignInside = this.qaSignExpanded.copy(this.qaSignBounds).expandByScalar(this.camera.near + 0.05).containsPoint(camera);
    }
    const gapM = this.qaSignBounds.min.y - camera.y;
    if (gapM < this.qaSignNearestGap) {
      this.qaSignNearestName = mesh.name;
      this.qaSignNearestGap = gapM;
    }
  }

  private readonly animate = (): void => {
    // Keep the phone opening view from queuing draws faster than WebGL can present them.
    const limitOpening = this.quality === "low" && this.coldOpenStreet && this.openingState === "active";
    const gl = this.gl;
    if (this.openingFrameFence) {
      if (limitOpening && gl.clientWaitSync(this.openingFrameFence, 0, 0) === gl.TIMEOUT_EXPIRED) return;
      gl.deleteSync(this.openingFrameFence);
      this.openingFrameFence = null;
    }
    this.frame();
    if (limitOpening) this.openingFrameFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  };

  private frame(): void {
    if (this.disposed) return;
    this.timer.update();
    const dt = Math.min(0.05, this.timer.getDelta());
    this.step(dt, this.timer.getElapsed());
    this.render(dt);
    if (!this.coldOpenStreet) this.startPlayablePresentation();
  }

  startPlayablePresentation(): void {
    const station = this.stationScene;
    if (!station || this.phase !== "ready") return;
    if (this.stationAudioDeferred) {
      this.stationAudioDeferred = false;
      this.startStationAudio();
    }
    if (station.startPlayablePresentation && this.mode !== "overview") {
      const start = station.startPlayablePresentation;
      station.startPlayablePresentation = undefined;
      start();
    }
  }

  private render(dt: number): void {
    if (this.openingState === "active") {
      for (const g of this.routeGroup.children) if (g.userData.routeMarker) g.visible = false;
    }
    if (this.requestedLook) this.updateLevelGrade();
    if (this.look && this.openingOrigin === "poi:exit:1") {
      const ribbon = this.routeGroup.getObjectByName("route-ribbon");
      if (ribbon) ribbon.visible = this.mode !== "overview" && this.openingState !== "active" && !this.openingRelease;
    }
    if (this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
    this.updateLabels(dt);
    this.labels.render(this.scene, this.camera);
  }

  private updateMinimapYield(t: number): void {
    const map = this.minimapEl;
    if (!map || this.mode === "overview" || map.hidden || map.getClientRects().length === 0) return;
    if (this.catVerbPhone.matches && this.catPose?.kind === "swat" && this.catPose.seconds >= 0.78) {
      map.dataset.yield = "swat";
      return;
    }
    const mapRect = map.getBoundingClientRect();
    const canvasRect = this.renderer.domElement.getBoundingClientRect();
    for (let i = 0; i < this.minimapSigns.length; i++) {
      const { mesh, corners, face } = this.minimapSigns[i]!;
      const rect = this.minimapSignRects[i]!;
      rect.behind = true;
      let visible = true;
      for (let object: THREE.Object3D | null = mesh; object; object = object.parent) {
        if (!object.visible) { visible = false; break; }
      }
      if (!visible) continue;
      const material = (mesh as THREE.Mesh).material;
      let fullyCut = true;
      if (Array.isArray(material)) {
        for (const m of material) if (!this.cameraCut.cuts(m)) { fullyCut = false; break; }
      } else fullyCut = this.cameraCut.cuts(material);
      const viewZ = face.viewZ as number[];
      for (let j = 0; j < 4; j++) {
        const point = this.minimapSignPoint.copy(corners[j]!).applyMatrix4(this.camera.matrixWorldInverse);
        viewZ[j] = point.z;
        if (fullyCut && !insideCameraCut(point, this.cameraCut.uniforms.gtekiCutEnd.value, this.cameraCut.uniforms.gtekiCutRadii.value)) fullyCut = false;
      }
      if (fullyCut) continue;
      face.near = this.camera.near;
      if (!faceEligible(face)) continue;
      rect.distance = this.minimapSignDirection.subVectors(face.centre as THREE.Vector3, this.camera.position).length();
      rect.left = rect.top = Infinity;
      rect.right = rect.bottom = -Infinity;
      for (let j = 0; j < 4; j++) {
        const point = this.minimapSignPoint.copy(corners[j]!).project(this.camera);
        const x = canvasRect.left + (point.x + 1) * canvasRect.width / 2;
        const y = canvasRect.top + (1 - point.y) * canvasRect.height / 2;
        const screen = this.minimapQuadScreen[j < 2 ? j : 5 - j]!;
        screen.x = x; screen.y = y;
        rect.left = Math.min(rect.left, x); rect.right = Math.max(rect.right, x);
        rect.top = Math.min(rect.top, y); rect.bottom = Math.max(rect.bottom, y);
      }
      if (rect.left >= mapRect.right || rect.right <= mapRect.left || rect.top >= mapRect.bottom || rect.bottom <= mapRect.top) continue;
      // Sample the clipped sign over the minimap, mapped back onto the sign face.
      const n = overlapSamples(this.minimapQuadScreen, mapRect, this.minimapScreenSamples);
      let count = 0;
      for (let j = 0; j < n; j++) {
        const s = this.minimapScreenSamples[j]!;
        const dir = this.minimapSignDirection.set((s.x - canvasRect.left) / canvasRect.width * 2 - 1, 1 - (s.y - canvasRect.top) / canvasRect.height * 2, 0.5)
          .unproject(this.camera).sub(this.camera.position);
        if (rayOnQuad(this.camera.position, dir, corners[0]!, corners[1]!, corners[2]!, this.minimapSamples[count]!)) count++;
      }
      const oldNear = this.ray.near, oldFar = this.ray.far;
      this.minimapSampleSign = i;
      const clear = anySampleClear(count, this.minimapSampleBlocked);
      this.ray.near = oldNear; this.ray.far = oldFar;
      if (clear) rect.behind = false;
    }
    if (minimapYield(this.minimapSignRects, mapRect, t, this.minimapYieldState)) map.dataset.yield = "sign";
    else delete map.dataset.yield;
  }

  private step(dt: number, t: number): void {
    this.simT = t;
    if (this.arrivalBeaconTime !== null) {
      this.arrivalBeaconTime += dt;
      const fade = 1 - Math.max(0, Math.min(1, (this.arrivalBeaconTime - 2) / 0.5));
      const quiet = this.look;
      const hideBeacon = this.hideCatArrivalBeacon();
      for (const g of this.routeGroup.children) if (g.userData.routeMarker && !g.userData.routeStart) {
        const ring = g.userData.pulse as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
        ring.material.opacity = (quiet ? .26 : 0.4) * fade;
        (g.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = (quiet ? .14 : 0.28) * fade;
        g.visible = this.routeMarkersVisible && !this.routeQuiet && !hideBeacon && fade > 0;
      }
    }
    if (this.routeTexture && !this.reducedMotion) this.routeTexture.offset.x -= dt * 0.9;
    for (const g of this.routeGroup.children) {
      const ring = g.userData.pulse as THREE.Mesh | undefined;
      if (ring) ring.scale.setScalar(this.reducedMotion || (this.arrivalBeaconTime !== null && !g.userData.routeStart) ? 1 : 1 + 0.25 * Math.sin(t * 3));
    }
    if (this.phase === "ready" && this.mode !== "overview") this.stationScene?.approach?.(this.pos);
    // The camera still holds last frame's pose here (fine for distance culling; see the scene hook contract).
    this.stationScene?.update?.(dt, t, this.camera);
    // Overview looks down on the underground model: Shinjuku's street surface layer (shown from any camera at
    // or above street level) would cover it with buildings and haze. The layer re-checks its own visibility on
    // every render pass, so veto it through its suppressed flag rather than setting visible once.
    if (this.stationScene) {
      if (this.surfaceLayer?.scene !== this.stationScene) {
        this.surfaceLayer = { scene: this.stationScene, obj: this.stationScene.root.getObjectByName("surface-render-only") };
      }
      const surface = this.surfaceLayer.obj;
      if (surface) {
        surface.userData.suppressed = this.mode === "overview";
        if (surface.userData.suppressed) surface.visible = false;
      }
    }

    if (this.mode === "overview") this.orbit.update();
    else if (this.exitWarmupGeneration !== this.loadGeneration) {
      if (this.mode === "walk") this.stepWalk(dt);
      else this.stepGuide(dt);
    }
    if (this.mode !== "walk") this.publishInteraction(this.interactionController.update(dt, { position: this.pos, moving: false, mode: this.mode }));
    this.updateGreyboxLegend();
    if (this.previewNext) {
      const guide = this.mode === "guide" && this.guide;
      const fade = guide && this.catAvatar && !this.firstPerson && guideStairCamera(guide.s, guide.spans, 0);
      this.routeStairCat.set(this.pos.x, this.pos.y, this.pos.z, fade ? 1 : 0);
    }

    if (this.mode !== "overview") {
      this.placeCamera(dt, this.teleported);
      // A teleport re-probes at once and snaps the backdrop to its target (no daylight carried underground).
      const snap = this.teleported;
      const zoneSnap = this.zoneSnap;
      this.teleported = false;
      this.zoneSnap = false;
      if (snap) this.streetProbe.at.set(Infinity, 0, 0);
      this.updateStreetProbe(dt);
      this.classify(snap || zoneSnap);
      if (!this.look) this.street.update(this.scene, this.camera, this.pos, backdropOutdoors(this.streetProbe.outdoors, this.zone), dt, this.streetProbe.level, snap);
      this.updateZone(dt, snap || zoneSnap);
    }
    // Signs between the follow camera and the avatar (or inside its near distance) are cut, never collided with.
    this.camera.updateMatrixWorld();
    const cutY = this.catAvatar && !this.firstPerson ? FOLLOW_CAT.pivotY : EYE;
    this.cameraCut.update(this.camera, this.pos.clone().add(new THREE.Vector3(0, cutY, 0)), this.mode !== "overview");
    this.updateMinimapYield(t);
    const motion = avatarMotion(this.lastAvatarPos, this.pos, dt, this.bodyYaw, this.yaw, this.catAvatar ? CAT_TURN_RATE : undefined);
    const previousYaw = this.bodyYaw;
    this.bodyYaw = motion.yaw;
    this.lastAvatarPos.copy(this.pos);
    this.stepCatTap();
    if (this.catAvatar) this.avatarRig?.setTurnLead?.(this.mode !== "overview" && motion.speed > 0 && dt > 0 ? angleDelta(previousYaw, motion.yaw) / (dt * CAT_TURN_RATE) : 0);
    if (this.catAvatar) this.avatarRig?.setLookPitch?.(this.mode === "overview" ? 0 : this.pitch);
    this.stepPaws(dt, motion.speed);
    this.avatar.position.copy(this.pos);
    this.avatar.rotation.set(0, this.bodyYaw, 0);
    if (this.catVerbBar) this.stepCatVerbs(dt, motion.speed);
    this.avatarRig?.update(dt, this.mode === "overview" || this.catRidingEscalator() ? 0 : motion.speed);
    const bar = this.catVerbBar;
    if (bar && !bar.hidden && !this.catVerbPhone.matches && this.mode === "walk") {
      const cat = this.catScreenBox();
      const controls = bar.getBoundingClientRect();
      const overlaps = !!cat && cat.left < controls.right && cat.right > controls.left && cat.top < controls.bottom && cat.bottom > controls.top;
      bar.classList.toggle("cat-verbs-covered", overlaps);
    }
    if (this.catAvatar && this.avatarRig) {
      // Escalator steps are level, so a rider stays level however fast it climbs.
      this.catBodyPitch = stepCatBodyPitch(this.catBodyPitch, this.slope.velocity, this.mode === "overview" || this.catRidingEscalator() ? 0 : motion.speed, dt);
      this.avatarRig.root.rotation.x = this.catBodyPitch;
    }
    const state = this.interactionController.state;
    if (state.phase === "active" && state.nearId) {
      const target = this.interactionVisuals?.get(state.nearId);
      if (target) this.avatar.rotation.y = Math.atan2(this.pos.x - target.position.x, this.pos.z - target.position.z);
    }
    if (this.pawShadows.length && this.avatarRig) {
      placePawShadows(this.pawShadows, this.avatarRig.root, this.avatar, this.pos.y);
    }
    const shadow = this.avatarMarker?.[0];
    if (this.previewNext && this.catAvatar && shadow && this.mode !== "overview") {
      const radius = 0.3;
      let fade = this.catRidingEscalator() ? 0 : 1;
      if (fade) {
        // A connector's route leg can include flat landings. Sample the blob's footprint.
        const { x, y, z } = this.pos;
        for (const [dx, dz] of [[radius, 0], [-radius, 0], [0, radius], [0, -radius]] as const) {
          const ground = this.groundAt(x + dx, y + 0.25, z + dz, 0.5);
          fade = Math.min(fade, ground === null ? 0 : 1 - THREE.MathUtils.smoothstep(Math.abs(ground - y), 0.04, 0.1));
          if (fade === 0) break;
        }
      }
      shadow.material.opacity = (this.look ? 0.82 : 0.28) * fade;
    }
    this.updateShadows();
  }

  interactableInfo() {
    const specs = this.stationScene?.interactables ?? [];
    // `visual` stays the first spec's object for the shop spec; `visuals` is every reaction by id.
    return { specs, visual: specs[0] ? this.interactionVisuals?.get(specs[0].id) : undefined, visuals: this.interactionVisuals, props: this.wallProps };
  }

  get interaction(): InteractionState { return this.interactionController.state; }

  interact(): void {
    const near = this.interactionController.state.nearId;
    const lift = this.stationScene?.interactables?.find(spec => spec.id === near)?.lift;
    if (lift) {
      const { x, y, z } = lift.arrival;
      this.pos.set(x, y, z);
      this.lastAvatarPos.copy(this.pos);
      this.yaw = this.bodyYaw = 0;
      this.pitch = 0;
      this.camDistance = Math.min(this.camDistance, this.previewNext && this.catAvatar ? CAT_SCALE.distance : FOLLOW_CAT_NEXT.distance);
      this.teleported = true;
      this.publishInteraction(this.interactionController.update(0, { position: this.pos, moving: false, mode: this.mode }));
      return;
    }
    const state = this.interactionController.start();
    this.publishInteraction(state);
    // Near a usable interactable the interaction wins; anywhere else E meows.
    if (this.catAvatar && state.phase !== "active") this.meow();
  }

  private catRidingEscalator(): boolean {
    return this.catAvatar && this.mode === "guide" && this.guide !== null && guideOnEscalator(this.guide.s, this.guide.spans);
  }

  private buildCatVerbBar(): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "cat-verbs";
    bar.hidden = true;
    for (const [verb, key, en, ja, shortEn, shortJa] of [
      ["meow", "M", "Meow", "鳴く", "Meow", "鳴く"],
      ["sit", "G", "Sit / groom", "座る・毛づくろい", "Groom", "座る"],
      ["rub", "R", "Rub / sniff", "すり寄る・嗅ぐ", "Rub", "こする"],
      ["swat", "F", "Swat", "猫パンチ", "Swat", "パンチ"],
    ] as const) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.verb = verb;
      button.setAttribute("aria-keyshortcuts", key);
      button.title = key;
      for (const [lang, text, short] of [["en", en, shortEn], ["ja", ja, shortJa]] as const) {
        const label = document.createElement("span");
        label.lang = lang;
        label.textContent = text;
        const compactLabel = document.createElement("span");
        compactLabel.className = "cat-verb-short";
        compactLabel.lang = lang;
        compactLabel.textContent = short;
        compactLabel.setAttribute("aria-hidden", "true");
        button.append(label, compactLabel);
      }
      if (verb === "swat") {
        this.swatButton = button;
        button.hidden = true;
      }
      button.addEventListener("click", () => verb === "swat" ? this.swat() : this.catVerb(verb));
      bar.append(button);
    }
    this.host.append(bar);
    return bar;
  }

  private catVerbsActive(): boolean {
    return this.previewNext && this.catAvatar && this.station?.key === "shinjuku" &&
      this.phase === "ready" && this.mode !== "overview" && this.openingState !== "active" && !this.catRidingEscalator();
  }

  private catVerb(verb: "meow" | "sit" | "rub"): void {
    if (!this.catVerbsActive()) return;
    this.catStillSeconds = 0;
    const toward = verb === "sit" ? undefined : this.stationScene?.reactToCat?.(verb, this.pos) ?? undefined;
    const kind = verb === "rub" && !toward ? "sniff" : verb;
    const pose: NonNullable<Explorer["catPose"]> = { kind, seconds: 0, toward };
    this.catPose = pose;
    if (kind === "rub" && toward) {
      const dx = toward.x - this.pos.x, dz = toward.z - this.pos.z;
      const yaw = Math.atan2(-dz, dx) + Math.PI;
      const rubSide = (heading: number, side: number) => ({
        yaw: heading, side,
        shin: toward.clone().addScaledVector(new THREE.Vector3(Math.sin(heading), 0, Math.cos(heading)), 0.095),
        inPlace: false,
      });
      const usual = rubSide(yaw, -1);
      const opposite = rubSide(yaw + Math.PI, 1);
      const clear = (rub: typeof usual) => [0.42, 0.82, 1.2, 1.6, 1.98].every((seconds) =>
        this.catRubClear(this.catRubFrame(rub.yaw, rub.side, rub.shin, seconds).target));
      pose.rub = clear(usual) ? usual : clear(opposite) ? opposite : { ...usual, inPlace: true };
    }
    if (kind === "meow") {
      if (this.catMeowSound && this.ensureAudio()) this.catMeowSound(this.audio!.context, this.audio!.master);
      return;
    }
    if (this.ensureAudio()) playCatGesture(this.audio!.context, this.audio!.master, kind);
  }

  private swat(): void {
    if (!this.catVerbsActive()) return;
    const station = this.stationScene;
    if (!station?.swatTarget) return;
    const target = station.swatTarget(this.pos);
    if (!target) return;
    this.catStillSeconds = 0;
    const audio = this.ensureAudio() ? this.audio! : null;
    const swat = station.startSwat!(this.pos, audio ? { context: audio.context, destination: audio.master } : undefined);
    this.catPose = { kind: "swat", seconds: 0, toward: target, swat };
  }

  private stepCatVerbs(dt: number, speed: number): void {
    const bar = this.catVerbBar!;
    bar.hidden = !this.catVerbsActive();
    this.swatButton!.hidden = bar.hidden || !this.stationScene?.swatTarget?.(this.pos);
    bar.classList.toggle("cat-verbs-shot", !bar.hidden && this.catPose !== null && this.catPose.kind !== "idle" && this.catPose.kind !== "swat");
    if (bar.hidden) {
      this.catStillSeconds = 0;
      this.catPose = null;
      this.avatarRig?.setCatPose?.(null, 0);
      return;
    }
    const motion = this.input.move();
    if (speed > 0.05 || motion.x || motion.y) this.catStillSeconds = 0;
    else this.catStillSeconds += dt;
    if (this.catPose?.kind === "idle" && this.catStillSeconds < 5) this.catPose = null;
    if (this.catPose && this.catPose.kind !== "idle" && this.catPose.seconds >= CAT_VERB_SECONDS) this.catPose = null;
    if (!this.catPose && this.catStillSeconds >= 5) this.catPose = { kind: "idle", seconds: 0 };
    const pose = this.catPose;
    if (pose) pose.seconds += dt;
    const pawWeight = pose?.swat?.(this.avatar, this.pos, pose.seconds);
    this.avatarRig?.setCatPose?.(pose?.kind ?? null, pose?.seconds ?? 0, pose?.rub?.side,
      pose?.kind === "swat" ? pose.toward : undefined, pawWeight);
    if (pose?.rub) {
      const { seconds, rub: { yaw, side, shin, inPlace } } = pose;
      const { target, blend, heading: arcHeading } = this.catRubFrame(yaw, side, shin, seconds);
      let heading = arcHeading;
      if (!inPlace && this.catRubClear(target)) {
        this.avatar.position.copy(target);
      } else {
        // Turn the cheek toward the shin while keeping the paws at the walk position.
        heading = Math.atan2(shin.x - this.pos.x, shin.z - this.pos.z) + side * 0.46;
      }
      this.avatar.rotation.y = this.bodyYaw + angleDelta(this.bodyYaw, heading) * blend;
    }
    this.catScreen.copy(this.avatar.position);
    this.catScreen.y += 0.2;
    this.catScreen.project(this.camera);
    if ((!pose || pose.kind === "idle") && Math.abs(this.catScreen.x) > 0.15 && !this.catVerbPhone.matches && this.mode === "walk") {
      bar.classList.toggle("cat-verbs-left", this.catScreen.x > 0);
    }
  }

  private catRubFrame(yaw: number, side: number, shin: THREE.Vector3, seconds: number) {
    const blend = THREE.MathUtils.smoothstep(seconds, 0, 0.42) * (1 - THREE.MathUtils.smoothstep(seconds, 2.24, 2.65));
    const arc = THREE.MathUtils.smoothstep(seconds, 0.82, 1.98);
    // Hold the cheek against one shin, then slide the flank around that same leg.
    const heading = yaw - side * arc * 0.90;
    const along = THREE.MathUtils.lerp(-0.23, 0.08, arc);
    const clearance = side * THREE.MathUtils.lerp(0.20, 0.16, THREE.MathUtils.smoothstep(seconds, 0.42, 0.76));
    const target = this.pos.clone();
    target.x = THREE.MathUtils.lerp(this.pos.x, shin.x - Math.sin(heading) * along - Math.cos(heading) * clearance, blend);
    target.z = THREE.MathUtils.lerp(this.pos.z, shin.z - Math.cos(heading) * along + Math.sin(heading) * clearance, blend);
    return { target, blend, heading };
  }

  private catRubClear(target: THREE.Vector3): boolean {
    // Sample the path as well as the endpoint so a lean cannot cross a thin model wall.
    const samples = Math.ceil(this.pos.distanceTo(target) / RADIUS);
    for (let i = 1; i <= samples; i++) {
      const x = THREE.MathUtils.lerp(this.pos.x, target.x, i / samples);
      const z = THREE.MathUtils.lerp(this.pos.z, target.z, i / samples);
      const clear = resolveWalls(x, z, RADIUS, this.pos.y, WALKER_BODY.bodyTopM, this.walls);
      if (clear.x !== x || clear.z !== z) return false;
    }
    return !this.blockedByColliders(this.pos, target);
  }

  /**
   * The cat's paw taps, one at most per frame, on the surface underfoot. Silent until a gesture has
   * unlocked the audio context; the human avatar has no step sounds.
   */
  private stepPaws(dt: number, speed: number): void {
    if (!this.catAvatar || this.mode === "overview" || this.catRidingEscalator() || this.audio?.context.state !== "running") return;
    const { carriedM, steps } = advancePaws(this.pawCarriedM, speed * dt);
    this.pawCarriedM = carriedM;
    if (steps < 1) return;
    const onStairs = this.mode === "guide" && this.guide !== null && guideOnStairs(this.guide.s, this.guide.spans);
    playPawStep(this.audio.context, this.audio.master, pawSurface(this.zone, onStairs));
  }

  /** Start the cat's meow overlay, with its synth when the station audio work has supplied one. */
  private meow(): void {
    const nextShinjuku = this.previewNext && this.station?.key === "shinjuku";
    if (nextShinjuku) {
      this.catVerb("meow");
      return;
    }
    if (!this.avatarRig?.meow?.()) return;
    if (this.catMeowSound && this.ensureAudio()) this.catMeowSound(this.audio!.context, this.audio!.master);
  }

  /** A still tap on the projected cat starts the meow; drags, stick pushes and other modes never do. */
  private stepCatTap(): void {
    const tap = this.input.consumeTap();
    if (!tap || !this.catAvatar || this.mode !== "walk") return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const at = this.pos.clone().add(new THREE.Vector3(0, 0.15, 0)).project(this.camera);
    const cat = { x: rect.left + ((at.x + 1) * rect.width) / 2, y: rect.top + ((1 - at.y) * rect.height) / 2, behind: at.z > 1 };
    if (catTapHit(tap, cat)) this.meow();
  }

  private publishInteraction(state: InteractionState): void {
    const snapshot = JSON.stringify(state);
    if (snapshot !== this.interactionSnapshot) {
      this.interactionSnapshot = snapshot;
      this.events.onInteraction?.(state);
    }
    this.avatarRig?.setHold?.(state.phase === "active" && state.step !== "look" ? "sit" : null);
    for (const [id, visual] of this.interactionVisuals ?? []) {
      visual.visible = state.phase === "active" && id === state.nearId && (state.step === "react" || state.step === "give");
    }
  }

  private stepWalk(dt: number): void {
    if (this.stationScene?.carryWalker?.(this.pos, dt)) return;
    const look = this.input.consumeLook();
    const mv = this.input.move();
    if (this.openingState === "active" && (look.dx || look.dy || look.zoom || mv.x || mv.y)) {
      const direction = this.camera.getWorldDirection(new THREE.Vector3());
      this.yaw = Math.atan2(-direction.x, -direction.z);
      this.pitch = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1));
      this.setOpeningShot(null);
    }
    this.yaw -= look.dx * 0.0042;
    this.pitch = THREE.MathUtils.clamp(this.pitch - look.dy * 0.0032, LOOK_PITCH.min, LOOK_PITCH.max);
    this.camDistance = THREE.MathUtils.clamp(this.camDistance + look.zoom * 0.004, this.previewNext && this.catAvatar ? 0.8 : 1.8, 9);
    const moving = (mv.x !== 0 || mv.y !== 0) && (!this.catPose || this.catPose.kind === "idle");
    if (moving && !this.moving) this.events?.onWalkStart?.();
    this.moving = moving;
    this.publishInteraction(this.interactionController.update(dt, { position: this.pos, moving, mode: this.mode }));
    if (!moving) return;
    const speed = mv.run ? RUN : WALK;
    // Camera-relative: forward = -Z rotated by yaw.
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    const step = speed * dt;
    const nx = this.pos.x + (fx * mv.y + rx * mv.x) * step;
    const nz = this.pos.z + (fz * mv.y + rz * mv.x) * step;
    const pushed = resolveWalls(nx, nz, RADIUS, this.pos.y, WALKER_BODY.bodyTopM, this.walls);
    let target = new THREE.Vector3(pushed.x, this.pos.y, pushed.z);
    const block = this.blockedByColliders(this.pos, target);
    if (block) {
      // Slide along the surface that stopped the move rather than sticking to it.
      const slid = slideAlong(this.pos, target, block.normal);
      if (!slid) return;
      const along = resolveWalls(slid.x, slid.z, RADIUS, this.pos.y, WALKER_BODY.bodyTopM, this.walls);
      target = new THREE.Vector3(along.x, this.pos.y, along.z);
      if (this.blockedByColliders(this.pos, target)) return;
    }
    const ground = this.groundAt(target.x, this.pos.y + DEFAULT_GROUND.stepUp + 0.05, target.z, DEFAULT_GROUND.stepUp + DEFAULT_GROUND.stepDown + 0.1);
    if (!acceptGround(this.pos.y, ground)) return;
    this.pos.set(target.x, THREE.MathUtils.damp(this.pos.y, ground!, 18, dt), target.z);
  }

  private stepGuide(dt: number): void {
    const g = this.guide;
    if (!g) return;
    const look = this.input.consumeLook();
    const mv = this.input.move();
    const input = Boolean(look.dx || look.dy || look.zoom || mv.x || mv.y);
    const wasArrival = this.arrivalState === "active";
    this.arrivalState = arrivalShotState(this.arrivalState, this.previewNext, this.arrivalDestination, false, input);
    if (wasArrival && input) {
      this.guideYawRate = 0;
      const direction = this.camera.getWorldDirection(new THREE.Vector3());
      this.yaw = Math.atan2(-direction.x, -direction.z);
      this.pitch = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1));
      this.arrivalElapsed = 0;
      this.camDistance = THREE.MathUtils.clamp(this.camDistance + look.zoom * 0.004, this.previewNext && this.catAvatar ? 0.8 : 1.8, 9);
    }
    this.pitch = THREE.MathUtils.clamp(this.pitch - look.dy * 0.0032, LOOK_PITCH.min, LOOK_PITCH.max);
    if (input) this.guideIdentityHoldS = 0;
    if (mv.x !== 0 || mv.y !== 0) {
      // Taking the controls hands over to free walking at the current spot.
      this.guide = null;
      this.setMode("walk");
      return;
    }
    const total = g.cum[g.cum.length - 1]!;
    // Arrive at a stop, never beyond it, and wait there until resumed.
    const verbPlaying = this.catPose && this.catPose.kind !== "idle";
    const riding = this.catRidingEscalator();
    // Linger within paw reach so the player can choose Swat while the guide keeps moving.
    const swatPace = this.stationScene?.swatTarget?.(this.pos) && this.catVerbsActive() ? 0.012 : 1;
    const stopped = g.paused || verbPlaying ? null : advanceGuide(g, pacedDistance(g.s, dt * swatPace, this.tier, g.spans), total);
    if (this.previewNext && this.station?.key === "shinjuku" && this.audio?.context.state === "running") {
      const boarding = this.catRidingEscalator();
      if (boarding !== riding) playEscalatorAccent(this.audio.context, this.audio.master, boarding);
    }
    if (stopped !== null) g.paused = g.holding = true;
    const p = samplePolyline(g.pts, g.cum, g.s);
    this.pos.set(p.x, p.y, p.z);
    this.stationScene?.carryWalker?.(this.pos, dt, true);
    // During the hold the look follows the framed board instead of the route; the rest of the frame steers as usual.
    const holdDt = Math.min(dt, this.guideIdentityHoldS);
    const steeringDt = holdDt > 0 && this.trackGuideIdentity(p, holdDt) ? dt - holdDt : dt;
    this.guideIdentityHoldS = Math.max(0, this.guideIdentityHoldS - dt);
    if (this.previewNext && (p.tx || p.tz)) {
      const next = steerYaw(this.yaw, this.guideYawRate, Math.atan2(-p.tx, -p.tz), steeringDt);
      this.yaw = next.yaw;
      this.guideYawRate = next.rate;
    } else if (p.tx || p.tz) {
      const targetYaw = Math.atan2(-p.tx, -p.tz);
      this.yaw += angleDelta(this.yaw, targetYaw) * Math.min(1, steeringDt * 4);
    }
    if (look.dx) this.guideYawRate = 0;
    this.yaw -= look.dx * 0.0042;
    const previousArrival = this.arrivalState;
    this.arrivalState = arrivalShotState(this.arrivalState, this.previewNext || Boolean(this.look), this.arrivalDestination, g.s >= total && !g.holding, input);
    if (previousArrival !== "active" && this.arrivalState === "active") {
      this.arrivalStart = { yaw: this.yaw, pitch: this.pitch, distance: this.camDistance };
      this.arrivalElapsed = 0;
    }
    const stepIndex = g.steps[Math.min(g.steps.length - 1, p.segment + 1)] ?? -1;
    const nextLabelNode = stepIndex >= 0 ? g.routeNodes?.[stepIndex + 1] : undefined;
    if (g.nextLabelNode !== nextLabelNode) {
      g.nextLabelNode = nextLabelNode;
      this.declutterDirty = true;
    }
    this.events.onGuideProgress?.({ s: g.s, total, stepIndex, done: g.s >= total && !g.holding });
    if (stopped !== null) this.events.onGuideStop?.(stopped);
  }

  /**
   * Re-aim the guide look at the framed board for `dt` of hold, keeping the framed offset from its bearing. Ends the hold
   * (returns false) when the board is out of range, behind the walker, or would turn the look too far from the route.
   */
  private trackGuideIdentity(p: { tx: number; tz: number }, dt: number): boolean {
    const toward = this.identityToward.copy(this.guideIdentityCentre).sub(this.followHead());
    const bearingYaw = Math.atan2(-toward.x, -toward.z);
    const bearingPitch = Math.atan2(toward.y, Math.hypot(toward.x, toward.z));
    const targetYaw = bearingYaw + this.guideIdentityOffset.yaw;
    if (toward.length() > IDENTITY_RANGE_M || ((p.tx || p.tz) && this.routeTurnTooFar(p, bearingYaw, targetYaw))) {
      this.guideIdentityHoldS = 0;
      return false;
    }
    this.guideYawRate = 0;
    const k = this.reducedMotion ? 1 : Math.min(1, dt * 4);
    this.yaw += angleDelta(this.yaw, targetYaw) * k;
    this.pitch = THREE.MathUtils.clamp(this.pitch + (bearingPitch + this.guideIdentityOffset.pitch - this.pitch) * k, LOOK_PITCH.min, LOOK_PITCH.max);
    return true;
  }

  /** The board is behind the walker, or the tracked look is more than IDENTITY_TRACK_MAX_RAD from the route heading. */
  private routeTurnTooFar(p: { tx: number; tz: number }, bearingYaw: number, targetYaw: number): boolean {
    const routeYaw = Math.atan2(-p.tx, -p.tz);
    return Math.cos(bearingYaw - routeYaw) < 0 || Math.abs(angleDelta(routeYaw, targetYaw)) > IDENTITY_TRACK_MAX_RAD;
  }

  /**
   * Outdoors/level-ground probe for the street backdrop. Skipped entirely below street range; otherwise
   * refreshed when the walker has moved 0.25 m (raycasts are not free on large stations).
   */
  private updateStreetProbe(dt: number): void {
    const p = this.streetProbe;
    if (this.streetY === null || this.pos.y < this.streetY - STREET.maxBelowStreet || !this.skyTargets.length) {
      p.outdoors = false;
      p.level = false;
      p.at.set(Infinity, 0, 0);
      return;
    }
    // Every 0.25 m walked, plus once shortly after stopping, so the footing where the walker halts is used.
    // While the pavement shows, every step: stepping down off the top must hide it on the first tread.
    p.wait -= dt;
    const moved = p.at.distanceToSquared(this.pos);
    const due = moved >= 0.0625 || (moved > 1e-6 && (p.level || p.wait <= 0));
    if (!due) return;
    p.at.copy(this.pos);
    p.wait = 0.25;
    this.ray.set(this.probeOrigin.set(this.pos.x, this.pos.y + EYE, this.pos.z), this.probeUp);
    this.ray.far = STREET.skyClearance;
    p.outdoors = isOutdoors(this.pos.y, this.streetY, castAll(this.ray, this.skyTargets).length > 0);
    this.ray.set(this.probeOrigin.set(this.pos.x, this.pos.y + 0.4, this.pos.z), this.probeDown);
    this.ray.far = 1.2;
    const hit = castAll(this.ray, this.groundTargets)[0];
    const normalY = hit?.face
      ? this.probeNormal.copy(hit.face.normal).applyNormalMatrix(this.probeNormalMatrix.getNormalMatrix(hit.object.matrixWorld)).y
      : null;
    // Single-sided winding varies across source polygons: only the tilt matters.
    const footing = footingLevel(hit ? roleOf(hit.object) : null, normalY === null ? null : Math.abs(normalY), p.level);
    // The surface actually underfoot, not the walker's smoothed height, decides which tread this is.
    // The published street node remains an arrival point; stepping into its stair support/taper hides pavement.
    const stairEntry = hit?.object.userData.gtekiStairWalkSupport && !this.streetTops.some((top) => top.distanceToSquared(this.pos) < 1e-6);
    if (this.coldOpenStreet || this.coldOpenStreetEnding) {
      p.level = !stairEntry && atStreetTop(hit ? hit.point : this.pos, this.streetTops, footing);
      if (!this.coldOpenStreet && !p.level) this.coldOpenStreetEnding = false;
    } else {
      p.level = !stairEntry && footing && atStreetTop(hit ? hit.point : this.pos, this.streetTops, true);
    }
  }

  /** Move the lens toward `target`; the projection is rebuilt only while the FOV actually changes. */
  private setFov(target: number, snap: boolean, dt = 0): void {
    const next = snap || this.reducedMotion ? target : approachFov(this.camera.fov, target, dt);
    if (next === this.camera.fov) return;
    this.camera.fov = next;
    this.camera.updateProjectionMatrix();
  }

  private setCameraFocus(p: THREE.Vector3 | null, sign: (THREE.Vector3 & { halfWidthX: number; halfWidthZ: number; halfHeight: number }) | null = null): void {
    const avatar = this.catAvatar ? this.catWorldBox().getCenter(new THREE.Vector3()) : null;
    const changed = (a: THREE.Vector3 | null | undefined, b: THREE.Vector3 | null) =>
      a == null || b == null ? (a ?? null) !== b : a.distanceToSquared(b) > 0.05 * 0.05;
    const opening = this.openingState === "active" || (this.look != null && this.openingRelease !== null);
    if (!changed(this.cameraFocus, p) && !changed(this.cameraAvatar, avatar) && this.cameraSignFocus === sign && this.cameraOpeningHold === opening) return;
    this.cameraOpeningHold = opening;
    this.cameraFocus = p ? (this.cameraFocus ?? new THREE.Vector3()).copy(p) : null;
    this.cameraSignFocus = sign;
    this.cameraAvatar = avatar;
    this.stationScene?.setCameraFocus?.(this.cameraFocus, this.cameraSignFocus, opening ? { camera: this.camera, floorY: this.pos.y } : null, avatar);
  }

  private cameraFacingCatAnchor(padding = 0) {
    const box = this.catWorldBox();
    const anchor = this.catFocusAnchor;
    box.getCenter(anchor);
    const dx = anchor.x - this.camera.position.x, dz = anchor.z - this.camera.position.z;
    const radius = Math.hypot(box.max.x - box.min.x, box.max.z - box.min.z) / 2 + padding;
    const distance = Math.hypot(dx, dz);
    anchor.halfWidthX = -dz / distance * radius;
    anchor.halfWidthZ = dx / distance * radius;
    anchor.halfHeight = (box.max.y - box.min.y) / 2 + padding;
    return anchor;
  }

  private sweepCatCamera(position: THREE.Vector3): number {
    const pivot = this.followHead();
    const offset = position.clone().sub(pivot);
    const length = offset.length();
    if (length === 0) return 0;
    offset.divideScalar(length);
    this.ray.near = 0;
    this.ray.far = length + 0.12;
    let clear = length;
    // Sweep the bottom of the lens as well: on descent, treads can clear the centre ray and fill the near plane.
    for (const below of [0, 0.12]) {
      this.ray.set(pivot.clone().setY(pivot.y - below), offset);
      const hit = castCamera(this.ray, this.cameraTargets, this.cameraSides)[0];
      if (hit) clear = Math.max(0, Math.min(clear, hit.distance - 0.12));
    }
    position.copy(pivot).addScaledVector(offset, clear);
    return clear;
  }

  private placeCatScaleCamera(dt: number, snap: boolean, yaw: number, pitch: number, distance: number, arrival: number, lens: number,
    stairRise: number | null, stairAnchor: THREE.Vector3 | undefined, closeWeight: number): void {
    const portrait = this.camera.aspect < 1;
    const arrivalPose = portrait ? CAT_SCALE.arrival.phone : CAT_SCALE.arrival.desktop;
    const ride = this.escalatorWeight;
    const rideYaw = Math.atan2(-this.escalatorAxis.x, -this.escalatorAxis.z);
    yaw += angleDelta(yaw, rideYaw) * ride;
    const downhill = THREE.MathUtils.clamp(Math.max(-this.slope.velocity / 0.35, ride * -this.escalatorAxis.y * 2), 0, 1);
    const release = 1 - ride;
    const landingStart = portrait ? THREE.MathUtils.smoothstep(release, 0, 0.035) : 0;
    const landing = landingStart * (1 - THREE.MathUtils.smoothstep(release, 0.035, 0.38));
    // After a descent, the trailing lens is still over the moving treads as the cat crosses the landing.
    const liftFade = this.escalatorAxis.y < 0
      ? THREE.MathUtils.smoothstep(release, 0.75, 1)
      : THREE.MathUtils.smoothstep(release, 0.035, 0.38);
    const landingLift = this.catRidingEscalator() ? 0 : 0.10 * landingStart * (1 - liftFade);
    const followHeight = THREE.MathUtils.lerp(CAT_SCALE.levelHeight, CAT_SCALE.downhillHeight, downhill) + 0.06 * ride + landingLift;
    const height = THREE.MathUtils.lerp(Math.max(followHeight, CAT_SCALE.levelHeight + (stairRise ?? 0)), arrivalPose.height, arrival);
    const boom = distance * THREE.MathUtils.lerp(1, 0.55, downhill * ride) + 0.04 * ride;
    const shoulder = THREE.MathUtils.lerp(portrait ? 0.07 : 0.11, arrivalPose.shoulder, arrival);
    const position = this.camera.position;
    const atHeading = (heading: number) => this.pos.clone().add(new THREE.Vector3(
      Math.sin(heading) * boom + Math.cos(heading) * shoulder, height,
      Math.cos(heading) * boom - Math.sin(heading) * shoulder,
    ));
    // Guided stairs supply the rise behind the cat, so the trailing lens can clear the treads.
    // Free walking uses the side view to clear treads without a route profile.
    const stairWeight = downhill * (1 - ride);
    const swing = stairRise === null ? stairWeight * Math.PI * 0.55 * (1 - closeWeight) : 0;
    const desired = atHeading(yaw + swing);
    if (swing > 0) {
      const clear = this.sweepCatCamera(desired);
      if (clear < boom - 0.15) {
        const otherSide = atHeading(yaw - swing);
        const otherClear = this.sweepCatCamera(otherSide);
        const useOtherSide = otherClear > clear + 0.15;
        if (useOtherSide) desired.copy(otherSide);
        // At a tight rail, move diagonally down the stair so the rail and riser stay behind the lens.
        const diagonal = atHeading(yaw + (useOtherSide ? -1 : 1) * stairWeight * Math.PI * 0.78);
        if (this.sweepCatCamera(diagonal) > Math.max(clear, otherClear) + 0.15) desired.copy(diagonal);
      }
    }
    const verb = this.catPose?.kind === "idle" || this.catPose?.kind === "swat" ? null : this.catPose;
    const verbWeight = verb
      ? THREE.MathUtils.smoothstep(verb.seconds, 0, 0.36) * (1 - THREE.MathUtils.smoothstep(verb.seconds, 2.45, CAT_VERB_SECONDS))
      : 0;
    // Open the follow lens after the paw strike so the owner's turn fits above the cat.
    const swatSeconds = this.catPose?.kind === "swat" ? this.catPose.seconds : 0;
    const swatWeight = THREE.MathUtils.smoothstep(swatSeconds, 0.78, 1.55)
      * (1 - THREE.MathUtils.smoothstep(swatSeconds, 2.9, CAT_VERB_SECONDS));
    const phoneMeow = portrait && verb?.kind === "meow" && verb.toward;
    let verbTarget: THREE.Vector3 | undefined;
    if (verb && verbWeight > 0) {
      const cat = verb.rub ? this.avatar.position : this.pos;
      const person = verb.toward;
      if (person) {
        const between = person.clone().sub(this.pos).setY(0);
        const gap = between.length();
        const bearing = Math.atan2(-between.z, between.x);
        const angle = bearing - (phoneMeow ? Math.PI / 2 - 0.23 : verb.rub ? 0.55 : 0.18);
        const range = phoneMeow ? 1.65 + 0.4 * Math.max(0, 1.15 - gap) : verb.rub ? 2.05 : 2.15 + 0.45 * gap;
        // Look across the pair, with room for the responder's shoulders as they move.
        verbTarget = verb.rub ? cat.clone().lerp(person, 0.48) : this.pos.clone().addScaledVector(between.normalize(), Math.max(0.43 * gap, 0.10 * range));
        verbTarget.y += verb.rub ? 0.69 : 0.86;
        // In portrait, put the cat in the foreground and use the depth of the frame for the taller responder.
        const shotOrigin = phoneMeow ? cat.clone().setY(cat.y + 0.75) : verbTarget.clone().setY(cat.y + 0.36);
        desired.lerp(shotOrigin.add(new THREE.Vector3(Math.sin(angle) * range, 0, Math.cos(angle) * range)), verbWeight);
        // Leave room under the pair for the pinned phone controls.
        if (portrait && this.catVerbPhone.matches) verbTarget.y -= 0.20;
      } else {
        verbTarget = cat.clone().add(new THREE.Vector3(0, 0.18, 0));
        const range = portrait ? 1.43 : 1.08;
        const sidePosition = (side: number) => {
          const angle = this.bodyYaw + side * (verb.kind === "meow" ? 2.22 : 2.05);
          return cat.clone().add(new THREE.Vector3(Math.sin(angle) * range, 0.30, Math.cos(angle) * range));
        };
        verb.cameraSide ??= this.sweepCatCamera(sidePosition(-1)) >= this.sweepCatCamera(sidePosition(1)) ? -1 : 1;
        desired.lerp(sidePosition(verb.cameraSide), verbWeight);
      }
    }
    if (stairAnchor) desired.lerp(stairAnchor, closeWeight);
    position.lerp(desired, snap || this.reducedMotion ? 1 : 1 - Math.exp(-dt * 14));
    position.y = desired.y;
    // Follow the cat through a turn without extending the boom as the pivot moves forward.
    const back = position.clone().sub(this.pos).setY(0).clampLength(0, Math.max(Math.hypot(boom, shoulder), Math.hypot(desired.x - this.pos.x, desired.z - this.pos.z)));
    position.x = this.pos.x + back.x;
    position.z = this.pos.z + back.z;
    this.boomActual = this.sweepCatCamera(position);
    this.boomRaise = 0;
    this.gateAimHeld = false;
    this.squeezed = this.boomActual < boom - 0.02;
    const portraitWalk = portrait ? (1 - downhill) * (1 - arrival) : 0;
    const followFov = lens + 12 * portraitWalk + downhill * 8 + stairWeight * (portrait ? 26 : 8);
    // The rising treads limit the pullback on escalators, so most of it comes from the lens.
    const rideFov = THREE.MathUtils.lerp(followFov, portrait ? 105 : 106, ride);
    // Catch up with the walking pose as the wide shaft lens releases.
    const walkingRelease = this.camera.fov > rideFov ? portraitWalk * (1 - ride) * (1 - verbWeight) : 0;
    // The boom still clears the last treads at step-off. Widen briefly until it can pull back.
    const verbFov = verb?.toward ? (portrait && verb.rub ? 57 : 59) : (portrait ? 59 : 48);
    const stairFov = THREE.MathUtils.lerp(rideFov, portrait ? 55 : 62, closeWeight);
    const actionFov = THREE.MathUtils.lerp(stairFov + 21 * landing, verbFov, verbWeight);
    this.setFov(THREE.MathUtils.lerp(actionFov, Math.max(actionFov, 96), swatWeight), snap,
      dt * (1 + walkingRelease + 12 * landing * (1 - verbWeight)));
    const toCat = this.pos.clone().sub(position);
    const catYaw = Math.atan2(-toCat.x, -toCat.z);
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const side = Math.atan(tanHalfFov * this.camera.aspect * 0.16);
    const followHeading = catYaw + THREE.MathUtils.clamp(angleDelta(catYaw, yaw), -side, side) * (1 - stairWeight);
    const shaftHeading = yaw + THREE.MathUtils.degToRad(7.5);
    const heading = followHeading + angleDelta(followHeading, shaftHeading) * ride + angleDelta(followHeading, yaw) * arrival;
    // The hind paws can be closer to the lens than the cat's floor position, especially on treads.
    const heelOffset = THREE.MathUtils.lerp(0.30, 0.24, ride);
    const feet = Math.atan2(toCat.y, Math.max(0, Math.hypot(toCat.x, toCat.z) - heelOffset));
    const trailElevation = Math.max(-Math.PI / 4, Math.min(pitch, feet + Math.atan(tanHalfFov * (portrait ? 0.62 : 0.65))));
    const followElevation = THREE.MathUtils.lerp(trailElevation, Math.atan2(toCat.y + 0.17, Math.hypot(toCat.x, toCat.z)), stairWeight);
    const shaftElevation = THREE.MathUtils.lerp(followElevation, THREE.MathUtils.degToRad(-19), ride);
    // Leave room under the cat for the pinned phone controls during the guide.
    const dockClearance = portrait && this.mode === "guide" && this.catVerbsActive() ? Math.PI / 120 : 0;
    const stairElevation = Math.atan2(toCat.y + 0.20, Math.hypot(toCat.x, toCat.z)) + 0.14;
    const elevation = THREE.MathUtils.lerp(THREE.MathUtils.lerp(shaftElevation, pitch, arrival), stairElevation, closeWeight) - dockClearance;
    const target = position.clone().addScaledVector(new THREE.Vector3(
      -Math.sin(heading) * Math.cos(elevation), Math.sin(elevation), -Math.cos(heading) * Math.cos(elevation),
    ), FOLLOW.aim);
    if (verbTarget) {
      const direction = verbTarget.sub(position);
      if (verb?.toward) {
        const cat = this.catWorldBox().getCenter(new THREE.Vector3()).sub(position);
        const catOffset = phoneMeow ? 0.10 : portrait && verb.rub ? 0.29 : 0.20;
        let azimuth = Math.atan2(-cat.x, -cat.z) - Math.atan(catOffset * tanHalfFov * this.camera.aspect);
        const range = Math.hypot(direction.x, direction.z);
        if (phoneMeow) {
          const feet = this.pos.clone().sub(position);
          const head = phoneMeow.clone().sub(position);
          const bottom = Math.atan2(feet.y, Math.max(0.1, Math.hypot(feet.x, feet.z) - 0.25));
          const top = Math.atan2(head.y + 1.9, Math.hypot(head.x, head.z));
          direction.y = range * Math.tan((bottom + top) / 2);
        } else if (portrait && verb.rub) {
          const person = verb.toward.clone().sub(position);
          const distance = Math.hypot(person.x, person.z);
          const personYaw = Math.atan2(-person.x, -person.z);
          const shoulderRoom = Math.max(0, Math.atan(tanHalfFov * this.camera.aspect) - Math.atan2(0.52, distance));
          azimuth = personYaw + THREE.MathUtils.clamp(angleDelta(personYaw, azimuth), -shoulderRoom, shoulderRoom);
          const crouch = Math.min(1, verb.seconds / 0.32, Math.max(0, 2.7 - verb.seconds) / 0.42);
          const head = Math.atan2(person.y + 1.85 - 0.38 * crouch, Math.max(0.1, distance - 0.20));
          direction.y = Math.max(direction.y, range * Math.tan(head - Math.atan(tanHalfFov) + 0.035));
        }
        direction.x = -Math.sin(azimuth) * range;
        direction.z = -Math.cos(azimuth) * range;
      }
      target.lerp(position.clone().addScaledVector(direction.normalize(), FOLLOW.aim), verbWeight);
    }
    this.camera.lookAt(target);
    this.qaSceneTarget?.copy(target);
    const forward = this.camera.getWorldDirection(new THREE.Vector3());
    const sign = this.mode === "guide" && this.guide
      ? this.guideSigns?.find(({ s, anchor }) => s >= this.guide!.s && guideSignInView(this.pos, position, forward, anchor))?.anchor ?? null
      : null;
    this.setCameraFocus(target, verb?.toward ? this.cameraFacingCatAnchor(0.16) : arrival > 0 ? this.cameraFacingCatAnchor() : sign);
    this.applyAvatarFade(dt, snap);
  }

  private placeCamera(dt: number, snap = false): void {
    const catScale = this.previewNext && this.catAvatar;
    if (this.openingState === "active") {
      this.stairsLens = false;
      const shots = catScale && this.openingOrigin === "poi:exit:1" ? CAT_SCALE.opening : OPENING_SHOTS[this.openingOrigin!]!;
      const shot = this.camera.aspect < 1 ? shots.phone : shots.desktop;
      const yaw = -THREE.MathUtils.degToRad(shot.heading);
      const pitch = THREE.MathUtils.degToRad(shot.pitch);
      const back = Math.sqrt(shot.distance ** 2 - shot.shoulder ** 2);
      this.camera.position.copy(this.pos).add(new THREE.Vector3(Math.sin(yaw) * back + Math.cos(yaw) * shot.shoulder, shot.height, Math.cos(yaw) * back - Math.sin(yaw) * shot.shoulder));
      this.boomActual = catScale ? this.sweepCatCamera(this.camera.position) : shot.distance;
      const target = this.camera.position.clone().addScaledVector(new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)), FOLLOW.aim);
      this.camera.lookAt(target);
      this.qaSceneTarget?.copy(target);
      this.camera.fov = shot.fov;
      this.camera.updateProjectionMatrix();
      this.boomRaise = 0;
      this.gateAimHeld = false;
      this.squeezed = false;
      this.applyAvatarFade(0, true);
      if (this.catAvatar) {
        const anchor = this.cameraFacingCatAnchor();
        this.setCameraFocus(anchor, anchor);
      } else this.setCameraFocus(target);
      return;
    }
    if (this.qaCamera.yaw !== undefined) this.yaw = this.qaCamera.yaw;
    if (this.qaCamera.pitch !== undefined) this.pitch = this.qaCamera.pitch;
    if (this.qaCamera.distance !== undefined) this.camDistance = this.qaCamera.distance;
    // #1014: a teleport snaps the pose but no longer the lens; only a pinned QA camera still snaps it.
    const lensSnap = this.qaCameraSnap;
    snap ||= this.qaCameraSnap;
    this.qaCameraSnap = false;
    // The slope state follows the walker's height; a large one-frame jump, snap, or stopped clock restarts it instead of reading a teleport as a climb.
    const onStairs = this.mode === "guide" && this.guide !== null && guideOnStairs(this.guide.s, this.guide.spans);
    const pinned = this.qaCamera.yaw !== undefined || this.qaCamera.pitch !== undefined || this.qaCamera.distance !== undefined;
    const stairCamera = this.mode === "guide" && this.guide !== null && guideStairCamera(this.guide.s, this.guide.spans, this.camDistance);
    const stairsOn = !this.previewNext && !!this.catAvatar && !this.firstPerson && stairCamera && !this.catRidingEscalator() && !pinned;
    this.stairsFraming = stepEscalatorLock(this.stairsFraming.progress, stairsOn, dt, snap || this.reducedMotion);
    const stairsWeight = stairsOn ? this.stairsFraming.weight : 0;
    const resetSlope = snap || dt <= 0 || Math.abs(this.pos.y - this.slopeY) > SLOPE.jump;
    this.slope = stepSlope(resetSlope ? NO_SLOPE : this.slope, resetSlope ? 0 : this.pos.y - this.slopeY, resetSlope ? 0 : dt, onStairs);
    this.stairsLens = stairsOn;
    this.slopeY = this.pos.y;
    this.descentDrop = this.firstPerson ? 0 : easeRaise(this.descentDrop, descentAimDrop(this.slope), dt, snap || this.reducedMotion);
    const span = this.mode === "guide" && this.guide ? escalatorSpanAt(this.guide.s, this.guide.spans, ESCALATOR_SHOT.leadM) : undefined;
    const firstRide = !!span && this.firstEscalatorStep >= 0 && this.guide!.steps[
      samplePolyline(this.guide!.pts, this.guide!.cum, span.fromS + 0.01).segment + 1] === this.firstEscalatorStep;
    const lockOn = (this.previewNext || firstRide) && this.catAvatar && !this.firstPerson && !!span
      && this.qaCamera.yaw === undefined && this.qaCamera.pitch === undefined && this.qaCamera.distance === undefined;
    const lockSnap = snap || this.reducedMotion;
    if (lockOn) {
      const g = this.guide!;
      const { segment } = samplePolyline(g.pts, g.cum, g.s < span!.fromS ? span!.fromS + 0.01 : g.s);
      const axis = g.pts[segment + 1]!.clone().sub(g.pts[segment]!).normalize();
      if (lockSnap || this.escalatorProgress === 0) this.escalatorAxis.copy(axis);
      else this.escalatorAxis.lerp(axis, 1 - Math.exp(-dt / 0.3)).normalize();
    }
    const lock = stepEscalatorLock(this.escalatorProgress, lockOn, dt, lockSnap);
    this.escalatorProgress = lock.progress;
    this.escalatorWeight = lock.weight;
    if (this.bodyRaiseHold && (snap || this.firstPerson || !this.catAvatar || this.escalatorWeight > 0 || (!this.previewNext && !stairsOn)
      || this.qaCamera.yaw !== undefined || this.qaCamera.pitch !== undefined || this.qaCamera.distance !== undefined)) {
      this.bodyRaiseHold.seconds = this.bodyRaiseHold.target = 0;
    }
    const shots = this.arrivalState === "active" || (this.arrivalState === "ended" && this.arrivalElapsed > 0) ? ARRIVAL_SHOTS[this.arrivalDestination ?? ""] : undefined;
    const shot = shots ? (this.camera.aspect < 1 ? shots.phone : shots.desktop) : undefined;
    if (shot) this.arrivalElapsed = THREE.MathUtils.clamp(this.arrivalElapsed + (this.arrivalState === "active" ? dt : -dt), 0, 1.2);
    if (this.arrivalState === "ended" && this.arrivalElapsed === 0 && this.arrivalRearm) {
      this.arrivalState = "waiting";
      this.arrivalRearm = false;
    }
    const t = shot ? this.arrivalElapsed / 1.2 : 0;
    const weight = t * t * (3 - 2 * t);
    const catScaleArrival = catScale && shot ? (this.camera.aspect < 1 ? CAT_SCALE.arrival.phone : CAT_SCALE.arrival.desktop) : undefined;
    const yaw = shot ? this.arrivalStart.yaw + angleDelta(this.arrivalStart.yaw, -THREE.MathUtils.degToRad(catScaleArrival?.heading ?? shot.heading)) * weight : this.yaw;
    const pitch = shot ? THREE.MathUtils.lerp(this.arrivalStart.pitch, THREE.MathUtils.degToRad(catScaleArrival?.pitch ?? shot.pitch), weight) : this.pitch;
    const stairPose = this.camera.aspect < 1 ? STAIR_POSE.phone : STAIR_POSE.desktop;
    const distance = (shot ? THREE.MathUtils.lerp(this.arrivalStart.distance, catScaleArrival?.distance ?? shot.distance, weight) : this.camDistance)
      * THREE.MathUtils.lerp(1, stairPose.distance / FOLLOW_CAT.distance, stairsWeight);
    const lens = () => {
      const base = this.stairsLens ? stairPose.lens : followLens(this.mode, this.firstPerson, this.slope.on || this.squeezed, this.previewNext, this.camera.aspect);
      return this.previewNext ? base : THREE.MathUtils.lerp(base, followLens(this.mode, this.firstPerson, false, true, this.camera.aspect), this.escalatorWeight);
    };
    const eye = this.pos.clone().add(new THREE.Vector3(0, EYE, 0));
    const head = this.followHead();
    const dir = new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    if (this.firstPerson) {
      this.boomActual = 0;
      this.boomRaise = 0;
      this.gateAimHeld = false;
      this.stairAimElevation = undefined;
      this.applyAvatarFade(dt, snap);
      this.camera.position.copy(eye);
      const target = eye.clone().add(dir);
      this.camera.lookAt(target);
      this.qaSceneTarget?.copy(target);
      this.setCameraFocus(null);
      this.setFov(lens(), lensSnap, dt);
      return;
    }
    if (catScale) {
      const fov = lens();
      const guide = this.mode === "guide" && !pinned && this.guide;
      const trail = 0.78;
      const blend = 0.85;
      let closeWeight = 0;
      let stairRise: number | null = null;
      let stairAnchor: THREE.Vector3 | undefined;
      if (guide) {
        for (const { mode, fromS, toS } of guide.spans) {
          if (mode !== "stairs" || guide.s <= fromS - blend || guide.s >= toS + trail + blend) continue;
          const start = samplePolyline(guide.pts, guide.cum, fromS);
          const end = samplePolyline(guide.pts, guide.cum, toS);
          if (start.y <= end.y) {
            if (guide.s >= fromS && guide.s < toS + this.camDistance) {
              stairRise = samplePolyline(guide.pts, guide.cum, guide.s - distance * 1.2).y - this.pos.y;
            }
            continue;
          }
          // Stay over the guide centerline until the trailing lens has crossed the landing.
          closeWeight = Math.max(closeWeight, THREE.MathUtils.smoothstep(guide.s, fromS - blend, fromS)
            * (1 - THREE.MathUtils.smoothstep(guide.s, toS + trail, toS + trail + blend)));
        }
        if (closeWeight > 0) {
          const behind = samplePolyline(guide.pts, guide.cum, guide.s - trail);
          stairAnchor = new THREE.Vector3(behind.x, behind.y + CAT_SCALE.levelHeight, behind.z);
        }
      }
      this.placeCatScaleCamera(dt, snap, yaw, pitch, distance, weight, THREE.MathUtils.lerp(fov, catScaleArrival?.fov ?? fov, weight),
        stairRise, stairAnchor, closeWeight * (1 - this.escalatorWeight));
      return;
    }
    // Over-the-shoulder framing; the pivot itself is pulled in if a wall is closer than the shoulder offset.
    // Signs (visual-only) are never camera targets and never pull the camera in; cameraCut sees through them instead.
    const cameraSides = this.cameraSides;
    const shoulderMax = this.catAvatar ? (shot ? THREE.MathUtils.lerp(catShoulder(this.camera.aspect), 0.65 * Math.min(1, this.camera.aspect), weight) : catShoulder(this.camera.aspect)) : FOLLOW.shoulder;
    let shoulder: number = shoulderMax;
    if (this.cameraTargets.length) {
      this.ray.set(head, new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw)));
      this.ray.far = shoulderMax + 0.25;
      const side = castCamera(this.ray, this.cameraTargets, cameraSides)[0];
      if (side) shoulder = Math.max(0, side.distance - 0.25);
    }
    const framing = this.previewNext ? FOLLOW_CAT_NEXT : FOLLOW_CAT;
    const lift = this.previewNext ? framing.lift : THREE.MathUtils.lerp(FOLLOW_CAT.lift, STAIR_POSE.lift, stairsWeight);
    const pose = this.catAvatar
      ? followPose(head, yaw, pitch, shoulder, shot ? THREE.MathUtils.lerp(lift, (shot.height - (head.y - this.pos.y)) / shot.distance + Math.sin(pitch), weight) : lift, framing.drop)
      : followPose(head, yaw, pitch, shoulder);
    const pivotGround = this.stationScene?.cameraPivotGroundAt?.(this.pos);
    if (pivotGround != null) pose.pivot.y += pivotGround - this.pos.y;
    if (this.descentDrop > 0) pose.target.y -= this.descentDrop;
    let back = pose.back;
    let wantedDistance = distance;
    if (this.escalatorWeight > 0) {
      const ride = escalatorPose(this.pos, this.escalatorAxis, shoulder, this.camDistance / FOLLOW_CAT_NEXT.distance, yaw, pitch, this.camera.aspect, followLens(this.mode, false, false, true, this.camera.aspect));
      const wanted = pose.pivot.clone().addScaledVector(back, wantedDistance).lerp(ride.position, this.escalatorWeight);
      back = wanted.sub(pose.pivot);
      wantedDistance = back.length();
      back.normalize();
      pose.target.lerp(ride.target, this.escalatorWeight);
    }
    const walkDescent = this.mode === "walk" && !this.firstPerson && this.descentDrop > 0;
    if (!walkDescent || resetSlope) this.walkStairAngle = 0;
    let stairAngle = 0;
    let catCentre: THREE.Vector3 | undefined;
    if (stairsOn) {
      const g = this.guide!;
      const { segment } = samplePolyline(g.pts, g.cum, g.s);
      // Short landings retain the last descending axis of this stair run.
      for (let i = segment; i >= 0; i--) {
        if (!guideStairCamera(Math.min(g.s, g.cum[i + 1]!) - 1e-6, g.spans, this.camDistance)) break;
        const axis = g.pts[i + 1]!.clone().sub(g.pts[i]!);
        if (axis.y >= 0 || !g.spans.some((sp) => sp.mode === "stairs" && g.cum[i]! >= sp.fromS && g.cum[i]! < sp.toS)) continue;
        stairAngle = Math.atan2(-axis.y, Math.hypot(axis.x, axis.z)) + THREE.MathUtils.degToRad(8);
        catCentre = this.catWorldBox().getCenter(new THREE.Vector3());
        break;
      }
    }
    if (walkDescent && !this.previewNext && this.catAvatar && this.escalatorWeight === 0 && !pinned) {
      const run = Math.hypot(this.pos.x - this.lastAvatarPos.x, this.pos.z - this.lastAvatarPos.z);
      if (dt > 0 && run > 0 && this.slope.velocity < -SLOPE.exit) {
        this.walkStairAngle = Math.atan2(-this.slope.velocity * dt, Math.max(run, WALKER_SPEED.walkMps * dt)) + THREE.MathUtils.degToRad(8);
      }
      if (this.walkStairAngle > 0) {
        stairAngle = this.walkStairAngle;
        catCentre = this.catWorldBox().getCenter(new THREE.Vector3());
      }
    }
    const cast = (b: THREE.Vector3, length = wantedDistance) => {
      this.ray.set(pose.pivot, b);
      this.ray.far = length + FOLLOW.clearance;
      return castCamera(this.ray, this.cameraTargets, cameraSides).map((h) => ({ distance: h.distance, cameraOnly: this.blockerTargets.has(h.object), stairwellBand: h.faceIndex != null && h.faceIndex >= h.object.userData.stairwellBandFaceStart }));
    };
    // Rotate only as far as the descending tread constraint needs, retaining the D2 boom length.
    const clearTreads = (direction: THREE.Vector3, length: number) => {
      if (!catCentre) return direction;
      const flat = Math.hypot(direction.x, direction.z);
      if (flat < 1e-9) return direction;
      const x = direction.x / flat, z = direction.z / flat;
      const angleAt = (elevation: number) => {
        const horizontal = length * Math.cos(elevation);
        return Math.atan2(pose.pivot.y + length * Math.sin(elevation) - catCentre.y,
          Math.hypot(pose.pivot.x + x * horizontal - catCentre.x, pose.pivot.z + z * horizontal - catCentre.z));
      };
      let low = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1)), high = Math.PI / 2;
      if (angleAt(low) >= stairAngle) return direction;
      for (let i = 0; i < 24; i++) {
        const mid = (low + high) / 2;
        if (angleAt(mid) < stairAngle) low = mid;
        else high = mid;
      }
      const atElevation = (angle: number) => new THREE.Vector3(x * Math.cos(angle), Math.sin(angle), z * Math.cos(angle));
      if (walkDescent && !stairsOn) {
        if (this.previewNext && followDistance(length, cast(atElevation(high), length)) < length) return direction;
        const base = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1));
        if (!this.previewNext) {
          const clear = (angle: number) => followDistance(length, cast(atElevation(angle), length)) >= length;
          high = clearWalkElevation(base, high, clear);
        }
      }
      const raised = atElevation(high);
      return direction.copy(raised);
    };
    const nominalElevation = Math.asin(back.y);
    back = clearTreads(back.clone(), wantedDistance);
    const stairRaise = Math.max(0, Math.asin(back.y) - nominalElevation);
    let dist = wantedDistance;
    let raisedClear = false;
    const gate = this.catAvatar && this.stationScene?.cameraGateAisles
      ? cameraGateConstraint(this.stationScene.cameraGateAisles, this.pos, this.camera.position, pose.pivot.clone().addScaledVector(back, wantedDistance), pose.pivot, this.camera.near, 60, this.camera.aspect)
      : undefined;
    let gateHeld = false;
    if (!this.cameraTargets.length) this.boomRaise = 0;
    if (this.cameraTargets.length) {
      // The descent aim persists across short landings between flights. Free walk needs
      // the same lens-to-body check there even when its pivot-to-camera ray is clear.
      const checkBody = this.catAvatar && this.escalatorWeight === 0 && (this.previewNext || stairsOn || walkDescent)
        && this.qaCamera.yaw === undefined && this.qaCamera.pitch === undefined && this.qaCamera.distance === undefined;
      const cameraPoint = new THREE.Vector3();
      const direction = new THREE.Vector3();
      const point = new THREE.Vector3();
      const bodyHidden = checkBody ? (b: THREE.Vector3, distance: number) => {
        cameraPoint.copy(pose.pivot).addScaledVector(b, distance);
        let blocked = 0;
        for (let i = 0; i < 3; i++) {
          if (i === 2) point.copy(head);
          else point.copy(this.pos).y += i === 0 ? 0.08 : 0.22;
          direction.subVectors(point, cameraPoint);
          this.ray.set(cameraPoint, direction.normalize());
          this.ray.far = cameraPoint.distanceTo(point) - 0.05;
          if (castCamera(this.ray, this.cameraTargets, cameraSides).length && ++blocked >= 2) return true;
        }
        return false;
      } : undefined;
      const solved = solveRaisedBoom(wantedDistance, back, cast, this.boomRaise, dt, snap || this.reducedMotion, bodyHidden, checkBody ? this.bodyRaiseHold : undefined, gate);
      gateHeld = !!gate && solved.raise > 0;
      // A lip-clearing raise also needs to move the camera now; interpolating from below the slab
      // would recreate the same obstruction even though the target boom has already cleared it.
      // In free walk, an increasing relative raise can still lower the absolute elevation.
      const raisesElevation = this.mode !== "walk" || solved.back.y > this.camera.position.clone().sub(pose.pivot).normalize().y;
      raisedClear = raisesElevation && !solved.bodyDriven && solved.raise > this.boomRaise && followDistance(wantedDistance, cast(solved.back)) >= Math.min(FOLLOW.comfortDistance, wantedDistance);
      back = solved.back;
      dist = solved.distance;
      this.boomRaise = solved.raise;
    }
    this.squeezed = this.cameraTargets.length
      ? (snap ? dist < FOLLOW.comfortDistance : boomSqueezed(this.squeezed, dist))
      : false;
    this.setFov(shot ? THREE.MathUtils.lerp(lens(), shot.fov, weight) : lens(), lensSnap, dt);
    // Use the last frame's actual boom, measured against its own pivot. Measuring the old
    // camera against the new pivot would rate-limit the walker's movement as contraction.
    const previousDistance = this.boomActual;
    const desired = pose.pivot.clone().addScaledVector(back, dist);
    this.camera.position.lerp(desired, snap || this.reducedMotion || raisedClear ? 1 : 1 - Math.exp(-dt * 10));
    // Preserve angular/extension damping, but control contraction separately. Cast the actual interpolated
    // direction as well: a yaw change can sweep a different wall from the solved boom's ray.
    const offset = this.camera.position.clone().sub(pose.pivot);
    const length = offset.length();
    if (length > 1e-9) {
      offset.divideScalar(length);
      // Damping cannot lower the camera beneath the tread constraint. The final cast still wins
      // when this elevation meets a shaft ceiling or shell, shortening the boom on its near side.
      clearTreads(offset, length);
      const hits = this.cameraTargets.length ? cast(offset, Math.max(length, wantedDistance)) : [];
      const target = Math.min(length, dist, followDistance(wantedDistance, hits));
      const actual = approachBoom(previousDistance, target, hits[0]?.distance ?? null, this.camera.near, dt, snap || this.reducedMotion);
      this.camera.position.copy(pose.pivot).addScaledVector(offset, actual);
    }
    if (gateHeld && !gate!.clearPosition(this.camera.position)) this.camera.position.copy(desired);
    if (lockOn && !this.previewNext && this.camera.aspect < 1) {
      // On the approach turn the boom is already swinging onto the ride axis while guide yaw is still catching up.
      // Keep the cat in the middle half of the portrait frame without moving the cleared boom or changing pitch.
      const offset = pose.target.clone().sub(this.camera.position);
      const aimYaw = Math.atan2(offset.x, offset.z);
      const catYaw = Math.atan2(this.pos.x - this.camera.position.x, this.pos.z - this.camera.position.z);
      const maxYawOffset = Math.atan(0.5 * this.camera.aspect * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
      const framedYaw = catYaw + THREE.MathUtils.clamp(angleDelta(catYaw, aimYaw), -maxYawOffset, maxYawOffset);
      const reach = Math.hypot(offset.x, offset.z);
      pose.target.x = this.camera.position.x + Math.sin(framedYaw) * reach;
      pose.target.z = this.camera.position.z + Math.cos(framedYaw) * reach;
    }
    if (this.catAvatar) {
      this.gateAimHeld = gateHeld || (!snap && !this.reducedMotion && this.gateAimHeld && this.boomRaise > 0);
      // Retain the local aim through release after all positions have left the gate footprint.
      const aimRaise = this.gateAimHeld ? Math.max(this.boomRaise, Math.asin(this.camera.position.clone().sub(pose.pivot).normalize().y) - Math.asin(pose.back.y)) : this.boomRaise;
      // Keep the feet correction complete while a local gate raise is releasing.
      aimAtRaisedCat(pose.target, this.camera.position, this.pos, this.gateAimHeld ? Math.max(aimRaise, CAT_RAISE_AIM.end) : aimRaise, this.camera.fov, this.camera.aspect);
      if (stairRaise > 0) aimAtRaisedCat(pose.target, this.camera.position, this.pos, this.boomRaise + stairRaise, this.camera.fov, this.camera.aspect,
        this.camera.aspect >= 1 ? STAIR_POSE.desktop.feetNdc : undefined);
      const ahead = Math.hypot(pose.target.x - this.camera.position.x, pose.target.z - this.camera.position.z);
      const elevation = Math.atan2(pose.target.y - this.camera.position.y, ahead);
      const resetAim = snap || this.reducedMotion || pinned || this.mode !== "guide" || this.previewNext;
      if (stairRaise > 0 || resetAim) this.stairAimElevation = stairRaise > 0 ? elevation : undefined;
      else if (this.stairAimElevation !== undefined) {
        const eased = easeRaise(this.stairAimElevation, elevation, dt);
        this.stairAimElevation = eased === elevation ? undefined : eased;
        pose.target.y = this.camera.position.y + ahead * Math.tan(eased);
      }
    } else this.stairAimElevation = undefined;
    const catFocus = shot && this.catAvatar ? pose.target.clone() : null;
    if (shot) pose.target.lerp(this.camera.position.clone().addScaledVector(dir, FOLLOW.aim), weight);
    const boardingDistance = lockOn && firstRide ? this.guide!.s - span!.fromS : Infinity;
    if (boardingDistance < 1.65) {
      // The boom turns into the shaft before the guide turns. Follow the cat with the aim
      // through that crossover, then ease back to the ride composition; keep the J5 boom.
      const aimIn = THREE.MathUtils.smoothstep(boardingDistance, -ESCALATOR_SHOT.leadM, -1);
      const aimOut = THREE.MathUtils.smoothstep(boardingDistance, 1, 1.65);
      const boardingAim = head.clone().sub(this.camera.position)
        .setLength(pose.target.distanceTo(this.camera.position)).add(this.camera.position);
      pose.target.lerp(boardingAim, aimIn * (1 - aimOut));
    }
    this.camera.lookAt(pose.target);
    this.qaSceneTarget?.copy(pose.target);
    if (this.openingRelease) {
      this.openingElapsed = Math.min(1.2, this.openingElapsed + dt);
      const t = this.openingElapsed / 1.2;
      const weight = t * t * (3 - 2 * t);
      this.camera.position.lerp(this.openingRelease.position, 1 - weight);
      this.camera.quaternion.slerp(this.openingRelease.quaternion, 1 - weight);
      this.camera.fov = THREE.MathUtils.lerp(this.openingRelease.fov, this.camera.fov, weight);
      this.camera.updateProjectionMatrix();
      if (t === 1) this.openingRelease = null;
    }
    const forward = this.camera.getWorldDirection(new THREE.Vector3());
    const sign = this.mode === "guide" && this.guide
      ? this.guideSigns?.find(({ s, anchor }) => s >= this.guide!.s && guideSignInView(this.pos, this.camera.position, forward, anchor))?.anchor ?? null
      : null;
    if (catFocus) {
      this.setCameraFocus(catFocus, this.cameraFacingCatAnchor());
    } else this.setCameraFocus(pose.target, sign);
    // A camera crowding the walker dithers the body out (uniform only); the contact shadow and shadow pass are untouched.
    this.boomActual = this.camera.position.distanceTo(pose.pivot);
    this.applyAvatarFade(dt, snap);
  }

  private ensureAudio(): boolean {
    if (this.audio) return true;
    const Ctor = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
    if (!Ctor) return false;
    try {
      const context = new Ctor();
      const master = context.createGain();
      master.gain.value = this.muted ? 0 : 1;
      let output: AudioNode = master;
      if (this.previewNext) {
        const ceiling = context.createWaveShaper();
        // Limit at 4× the mix rate, with margin for the reconstruction filter.
        ceiling.oversample = "4x";
        ceiling.curve = Float32Array.from({ length: 129 }, (_, i) => Math.max(-0.82, Math.min(0.82, i / 64 - 1)));
        output = master.connect(ceiling);
      }
      output.connect(context.destination);
      this.audio = { context, master, output };
    } catch {
      return false;
    }
    this.startStationAudio();
    return true;
  }

  private startStationAudio(): void {
    if (this.stationAudioDeferred || !this.audio || !this.stationScene?.startAudio) return;
    const destination = this.stationAudio ?? this.newStationAudioBus();
    this.stationScene.startAudio({ context: this.audio.context, destination, isMuted: () => this.muted });
    this.stationScene.setAcousticZone?.(this.zone);
  }

  private removeAudioUnlock(): void {
    if (!this.audioUnlock) return;
    for (const type of AUDIO_UNLOCK_EVENTS) window.removeEventListener(type, this.audioUnlock, { capture: true });
    this.audioUnlock = null;
  }

  private newStationAudioBus(): GainNode {
    this.disconnectStationAudio();
    const bus = this.audio!.context.createGain();
    bus.connect(this.audio!.master);
    this.stationAudio = bus;
    return bus;
  }

  private disconnectStationAudio(): void {
    this.stationAudio?.disconnect();
    this.stationAudio = null;
  }

  get audioMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    try { localStorage.setItem("gteki.muted", muted ? "1" : "0"); } catch { /* storage unavailable */ }
    if (this.audio) this.audio.master.gain.setTargetAtTime(muted ? 0 : 1, this.audio.context.currentTime, 0.05);
  }

  audioInfo(): { available: boolean; state: string | null; muted: boolean; stationBus: boolean; station: ReturnType<NonNullable<StationScene["audioInfo"]>> | null } {
    return { available: this.audio !== null, state: this.audio?.context.state ?? null, muted: this.muted, stationBus: this.stationAudio !== null, station: this.stationScene?.audioInfo?.() ?? null };
  }

  dispose(): void {
    this.disposed = true;
    this.occluderResize?.disconnect();
    this.occluderResize = null;
    this.removeAudioUnlock();
    this.disconnectStationAudio();
    void this.audio?.context.close();
    this.audio = null;
    this.renderer.setAnimationLoop(null);
    if (this.openingFrameFence) this.gl.deleteSync(this.openingFrameFence);
    this.releaseStationCaches(null);
    this.clearStation(true);
    this.input.dispose();
    this.catVerbBar?.remove();
    this.disposeComposer();
    this.avatarRig?.dispose();
    this.street.dispose();
    this.avatar.traverse((o) => {
      // The rig disposed its own parts; the shadow and marker ring are explorer-owned.
      const m = o as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
      if (!m.isMesh || !(m.material instanceof THREE.MeshBasicMaterial)) return;
      m.geometry.dispose();
      m.material.map?.dispose();
      m.material.dispose();
    });
    this.coreEnvMap?.dispose();
    this.levelGrade?.ownerSVGElement?.remove();
    this.renderer.dispose();
  }
}

/** RGB spherical harmonics from the 32 px RoomEnvironment cube bake on f91f676e9. */
const ROOM_ENV_SH = [
  3.6138672115170984, 3.6138672115170984, 3.6138672115170984,
  1.5634312758490883, 1.5634312758490883, 1.5634312758490883,
  1.5949966870247405, 1.5949966870247405, 1.5949966870247405,
  0.21931045755839434, 0.21931045755839434, 0.21931045755839434,
  0.1493511067179885, 0.1493511067179885, 0.1493511067179885,
  1.0336671005062514, 1.0336671005062514, 1.0336671005062514,
  1.3879969513067907, 1.3879969513067907, 1.3879969513067907,
  -0.28213200847740433, -0.28213200847740433, -0.28213200847740433,
  -0.4645456276355529, -0.4645456276355529, -0.4645456276355529,
];

const AUDIO_UNLOCK_EVENTS = ["pointerdown", "keydown", "touchend"] as const;

function readMuted(): boolean {
  try { return localStorage.getItem("gteki.muted") === "1"; } catch { return false; }
}

/**
 * The faces a label ray can hit in mesh-local space, as three's material.side. The renderer flips
 * gl.frontFace for a mirrored matrixWorld, so local winding decides the side there; `mirrored` swaps
 * the sides for a mirrored transform it does not offset (an instance matrix).
 */
function cullOf(material: THREE.Material, mirrored = false): Cull {
  if (material.side === THREE.DoubleSide) return "both";
  return (material.side === THREE.BackSide) !== mirrored ? "back-only" : "front-only";
}

/** Still attached under `scene` (a mesh removed from the station no longer occludes). */
function inScene(mesh: THREE.Object3D, scene: THREE.Scene): boolean {
  let o: THREE.Object3D = mesh;
  while (o.parent) o = o.parent;
  return o === scene;
}

/** Visibility inherited from groups, also used by tagged identity meshes/groups. */
function objectVisible(object: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = object; o; o = o.parent) if (!o.visible) return false;
  return true;
}

/** Rendered at all for this camera (the mesh and its ancestors visible, on a camera layer). */
function meshDrawn(mesh: THREE.Mesh, camera: THREE.Camera): boolean {
  if (!mesh.layers.test(camera.layers)) return false;
  return objectVisible(mesh);
}

/** Drawn as filled, opaque enough surfaces (clear or transmissive glass and wireframes are not). */
function blocksView(material: THREE.Material): boolean {
  const m = material as THREE.MeshPhysicalMaterial;
  return m.visible && m.colorWrite && !m.wireframe && !(m.transparent && m.opacity < 0.5) && (m.transmission ?? 0) < 0.5;
}

/** A pure Aabb (see overviewFraming.ts) as a three Box3; null stays null. */
function toBox3(a: { min: THREE.Vector3; max: THREE.Vector3 } | null): THREE.Box3 | null {
  return a ? new THREE.Box3(a.min.clone(), a.max.clone()) : null;
}
