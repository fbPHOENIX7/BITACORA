const $ = (id) => document.getElementById(id);
const STORAGE_KEY = "bitacora-workspace-v2";
const CONFIG_KEY = "bitacora-supabase-config-v1";
const DB_NAME = "bitacora-evidence-v1";
const MAX_FILE_SIZE = 20 * 1024 * 1024;
const TYPE_META = {
  actividad: { label: "Actividad", color: "#80adff" },
  objetivo: { label: "Objetivo", color: "#8ce0b4" },
  interrupcion: { label: "Interrupción", color: "#ffd17e" },
  nota: { label: "Nota privada", color: "#b9a4ff" }
};
const STATUS_LABELS = { pendiente: "Pendiente", en_curso: "En curso", completada: "Completada", bloqueada: "Bloqueada" };
const PRIORITY_LABELS = { baja: "Baja", media: "Media", alta: "Alta", urgente: "Urgente" };
const state = {
  records: [],
  selectedDate: startOfDay(new Date()),
  calendarDate: startOfDay(new Date()),
  calendarMode: "month",
  activeView: "dayView",
  activeType: "actividad",
  pendingFiles: [],
  editingId: null,
  supabase: null,
  cloudConfigured: false,
  cloudSession: null,
  currentUser: null,
  dbPromise: null,
  realtimeChannel: null,
  realtimeReloadTimer: null,
  toastTimer: null
};

const pad = (n) => String(n).padStart(2, "0");
const dateKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const parseDate = (value) => { const [y, m, d] = value.split("-").map(Number); return new Date(y, m - 1, d); };
function startOfDay(date) { return new Date(date.getFullYear(), date.getMonth(), date.getDate()); }
const addDays = (date, days) => { const d = new Date(date); d.setDate(d.getDate() + days); return d; };
const startOfWeek = (date) => { const d = startOfDay(date); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; };
const formatLong = (date) => date.toLocaleDateString("es-AR", { day: "numeric", month: "long", year: "numeric" });
const formatShort = (date) => date.toLocaleDateString("es-AR", { day: "2-digit", month: "short" }).replace(".", "");
const formatMonth = (date) => date.toLocaleDateString("es-AR", { month: "long", year: "numeric" });
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const escapeHTML = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (value) => { try { const u = new URL(value); return ["http:", "https:"].includes(u.protocol) ? u.href : ""; } catch { return ""; } };
const minutesBetween = (start, end) => {
  if (!start || !end) return 0;
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  let minutes = eh * 60 + em - (sh * 60 + sm);
  if (minutes < 0) minutes += 1440;
  return Math.max(0, minutes);
};
function timeSlots(records) {
  const slots = new Set();
  for (const r of records) {
    if (!r.date || !/^\d{2}:\d{2}$/.test(r.start_time || "") || !/^\d{2}:\d{2}$/.test(r.end_time || "")) continue;
    const [h,m] = r.start_time.split(":").map(Number);
    const [eh,em] = r.end_time.split(":").map(Number);
    if (h>23 || eh>23 || m>59 || em>59) continue;
    const start = Date.parse(r.date + "T00:00:00Z") / 60000 + h*60+m;
    const duration = minutesBetween(r.start_time,r.end_time);
    if (!Number.isFinite(start)) continue;
    for(let i=0;i<duration;i++) slots.add(start+i);
  }
  return slots;
}
const uniqueMinutes = records => timeSlots(records).size;
function effectiveMinutes(activities, interruptions) {
  const work = timeSlots(activities);
  for (const minute of timeSlots(interruptions)) work.delete(minute);
  return work.size;
}
const durationLabel = (minutes) => {
  if (!minutes) return "0 min";
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
};
const timeLabel = (entry) => entry.start_time && entry.end_time ? `${entry.start_time}–${entry.end_time}` : entry.start_time ? `Desde ${entry.start_time}` : entry.end_time ? `Hasta ${entry.end_time}` : "Horario no indicado";
const sortedRecords = (records) => [...records].sort((a, b) => (a.date + (a.start_time || "99:99")).localeCompare(b.date + (b.start_time || "99:99")));
const currentDayRecords = () => sortedRecords(state.records.filter((r) => r.date === dateKey(state.selectedDate)));
const showToast = (message) => {
  const toast = $("toast"); toast.textContent = message; toast.classList.add("show");
  clearTimeout(state.toastTimer); state.toastTimer = setTimeout(() => toast.classList.remove("show"), 2800);
};

function readLocalRecords() {
  try { const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]"); return Array.isArray(parsed) ? parsed : []; }
  catch { return []; }
}
function saveLocalRecords() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.records));
}
function openEvidenceDB() {
  if (!("indexedDB" in window)) return Promise.resolve(null);
  if (state.dbPromise) return state.dbPromise;
  state.dbPromise = new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => { const db = request.result; if (!db.objectStoreNames.contains("files")) db.createObjectStore("files", { keyPath: "id" }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
  return state.dbPromise;
}
async function storeLocalFile(file) {
  const db = await openEvidenceDB();
  if (!db) throw new Error("El navegador no permite almacenar evidencias.");
  const id = uid();
  await new Promise((resolve, reject) => {
    const tx = db.transaction("files", "readwrite");
    tx.objectStore("files").put({ id, name: file.name, type: file.type, size: file.size, blob: file });
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error || new Error("No se pudo guardar el archivo."));
  });
  return { id, name: file.name, type: file.type, size: file.size, storage: "local" };
}
async function getLocalFile(id) {
  const db = await openEvidenceDB(); if (!db) return null;
  return new Promise((resolve) => {
    const request = db.transaction("files", "readonly").objectStore("files").get(id);
    request.onsuccess = () => resolve(request.result || null); request.onerror = () => resolve(null);
  });
}
async function uploadEvidence(file, recordId) {
  if (file.size > MAX_FILE_SIZE) throw new Error(`“${file.name}” supera el límite de 20 MB.`);
  if (state.cloudSession && state.supabase) {
    const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100);
    const path = `${state.currentUser.id}/${recordId}/${uid()}-${cleanName}`;
    const { error } = await state.supabase.storage.from("evidence").upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false });
    if (error) throw error;
    return { path, name: file.name, type: file.type, size: file.size, storage: "cloud" };
  }
  return await storeLocalFile(file);
}
async function downloadEvidence(attachment) {
  try {
    let blob;
    if (attachment.storage === "cloud" && state.supabase) {
      const { data, error } = await state.supabase.storage.from("evidence").download(attachment.path);
      if (error) throw error; blob = data;
    } else {
      const stored = await getLocalFile(attachment.id);
      if (!stored) throw new Error("El archivo ya no está disponible en este navegador.");
      blob = stored.blob;
    }
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = attachment.name || "evidencia"; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  } catch (error) { showToast(error.message || "No se pudo descargar la evidencia."); }
}
async function deleteCloudEvidence(attachments) {
  if (!state.supabase || !state.cloudSession) return;
  const paths = (attachments || []).filter((a) => a.storage === "cloud" && a.path).map((a) => a.path);
  if (paths.length) await state.supabase.storage.from("evidence").remove(paths);
}
function fileToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(blob);
  });
}
function dataUrlToBlob(dataUrl) {
  const [meta, encoded] = dataUrl.split(",");
  const mime = (meta.match(/data:(.*?);base64/) || [])[1] || "application/octet-stream";
  const binary = atob(encoded); const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function normalizeRecord(input) {
  return {
    id: input.id || uid(),
    user_id: state.currentUser?.id || input.user_id || null,
    date: input.date || dateKey(state.selectedDate),
    type: TYPE_META[input.type] ? input.type : "actividad",
    title: String(input.title || "Registro sin título").slice(0, 140),
    description: input.description || "",
    start_time: input.start_time || null,
    end_time: input.end_time || null,
    project: input.project || "",
    result: input.result || "",
    status: STATUS_LABELS[input.status] ? input.status : "en_curso",
    priority: PRIORITY_LABELS[input.priority] ? input.priority : "media",
    impact: input.impact || null,
    next_step: input.next_step || "",
    link: input.link || "",
    attachments: Array.isArray(input.attachments) ? input.attachments : [],
    created_at: input.created_at || new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
}
function recordPayload(record) {
  const { id, user_id, date, type, title, description, start_time, end_time, project, result, status, priority, impact, next_step, link, attachments, created_at, updated_at } = record;
  return { id, user_id, date, type, title, description, start_time: start_time || null, end_time: end_time || null, project, result, status, priority, impact, next_step, link, attachments, created_at, updated_at };
}

async function loadCloudRecords() {
  if (!state.supabase || !state.currentUser) return;
  const { data, error } = await state.supabase.from("entries").select("*").order("date", { ascending: false }).order("start_time", { ascending: true });
  if (error) { showToast(`No se pudieron cargar los registros: ${error.message}`); return; }
  state.records = data || [];
  renderAll();
}
function stopRealtimeSync() {
  if (state.realtimeReloadTimer) clearTimeout(state.realtimeReloadTimer);
  state.realtimeReloadTimer = null;
  if (state.realtimeChannel && state.supabase) state.supabase.removeChannel(state.realtimeChannel);
  state.realtimeChannel = null;
}
function startRealtimeSync() {
  if (!state.supabase || !state.currentUser) return;
  stopRealtimeSync();
  const userId = state.currentUser.id;
  state.realtimeChannel = state.supabase
    .channel(`bitacora-entries-${userId}`)
    .on("postgres_changes", {
      event: "*",
      schema: "public",
      table: "entries",
      filter: `user_id=eq.${userId}`
    }, () => {
      if (state.realtimeReloadTimer) clearTimeout(state.realtimeReloadTimer);
      state.realtimeReloadTimer = setTimeout(() => loadCloudRecords(), 250);
    })
    .subscribe((status) => {
      if (status === "SUBSCRIBED") {
        $("syncState").innerHTML = "<i></i> NUBE · EN VIVO";
        $("footerMessage").textContent = "Sincronización en tiempo real activa.";
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        $("syncState").innerHTML = "<i></i> NUBE · RECONECTANDO";
        $("footerMessage").textContent = "Sincronización en pausa; se reintentará automáticamente.";
      }
    });
}
async function persistRecord(record) {
  const normalized = normalizeRecord(record);
  if (state.cloudSession && state.supabase) {
    normalized.user_id = state.currentUser.id;
    const { error } = await state.supabase.from("entries").upsert(recordPayload(normalized));
    if (error) throw error;
  } else {
    const index = state.records.findIndex((r) => r.id === normalized.id);
    if (index >= 0) state.records[index] = normalized; else state.records.push(normalized);
    saveLocalRecords();
  }
  const index = state.records.findIndex((r) => r.id === normalized.id);
  if (index >= 0) state.records[index] = normalized; else state.records.push(normalized);
  return normalized;
}
async function removeRecord(record) {
  if (state.cloudSession && state.supabase) {
    await deleteCloudEvidence(record.attachments);
    const { error } = await state.supabase.from("entries").delete().eq("id", record.id);
    if (error) throw error;
  } else {
    state.records = state.records.filter((r) => r.id !== record.id); saveLocalRecords();
  }
  state.records = state.records.filter((r) => r.id !== record.id);
}

function setType(type) {
  state.activeType = type;
  document.querySelectorAll(".type-tab").forEach((button) => button.classList.toggle("active", button.dataset.type === type));
  $("impactField").classList.toggle("hidden", type !== "interrupcion");
  $("entryStatus").disabled = type === "nota";
}
function resetEntryForm() { $("extraFields").open=false;
  $("entryForm").reset(); $("entryId").value = ""; $("entryDate").value = dateKey(state.selectedDate);
  $("entryStatus").value = "en_curso"; $("entryPriority").value = "media";
  $("fileList").innerHTML = ""; state.pendingFiles = []; state.editingId = null;
  $("cancelEdit").classList.add("hidden"); $("saveEntry").textContent = "Guardar registro ↗";
  setType("actividad");
}
function populateEntryForm(record) { $("extraFields").open=true;
  state.editingId = record.id; $("entryId").value = record.id;
  $("entryTitle").value = record.title || ""; $("entryDescription").value = record.description || "";
  $("entryDate").value = record.date; $("entryProject").value = record.project || "";
  $("entryStart").value = record.start_time || ""; $("entryEnd").value = record.end_time || "";
  $("entryStatus").value = record.status || "en_curso"; $("entryPriority").value = record.priority || "media";
  $("entryImpact").value = record.impact || "medio"; $("entryResult").value = record.result || "";
  $("entryNext").value = record.next_step || ""; $("entryLink").value = record.link || "";
  state.pendingFiles = [];
  $("fileList").innerHTML = (record.attachments || []).map((a) => `<span class="file-chip">✓ ${escapeHTML(a.name)}</span>`).join("");
  $("cancelEdit").classList.remove("hidden"); $("saveEntry").textContent = "Guardar cambios ↗";
  setType(record.type); $("capturePanel").scrollIntoView({ behavior: "smooth", block: "start" });
}
async function handleEntrySubmit(event) {
  event.preventDefault();
  const title = $("entryTitle").value.trim();
  if (!title) return;
  const old = state.editingId ? state.records.find((r) => r.id === state.editingId) : null;
  const record = normalizeRecord({
    ...(old || {}), id: state.editingId || uid(), date: $("entryDate").value || dateKey(state.selectedDate),
    type: state.activeType, title, description: $("entryDescription").value.trim(),
    start_time: $("entryStart").value || null, end_time: $("entryEnd").value || null,
    project: $("entryProject").value.trim(), status: $("entryStatus").value,
    priority: $("entryPriority").value, impact: state.activeType === "interrupcion" ? $("entryImpact").value : null,
    result: $("entryResult").value.trim(), next_step: $("entryNext").value.trim(),
    link: $("entryLink").value.trim(), attachments: old?.attachments || []
  });
  const submit = $("saveEntry"); submit.disabled = true; submit.textContent = "Guardando…";
  try {
    for (const file of state.pendingFiles) record.attachments.push(await uploadEvidence(file, record.id));
    await persistRecord(record);
    state.selectedDate = parseDate(record.date); state.calendarDate = startOfDay(state.selectedDate);
    resetEntryForm(); $("selectedDate").value = dateKey(state.selectedDate);
    renderAll(); showToast(old ? "Registro actualizado." : "Registro guardado.");
  } catch (error) {
    showToast(error.message || "No se pudo guardar el registro.");
  } finally {
    submit.disabled = false; submit.textContent = state.editingId ? "Guardar cambios ↗" : "Guardar registro ↗";
  }
}

function renderDateHeader() {
  $("todayChip").textContent = formatLong(new Date()).toUpperCase();
  $("selectedDate").value = dateKey(state.selectedDate);
}
function renderStats() {
  const records = currentDayRecords();
  const goals = records.filter((r) => r.type === "objetivo");
  const completed = goals.filter((r) => r.status === "completada").length;
  const activities = records.filter((r) => r.type === "actividad");
  const interruptions = records.filter((r) => r.type === "interrupcion");
  const workMinutes = uniqueMinutes(activities);
  const interruptionMinutes = uniqueMinutes(interruptions);
  $("statGoals").textContent = `${completed}/${goals.length}`;
  $("statActivities").textContent = activities.length;
  $("statEffective").textContent = durationLabel(effectiveMinutes(activities, interruptions)).replace(" min", "m");
  $("statTotalTime").textContent = `${durationLabel(workMinutes)} de actividad sin duplicar · referencia 8 h`;
  $("statInterruptions").textContent = interruptions.length;
  $("statInterruptTime").textContent = `${durationLabel(interruptionMinutes)} registrados`;
}
function renderTimeline() {
  const records = currentDayRecords().filter((r) => r.type !== "objetivo");
  const container = $("timeline");
  if (!records.length) {
    container.innerHTML = '<div class="empty-state"><strong>Tu jornada empieza acá.</strong>Registrá una actividad, un avance, una interrupción o una nota privada.</div>';
    return;
  }
  container.innerHTML = '<div class="timeline-list">' + records.map((r) => {
    const meta = TYPE_META[r.type] || TYPE_META.actividad;
    const link = safeUrl(r.link);
    const attachments = (r.attachments || []).map((a, i) => `<button class="attachment-link" data-record="${escapeHTML(r.id)}" data-attachment="${i}" type="button">↓ ${escapeHTML(a.name)}</button>`).join("");
    return `<article class="timeline-item">
      <div class="timeline-time">${escapeHTML(timeLabel(r))}</div><div class="timeline-dot" style="--item-color:${meta.color}"></div>
      <div><div class="timeline-title">${escapeHTML(r.title)}</div>
        <div class="timeline-meta">${meta.label.toUpperCase()}${r.project ? " · " + escapeHTML(r.project) : ""}</div>
        <span class="tag ${r.status === "completada" ? "done" : ""}">${escapeHTML(STATUS_LABELS[r.status] || "En curso")}</span>
        <span class="tag ${["alta","urgente"].includes(r.priority) ? "high" : ""}">Prioridad ${escapeHTML(PRIORITY_LABELS[r.priority] || "Media")}</span>
        ${r.impact ? `<span class="tag">Impacto ${escapeHTML(r.impact)}</span>` : ""}
        ${r.description ? `<div class="timeline-description">${escapeHTML(r.description)}</div>` : ""}
        ${r.result ? `<div class="timeline-result"><b>Resultado:</b> ${escapeHTML(r.result)}</div>` : ""}
        ${r.next_step ? `<div class="timeline-next"><b>Próximo paso:</b> ${escapeHTML(r.next_step)}</div>` : ""}
        ${attachments || link ? `<div class="attachment-list">${attachments}${link ? `<a class="attachment-link" href="${escapeHTML(link)}" target="_blank" rel="noopener noreferrer">↗ Abrir enlace</a>` : ""}</div>` : ""}
        <div class="entry-actions"><button class="mini-button" data-edit="${escapeHTML(r.id)}">Editar</button><button class="mini-button" data-delete="${escapeHTML(r.id)}">Eliminar</button></div>
      </div></article>`;
  }).join("") + "</div>";
  container.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => { const record = state.records.find((r) => r.id === b.dataset.edit); if (record) populateEntryForm(record); }));
  container.querySelectorAll("[data-delete]").forEach((b) => b.addEventListener("click", async () => {
    const record = state.records.find((r) => r.id === b.dataset.delete); if (!record || !confirm("¿Eliminar este registro?")) return;
    try { await removeRecord(record); renderAll(); showToast("Registro eliminado."); } catch (error) { showToast(error.message || "No se pudo eliminar."); }
  }));
  container.querySelectorAll("[data-attachment]").forEach((b) => b.addEventListener("click", () => {
    const record = state.records.find((r) => r.id === b.dataset.record); const attachment = record?.attachments?.[Number(b.dataset.attachment)];
    if (attachment) downloadEvidence(attachment);
  }));
}
function renderGoals() {
  const todayKey = dateKey(state.selectedDate);
  const current = state.records.filter((r) => r.type === "objetivo" && r.date === todayKey);
  const overdue = state.records.filter((r) => r.type === "objetivo" && r.status !== "completada" && r.date < todayKey).sort((a,b) => a.date.localeCompare(b.date));
  const list = [...overdue.slice(0, 5), ...current];
  if (!list.length) { $("goalList").innerHTML = '<div class="empty-state">No hay objetivos cargados para esta fecha.</div>'; return; }
  $("goalList").innerHTML = list.map((r) => `<div class="goal-item ${r.status === "completada" ? "done" : ""}">
    <input type="checkbox" data-goal="${escapeHTML(r.id)}" ${r.status === "completada" ? "checked" : ""} aria-label="Marcar objetivo">
    <div class="goal-copy"><div class="goal-title">${escapeHTML(r.title)}</div><div class="goal-meta">${r.date === todayKey ? "ESTE DÍA" : "PENDIENTE · " + escapeHTML(formatShort(parseDate(r.date)))}${r.project ? " · " + escapeHTML(r.project) : ""}</div>
    ${r.date !== todayKey && r.status !== "completada" ? `<button class="goal-carry" data-carry="${escapeHTML(r.id)}">↳ Pasar a esta jornada</button>` : ""}
    <div class="entry-actions"><button class="mini-button" data-goal-edit="${escapeHTML(r.id)}">Editar</button><button class="mini-button" data-goal-delete="${escapeHTML(r.id)}">Eliminar</button></div></div></div>`).join("");
  $("goalList").querySelectorAll("[data-goal]").forEach((checkbox) => checkbox.addEventListener("change", async () => {
    const record = state.records.find((r) => r.id === checkbox.dataset.goal); if (!record) return;
    record.status = checkbox.checked ? "completada" : "pendiente"; record.updated_at = new Date().toISOString();
    try { await persistRecord(record); renderAll(); showToast("Objetivo actualizado."); } catch (error) { showToast(error.message); }
  }));
  $("goalList").querySelectorAll("[data-carry]").forEach((button) => button.addEventListener("click", async () => {
    const record = state.records.find((r) => r.id === button.dataset.carry); if (!record) return;
    record.date = todayKey; record.updated_at = new Date().toISOString();
    try { await persistRecord(record); renderAll(); showToast("Pendiente trasladado a esta jornada."); } catch (error) { showToast(error.message); }
  }));
  $("goalList").querySelectorAll("[data-goal-edit]").forEach((button) => button.addEventListener("click", () => {
    const record = state.records.find((r) => r.id === button.dataset.goalEdit); if (record) populateEntryForm(record);
  }));
  $("goalList").querySelectorAll("[data-goal-delete]").forEach((button) => button.addEventListener("click", async () => {
    const record = state.records.find((r) => r.id === button.dataset.goalDelete);
    if (!record || !confirm("¿Eliminar este objetivo?")) return;
    try { await removeRecord(record); renderAll(); showToast("Objetivo eliminado."); } catch (error) { showToast(error.message || "No se pudo eliminar."); }
  }));
}
function renderTimeChart() {
  const records = currentDayRecords();
  const groups = [
    { label: "Actividad", type: "actividad", color: "#80adff" },
    { label: "Interrupciones", type: "interrupcion", color: "#ffd17e" },
    { label: "Objetivos", type: "objetivo", color: "#8ce0b4" }
  ].map((g) => ({ ...g, mins: uniqueMinutes(records.filter((r) => r.type === g.type)) }));
  const max = Math.max(1, ...groups.map((g) => g.mins));
  if (groups.every((g) => !g.mins)) { $("timeChart").innerHTML = '<div class="chart-note">El gráfico se completa cuando cargues horarios de inicio y fin.</div>'; return; }
  $("timeChart").innerHTML = groups.map((g) => `<div class="chart-row"><span class="chart-label">${g.label}</span><div class="chart-track"><div class="chart-fill" style="--width:${g.mins / max * 100}%;--color:${g.color}"></div></div><span class="chart-value">${g.mins ? (g.mins / 60).toFixed(1).replace(".", ",") + "h" : "—"}</span></div>`).join("");
}
function renderAll() {
  renderDateHeader(); renderStats(); renderTimeline(); renderGoals(); renderTimeChart(); renderCalendar();
}

function calendarRecordsFor(date) { return sortedRecords(state.records.filter((r) => r.date === dateKey(date))); }
function renderCalendarLegend() {
  $("calendarLegend").innerHTML = Object.entries(TYPE_META).map(([key, meta]) => `<span class="legend-item"><i class="legend-dot" style="--legend:${meta.color}"></i>${meta.label}</span>`).join("");
}
function changeCalendarPeriod(direction) {
  if (state.calendarMode === "month") state.calendarDate = new Date(state.calendarDate.getFullYear(), state.calendarDate.getMonth() + direction, 1);
  else if (state.calendarMode === "week") state.calendarDate = addDays(state.calendarDate, direction * 7);
  else state.calendarDate = addDays(state.calendarDate, direction);
  renderCalendar();
}
function openDay(date) {
  state.selectedDate = startOfDay(date); state.calendarDate = startOfDay(date);
  $("selectedDate").value = dateKey(state.selectedDate);
  switchView("dayView"); renderAll();
}
function renderCalendar() {
  const label = state.calendarMode === "month" ? formatMonth(state.calendarDate) : state.calendarMode === "week" ? `Semana del ${formatShort(startOfWeek(state.calendarDate))}` : formatLong(state.calendarDate);
  $("calendarMonthLabel").textContent = label;
  $("calendarHeading").textContent = label;
  document.querySelectorAll("[data-calendar-mode]").forEach((b) => b.classList.toggle("active", b.dataset.calendarMode === state.calendarMode));
  renderCalendarLegend();
  if (state.calendarMode === "month") renderMonthCalendar();
  else if (state.calendarMode === "week") renderWeekCalendar();
  else renderDayCalendar();
}
function renderMonthCalendar() {
  const year = state.calendarDate.getFullYear(), month = state.calendarDate.getMonth();
  const first = new Date(year, month, 1), offset = (first.getDay() + 6) % 7;
  const start = addDays(first, -offset), cells = [];
  for (let i = 0; i < 42; i++) cells.push(addDays(start, i));
  const headings = ["Lun","Mar","Mié","Jue","Vie","Sáb","Dom"].map((d) => `<div class="month-dow">${d}</div>`).join("");
  const cellsHtml = cells.map((date) => {
    const key = dateKey(date), records = calendarRecordsFor(date), outside = date.getMonth() !== month;
    return `<button type="button" class="month-cell ${outside ? "outside" : ""} ${key === dateKey(new Date()) ? "today" : ""} ${key === dateKey(state.selectedDate) ? "selected" : ""}" data-open-date="${key}">
      <span class="month-date"><em>${date.getDate()}</em><span>${records.length ? records.length + " reg." : ""}</span></span>
      <span class="month-events">${records.slice(0,3).map((r) => `<span class="event-chip" style="--event-color:${TYPE_META[r.type]?.color || "#80adff"}">${escapeHTML(r.start_time ? r.start_time + " · " : "")}${escapeHTML(r.title)}</span>`).join("")}${records.length > 3 ? `<span class="event-more">+${records.length - 3} más</span>` : ""}</span>
    </button>`;
  }).join("");
  $("calendarCanvas").innerHTML = `<div class="month-grid">${headings}${cellsHtml}</div>`;
  $("calendarCanvas").querySelectorAll("[data-open-date]").forEach((b) => b.addEventListener("click", () => openDay(parseDate(b.dataset.openDate))));
}
function renderWeekCalendar() {
  const first = startOfWeek(state.calendarDate);
  const days = Array.from({ length: 7 }, (_, i) => addDays(first, i));
  $("calendarCanvas").innerHTML = `<div class="week-grid">${days.map((date) => {
    const key = dateKey(date), records = calendarRecordsFor(date);
    return `<button class="week-day ${key === dateKey(new Date()) ? "today" : ""} ${key === dateKey(state.selectedDate) ? "selected" : ""}" data-open-date="${key}">
      <div class="week-day-head"><span>${date.toLocaleDateString("es-AR", { weekday: "short" }).toUpperCase()}</span><strong>${date.getDate()}</strong></div>
      <div class="week-events">${records.map((r) => `<div class="week-event" style="--event-color:${TYPE_META[r.type]?.color || "#80adff"}"><small>${escapeHTML(timeLabel(r))}</small><strong>${escapeHTML(r.title)}</strong></div>`).join("") || '<span class="chart-note">Sin registros</span>'}</div>
    </button>`;
  }).join("")}</div>`;
  $("calendarCanvas").querySelectorAll("[data-open-date]").forEach((b) => b.addEventListener("click", () => openDay(parseDate(b.dataset.openDate))));
}
function renderDayCalendar() {
  const records = calendarRecordsFor(state.calendarDate);
  $("calendarCanvas").innerHTML = `<div class="day-calendar"><div class="day-calendar-header"><span>${escapeHTML(formatLong(state.calendarDate))}</span><span>${records.length} registros</span></div>${records.map((r) => `<article class="day-calendar-item" style="--event-color:${TYPE_META[r.type]?.color || "#80adff"}"><span class="timeline-time">${escapeHTML(timeLabel(r))}</span><i class="bar"></i><div><strong>${escapeHTML(r.title)}</strong><small>${escapeHTML(TYPE_META[r.type]?.label || "Actividad")}${r.project ? " · " + escapeHTML(r.project) : ""}</small></div></article>`).join("") || '<div class="empty-state">No hay registros para esta fecha.</div>'}<button class="primary-button" id="openSelectedDay">Abrir jornada y registrar</button></div>`;
  $("openSelectedDay").addEventListener("click", () => openDay(state.calendarDate));
}

function defaultReportRange(period) {
  const today = startOfDay(new Date());
  if (period === "day") return [dateKey(today), dateKey(today)];
  if (period === "week") { const from = startOfWeek(today); return [dateKey(from), dateKey(addDays(from, 6))]; }
  if (period === "month") return [dateKey(new Date(today.getFullYear(), today.getMonth(), 1)), dateKey(new Date(today.getFullYear(), today.getMonth() + 1, 0))];
  return [$("reportFrom").value || dateKey(today), $("reportTo").value || dateKey(today)];
}
function syncReportRange() {
  const period = $("reportPeriod").value;
  $("reportFrom").disabled = period !== "custom"; $("reportTo").disabled = period !== "custom";
  if (period !== "custom") { const [from, to] = defaultReportRange(period); $("reportFrom").value = from; $("reportTo").value = to; }
  buildReport();
}
function buildReport() {
  const from = $("reportFrom").value || dateKey(new Date()), to = $("reportTo").value || from;
  const records = sortedRecords(state.records.filter((r) => r.date >= from && r.date <= to && r.type !== "nota"));
  const activities = records.filter((r) => r.type === "actividad"), goals = records.filter((r) => r.type === "objetivo");
  const interruptions = records.filter((r) => r.type === "interrupcion");
  const workMins = uniqueMinutes(activities);
  const interruptionMins = uniqueMinutes(interruptions);
  const completed = goals.filter((r) => r.status === "completada").length;
  const days = new Set(records.map((r) => r.date)).size;
  const projects = {};
  for (const name of new Set(activities.map(r => r.project || "Sin área asignada"))) projects[name] = uniqueMinutes(activities.filter(r => (r.project || "Sin área asignada") === name));
  const projectRows = Object.entries(projects).sort((a,b) => b[1] - a[1]).map(([name,mins]) => `<div class="report-entry"><strong>${escapeHTML(name)}</strong><small>${escapeHTML(durationLabel(mins))}</small></div>`).join("");
  const spanDays = Math.max(1, Math.round((parseDate(to) - parseDate(from)) / 86400000) + 1);
  const stepDays = spanDays <= 31 ? 1 : 7;
  const trendBuckets = [];
  for (let cursor = parseDate(from); cursor <= parseDate(to); cursor = addDays(cursor, stepDays)) {
    const bucketEnd = addDays(cursor, stepDays - 1) > parseDate(to) ? parseDate(to) : addDays(cursor, stepDays - 1);
    const startKey = dateKey(cursor), endKey = dateKey(bucketEnd);
    const bucketRecords = records.filter((r) => r.date >= startKey && r.date <= endKey);
    const activity = uniqueMinutes(bucketRecords.filter((r) => r.type === "actividad"));
    const interruptions = uniqueMinutes(bucketRecords.filter((r) => r.type === "interrupcion"));
    trendBuckets.push({ label: stepDays === 1 ? formatShort(cursor) : `${formatShort(cursor)}–${formatShort(bucketEnd)}`, activity, interruptions });
  }
  const trendMax = Math.max(1, ...trendBuckets.flatMap((b) => [b.activity,b.interruptions]));
  const trendRows = trendBuckets.map((b) => `<div class="trend-row"><span class="trend-label">${escapeHTML(b.label)}</span><div class="trend-bars"><i class="trend-bar activity" style="--trend-width:${b.activity / trendMax * 100}%"></i><i class="trend-bar interruption" style="--trend-width:${b.interruptions / trendMax * 100}%"></i></div><small>${b.activity ? (b.activity/60).toFixed(1).replace(".",",") + "h" : "—"}</small></div>`).join("");
  const trendHtml = `<div class="report-section-title">Evolución diaria ${stepDays === 1 ? "" : "por semana"}</div><div class="trend-legend"><span><i class="activity-key"></i>Actividad</span><span><i class="interruption-key"></i>Interrupciones</span></div><div class="trend-list">${trendRows}</div>`;
  $("reportPreview").innerHTML = `<h3>Resumen de actividad laboral</h3>
    <p>Período: <b>${escapeHTML(formatLong(parseDate(from)))}</b> al <b>${escapeHTML(formatLong(parseDate(to)))}</b><br>Generado el ${escapeHTML(formatLong(new Date()))}. Se excluyen las notas privadas.</p>
    <div class="report-kpis">
      <div class="report-kpi"><strong>${activities.length}</strong><span>ACTIVIDADES</span></div>
      <div class="report-kpi"><strong>${completed}/${goals.length}</strong><span>OBJETIVOS CUMPLIDOS</span></div>
      <div class="report-kpi"><strong>${escapeHTML(durationLabel(effectiveMinutes(activities, interruptions)))}</strong><span>TIEMPO EFECTIVO ESTIMADO</span></div>
      <div class="report-kpi"><strong>${interruptions.length}</strong><span>INTERRUPCIONES</span></div>
    </div>
    <p><b>Días con actividad:</b> ${days} · <b>Tiempo de actividad registrado:</b> ${escapeHTML(durationLabel(workMins))} · <b>Tiempo de interrupciones:</b> ${escapeHTML(durationLabel(interruptionMins))}</p>
    ${projectRows ? '<div class="report-section-title">Tiempo por proyecto / área (puede superponerse; no sumar)</div>' + projectRows : ""}
    ${trendHtml}
    <div class="report-section-title">Detalle de actividades y avances</div>
    ${records.length ? records.map((r) => `<article class="report-entry"><strong>${escapeHTML(r.title)}</strong><small>${escapeHTML(formatLong(parseDate(r.date)))} · ${escapeHTML(timeLabel(r))} · ${escapeHTML(TYPE_META[r.type]?.label || r.type)}${r.project ? " · " + escapeHTML(r.project) : ""} · ${escapeHTML(STATUS_LABELS[r.status] || "")}</small>
      ${r.description ? `<p>${escapeHTML(r.description)}</p>` : ""}${r.result ? `<p><b>Resultado:</b> ${escapeHTML(r.result)}</p>` : ""}${r.next_step ? `<p><b>Próximo paso:</b> ${escapeHTML(r.next_step)}</p>` : ""}${r.impact ? `<p><b>Impacto:</b> ${escapeHTML(r.impact)}</p>` : ""}${r.link && safeUrl(r.link) ? `<p>Enlace: ${escapeHTML(r.link)}</p>` : ""}</article>`).join("") : '<p>No hay registros laborales en este período.</p>'}
    <p class="report-note">Documento generado desde BITÁCORA · by Nico -. Este archivo contiene únicamente la información incluida en esta vista previa.</p>`;
}
function switchView(viewId) {
  state.activeView = viewId;
  document.querySelectorAll(".view").forEach((view) => view.classList.toggle("active", view.id === viewId));
  document.querySelectorAll(".nav-link").forEach((button) => button.classList.toggle("active", button.dataset.view === viewId));
  $("breadcrumbLabel").textContent = ({ dayView: "MI JORNADA", calendarView: "CALENDARIO", reportsView: "INFORMES", settingsView: "AJUSTES Y DATOS" })[viewId] || "BITÁCORA";
  if (viewId === "calendarView") renderCalendar();
  if (viewId === "reportsView") { if (!$("reportFrom").value) syncReportRange(); else buildReport(); }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function setStorageStatus(cloud) {
  const locked = state.cloudConfigured && !cloud;
  const badge = $("syncState");
  badge.classList.toggle("cloud", cloud);
  badge.classList.toggle("local", !cloud && !locked);
  badge.classList.toggle("pending", locked);
  badge.innerHTML = cloud ? "<i></i> NUBE PRIVADA" : locked ? "<i></i> ACCESO PENDIENTE" : "<i></i> MODO LOCAL";
  $("storageModeLabel").textContent = cloud ? "Nube privada conectada" : locked ? "Nube configurada · falta iniciar sesión" : "Modo local · este navegador";
  $("accountStatus").textContent = cloud ? "Sesión protegida" : locked ? "Nube configurada" : "Sin cuenta conectada";
  $("accountDetail").textContent = cloud ? state.currentUser?.email || "Cuenta autenticada" : locked ? "Iniciá sesión para acceder a tus registros en la nube." : "Los registros están guardados en este navegador, sin sincronización entre dispositivos.";
  $("signOut").classList.toggle("hidden", !cloud);
}
const DEFAULT_CLOUD_CONFIG = {
  url: "https://folocbxndxofffpqxfbr.supabase.co",
  key: "sb_publishable_S4rHAgnembjIUxo8iSpDOA_F-XUzV26"
};
function loadCloudConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(CONFIG_KEY) || "null");
    return saved?.url && saved?.key ? saved : DEFAULT_CLOUD_CONFIG;
  } catch { return DEFAULT_CLOUD_CONFIG; }
}
async function initializeCloud() {
  const config = loadCloudConfig();
  if (!config?.url || !config?.key) {
    state.cloudConfigured = false; state.supabase = null; state.cloudSession = null; state.currentUser = null;
    state.records = readLocalRecords(); setStorageStatus(false); renderAll(); return;
  }
  state.cloudConfigured = true;
  $("supabaseUrl").value = config.url; $("supabaseKey").value = config.key;
  try {
    const { createClient } = await import("https://esm.sh/@supabase/supabase-js@2");
    state.supabase = createClient(config.url, config.key, { auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storage: window.localStorage,
      storageKey: "bitacora-owner-session-v1"
    } });
    const { data, error } = await state.supabase.auth.getSession();
    if (error) throw error;
    state.cloudSession = data.session;
    state.currentUser = data.session?.user || null;
    state.supabase.auth.onAuthStateChange((_event, session) => {
      state.cloudSession = session; state.currentUser = session?.user || null;
      if (session) {
        $("authGate").classList.add("hidden");
        setStorageStatus(true);
        loadCloudRecords().then(startRealtimeSync);
      } else {
        stopRealtimeSync();
        state.records = [];
        setStorageStatus(false);
        $("authGate").classList.remove("hidden");
        renderAll();
      }
    });
    if (state.cloudSession) {
      setStorageStatus(true);
      await loadCloudRecords();
      startRealtimeSync();
    } else {
      state.records = [];
      setStorageStatus(false);
      $("authGate").classList.remove("hidden");
    }
  } catch (error) {
    state.supabase = null; state.cloudSession = null; state.currentUser = null; state.records = readLocalRecords();
    state.cloudConfigured = false; setStorageStatus(false); renderAll();
    showToast("No se pudo conectar con Supabase. Revisá la URL y la clave en Ajustes.");
  }
}
async function sendAccessLink(email) {
  if (!state.supabase) throw new Error("La conexión con Supabase todavía no está lista.");
  if (!email) throw new Error("Ingresá tu correo para recibir el enlace.");
  const { error } = await state.supabase.auth.signInWithOtp({
    email: email.trim().toLowerCase(),
    options: {
      shouldCreateUser: true,
      emailRedirectTo: window.location.origin + window.location.pathname
    }
  });
  if (error) throw error;
  $("magicLinkHint").textContent = `Enlace enviado a ${email}. Abrilo desde este dispositivo para activar la sincronización.`;
  showToast("Te enviamos un enlace de acceso por correo.");
}
async function signIn(email, password) {
  if (!state.supabase) throw new Error("Primero configurá la conexión con Supabase en Ajustes.");
  const { data, error } = await state.supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  state.cloudSession = data.session; state.currentUser = data.user;
  $("authGate").classList.add("hidden"); setStorageStatus(true); await loadCloudRecords(); startRealtimeSync();
  switchView("dayView"); showToast("Sesión iniciada.");
}
async function handleAuthForm(form, emailId, passwordId) {
  const button = form.querySelector('button[type="submit"]'); button.disabled = true;
  try { await signIn($(emailId).value.trim(), $(passwordId).value); }
  catch (error) { showToast(error.message || "No se pudo iniciar sesión."); }
  finally { button.disabled = false; }
}
async function resetPassword(email) {
  if (!state.supabase) { showToast("Configurá primero la conexión con Supabase."); return; }
  if (!email) { showToast("Ingresá tu email para recuperar la contraseña."); return; }
  const { error } = await state.supabase.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin });
  showToast(error ? error.message : "Te enviamos un enlace de recuperación si la cuenta existe.");
}

async function exportBackup() {
  const records = [];
  let totalBytes = 0;
  for (const original of state.records) {
    const record = JSON.parse(JSON.stringify(original));
    record.attachments = [];
    for (const attachment of original.attachments || []) {
      let dataUrl = null;
      try {
        let blob;
        if (attachment.storage === "cloud" && state.supabase && state.cloudSession) {
          const { data, error } = await state.supabase.storage.from("evidence").download(attachment.path);
          if (error) throw error; blob = data;
        } else {
          const stored = await getLocalFile(attachment.id); blob = stored?.blob;
        }
        if (blob) {
          totalBytes += blob.size;
          if (totalBytes <= 40 * 1024 * 1024) dataUrl = await fileToDataUrl(blob);
        }
      } catch { /* El registro y el nombre del archivo se conservan aunque la evidencia no esté disponible. */ }
      record.attachments.push({ ...attachment, dataUrl });
    }
    records.push(record);
  }
  const backup = { format: "bitacora-backup", version: 2, exported_at: new Date().toISOString(), source: "BITÁCORA · by Nico -", records };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob); const a = document.createElement("a");
  a.href = url; a.download = `bitacora-backup-${dateKey(new Date())}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1500);
  showToast(totalBytes > 40 * 1024 * 1024 ? "Copia exportada. Algunas evidencias grandes quedaron solo como referencia." : "Copia JSON exportada.");
}
function mapImportedRecord(raw) {
  const rawType = String(raw.type || raw.tipo || "actividad").toLowerCase();
  const type = rawType.includes("objetivo") || rawType.includes("tarea") ? "objetivo" :
    rawType.includes("interrup") ? "interrupcion" : rawType.includes("nota") ? "nota" : "actividad";
  const rawStatus = String(raw.status || raw.estado || "en_curso").toLowerCase();
  const status = rawStatus.includes("complet") || rawStatus === "done" ? "completada" :
    rawStatus.includes("pend") ? "pendiente" : rawStatus.includes("bloque") ? "bloqueada" : "en_curso";
  const rawPriority = String(raw.priority || raw.prioridad || "media").toLowerCase();
  const priority = rawPriority.includes("urgent") ? "urgente" : rawPriority.includes("alt") ? "alta" :
    rawPriority.includes("baj") ? "baja" : "media";
  const rawDate = String(raw.date || raw.fecha || dateKey(new Date()));
  let date = rawDate;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(rawDate)) {
    const [day, month, year] = rawDate.split("/");
    date = `${year}-${month}-${day}`;
  } else if (/^\d{4}-\d{2}-\d{2}/.test(rawDate)) date = rawDate.slice(0, 10);
  const timeRange = String(raw.horario || "");
  const timeParts = timeRange.match(/([0-2]\d:[0-5]\d)/g) || [];
  return {
    ...raw, id: raw.id || uid(), date, type,
    title: raw.title || raw.titulo || raw["título"] || "Registro sin título",
    description: raw.description || raw.descripcion || raw["descripción"] || "",
    start_time: raw.start_time || raw.desde || timeParts[0] || null,
    end_time: raw.end_time || raw.hasta || timeParts[1] || null,
    project: raw.project || raw.proyecto || "",
    result: raw.result || raw.resultado || "",
    status, priority,
    impact: raw.impact || raw.interrupcion || raw["interrupción"] || null,
    next_step: raw.next_step || raw.proximo_paso || raw["próximo paso"] || raw["próximo_paso"] || "",
    link: raw.link || raw.enlace || "",
    attachments: raw.attachments || raw.adjuntos || []
  };
}
async function importBackup(file) {
  const parsed = JSON.parse(await file.text());
  const imported = Array.isArray(parsed) ? parsed : parsed.records;
  if (!Array.isArray(imported)) throw new Error("El JSON no contiene una lista de registros compatible.");
  if (!confirm(`Se van a importar ${imported.length} registros. Los IDs coincidentes se actualizarán y los demás se agregarán. ¿Continuar?`)) return;
  let done = 0;
  for (const raw of imported) {
    const record = normalizeRecord(mapImportedRecord(raw));
    const attachments = [];
    for (const item of raw.attachments || []) {
      if (item.dataUrl) {
        const blob = dataUrlToBlob(item.dataUrl);
        const file = new File([blob], item.name || "evidencia", { type: item.type || blob.type });
        attachments.push(await uploadEvidence(file, record.id));
      } else {
        attachments.push({ name: item.name, type: item.type, size: item.size, id: item.id, path: item.path, storage: item.storage });
      }
    }
    record.attachments = attachments;
    await persistRecord(record); done++;
  }
  if (state.cloudSession) await loadCloudRecords();
  else saveLocalRecords();
  renderAll(); showToast(`Importación finalizada: ${done} registros.`);
}
async function copyForChatGPT() {
  const records = currentDayRecords().filter((r) => r.type !== "nota").map((r) => ({
    fecha: r.date, tipo: TYPE_META[r.type]?.label, título: r.title, descripción: r.description,
    horario: timeLabel(r), proyecto: r.project, estado: STATUS_LABELS[r.status], prioridad: PRIORITY_LABELS[r.priority],
    resultado: r.result, próximo_paso: r.next_step, interrupción: r.impact, enlace: safeUrl(r.link) || undefined
  }));
  const payload = { instruccion: "Analizá esta jornada laboral. No inventes datos; separá hechos, resultados y próximos pasos.", jornada: dateKey(state.selectedDate), registros: records };
  await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
  showToast("Resumen copiado. Pegalo en ChatGPT cuando quieras.");
}

function wireEvents() {
  document.querySelectorAll(".nav-link").forEach((b) => b.addEventListener("click", () => switchView(b.dataset.view)));
  document.querySelectorAll(".type-tab").forEach((b) => b.addEventListener("click", () => setType(b.dataset.type)));
  $("entryForm").addEventListener("submit", handleEntrySubmit);
  $("entryFiles").addEventListener("change", (event) => {
    const files = Array.from(event.target.files || []);
    const oversized = files.filter((file) => file.size > MAX_FILE_SIZE);
    if (oversized.length) showToast(`Máximo 20 MB por archivo: ${oversized.map((f) => f.name).join(", ")}`);
    state.pendingFiles = files.filter((file) => file.size <= MAX_FILE_SIZE);
    $("fileList").innerHTML = state.pendingFiles.map((f) => `<span class="file-chip">${escapeHTML(f.name)}</span>`).join("");
  });
  $("selectedDate").addEventListener("change", () => { if ($("selectedDate").value) { state.selectedDate = parseDate($("selectedDate").value); state.calendarDate = startOfDay(state.selectedDate); resetEntryForm(); renderAll(); } });
  $("newEntryTop").addEventListener("click", () => { resetEntryForm(); $("entryTitle").focus(); $("capturePanel").scrollIntoView({ behavior: "smooth", block: "start" }); });
  $("newGoal").addEventListener("click", () => { resetEntryForm(); setType("objetivo"); $("entryTitle").focus(); $("capturePanel").scrollIntoView({ behavior: "smooth", block: "start" }); });
  $("cancelEdit").addEventListener("click", resetEntryForm);
  $("calendarPrev").addEventListener("click", () => changeCalendarPeriod(-1));
  $("calendarNext").addEventListener("click", () => changeCalendarPeriod(1));
  $("calendarToday").addEventListener("click", () => { state.calendarDate = startOfDay(new Date()); renderCalendar(); });
  document.querySelectorAll("[data-calendar-mode]").forEach((b) => b.addEventListener("click", () => { state.calendarMode = b.dataset.calendarMode; renderCalendar(); }));
  $("reportPeriod").addEventListener("change", syncReportRange);
  $("reportFrom").addEventListener("change", () => { if ($("reportPeriod").value === "custom") buildReport(); });
  $("reportTo").addEventListener("change", () => { if ($("reportPeriod").value === "custom") buildReport(); });
  $("buildReport").addEventListener("click", buildReport);
  $("printReport").addEventListener("click", () => { buildReport(); window.print(); });
  $("cloudConfigForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const url = $("supabaseUrl").value.trim().replace(/\/$/, ""), key = $("supabaseKey").value.trim();
    if (!url || !key) { showToast("Completá la URL y la clave pública de Supabase."); return; }
    localStorage.setItem(CONFIG_KEY, JSON.stringify({ url, key }));
    $("authGate").classList.add("hidden"); await initializeCloud();
    showToast("Configuración guardada. Si no tenés sesión, iniciá sesión con tu cuenta.");
  });
  $("disconnectCloud").addEventListener("click", async () => {
    if (!confirm("¿Desconectar Supabase de este navegador? Los registros de la nube no se borran.")) return;
    stopRealtimeSync();
    if (state.supabase && state.cloudSession) await state.supabase.auth.signOut();
    localStorage.removeItem(CONFIG_KEY); state.supabase = null; state.cloudSession = null; state.currentUser = null; state.cloudConfigured = false;
    state.records = readLocalRecords(); $("supabaseUrl").value = ""; $("supabaseKey").value = ""; $("authGate").classList.add("hidden");
    setStorageStatus(false); renderAll(); showToast("Nube desconectada. Los datos locales siguen disponibles.");
  });
  $("signOut").addEventListener("click", async () => { if (state.supabase) await state.supabase.auth.signOut(); });
  $("accountButton").addEventListener("click", () => switchView("settingsView"));
  $("authForm").addEventListener("submit", (event) => { event.preventDefault(); handleAuthForm(event.currentTarget, "authEmail", "authPassword"); });
  $("gateAuthForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try { await sendAccessLink($("gateEmail").value.trim()); }
    catch (error) { showToast(error.message || "No se pudo enviar el enlace."); }
    finally { button.disabled = false; }
  });
  $("resetPassword").addEventListener("click", () => resetPassword($("authEmail").value.trim()));
  $("exportJson").addEventListener("click", exportBackup);
  $("importJson").addEventListener("change", async (event) => {
    const file = event.target.files?.[0]; if (!file) return;
    try { await importBackup(file); } catch (error) { showToast(error.message || "No se pudo importar el archivo."); }
    event.target.value = "";
  });
  $("copyForChatGPT").addEventListener("click", () => copyForChatGPT().catch(() => showToast("No se pudo copiar. Revisá los permisos del navegador.")));
}

async function init() {
  const theme = (v) => { document.documentElement.dataset.theme=v; $("themeToggle").textContent=v==="light"?"☾":"☀"; localStorage.setItem("bitacora-theme",v); }; theme(localStorage.getItem("bitacora-theme") || (matchMedia("(prefers-color-scheme: light)").matches?"light":"dark")); $("themeToggle").onclick=()=>theme(document.documentElement.dataset.theme==="light"?"dark":"light");
  wireEvents();
  state.records = readLocalRecords();
  $("selectedDate").value = dateKey(state.selectedDate);
  $("entryDate").value = dateKey(state.selectedDate);
  $("todayChip").textContent = formatLong(new Date()).toUpperCase();
  $("reportPeriod").value = "week"; syncReportRange();
  renderAll();
  await initializeCloud();
}
init();
