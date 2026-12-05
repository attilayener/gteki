// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getStationCameoCats,
  HERO_CAT_ROSTER,
  persistSelectedCatId,
  resolveSelectedCatId,
  type HeroCatId,
} from "./cat-roster.ts";

const cats = [
  ["ginger", "ginger-tabby", "Ginger Tabby with White Socks"],
  ["silver", "silver-tabby", "Round Silver Tabby"],
  ["calico", "tokyo-calico", "Tokyo Calico"],
] as const satisfies readonly (readonly [string, HeroCatId, string])[];

const params = (search = "") => new URLSearchParams(search);

afterEach(() => vi.unstubAllGlobals());

describe("hero cat profiles", () => {
  it("defines exactly the three hero cats with distinct coat and collar palettes", () => {
    expect(HERO_CAT_ROSTER.map(({ id }) => id)).toEqual(cats.map(([, id]) => id));
    expect(new Set(HERO_CAT_ROSTER.map(({ palette }) => palette.coat)).size).toBe(3);
    expect(new Set(HERO_CAT_ROSTER.map(({ palette }) => palette.collar)).size).toBe(3);
  });

  it.each(cats)("defines the %s cat's names, colors, and shipped model fallback", (alias, id, name) => {
    const profile = HERO_CAT_ROSTER.find((cat) => cat.id === id);
    expect(profile).toMatchObject({
      queryAlias: alias,
      displayName: { en: name, ja: expect.stringMatching(/\p{Script=Han}|\p{Script=Katakana}/u), "zh-TW": expect.stringMatching(/\p{Script=Han}/u) },
      palette: { coat: expect.stringMatching(/^#[\da-f]{6}$/i), collar: expect.stringMatching(/^#[\da-f]{6}$/i) },
    });
    expect(profile?.assets.modelGlbPath ?? profile?.assets.fallbackGlbPath).toBe("/avatars/cat.glb");
  });
});

describe("hero cat selection", () => {
  it.each(cats)("uses ?cat=%s ahead of storage without overwriting it", (alias, id) => {
    const getItem = vi.fn(() => id === "silver-tabby" ? "tokyo-calico" : "silver-tabby");
    const setItem = vi.fn();
    vi.stubGlobal("window", { localStorage: { getItem, setItem } });

    expect(resolveSelectedCatId(params(`?cat=${alias}`))).toBe(id);
    expect(getItem).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });

  it.each(cats)("round-trips the %s choice when no valid query override is present", (_alias, id) => {
    const values = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });

    persistSelectedCatId(id);
    expect([...values.values()]).toEqual([id]);
    expect(resolveSelectedCatId(params())).toBe(id);
    expect(resolveSelectedCatId(params("?cat=unknown"))).toBe(id);
  });

  it.each([null, "calico", "dog"])("defaults to ginger when storage contains %s", (saved) => {
    vi.stubGlobal("window", { localStorage: { getItem: () => saved } });
    expect(resolveSelectedCatId(params())).toBe("ginger-tabby");
  });

  it("works when no browser window is available", () => {
    vi.stubGlobal("window", undefined);
    expect(resolveSelectedCatId(params())).toBe("ginger-tabby");
    expect(resolveSelectedCatId(params("?cat=calico"))).toBe("tokyo-calico");
    expect(() => persistSelectedCatId("silver-tabby")).not.toThrow();
  });

  it("falls back when access to storage itself throws", () => {
    vi.stubGlobal("window", {
      get localStorage() { throw new Error("Storage is unavailable"); },
    });
    expect(resolveSelectedCatId(params())).toBe("ginger-tabby");
    expect(() => persistSelectedCatId("silver-tabby")).not.toThrow();
  });

  it("falls back when storage methods throw", () => {
    const denied = () => { throw new Error("Storage is unavailable"); };
    vi.stubGlobal("window", { localStorage: { getItem: denied, setItem: denied } });
    expect(resolveSelectedCatId(params())).toBe("ginger-tabby");
    expect(() => persistSelectedCatId("silver-tabby")).not.toThrow();
  });
});

describe("station cameos", () => {
  it.each(cats)("assigns the other two cats to stable, distinct spots when playing as %s", (_alias, activeId) => {
    for (const stationId of ["shinjuku", "ikebukuro", "another-station"]) {
      const cameos = getStationCameoCats(activeId, stationId);
      expect(cameos.map(({ catId }) => catId)).toEqual(cats.map(([, id]) => id).filter((id) => id !== activeId));
      expect(new Set(cameos.map(({ spotId }) => spotId)).size).toBe(2);
      expect(cameos.map((spot) => spot.stationId)).toEqual([stationId, stationId]);
      expect(getStationCameoCats(activeId, stationId)).toEqual(cameos);
    }
  });
});
