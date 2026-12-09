import { readFileSync, readdirSync } from "node:fs";

import { Miniflare, convertV4MiniflareOptions } from "miniflare";

/** D1 local (Miniflare, el mismo motor que `wrangler dev`) con las migraciones del repositorio. */
export async function localD1(): Promise<{ db: D1Database; dispose: () => Promise<void> }> {
  const mf = new Miniflare(
    convertV4MiniflareOptions({ modules: true, script: "export default { fetch() { return new Response('') } }", d1Databases: ["DB"] }),
  );
  const db = (await mf.getD1Database("DB")) as unknown as D1Database;
  const dir = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = readFileSync(new URL(file, dir), "utf-8").replace(/--.*$/gm, "");
    const statements = sql.split(";").map((x) => x.trim()).filter(Boolean);
    await db.batch(statements.map((x) => db.prepare(x)));
  }
  return { db, dispose: () => mf.dispose() };
}
