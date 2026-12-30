const tokenInput = document.getElementById("token");
const statusEl = document.getElementById("status");
const app = document.getElementById("app");
tokenInput.value = sessionStorage.getItem("lp_admin_token") || "";

function token() { return tokenInput.value.trim(); }

async function api(path, options = {}) {
  const response = await fetch(`/admin/api${path}`, {
    ...options,
    headers: { "X-Admin-Token": token(), "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || body.message || `HTTP ${response.status}`);
  return body;
}

function table(rows, columns) {
  if (!rows.length) return "<p>None</p>";
  return `<table><thead><tr>${columns.map((col) => `<th>${col}</th>`).join("")}</tr></thead><tbody>${
    rows.map((row) => `<tr>${columns.map((col) => `<td>${row[col] ?? ""}</td>`).join("")}</tr>`).join("")
  }</tbody></table>`;
}

function render(data) {
  document.getElementById("jobs").innerHTML = data.jobs.map((job) => `
    <article>
      <strong>${job.id}</strong>
      next ${job.nextRun || "unknown"} · last ${job.lastRun || "unknown"} · exit ${job.lastExit || job.systemd || "unknown"}
      <button data-job="${job.id}" type="button">Run now</button>
      <pre>${(job.logs || []).join("\n")}</pre>
    </article>`).join("");
  const quota = data.quota;
  document.getElementById("quota").innerHTML = `<p class="${quota.warn ? "quota-low" : ""}">Embedding texts today ${quota.dayTextsUsed} / ${quota.cap}, remaining ${quota.remaining}</p>`;
  document.getElementById("sources").innerHTML = table(data.sources, ["key", "lastSuccessAt", "chunks", "skipped", "failed", "textsToday"])
    + data.sources.map((source) => `<button data-source="${source.key}" type="button">Run ${source.key}</button>`).join("");
  document.getElementById("reembed-source").innerHTML = data.sources.map((source) => `<option>${source.key}</option>`).join("");
  const corpus = data.corpus || {};
  document.getElementById("corpus").innerHTML = `<p>Total ${corpus.total ?? "?"} · untagged ${corpus.untagged ?? "?"} · tagged images ${corpus.tagged_images ?? "?"}</p>
    <pre>${JSON.stringify({ by_doc_type: corpus.by_doc_type, by_language: corpus.by_language, by_crop: corpus.by_crop, vectors: corpus.vectors }, null, 2)}</pre>`;
  document.getElementById("llm").innerHTML = `<pre>${JSON.stringify({ llm: data.llm, embeddings: data.embeddings, cohere: data.cohere }, null, 2)}</pre>`;
  document.getElementById("audit").innerHTML = table(data.actions || [], ["created_at", "actor", "action", "result"]);
  document.getElementById("push").innerHTML = `<p>Tokens ${data.push?.tokens ?? 0}. Auto-push ${data.autoPush ? "on" : "off"}.</p><pre>${JSON.stringify(data.push?.districts ?? {}, null, 2)}</pre>`
    + table(data.push?.history || [], ["created_at", "kind", "topic", "title", "sent", "failed"]);
}

async function refresh() {
  statusEl.textContent = "Loading…";
  const data = await api("/overview");
  render(data);
  app.hidden = false;
  statusEl.textContent = "Ready";
}

document.getElementById("auth").addEventListener("submit", async (event) => {
  event.preventDefault();
  sessionStorage.setItem("lp_admin_token", token());
  try { await refresh(); } catch (error) { statusEl.textContent = error.message; }
});

document.body.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  try {
    if (button.dataset.job) {
      await api(`/jobs/${button.dataset.job}/run`, { method: "POST", body: "{}" });
    } else if (button.dataset.source) {
      await api(`/sources/${button.dataset.source}/run`, { method: "POST", body: "{}" });
    } else if (button.id === "clear-cache") {
      await api("/lessons/cache/clear", { method: "POST", body: "{}" });
    } else if (button.id === "restart") {
      if (!confirm("Restart the API? Farmers will see a short outage.")) return;
      await api("/service/restart", { method: "POST", body: JSON.stringify({ confirm: true }) });
    } else if (button.id === "stop") {
      if (!confirm("Stop the API? The farmer app will go down.")) return;
      if (!confirm("Confirm again: stop lankaprice-agent now?")) return;
      await api("/service/stop", { method: "POST", body: JSON.stringify({ confirm: true, confirmAgain: true }) });
    } else if (button.id === "push-test") {
      await api("/push/test", { method: "POST", body: JSON.stringify({ token: document.getElementById("push-token").value.trim() }) });
    } else if (button.id === "push-send") {
      if (!confirm("Send this notification to registered devices?")) return;
      await api("/push/send", { method: "POST", body: JSON.stringify({
        confirm: true,
        topic: document.getElementById("push-topic").value.trim() || undefined,
        title: document.getElementById("push-title").value.trim(),
        body_si: document.getElementById("push-body").value.trim(),
      }) });
    } else if (button.id === "reembed") {
      const key = document.getElementById("reembed-source").value;
      const reason = document.getElementById("reembed-reason").value.trim();
      if (reason.length < 8 || !confirm(`Re-embed ${key}?`)) return;
      await api(`/sources/${key}/reembed`, { method: "POST", body: JSON.stringify({ confirm: true, reason }) });
    } else {
      return;
    }
    await refresh();
  } catch (error) {
    statusEl.textContent = error.message;
  }
});

document.getElementById("search").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const data = await api(`/search?q=${encodeURIComponent(document.getElementById("query").value)}`);
    document.getElementById("hits").innerHTML = `<p>Latency ${data.latencyMs} ms</p>` + table(
      data.hits.map((hit) => ({ score: hit.score, snippet: hit.snippet, source: hit.metadata?.source_name })),
      ["score", "source", "snippet"],
    );
  } catch (error) {
    statusEl.textContent = error.message;
  }
});
