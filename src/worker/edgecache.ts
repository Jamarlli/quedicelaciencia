/**
 * Caché en el borde (Cache API de Cloudflare) de las páginas de las fuentes (#47). Idea tomada de
 * papertok: una página de OpenAlex cuesta presupuesto diario, y distintas preguntas, «Actualizar»
 * o la exhaustiva tras la rápida repiten las mismas consultas. Solo se guardan respuestas buenas
 * (un fallo no se queda horas en la caché) y sin avisos (p. ej. el de OpenAlex sin clave).
 *
 * La caché es por centro de datos de Cloudflare, gratis y sin escrituras en D1. En los tests
 * (Node) no existe `caches` y simplemente no se usa.
 */

export const EDGE_TTL_SECONDS = 6 * 60 * 60;
const ORIGIN = "https://cache.paper-jev.internal/";

export async function edgeCached<T extends { notice?: string }>(key: string, produce: () => Promise<T>, ttl = EDGE_TTL_SECONDS): Promise<T> {
  const cache = typeof caches !== "undefined" ? (caches as unknown as { default?: Cache }).default : undefined;
  if (!cache) return produce();
  const request = new Request(ORIGIN + key);
  try {
    const hit = await cache.match(request);
    if (hit) return (await hit.json()) as T;
  } catch (e) {
    console.warn(`caché del borde no disponible: ${e}`);
  }
  const value = await produce();
  if (!value.notice) {
    try {
      await cache.put(request, new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json", "Cache-Control": `public, s-maxage=${ttl}` } }));
    } catch (e) {
      console.warn(`no se pudo guardar en la caché del borde: ${e}`);
    }
  }
  return value;
}
