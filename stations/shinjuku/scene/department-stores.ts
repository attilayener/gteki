// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import data from "../data/department-stores.json";
import rollout from "../data/depato-rollout.json";
import { inside } from "./surface-street.ts";
import {
  LANDMARK_FACADE, LANDMARK_FLOOR_JOINT_M, LANDMARK_PIER_SPACING_M,
  LANDMARK_GLASS_ROUGHNESS, LANDMARK_STREET_BAND, LANDMARK_SIGN,
  LANDMARK_MAX_TEXTURE_PX, type LandmarkFacade,
} from "../../ikebukuro/scene/landmark-style.ts";

type Point = number[];
type Face = { kind: string; rings: Point[][] };
const vector = (p: Point) => new THREE.Vector3(p[0]!, p[2]!, -p[1]!);

function facePlane(face: Face) {
  const points = face.rings[0]!.map(vector), normal = new THREE.Vector3();
  for (let i = 0; i < points.length; i++) normal.add(points[i]!.clone().cross(points[(i + 1) % points.length]!));
  normal.normalize();
  const u = Math.abs(normal.y) > .9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(normal.z, 0, -normal.x).normalize();
  const v = normal.clone().cross(u).normalize(), origin = points[0]!;
  const rings = face.rings.map(r => r.map(p => {
    const delta = vector(p).sub(origin);
    return new THREE.Vector2(delta.dot(u), delta.dot(v));
  }));
  return { origin, u, v, normal, rings };
}

function facadeGeometry(face: Face) {
  const { rings } = facePlane(face), points = face.rings.flat().map(vector), xy = rings.flat();
  const indices = THREE.ShapeUtils.triangulateShape(rings[0]!, rings.slice(1)).flat();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(points.flatMap(p => p.toArray()), 3));
  const pier = (LANDMARK_PIER_SPACING_M[0] + LANDMARK_PIER_SPACING_M[1]) / 2;
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(xy.flatMap((p, i) => [p.x / pier, points[i]!.y / LANDMARK_FLOOR_JOINT_M]), 2));
  geometry.setIndex(indices); geometry.computeVertexNormals();
  return geometry;
}

function panel(center: THREE.Vector3, u: THREE.Vector3, v: THREE.Vector3, width: number, height: number, top: number, bottom: number) {
  const geometry = new THREE.PlaneGeometry(width, height), uv = geometry.attributes.uv!;
  for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - bottom + uv.getY(i) * (bottom - top));
  const normal = u.clone().cross(v);
  geometry.applyMatrix4(new THREE.Matrix4().makeBasis(u, v, normal).setPosition(center));
  return geometry;
}

/** Three draws per source building: real LOD2 mass, shut street glazing, baked name bands.
 * The shared Keio/Lumine 1 part uses one name band per store (two on the building).
 * No entrance anchors are inferred from search-only POIs.
 */
export function buildDepartmentStores(track: <T extends { dispose(): void }>(resource: T) => T) {
  const root = new THREE.Group(); root.name = "department-stores-next";
  for (const building of data.buildings) {
    const stores = data.stores.filter(s => s.buildingId === building.id), store = stores[0]!;
    const group = new THREE.Group(); group.name = `department-store:${building.id}`;
    group.userData.buildingId = group.userData.dataId = building.id;
    group.userData.poiIds = stores.map(s => s.poiId);
    group.userData.source = { tile: building.sourceTile, heightM: building.height, lod: 2 };
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = LANDMARK_MAX_TEXTURE_PX;
    const ctx = canvas.getContext("2d")!;
    const jaM = Math.min(LANDMARK_SIGN.maxJaLetterM, LANDMARK_FLOOR_JOINT_M / (1 + LANDMARK_SIGN.enScale + .4));
    const widths = stores.map(s => (s.ja.length + 1) * jaM);
    let streetY = 0;
    const rows = widths.map(width => { const top = streetY; streetY += canvas.width * LANDMARK_FLOOR_JOINT_M / width; return { top, bottom: streetY }; });
    stores.forEach((s, i) => {
      const { top, bottom } = rows[i]!;
      ctx.fillStyle = LANDMARK_SIGN.band; ctx.fillRect(0, top, canvas.width, bottom - top);
      ctx.fillStyle = LANDMARK_SIGN.letters; ctx.textAlign = "center";
      const ja = canvas.width / (s.ja.length + 1);
      ctx.font = `600 ${ja}px 'GTEki Sign JP'`; ctx.fillText(s.ja, canvas.width / 2, top + ja * 1.05);
      ctx.font = `600 ${ja * LANDMARK_SIGN.enScale}px 'GTEki Sign JP'`;
      ctx.fillText(s.en, canvas.width / 2, top + ja * (1.15 + LANDMARK_SIGN.enScale), canvas.width * .94);
    });
    // A shallow, closed shopfront: warm glass, bronze frames, no content or void.
    const streetHeight = canvas.height - streetY;
    ctx.fillStyle = LANDMARK_SIGN.band; ctx.fillRect(0, streetY, canvas.width, streetHeight);
    ctx.fillStyle = "#60574d"; ctx.fillRect(12, streetY + 12, canvas.width - 24, streetHeight - 24);
    ctx.fillStyle = LANDMARK_STREET_BAND.glow; ctx.fillRect(24, streetY + 24, canvas.width - 48, streetHeight * .18);
    const atlas = track(new THREE.CanvasTexture(canvas)); atlas.colorSpace = THREE.SRGBColorSpace;
    const relief = document.createElement("canvas"); relief.width = relief.height = LANDMARK_MAX_TEXTURE_PX;
    const bump = relief.getContext("2d")!;
    bump.fillStyle = "#ffffff"; bump.fillRect(0, 0, relief.width, relief.height);
    bump.fillStyle = "#777777"; bump.fillRect(0, 0, relief.width, 12);
    bump.fillStyle = "#aaaaaa"; bump.fillRect(0, 0, 24, relief.height);
    if (store.upper === "glazed") { bump.fillStyle = "#777777"; bump.fillRect(0, relief.height * .75, relief.width, relief.height * .2); }
    const joints = track(new THREE.CanvasTexture(relief)); joints.wrapS = joints.wrapT = THREE.RepeatWrapping; joints.colorSpace = THREE.SRGBColorSpace;
    const facade = track(new THREE.MeshStandardMaterial({
      color: LANDMARK_FACADE[store.facade as LandmarkFacade], side: THREE.DoubleSide,
      roughness: store.upper === "glazed" ? LANDMARK_GLASS_ROUGHNESS : .8,
      map: joints, bumpMap: joints, bumpScale: .15, fog: false,
    }));
    // 2026-11-22 JST: keep the two bright stone landmarks below the look-frame sky.
    if (store.poiId === "shop-sjk-isetan-honkan") facade.color.multiplyScalar(.5);
    const street = track(new THREE.MeshStandardMaterial({ map: atlas, emissiveMap: atlas,
      emissive: LANDMARK_STREET_BAND.glow, emissiveIntensity: LANDMARK_STREET_BAND.maxEmissive,
      roughness: LANDMARK_GLASS_ROUGHNESS, side: THREE.DoubleSide, fog: false }));
    // 2026-11-24 JST: preserve atlas contrast on every sun-facing name band.
    const sign = track(new THREE.MeshBasicMaterial({ map: atlas, side: THREE.FrontSide, fog: false }));
    const entrance = rollout.stores.find(row => row.buildingId === building.id &&
      (row.id === "newoman-shinjuku" || row.id === "shinjuku-marui-annex"))?.entrance;
    // These entry walls share the preview footprint. Keep the LOD2 skin ahead
    // of the 16 cm interior wall, including the shared corners and street band.
    const surfaces = (building.surfaces as Face[]).map(face => {
      if (!entrance) return face;
      const [x, z] = entrance.point, [nx, nz] = entrance.inward;
      return { ...face, rings: face.rings.map(ring => ring.map(p => {
        const [px, north, y] = p;
        const depth = (px! - x!) * nx! + (-north! - z!) * nz!;
        return Math.abs(depth) < 0.05 ? [px! - 0.2 * nx!, north! + 0.2 * nz!, y!] : p;
      })) };
    });
    const facadeParts = surfaces.map(facadeGeometry), streetParts: THREE.BufferGeometry[] = [], signParts: THREE.BufferGeometry[] = [];
    const ring = building.rings[0]!;
    // The simplified footprint does not follow the recessed LOD2 shopfronts.
    for (const source of surfaces.filter(f => f.kind === "wall")) {
      const face = facePlane(source);
      if (Math.abs(face.normal.y) > .01) continue;
      const height = LANDMARK_STREET_BAND.heightM[0];
      const spans = [.1, height / 2 + .1, height + .1].map(y => {
        const level = (y - face.origin.y) / face.v.y;
        const xs = face.rings[0]!.flatMap((a, i, ring) => {
          const b = ring[(i + 1) % ring.length]!;
          return (a.y > level) !== (b.y > level) ? [a.x + (b.x - a.x) * (level - a.y) / (b.y - a.y)] : [];
        });
        return { left: Math.min(...xs), right: Math.max(...xs) };
      });
      const left = Math.max(...spans.map(p => p.left)), right = Math.min(...spans.map(p => p.right));
      if (right <= left) continue; // Upper walls have no street-level span.
      const center = face.origin.clone().addScaledVector(face.u, (left + right) / 2).setY(height / 2 + .1);
      const probe = center.clone().addScaledVector(face.normal, .2);
      if (inside({ x: probe.x, y: -probe.z }, [building.rings])) face.normal.negate();
      const v = new THREE.Vector3(0, 1, 0), u = v.clone().cross(face.normal);
      const bays = Math.max(1, Math.round((right - left) / 3)), width = (right - left) / bays;
      for (let bay = 0; bay < bays; bay++) {
        const bayCenter = center.clone().addScaledVector(u, (bay + .5 - bays / 2) * width).addScaledVector(face.normal, .06);
        streetParts.push(panel(bayCenter, u, v, width, height, streetY / canvas.height, 1));
      }
      for (let bay = 0; bay <= bays; bay++) {
        const mullion = new THREE.BoxGeometry(.14, height, .18);
        const uv = mullion.attributes.uv!;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, 0, 1 - (streetY + 2) / canvas.height);
        mullion.applyMatrix4(new THREE.Matrix4().makeBasis(u, v, face.normal).setPosition(center.clone().addScaledVector(u, (bay - bays / 2) * width).addScaledVector(face.normal, .14)));
        streetParts.push(mullion);
      }
    }
    const usedFaces = new Set<Face>();
    stores.forEach((s, row) => s.signs.forEach(({ edge, along }) => {
      const a = vector([...ring[edge]!, 0]), b = vector([...ring[(edge + 1) % ring.length]!, 0]), target = a.clone().lerp(b, along);
      // Use the real wall's span across the first-floor name band, below every roof.
      const candidates = surfaces.filter(f => f.kind === "wall" && !usedFaces.has(f)).map(source => ({ ...facePlane(source), source })).filter(f => Math.abs(f.normal.y) < .01).map(f => {
        const bottom = (LANDMARK_FLOOR_JOINT_M - f.origin.y) / f.v.y;
        const top = (2 * LANDMARK_FLOOR_JOINT_M - f.origin.y) / f.v.y;
        const spans = [bottom, (bottom + top) / 2, top].map(y => {
          const xs = f.rings[0]!.flatMap((a, i, ring) => {
            const b = ring[(i + 1) % ring.length]!;
            return (a.y > y) !== (b.y > y) ? [a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y)] : [];
          });
          return { left: Math.min(...xs), right: Math.max(...xs) };
        });
        const left = Math.max(...spans.map(p => p.left)), right = Math.min(...spans.map(p => p.right));
        return { ...f, width: right - left, left, right, bottom, top };
      }).filter(f => f.width >= s.ja.length).sort((f, g) => {
        const distance = (p: typeof f) => p.origin.clone().addScaledVector(p.u, (p.left + p.right) / 2).setY(0).distanceTo(target);
        return distance(f) - distance(g);
      });
      const face = candidates[0]!;
      usedFaces.add(face.source);
      const width = Math.min(face.width * .9, widths[row]!);
      const height = LANDMARK_FLOOR_JOINT_M * width / widths[row]!;
      const center = face.origin.clone().addScaledVector(face.u, (face.left + face.right) / 2).setY(LANDMARK_FLOOR_JOINT_M + height / 2);
      // PLATEAU wall winding varies; the sign must face out of the footprint.
      const probe = center.clone().addScaledVector(face.normal, .2);
      if (inside({ x: probe.x, y: -probe.z }, [building.rings])) { face.normal.negate(); face.u.negate(); }
      center.addScaledVector(face.normal, .04);
      signParts.push(panel(center, face.u, face.v, width, height, rows[row]!.top / canvas.height, rows[row]!.bottom / canvas.height));
    }));
    for (const [name, parts, material] of [["facade", facadeParts, facade], ["street", streetParts, street], ["sign", signParts, sign]] as const) {
      const geometry = track(mergeGeometries(parts, false)!); parts.forEach(p => p.dispose());
      const mesh = new THREE.Mesh(geometry, material); mesh.name = `${group.name}:${name}`; group.add(mesh);
    }
    root.add(group);
  }
  return root;
}
