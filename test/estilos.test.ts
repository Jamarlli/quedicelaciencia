import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf-8");
const css = read("public/site.css");

/** Variables de un bloque `:root { … }` que empieza en `from`. */
function tokens(from: number): Record<string, string> {
  const start = css.indexOf(":root", from);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}
const light = tokens(0);
const dark = { ...light, ...tokens(css.indexOf("prefers-color-scheme: dark")) };

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

describe("styles (#91)", () => {
  it("every var(--x) used in the pages is defined in site.css", () => {
    const defined = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
    const files = ["public/index.html", "public/site.css", "src/client/main.ts", ...readdirSync(new URL("../src/worker/", import.meta.url)).filter((f) => f.endsWith(".ts")).map((f) => `src/worker/${f}`), "src/core/marcado.ts"];
    for (const f of files) for (const m of read(f).matchAll(/var\((--[\w-]+)/g)) expect(defined, `${f}: ${m[1]}`).toContain(m[1]);
  });

  it("colours reach WCAG AA in light and dark mode", () => {
    for (const [mode, t] of [["light", light], ["dark", dark]] as const) {
      for (const text of ["--ink", "--muted", "--subtle", "--accent-ink"])
        for (const bg of ["--bg", "--field"]) expect(contrast(t[text]!, t[bg]!), `${mode} ${text} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      for (const mark of ["--yes", "--no", "--partial", "--no_effect", "--inconclusive", "--accent"])
        expect(contrast(t[mark]!, t["--bg"]!), `${mode} ${mark}`).toBeGreaterThanOrEqual(3);
    }
  });
});
