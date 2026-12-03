import type { Instruction } from "@gteki/navigation";

export function guideCardText(ins: Pick<Instruction, "text">, opts: { arrived: boolean; connector: boolean; name: string; lang: "en" | "ja"; next?: boolean; keepDistance?: boolean; t: { arrived: string; arrivedAt: (name: string) => string } }): { line: string; detail: string | null } {
  if (opts.arrived && opts.connector) return { line: ins.text, detail: null };
  if (opts.next && opts.arrived && !opts.connector) return { line: opts.name ? opts.t.arrivedAt(opts.name) : opts.t.arrived, detail: ins.text };
  if (!opts.arrived || opts.connector) {
    if (!opts.next) return { line: ins.text, detail: null };
    const clean = ins.text.replace(/GL[–-]B1 landing/g, "B1");
    const clauses = opts.lang === "ja"
      ? clean.split(/[、。…]/)
      : clean.split(/,|(?<!\d)\.|\.(?!\d)|…/);
    let clause = clauses.filter((part) => part.trim()).length === 1 && !clean.includes("…") ? clean.trim() : clauses[0]!.trim();
    const walkOnly = opts.lang === "ja"
      ? /^約\s*[\d.]+\s*m進み$/i.test(clause)
      : /^walk\s+(?:about|approximately|~)?\s*[\d.]+\s*m$/i.test(clause);
    if (walkOnly && clauses.length > 1) {
      clause = clauses[1]!.trim().replace(/^then\s+/i, "");
      if (opts.lang === "en") clause = clause.charAt(0).toUpperCase() + clause.slice(1);
    }
    const line = clause.length <= 36 ? clause : clause.slice(0, 36).replace(/\s+\S*$/, "");
    const compact = line || clause.slice(0, 36);
    if (opts.keepDistance) {
      const primary = clean.split(/[。…]|(?<!\d)\.|\.(?!\d)/, 1)[0]!.trim();
      const distance = primary.match(/(?:約|~)\s*\d+(?:\.\d+)?\s*m\b/);
      if (distance && !compact.includes(distance[0])) {
        const throughDistance = primary.slice(0, distance.index! + distance[0].length);
        return { line: throughDistance.length <= 36 ? throughDistance : `${clause.slice(0, 35 - distance[0].length).trimEnd()} ${distance[0]}`, detail: ins.text };
      }
    }
    return { line: compact, detail: ins.text };
  }
  const bases = opts.lang === "ja"
    ? ["目的地に到着", "改札外側に到着（改札内は未モデル化）"]
    : ["Arrive at destination", "Arrived at the public side of the gate (inside the gate is not modelled)"];
  return { line: opts.name ? opts.t.arrivedAt(opts.name) : opts.t.arrived, detail: bases.includes(ins.text) ? null : ins.text };
}

export function escalatorArrow(startZ: number, endZ: number): string {
  return endZ > startZ ? "↑" : "↓";
}
