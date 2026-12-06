// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("depato tenant import", () => {
  it("removes a previously placed REJIIG alias while keeping the cafe and a brand-only listing", () => {
    const store = "isetan-shinjuku-mens";
    const source = new URL(`../data/depato-tenants/${store}.tsv`, import.meta.url);
    const [header, ...lines] = readFileSync(source, "utf8").split(/\r?\n/);
    const rejiig = lines.filter(line => line.startsWith("8F\t") && line.split("\t")[2] === "REJIIG");
    const brandOnly = lines.find(line => line.startsWith("8F\tニコライバーグマン\t"))!;
    const cafeZone = "エレベーター前";
    const tenants = rejiig.map(line => {
      const [, ja, en, category, zone] = line.split("\t");
      const zoneText = ja === "カフェ リジーグ" ? cafeZone : zone;
      return { ja, en, category: category!.replace(/\s*\[kind=\w+\]$/, ""), ...(zoneText && { zone_text: zoneText }), ...(zoneText === cafeZone && { placement: "A-12" }) };
    });

    const root = mkdtempSync(join(tmpdir(), "gteki-tenant-dedupe-"));
    try {
      const tools = join(root, "tools/depato");
      const data = join(root, "stations/shinjuku/data");
      const importer = join(tools, "import-tenants.mjs");
      const output = join(data, "depato-floors.json");
      mkdirSync(tools, { recursive: true });
      mkdirSync(join(data, "depato-tenants"), { recursive: true });
      copyFileSync(new URL("../../../tools/depato/import-tenants.mjs", import.meta.url), importer);
      writeFileSync(join(data, "depato-tenants", `${store}.tsv`), [header, ...rejiig, brandOnly].join("\n") + "\n");
      writeFileSync(output, JSON.stringify({
        stores: [{ id: store, floors: [{ level: "8F", label: { en: "8F" }, tenants }] }],
      }));

      execFileSync(process.execPath, [importer]);

      const imported = JSON.parse(readFileSync(output, "utf8")).stores[0].floors[0].tenants;
      expect(imported).toEqual([
        expect.objectContaining({ ja: "カフェ リジーグ", en: "REJIIG", category: "カフェ", zone_text: cafeZone, placement: "A-12" }),
        expect.objectContaining({ ja: "ニコライバーグマン", category: "趣味雑貨" }),
      ]);
    } finally {
      rmSync(root, { recursive: true });
    }
  });
});
