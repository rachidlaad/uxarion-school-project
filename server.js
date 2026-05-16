const fs = require("fs");
const path = require("path");
const express = require("express");
const dotenv = require("dotenv");
const { runAgent } = require("./agent/agentAdapter");

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.join(__dirname, "data");
const RUNS_FILE = path.join(DATA_DIR, "runs.json");
const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
const ENV_FILE = path.join(__dirname, ".env");

const DEFAULT_SETTINGS = {
  model: "gpt-5.2-codex",
  permissionMode: "Approval required"
};

const activeRuns = new Map();

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

function ensureDataFiles() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(RUNS_FILE)) {
    fs.writeFileSync(RUNS_FILE, "[]\n");
  }
  if (!fs.existsSync(SETTINGS_FILE)) {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(DEFAULT_SETTINGS, null, 2) + "\n");
  }
}

function readJson(file, fallback) {
  ensureDataFiles();
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
}

function readRuns() {
  const runs = readJson(RUNS_FILE, []);
  return Array.isArray(runs) ? runs : [];
}

function writeRuns(runs) {
  writeJson(RUNS_FILE, runs);
}

function readSettings() {
  return { ...DEFAULT_SETTINGS, ...readJson(SETTINGS_FILE, DEFAULT_SETTINGS) };
}

function writeSettings(patch) {
  const next = { ...readSettings(), ...patch };
  writeJson(SETTINGS_FILE, next);
  return next;
}

function updateRun(id, patch) {
  const runs = readRuns();
  const index = runs.findIndex((run) => run.id === id);
  if (index === -1) {
    return null;
  }

  runs[index] = {
    ...runs[index],
    ...patch,
    updatedAt: new Date().toISOString()
  };
  writeRuns(runs);
  return runs[index];
}

function appendRunLog(id, text) {
  const current = readRuns().find((run) => run.id === id);
  if (!current) {
    return;
  }
  updateRun(id, { logs: [...current.logs, { at: new Date().toISOString(), text }] });
}

function buildUserMessage({ target, vulnerabilityType, vulnerabilityDescription }) {
  const description = vulnerabilityDescription ? `\n\nDetails:\n${vulnerabilityDescription}` : "";
  return `Target: ${target}\nVulnerability type: ${vulnerabilityType}${description}`;
}

function sanitizeRunInput(body) {
  const settings = readSettings();
  return {
    target: String(body.target || "").trim(),
    vulnerabilityType: String(body.vulnerabilityType || "").trim(),
    vulnerabilityDescription: String(body.vulnerabilityDescription || "").trim(),
    authorizationConfirmed: body.authorizationConfirmed === true,
    model: String(body.model || settings.model || DEFAULT_SETTINGS.model).trim(),
    permissionMode: String(body.permissionMode || settings.permissionMode || DEFAULT_SETTINGS.permissionMode).trim()
  };
}

async function startRun(run) {
  const latest = readRuns().find((item) => item.id === run.id);
  if (!latest || latest.status !== "Queued") {
    return;
  }

  const controller = new AbortController();
  activeRuns.set(run.id, { controller });
  updateRun(run.id, { status: "Running" });
  appendRunLog(run.id, "Running");

  try {
    const finalAnswer = await runAgent({
      target: run.target,
      vulnerabilityType: run.vulnerabilityType,
      vulnerabilityDescription: run.vulnerabilityDescription,
      authorizationConfirmed: run.authorizationConfirmed,
      model: run.model,
      permissionMode: run.permissionMode,
      signal: controller.signal,
      onLog: (line) => appendRunLog(run.id, line),
      onStatus: (status) => updateRun(run.id, { status })
    });

    if (!finalAnswer || !finalAnswer.trim()) {
      throw new Error("Agent finished but produced no final answer.");
    }

    const current = readRuns().find((item) => item.id === run.id);
    appendRunLog(run.id, "Completed");
    updateRun(run.id, {
      status: "Completed",
      finalAnswer,
      error: "",
      messages: [
        ...(current?.messages || run.messages),
        { role: "assistant", content: finalAnswer, createdAt: new Date().toISOString() }
      ]
    });
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    const current = readRuns().find((item) => item.id === run.id);
    appendRunLog(run.id, "Failed");
    updateRun(run.id, {
      status: "Failed",
      error: message,
      messages: [
        ...(current?.messages || run.messages),
        { role: "error", content: message, createdAt: new Date().toISOString() }
      ]
    });
  } finally {
    activeRuns.delete(run.id);
  }
}

app.get("/api/runs", (req, res) => {
  const runs = readRuns().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json(runs);
});

app.get("/api/runs/:id", (req, res) => {
  const run = readRuns().find((item) => item.id === req.params.id);
  if (!run) {
    return res.status(404).json({ error: "Run not found" });
  }
  res.json(run);
});

app.get("/api/runs/:id/status", (req, res) => {
  const run = readRuns().find((item) => item.id === req.params.id);
  if (!run) {
    return res.status(404).json({ error: "Run not found" });
  }
  res.json({
    status: run.status,
    logs: run.logs,
    finalAnswer: run.finalAnswer,
    error: run.error
  });
});

app.post("/api/runs", (req, res) => {
  const input = sanitizeRunInput(req.body || {});
  if (!input.target) {
    return res.status(400).json({ error: "Target is required." });
  }
  if (!input.vulnerabilityType) {
    return res.status(400).json({ error: "Vulnerability type is required." });
  }
  if (!input.authorizationConfirmed) {
    return res.status(400).json({ error: "You must confirm you are authorized to test this target." });
  }

  const now = new Date().toISOString();
  const run = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    target: input.target,
    vulnerabilityType: input.vulnerabilityType,
    vulnerabilityDescription: input.vulnerabilityDescription,
    authorizationConfirmed: input.authorizationConfirmed,
    status: "Queued",
    createdAt: now,
    updatedAt: now,
    model: input.model,
    permissionMode: input.permissionMode,
    messages: [
      {
        role: "user",
        content: buildUserMessage(input),
        createdAt: now
      }
    ],
    logs: [{ at: now, text: "Queued" }],
    finalAnswer: "",
    error: ""
  };

  const runs = readRuns();
  runs.push(run);
  writeRuns(runs);
  setImmediate(() => startRun(run));
  res.status(201).json(run);
});

app.post("/api/runs/:id/stop", (req, res) => {
  const run = readRuns().find((item) => item.id === req.params.id);
  if (!run) {
    return res.status(404).json({ error: "Run not found" });
  }

  if (run.status === "Completed" || run.status === "Failed") {
    return res.json(run);
  }

  appendRunLog(run.id, "Stop requested");
  const active = activeRuns.get(run.id);
  if (active?.controller) {
    active.controller.abort();
    return res.json({ ...run, status: "Running" });
  }

  const message = "Run stop requested, but no active backend process is attached to this run.";
  const failedRun = updateRun(run.id, {
    status: "Failed",
    error: message,
    messages: [
      ...(run.messages || []),
      { role: "error", content: message, createdAt: new Date().toISOString() }
    ]
  });
  appendRunLog(run.id, "Failed");
  res.json(failedRun);
});

app.post("/api/settings/api-key", (req, res) => {
  const apiKey = String(req.body?.apiKey || "").trim();
  if (!apiKey) {
    return res.status(400).json({ error: "OpenAI API key is required." });
  }

  const existing = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, "utf8") : "";
  const lines = existing
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith("OPENAI_API_KEY="));
  lines.push(`OPENAI_API_KEY=${apiKey}`);
  fs.writeFileSync(ENV_FILE, lines.join("\n") + "\n");
  process.env.OPENAI_API_KEY = apiKey;
  res.json({ ok: true });
});

app.post("/api/settings/login", (req, res) => {
  res.json({
    ok: true,
    manualCommand: "cd C:\\uxarion-school-project\\uxarion-agent-copy\\codex-rs && cargo run --bin codex"
  });
});

app.post("/api/settings/new-chat", (req, res) => {
  res.json({ ok: true, chat: { messages: [] } });
});

app.post("/api/settings/model", (req, res) => {
  const model = String(req.body?.model || "").trim();
  if (!model) {
    return res.status(400).json({ error: "Model is required." });
  }
  res.json(writeSettings({ model }));
});

app.post("/api/settings/permission", (req, res) => {
  const permissionMode = String(req.body?.permissionMode || "").trim();
  if (!permissionMode) {
    return res.status(400).json({ error: "Permission mode is required." });
  }
  res.json(writeSettings({ permissionMode }));
});

app.get("/api/settings", (req, res) => {
  res.json(readSettings());
});

ensureDataFiles();
app.listen(PORT, () => {
  console.log(`Uxarion Local Agent Dashboard running at http://localhost:${PORT}`);
});
