import { describe, expect, it } from "vitest";

import { createApp } from "../src/worker/app";
import { sitemapXml } from "../src/worker/indexing";
import { CONTADOR } from "../src/worker/layout";
import { mockFetch, testEnv } from "./helpers";

const get = (path: string, env = testEnv()) => createApp({ fetchFn: mockFetch({}).fn }).request(`https://x.test${path}`, {}, env);

describe("how it works, privacy and legal pages (#20)", () => {
  it("exist in Spanish and English, without JavaScript, with their alternates", async () => {
    for (const [path, lang, text] of [
      ["/es/como-funciona", "es", "No es una revisión sistemática"],
      ["/en/how-it-works", "en", "It is not a systematic review"],
      ["/es/privacidad", "es", "No usamos cookies"],
      ["/en/privacy", "en", "We use no cookies"],
    ] as const) {
      const resp = await get(path);
      expect(resp.status, path).toBe(200);
      const html = await resp.text();
      expect(html).toContain(`<html lang="${lang}">`);
      expect(html).toContain(text);
      expect(html).toContain(CONTADOR);
      expect(html.replace(CONTADOR, "")).not.toContain("<script");
      expect(html).toMatch(/hreflang="(es|en)"/);
    }
  });

  it("the explanation covers sources, Jev, weighting, limitations and credits", async () => {
    const html = await (await get("/es/como-funciona")).text();
    for (const s of ["Europe PMC", "OpenAlex", "Semantic Scholar", "arXiv", "Jev", "Sesgo de publicación", "Solo lee abstracts", "Thank you to arXiv"]) expect(html, s).toContain(s);
  });

  it("privacy lists what is and is not stored, the services involved and the contact", async () => {
    const html = await (await get("/es/privacidad")).text();
    for (const s of ["No guardamos tu IP", "hash", "contador de visitas", "TypeSafe", "MyMemory", "Cloudflare", "No escribas datos personales"]) expect(html, s).toContain(s);
    expect(html).toContain("se publicará aquí antes del lanzamiento");
    const withEmail = await (await get("/en/privacy", testEnv({ CONTACT_EMAIL: "hola@example.org" }))).text();
    expect(withEmail).toContain('<a href="mailto:hola@example.org">hola@example.org</a>');
  });

  it("are indexable and carry a description and the share image", async () => {
    for (const path of ["/es/como-funciona", "/en/how-it-works", "/es/privacidad", "/en/privacy"]) {
      const html = await (await get(path)).text();
      expect(html, path).toMatch(/<meta name="description" content="[^"]{20,}">/);
      expect(html, path).toContain('<meta property="og:type" content="website">');
      expect(html, path).toContain('<meta property="og:image" content="https://x.test/og.png">');
      expect(html, path).toContain(`<meta property="og:url" content="https://x.test${path}">`);
      expect(html, path).not.toContain("noindex");
    }
  });

  it("they are in the sitemap", () => {
    const xml = sitemapXml("https://x.test", []);
    for (const p of ["/es/como-funciona", "/en/how-it-works", "/es/privacidad", "/en/privacy"]) expect(xml).toContain(`<loc>https://x.test${p}</loc>`);
  });
});

describe("Cloudflare Web Analytics (#24)", () => {
  it("only with a token: beacon in the Worker pages, token in /api/config and a line in the privacy page", async () => {
    const on = testEnv({ WEB_ANALYTICS_TOKEN: "abc123" });
    const html = await (await get("/es/privacidad", on)).text();
    expect(html).toContain(`<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"abc123"}'></script>`);
    expect(html).toContain("Web Analytics");
    expect(((await (await get("/api/config", on)).json()) as { web_analytics_token: string }).web_analytics_token).toBe("abc123");
    const off = await (await get("/es/privacidad")).text();
    expect(off).not.toContain("cloudflareinsights");
    expect(off).not.toContain("Web Analytics");
  });
});
