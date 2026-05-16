const state = {
  runs: [],
  currentRunId: null,
  pollTimer: null,
  settings: {
    model: "gpt-5.2-codex",
    permissionMode: "Approval required"
  }
};

const el = {
  historyList: document.querySelector("#historyList"),
  chatBody: document.querySelector("#chatBody"),
  runStatus: document.querySelector("#runStatus"),
  targetInput: document.querySelector("#targetInput"),
  vulnerabilityType: document.querySelector("#vulnerabilityType"),
  vulnerabilityDescription: document.querySelector("#vulnerabilityDescription"),
  authorizationConfirmed: document.querySelector("#authorizationConfirmed"),
  submitButton: document.querySelector("#submitButton"),
  stopRunButton: document.querySelector("#stopRunButton"),
  newChatButton: document.querySelector("#newChatButton"),
  settingsNewChatButton: document.querySelector("#settingsNewChatButton"),
  settingsButton: document.querySelector("#settingsButton"),
  settingsPanel: document.querySelector("#settingsPanel"),
  apiKeyButton: document.querySelector("#apiKeyButton"),
  apiKeyDialog: document.querySelector("#apiKeyDialog"),
  apiKeyInput: document.querySelector("#apiKeyInput"),
  saveApiKeyButton: document.querySelector("#saveApiKeyButton"),
  loginButton: document.querySelector("#loginButton"),
  settingsMessage: document.querySelector("#settingsMessage"),
  modelSelect: document.querySelector("#modelSelect"),
  customModelWrap: document.querySelector("#customModelWrap"),
  customModelInput: document.querySelector("#customModelInput"),
  permissionSelect: document.querySelector("#permissionSelect"),
  themeSelect: document.querySelector("#themeSelect"),
  brandLogo: document.querySelector("#brandLogo"),
  sidebarResizer: document.querySelector("#sidebarResizer")
};

const THEME_KEY = "uxarion-dashboard-theme";
const SIDEBAR_WIDTH_KEY = "uxarion-sidebar-width";

async function request(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed: ${response.status}`);
  }
  return data;
}

function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function setStatus(status) {
  el.runStatus.textContent = status;
  el.runStatus.className = "status-pill";
  if (status === "Running" || status === "Queued") {
    el.runStatus.classList.add("running");
  }
  if (status === "Completed") {
    el.runStatus.classList.add("completed");
  }
  if (status === "Failed") {
    el.runStatus.classList.add("failed");
  }
}

function renderHistory() {
  el.historyList.innerHTML = "";
  if (!state.runs.length) {
    const empty = document.createElement("p");
    empty.className = "settings-message";
    empty.textContent = "No previous attempts yet.";
    el.historyList.append(empty);
    return;
  }

  for (const run of state.runs) {
    const button = document.createElement("button");
    button.className = `history-item${run.id === state.currentRunId ? " active" : ""}`;
    button.type = "button";
    button.innerHTML = `
      <span class="history-target"></span>
      <span class="history-meta"><span></span><span></span></span>
      <span class="history-meta"><span></span><span></span></span>
    `;
    button.querySelector(".history-target").textContent = run.target;
    const metaRows = button.querySelectorAll(".history-meta");
    metaRows[0].children[0].textContent = run.vulnerabilityType;
    metaRows[0].children[1].textContent = run.status;
    metaRows[1].children[0].textContent = formatDate(run.createdAt);
    metaRows[1].children[1].textContent = run.model;
    button.addEventListener("click", () => loadRun(run.id));
    el.historyList.append(button);
  }
}

function messageNode(message) {
  const node = document.createElement("article");
  node.className = `message ${message.role}`;
  const avatar = message.role === "user" ? "YOU" : message.role === "error" ? "ERR" : "AI";
  node.innerHTML = `<div class="avatar">${avatar}</div><div class="message-content"></div>`;
  node.querySelector(".message-content").textContent = message.content;
  return node;
}

function renderChat(run) {
  el.chatBody.innerHTML = "";
  if (!run) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Start a new local agent run.";
    el.chatBody.append(empty);
    setStatus("New chat");
    setStopButton(false);
    return;
  }

  for (const message of run.messages || []) {
    el.chatBody.append(messageNode(message));
  }

  if ((run.status === "Queued" || run.status === "Running") && !(run.messages || []).some((m) => m.role === "assistant")) {
    const typing = document.createElement("div");
    typing.className = "typing";
    typing.innerHTML = "<span></span><span></span><span></span>";
    el.chatBody.append(typing);
  }

  if (run.logs?.length) {
    const logs = document.createElement("pre");
    logs.className = "logs";
    logs.textContent = run.logs.map((line) => `[${formatDate(line.at)}] ${line.text}`).join("\n");
    el.chatBody.append(logs);
  }

  setStatus(run.status);
  setStopButton(run.status === "Queued" || run.status === "Running");
  el.chatBody.scrollTop = el.chatBody.scrollHeight;
}

function setStopButton(enabled) {
  el.stopRunButton.hidden = !enabled;
  el.stopRunButton.disabled = !enabled;
}

async function loadRuns() {
  state.runs = await request("/api/runs");
  renderHistory();
}

async function loadRun(id) {
  clearPolling();
  const run = await request(`/api/runs/${id}`);
  state.currentRunId = id;
  renderChat(run);
  renderHistory();
  if (run.status === "Queued" || run.status === "Running") {
    startPolling(id);
  }
}

function clearPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function startPolling(id) {
  clearPolling();
  state.pollTimer = setInterval(async () => {
    const status = await request(`/api/runs/${id}/status`);
    const run = await request(`/api/runs/${id}`);
    renderChat(run);
    await loadRuns();
    state.currentRunId = id;
    renderHistory();
    if (status.status === "Completed" || status.status === "Failed") {
      clearPolling();
    }
  }, 1600);
}

async function submitRun() {
  const target = el.targetInput.value.trim();
  const vulnerabilityType = el.vulnerabilityType.value;
  const vulnerabilityDescription = el.vulnerabilityDescription.value.trim();
  const authorizationConfirmed = el.authorizationConfirmed.checked;
  const model = selectedModel();
  const permissionMode = el.permissionSelect.value;

  if (!target) {
    setStatus("Target required");
    return;
  }
  if (!authorizationConfirmed) {
    setStatus("Authorization required");
    return;
  }

  el.submitButton.disabled = true;
  try {
    const run = await request("/api/runs", {
      method: "POST",
      body: JSON.stringify({ target, vulnerabilityType, vulnerabilityDescription, authorizationConfirmed, model, permissionMode })
    });
    state.currentRunId = run.id;
    renderChat(run);
    await loadRuns();
    startPolling(run.id);
  } catch (error) {
    renderChat({
      status: "Failed",
      messages: [{ role: "error", content: error.message }],
      logs: []
    });
  } finally {
    el.submitButton.disabled = false;
  }
}

async function stopCurrentRun() {
  if (!state.currentRunId) {
    return;
  }

  el.stopRunButton.disabled = true;
  try {
    await request(`/api/runs/${state.currentRunId}/stop`, {
      method: "POST",
      body: "{}"
    });
    const run = await request(`/api/runs/${state.currentRunId}`);
    renderChat(run);
    await loadRuns();
    state.currentRunId = run.id;
    renderHistory();
  } catch (error) {
    renderChat({
      status: "Failed",
      messages: [{ role: "error", content: error.message }],
      logs: []
    });
  }
}

function selectedModel() {
  if (el.modelSelect.value === "custom") {
    return el.customModelInput.value.trim() || "custom";
  }
  return el.modelSelect.value;
}

function applyTheme(theme) {
  const selectedTheme = theme === "light" ? "light" : "dark";
  document.body.classList.toggle("light-mode", selectedTheme === "light");
  el.themeSelect.value = selectedTheme;
  el.brandLogo.src = selectedTheme === "light" ? "/assets/zevionx-logo-light.png" : "/assets/zevionx-logo-dark.png";
  localStorage.setItem(THEME_KEY, selectedTheme);
}

function applySidebarWidth(width) {
  const clamped = Math.min(Math.max(Number(width) || 320, 240), 520);
  document.documentElement.style.setProperty("--sidebar-width", `${clamped}px`);
  localStorage.setItem(SIDEBAR_WIDTH_KEY, String(clamped));
}

function setupSidebarResize() {
  let startX = 0;
  let startWidth = 0;

  function move(event) {
    applySidebarWidth(startWidth + event.clientX - startX);
  }

  function stop() {
    document.body.classList.remove("resizing-sidebar");
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", stop);
  }

  el.sidebarResizer.addEventListener("pointerdown", (event) => {
    startX = event.clientX;
    startWidth = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width")) || 320;
    document.body.classList.add("resizing-sidebar");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  });
}

async function newChat() {
  clearPolling();
  state.currentRunId = null;
  await request("/api/settings/new-chat", { method: "POST", body: "{}" });
  renderChat(null);
  renderHistory();
}

async function loadSettings() {
  state.settings = await request("/api/settings");
  const preset = [...el.modelSelect.options].some((option) => option.value === state.settings.model);
  el.modelSelect.value = preset ? state.settings.model : "custom";
  el.customModelInput.value = preset ? "" : state.settings.model;
  el.customModelWrap.hidden = el.modelSelect.value !== "custom";
  el.permissionSelect.value = state.settings.permissionMode || "Approval required";
}

async function saveModel() {
  const model = selectedModel();
  state.settings = await request("/api/settings/model", {
    method: "POST",
    body: JSON.stringify({ model })
  });
  el.settingsMessage.textContent = `Model saved: ${model}`;
}

async function savePermission() {
  const permissionMode = el.permissionSelect.value;
  state.settings = await request("/api/settings/permission", {
    method: "POST",
    body: JSON.stringify({ permissionMode })
  });
  el.settingsMessage.textContent = `Permission mode saved: ${permissionMode}`;
}

el.submitButton.addEventListener("click", submitRun);
el.stopRunButton.addEventListener("click", stopCurrentRun);
el.newChatButton.addEventListener("click", newChat);
el.settingsNewChatButton.addEventListener("click", newChat);
el.settingsButton.addEventListener("click", () => {
  el.settingsPanel.hidden = !el.settingsPanel.hidden;
  el.settingsButton.setAttribute("aria-expanded", String(!el.settingsPanel.hidden));
});
el.apiKeyButton.addEventListener("click", () => el.apiKeyDialog.showModal());
el.saveApiKeyButton.addEventListener("click", async () => {
  await request("/api/settings/api-key", {
    method: "POST",
    body: JSON.stringify({ apiKey: el.apiKeyInput.value })
  });
  el.apiKeyInput.value = "";
  el.apiKeyDialog.close();
  el.settingsMessage.textContent = "OpenAI key saved on the backend.";
});
el.loginButton.addEventListener("click", async () => {
  const result = await request("/api/settings/login", { method: "POST", body: "{}" });
  el.settingsMessage.textContent = result.manualCommand;
});
el.modelSelect.addEventListener("change", async () => {
  el.customModelWrap.hidden = el.modelSelect.value !== "custom";
  if (el.modelSelect.value !== "custom") {
    await saveModel();
  }
});
el.customModelInput.addEventListener("change", saveModel);
el.permissionSelect.addEventListener("change", savePermission);
el.themeSelect.addEventListener("change", () => applyTheme(el.themeSelect.value));

applyTheme(localStorage.getItem(THEME_KEY) || "dark");
applySidebarWidth(localStorage.getItem(SIDEBAR_WIDTH_KEY) || 320);
setupSidebarResize();

loadSettings()
  .then(loadRuns)
  .then(() => renderChat(null))
  .catch((error) => {
    renderChat({ status: "Failed", messages: [{ role: "error", content: error.message }], logs: [] });
  });
