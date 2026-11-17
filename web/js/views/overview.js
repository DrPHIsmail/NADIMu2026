// Live-data views adapted from the reference design. No illustrative KPI,
// target, boundary or road geometry is used as operational data.
import { ctx, isSupervisor } from "../ctx.js";
import { $, esc, mapUrl, statusBadge } from "../util.js";
import { startRevisit } from "./borang.js";
const S = ctx.state;
let hourlyChart = null;
let selected = null;
let operation = null;
const colours = {
  1: "#0b8b7a",
  2: "#bd6b00",
  3: "#77746e",
  4: "#6554db",
  6: "#a19a8e",
  5: "#c9c4bb",
};
const labels = {
  1: "Dilawati",
  2: "Berkunci",
  3: "Kosong",
  4: "Enggan",
  6: "Lot kosong",
  5: "Belum",
};
const priorities = [
  "Segera",
  "Perlu semakan gejala",
  "Perlu pengesahan",
  "Susulan belum respons",
  "Tiada gejala dilaporkan",
];

export function openTask(premiseId) {
  ctx.switchTab("susulan");
  for (const id of ["taskFilterTeam", "taskFilterPrio", "taskFilterStatus"])
    $(`#${id}`).value = "all";
  $("#taskFilterWait").value = "all";
  ctx.render();
  const task = S.tasks.find((t) => t.premise_id === premiseId);
  if (task)
    $(`#taskList [data-action="update"][data-id="${task.id}"]`)?.click();
}
export function initOverview() {
  $("#btnAllTasks").addEventListener("click", () => ctx.switchTab("susulan"));
  $("#dashboardTasks").addEventListener("click", (e) => {
    const button = e.target.closest("[data-task-premise]");
    if (button) openTask(button.dataset.taskPremise);
  });
  const select = (event) => {
    const point = event.target.closest("[data-premise]");
    if (
      !point ||
      (event.type === "keydown" && !["Enter", " "].includes(event.key))
    )
      return;
    event.preventDefault();
    selected = point.dataset.premise;
    renderMap();
  };
  $("#premiseMap").addEventListener("click", select);
  $("#premiseMap").addEventListener("keydown", select);
  $("#btnMapReset").addEventListener("click", () => {
    selected = null;
    renderMap();
  });
  $("#mapDetail").addEventListener("click", (e) => {
    if (e.target.closest("[data-close-map]")) {
      selected = null;
      renderMap();
    }
    if (e.target.closest("[data-map-revisit]")) startRevisit(selected);
    if (e.target.closest("[data-map-task]")) openTask(selected);
  });
}

export function renderOverview() {
  if (operation !== S.opId) {
    operation = S.opId;
    selected = null;
  }
  renderHourly();
  renderMap();
  renderTasks();
  $("#teamProgress").innerHTML =
    (S.dash?.kpi?.teams || [])
      .map((team) => {
        const pct = Math.max(0, Math.min(100, Number(team.liputan_pct) || 0));
        return `<div class="team-progress"><span>Pasukan ${esc(team.team)}</span><div class="team-track"><i style="width:${pct}%;background:${pct >= 80 ? "#27c5b1" : "#e99b31"}"></i><b></b></div><small>${team.liputan_pct == null ? "-" : `${esc(team.liputan_pct)}%`} / ${esc(team.dilawati)}/${esc(team.lokaliti)}</small></div>`;
      })
      .join("") ||
    '<p class="field-help">Belum ada premis untuk dipaparkan.</p>';
}

function renderHourly() {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kuala_Lumpur",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  });
  const visits = S.visits
    .filter((v) => !v.voided && v.recorded_at)
    .map((v) => {
      const parts = Object.fromEntries(
        formatter
          .formatToParts(new Date(v.recorded_at))
          .map((p) => [p.type, p.value]),
      );
      return {
        date: `${parts.year}-${parts.month}-${parts.day}`,
        hour: Number(parts.hour),
      };
    });
  const day = visits
    .map((v) => v.date)
    .sort()
    .at(-1);
  const current = visits.filter((v) => v.date === day);
  const hours = Array.from(
    { length: 24 },
    (_, h) => current.filter((v) => v.hour === h).length,
  );
  const occupied = hours.map((n, h) => (n ? h : -1)).filter((h) => h >= 0);
  const first = occupied.length ? Math.max(0, occupied[0] - 1) : 8;
  const last = occupied.length ? Math.min(23, occupied.at(-1) + 1) : 17;
  const data = {
    labels: hours
      .slice(first, last + 1)
      .map((_, i) => `${String(first + i).padStart(2, "0")}:00`),
    datasets: [
      {
        label: "Lawatan sah",
        data: hours.slice(first, last + 1),
        borderColor: "#0b8b7a",
        backgroundColor: "rgba(39,197,177,.10)",
        fill: true,
        tension: 0.15,
        pointRadius: 3,
        borderWidth: 2,
      },
    ],
  };
  $("#hourlyCaption").textContent = day
    ? `${current.length} lawatan fizikal sah / ${day} / waktu Malaysia`
    : "Lawatan fizikal sah pada tarikh rekod terkini.";
  $("#hourlyEmpty").textContent = current.length
    ? ""
    : "Belum ada lawatan diterima pelayan.";
  if (!window.Chart) return;
  if (hourlyChart) {
    hourlyChart.data = data;
    hourlyChart.update();
  } else
    hourlyChart = new window.Chart($("#hourlyChart"), {
      type: "line",
      data,
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 8 } },
          y: {
            beginAtZero: true,
            ticks: { precision: 0 },
            grid: { color: "#ece7e0" },
          },
        },
      },
    });
}

function renderTasks() {
  const myTeam = S.roster?.rows?.find(
    (r) => r.user_id === S.session?.user?.id,
  )?.team;
  const tasks = S.tasks
    .filter(
      (t) =>
        !["Selesai", "Dibatalkan"].includes(t.status) &&
        (isSupervisor() || !myTeam || Number(t.team) === Number(myTeam)),
    )
    .slice(0, 5);
  $("#dashboardTasks").innerHTML =
    tasks
      .map((t) => {
        const priority = priorities.indexOf(t.priority) + 1 || 5;
        return `<button type="button" class="task-preview" data-task-premise="${esc(t.premise_id)}"><span class="priority-dot priority-${priority}">P${priority}</span><span class="task-copy"><strong>${esc(t.address)}</strong><small>${esc(t.premise_code)} / Pasukan ${esc(t.team)} / ${esc(t.status)}</small></span><img src="assets/design/65c8a.svg" alt="" class="design-icon" /></button>`;
      })
      .join("") ||
    '<p class="empty-state">Tiada tugasan terbuka untuk paparan ini.</p>';
}

function renderMap() {
  const points = S.premises.filter(
    (p) =>
      p.latitude != null &&
      p.longitude != null &&
      Number.isFinite(Number(p.latitude)) &&
      Number.isFinite(Number(p.longitude)),
  );
  const host = $("#premiseMap");
  if (!points.length)
    host.innerHTML =
      '<div class="empty-state">Belum ada koordinat premis. Rekod GPS semasa lawatan untuk memaparkan lokasi.</div>';
  else {
    const latitudes = points.map((p) => Number(p.latitude)),
      longitudes = points.map((p) => Number(p.longitude));
    const midLat = (Math.min(...latitudes) + Math.max(...latitudes)) / 2;
    const midLng = (Math.min(...longitudes) + Math.max(...longitudes)) / 2;
    const cos = Math.cos((midLat * Math.PI) / 180);
    const scale = Math.min(
      548 /
        Math.max(
          (Math.max(...longitudes) - Math.min(...longitudes)) * cos,
          0.001,
        ),
      308 / Math.max(Math.max(...latitudes) - Math.min(...latitudes), 0.001),
    );
    const shapes = points
      .map((p) => {
        const x = 320 + (Number(p.longitude) - midLng) * cos * scale,
          y = 200 - (Number(p.latitude) - midLat) * scale;
        const status = p.latest_status || "5";
        return `<g role="button" tabindex="0" data-premise="${esc(p.id)}" aria-label="${esc(p.code)} ${esc(p.address)}, ${labels[status] || "Belum"}" transform="translate(${x.toFixed(2)},${y.toFixed(2)})"><circle r="22" fill="transparent"/><circle r="${selected === p.id ? 10 : 7}" fill="${colours[status] || colours["5"]}" stroke="${selected === p.id ? "#141412" : "white"}" stroke-width="${selected === p.id ? 3 : 2}"/><title>${esc(p.address)}</title></g>`;
      })
      .join("");
    host.innerHTML = `<svg viewBox="0 0 640 400" role="group" aria-label="Plot koordinat premis, utara di atas"><defs><pattern id="coordinate-grid" width="64" height="40" patternUnits="userSpaceOnUse"><path d="M 64 0 L 0 0 0 40" fill="none" stroke="#d8e2da" stroke-width="1"/></pattern></defs><rect width="640" height="400" fill="url(#coordinate-grid)"/><text x="20" y="28" fill="#5c5a55" font-size="14">U / Utara</text>${shapes}</svg>`;
  }
  $("#mapCaption").textContent =
    `${points.length} daripada ${S.premises.length} premis mempunyai GPS. Plot koordinat tanpa peta jalan. Liputan ACD menggunakan pernah dilawati; warna titik menggunakan status terkini.`;
  $("#mapLegend").innerHTML = Object.entries(labels)
    .map(
      ([code, label]) =>
        `<span><i style="background:${colours[code]}"></i>${label}</span>`,
    )
    .join("");
  const p = S.premises.find((p) => p.id === selected);
  $("#mapDetail").classList.toggle("hidden", !p);
  $("#mapDetail").innerHTML = p
    ? `<div class="section-heading"><h4>${esc(p.code)}</h4><button type="button" data-close-map aria-label="Tutup butiran premis"><img src="assets/design/04ec3.svg" class="design-icon" alt="" /></button></div><strong>${esc(p.address)}</strong><p>Pasukan ${esc(p.team)} / ${statusBadge(p.latest_status)}</p><p class="field-help">${p.ever_visited ? "Pernah dilawati untuk kiraan liputan." : "Belum dilawati untuk kiraan liputan."}</p><div class="map-actions"><button type="button" data-map-revisit class="button-primary">Rekod lawatan semula</button>${p.task ? '<button type="button" data-map-task class="button-secondary">Buka susulan</button>' : ""}<a href="${mapUrl(p.latitude, p.longitude)}" target="_blank" rel="noopener noreferrer">Buka peta jalan</a></div>`
    : "";
}
