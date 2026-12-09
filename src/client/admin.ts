// Panel de administración (#18): aprobar preguntas para buscadores y galería, ocultarlas o borrarlas;
// y exportar los reportes de clasificación (#19). Sin cuentas: la clave se guarda en este navegador.

interface SlugRow {
  slug: string;
  question: string;
  searches: number;
  best_phase: string;
  papers: number;
  updated_at: number;
  indexable: boolean;
  gallery: number;
}

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const KEY_STORAGE = "paperjev-admin-key";
let key = "";
try {
  key = localStorage.getItem(KEY_STORAGE) ?? "";
} catch {
  // sin almacenamiento
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const resp = await fetch(path, { ...init, headers: { "Content-Type": "application/json", "x-admin-key": key, ...init.headers } });
  if (resp.status === 404 && path.startsWith("/api/admin")) throw new Error("Clave no válida");
  if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${await resp.text()}`);
  return (await resp.json()) as T;
}

function showStatus(text: string, error = false) {
  $("status").textContent = text;
  $("status").style.color = error ? "#d1453b" : "";
}

async function load() {
  if (!key) return;
  showStatus("Cargando…");
  try {
    const rows = await api<SlugRow[]>("/api/admin/searches");
    $("rows").innerHTML = rows
      .map(
        (r) => `<tr data-slug="${esc(r.slug)}">
        <td><a href="/es/q/${esc(r.slug)}" target="_blank" rel="noopener">${esc(r.question)}</a>
          <div class="src">${esc(r.slug)} · ${r.searches} búsqueda(s) · ${r.papers} papers · ${r.best_phase} · ${new Date(r.updated_at).toLocaleString("es")}</div></td>
        <td><label><input type="checkbox" data-action="indexable" ${r.indexable ? "checked" : ""}> indexable</label></td>
        <td><select data-action="gallery">
          <option value="0" ${r.gallery === 0 ? "selected" : ""}>sin revisar</option>
          <option value="1" ${r.gallery === 1 ? "selected" : ""}>en galería</option>
          <option value="-1" ${r.gallery === -1 ? "selected" : ""}>oculta</option>
        </select></td>
        <td><button type="button" data-action="delete" class="danger">Borrar</button></td>
      </tr>`,
      )
      .join("");
    showStatus(`${rows.length} preguntas`);
  } catch (e) {
    showStatus((e as Error).message, true);
  }
}

$("rows").addEventListener("change", async (e) => {
  const el = e.target as HTMLInputElement | HTMLSelectElement;
  const slug = el.closest("tr")?.dataset.slug;
  if (!slug) return;
  const body = el.dataset.action === "indexable" ? { indexable: (el as HTMLInputElement).checked } : { gallery: Number(el.value) };
  try {
    await api(`/api/admin/searches/${slug}`, { method: "POST", body: JSON.stringify(body) });
    showStatus(`Guardado: ${slug}`);
  } catch (err) {
    showStatus((err as Error).message, true);
  }
});

$("rows").addEventListener("click", async (e) => {
  const el = e.target as HTMLElement;
  if (el.dataset.action !== "delete") return;
  const slug = el.closest("tr")?.dataset.slug;
  if (!slug || !confirm(`¿Borrar todas las búsquedas de «${slug}»? No se puede deshacer.`)) return;
  try {
    await api(`/api/admin/searches/${slug}`, { method: "DELETE" });
    el.closest("tr")?.remove();
    showStatus(`Borrada: ${slug}`);
  } catch (err) {
    showStatus((err as Error).message, true);
  }
});

$("key-form").addEventListener("submit", (e) => {
  e.preventDefault();
  key = ($("key") as HTMLInputElement).value.trim();
  try {
    localStorage.setItem(KEY_STORAGE, key);
  } catch {
    // sin almacenamiento
  }
  load();
});

$("export").addEventListener("click", async () => {
  try {
    const data = await api<unknown[]>("/api/admin/feedback");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    a.download = `paper-jev-feedback-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    showStatus(`${data.length} reportes exportados`);
  } catch (err) {
    showStatus((err as Error).message, true);
  }
});

($("key") as HTMLInputElement).value = key;
load();
