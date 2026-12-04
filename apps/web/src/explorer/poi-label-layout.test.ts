// @vitest-environment jsdom
import * as THREE from "three";
import { CSS2DObject, CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { expect, it } from "vitest";
import { Explorer, type ExplorerMode } from "./explorer.ts";
import { LABEL_CLASS } from "./labelDeclutter.ts";
import { OcclusionSweep, type LabelOcclusion } from "./labelVisibility.ts";
import type { ScreenRect } from "./identityBoards.ts";
import { FOLLOW_CAT_NEXT, followPose } from "./followCamera.ts";
import captured from "./poi-label-layout.fixtures.json";

type Label = [id: string, text: string, position: number[], groundY: number, width: number, height: number,
  klass: keyof typeof LABEL_CLASS, routable: boolean, occluded: LabelOcclusion, selected: boolean,
  identityHidden: boolean, identityOffsetY: number];

type Pose = {
  mode: ExplorerMode;
  w: number;
  h: number;
  camera: { position: number[]; rotation: number[]; fov: number; near: number; far: number };
  focusY: number;
  identityRegions: ScreenRect[];
  labels: Label[];
  commuter?: { min: number[]; max: number[]; matrix: number[] }[];
  depato?: { avatar: THREE.Vector3; destination: string; doorway: THREE.Vector3; previewNext: boolean };
};

// Complete flag-off label sets and native chip sizes from the completed Chromium visibility sweeps.
// The guide poses are 15 m before sign 1ecbdf77 on Exit 1 → Ōedo Line platform.
const poses = captured as unknown as Record<keyof typeof captured, Pose>;

function renderPose(pose: Pose, measureTries = 0) {
  const { w, h, focusY, identityRegions, mode, depato } = pose;
  const { position, rotation, fov, near, far } = pose.camera;
  const camera = new THREE.PerspectiveCamera(fov, w / h, near, far);
  camera.position.fromArray(position);
  camera.quaternion.fromArray(rotation);
  camera.updateMatrixWorld();
  const scene = new THREE.Scene();
  const css = new CSS2DRenderer();
  css.setSize(w, h);
  const poiLabels = pose.labels.map(([poiId, text, position, groundY, width, height, klass, routable, occluded, selected, identityHidden, identityOffsetY]) => {
    const el = document.createElement("button");
    el.textContent = text;
    if (identityOffsetY) el.style.translate = `0 ${identityOffsetY}px`;
    const obj = new CSS2DObject(el);
    obj.position.fromArray(position);
    scene.add(obj);
    // jsdom has no CSS box layout. Apply the real CSS2D/Explorer transforms to the native measured box.
    el.getBoundingClientRect = () => {
      if (!el.isConnected || el.style.display === "none") return new DOMRect();
      const [, x, y] = /translate\(([^,]+)px, ([^)]+)px\)/.exec(el.style.transform)!;
      const [dx = 0, dy = 0] = el.style.translate.split(" ").filter(Boolean).map(parseFloat);
      return new DOMRect(Number(x) - width / 2 + dx, Number(y) - height / 2 + dy, width, height);
    };
    return { poiId, obj, groundY, klass: LABEL_CLASS[klass], routable, occluded, selected, identityHidden, identityOffsetY,
      connectorNodeIds: [], category: poiId.startsWith("poi:exit:") ? "exit" : "shop",
      doorway: poiId === depato?.destination ? depato.doorway : undefined,
      state: "shown", size: null, decluttered: false, measureTries };
  });
  scene.updateMatrixWorld();
  const explorer = Object.assign(Object.create(Explorer.prototype) as { updateLabels(dt: number): void }, {
    subjectLabelTime: 0, occluders: [], identityBoards: [], quality: "high",
    previewNext: depato?.previewNext, station: depato ? { key: "shinjuku" } : undefined,
    labelDestination: depato?.destination,
    stationScene: pose.commuter && {
      forEachCommuterUpperBody(visit: (vertices: THREE.Vector3[], world: THREE.Matrix4, instance: number) => void) {
        for (const { min, max, matrix } of pose.commuter!) {
          const vertices = [min[0]!, max[0]!].flatMap(x => [min[1]!, max[1]!].flatMap(y =>
            [min[2]!, max[2]!].map(z => new THREE.Vector3(x, y, z))));
          visit(vertices, new THREE.Matrix4().fromArray(matrix), 4);
        }
      },
    },
    camera, mode, viewSize: { w, h }, poiLabels, identityRegions, declutterDirty: true, declutterAt: -Infinity,
    host: css.domElement,
    labelAt: new THREE.Vector3(), pos: depato?.avatar ?? new THREE.Vector3(0, focusY, 0),
    labelCamPos: camera.position.clone(), labelCamQuat: camera.quaternion.clone().normalize(),
    labelMode: mode, labelCamFov: fov, labelCamAspect: w / h,
    labelSweep: new OcclusionSweep(), labelSweepDoneAt: Infinity, identityLabelsDirty: false,
  });
  document.body.append(css.domElement);
  try {
    for (let i = 0; i < 3; i++) {
      explorer.updateLabels(1 / 60);
      css.render(scene, camera);
    }
    return poiLabels.flatMap(({ poiId, obj }) => {
      const el = obj.element;
      const rect = el.getBoundingClientRect();
      return el.style.visibility !== "hidden" && rect.width > 0 && rect.height > 0 &&
        rect.right > 0 && rect.left < w && rect.bottom > 0 && rect.top < h ? [{ poiId, rect }] : [];
    });
  } finally {
    css.domElement.remove();
  }
}

it("keeps every visible label inside the desktop and phone viewports at sign 1ecbdf77", () => {
  const overflow = [poses["1ecbdf77-desktop"], poses["1ecbdf77-phone"]].map((pose) => Math.max(...renderPose(pose)
    .map(({ rect: { left, top, right, bottom } }) => Math.max(0, -left, -top, right - pose.w, bottom - pose.h))));
  expect(overflow).toEqual([0, 0]);
});

it("keeps all visible labels from intersecting at ike-x35", () => {
  const rects = renderPose(poses["ike-x35"]).map(({ rect }) => rect);
  const pairs = rects.flatMap((a, i) => rects.slice(i + 1).filter((b) =>
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top));
  expect(rects.length ? pairs.length : -1).toBe(0);
});

it("keeps the Isetan Men's destination and at most two clear secondaries in the saved street view", () => {
  // Daytime #1596 receipt, 2026-12-03 JST. Rebuild the saved follow pose in renderer coordinates.
  const w = 1440, h = 900, yaw = 2.8304377351340513;
  const avatar = new THREE.Vector3(485.5061681778757, 0.02, -622.7389225902248);
  const { pivotY, shoulder, lift, drop } = FOLLOW_CAT_NEXT;
  const { pivot, back, target } = followPose(avatar.clone().add(new THREE.Vector3(0, pivotY, 0)), yaw, 0.06, shoulder, lift, drop);
  const camera = new THREE.PerspectiveCamera(55, w / h, 0.05, 2000);
  camera.position.copy(pivot).addScaledVector(back, 2.254484419994898);
  camera.lookAt(target);
  const destination = "shop-sjk-isetan-mens";
  const doorway = new THREE.Vector3(482.3956, 1.3, -613.0668);
  // Use measured daylight chip widths. Put the extra store chips in a stress row where their boxes fit.
  const labels: Label[] = [
    [destination, "伊勢丹新宿店 メンズ館", [doorway.x, 3.7, doorway.z], 0, 155.8984375, 28, "endpoint", true, "none", true, false, 0],
    ["poi:exit:1", "出口（地上・北側・階段に隣接・屋根あり）", [-59.9, 2.4, -211.96], 0, 273, 28, "endpoint", true, "none", true, false, 0],
  ];
  const row: [id: string, name: string, width: number][] = [
    ["shop-sjk-isetan-honkan", "伊勢丹新宿店 本館", 132.375],
    ["shop-sjk-newoman", "ニュウマン新宿", 116.5234375],
    ["shop-sjk-keio", "京王百貨店", 93],
    ["shop-sjk-lumine1", "ルミネ新宿 ルミネ1", 137.2578125],
  ];
  row.forEach(([id, name, width], i) => {
    const across = (i - 1.5) * 3.6;
    const x = doorway.x + across * Math.cos(yaw), z = doorway.z - across * Math.sin(yaw);
    labels.push([id, name, [x, 2.4, z], 0, width, 28, "other", true, "none", false, false, 0]);
  });
  const pose: Pose = {
    w, h, mode: "walk", focusY: avatar.y, identityRegions: [], labels,
    camera: { position: camera.position.toArray(), rotation: camera.quaternion.toArray(), fov: camera.fov, near: camera.near, far: camera.far },
  };
  const depato = { avatar, destination, doorway };
  const legacy = renderPose(pose);
  expect(legacy).toHaveLength(labels.length);
  expect(renderPose({ ...pose, depato: { ...depato, previewNext: false } })).toEqual(legacy);
  const visible = renderPose({ ...pose, depato: { ...depato, previewNext: true } });
  expect(visible.map(({ poiId }) => poiId)).toContain(destination);
  expect(visible.filter(({ poiId }) => poiId !== destination).length).toBeLessThanOrEqual(2);
  expect(visible.map(({ poiId }) => poiId)).not.toContain("poi:exit:1");
  const rects = visible.map(({ rect }) => rect);
  expect(rects.flatMap((a, i) => rects.slice(i + 1).filter(b =>
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top))).toHaveLength(0);
});

it.each([0, 4.2])("separates coincident route endpoint buttons at anchor height %s", (y) => {
  const pose: Pose = {
    mode: "guide", w: 320, h: 180, focusY: 0, identityRegions: [],
    camera: { position: [0, 0, 10], rotation: [0, 0, 0, 1], fov: 50, near: 0.1, far: 100 },
    labels: [
      ["start", "Start", [0, y, 0], 0, 100, 26, "endpoint", true, "none", true, false, 0],
      ["dest", "Destination", [0, y, 0], 0, 120, 26, "endpoint", true, "none", true, false, 0],
    ],
  };
  const visible = renderPose(pose);
  expect(visible.map(({ poiId }) => poiId)).toEqual(["start", "dest"]);
  const [start, dest] = visible.map(({ rect }) => rect);
  expect(start!.bottom <= dest!.top || dest!.bottom <= start!.top).toBe(true);
  for (const { rect } of visible) {
    expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.bottom).toBeLessThanOrEqual(pose.h);
  }
});

it("shows the slice-route chips after earlier poses used up identity measurement attempts", () => {
  const retained = [
    renderPose(poses["slice-02-exit1-landing"], 10).some(({ poiId }) => poiId === "poi:elevator:2"),
    renderPose(poses["slice-03-b1-arrival"], 10).some(({ poiId }) => poiId === "poi:gate:2"),
    renderPose(poses["slice-04-b1-corridor"], 10).some(({ poiId }) => poiId === "poi:exit:5"),
  ];
  expect(retained).toEqual([true, true, true]);
});

// Desktop Shinjuku ?next=1 at 28 s. The subject box comes from the depth-tested crowd mask.
it("keeps the faded B1 exit pill clear of the commuter at 28 s", () => {
  const { box } = captured["shinjuku-b1-28s"];
  const overlaps = renderPose(poses["shinjuku-b1-28s"]).filter(({ rect }) =>
    rect.left < box.x1 && rect.right > box.x0 && rect.top < box.y1 && rect.bottom > box.y0);
  expect(overlaps.map(({ poiId }) => poiId)).toEqual([]);
});

it("keeps overview pills at the same positions when a commuter crosses them", () => {
  const capturedPose = poses["shinjuku-b1-28s"];
  const pose: Pose = { ...capturedPose, mode: "overview", labels: capturedPose.labels.filter(([id]) => id === "poi:exit:5") };
  const positions = (p: Pose) => renderPose(p).map(({ rect }) => [rect.x, rect.y]);
  expect(positions(pose)).toEqual(positions({ ...pose, commuter: undefined }));
});
