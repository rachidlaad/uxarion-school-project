const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const AGENT_ROOT = "/mnt/c/codex";
const AGENT_RS_ROOT = path.join(AGENT_ROOT, "codex-rs");
const AGENT_CLI_MANIFEST = path.join(AGENT_RS_ROOT, "cli", "Cargo.toml");
const WINDOWS_AGENT_PATH = "C:\\codex";
const INSTALLED_CLI_NAME = "uxarion";

function buildPrompt({ target, vulnerabilityType, vulnerabilityDescription, authorizationConfirmed }) {
  return [
    "You are the Uxarion local pentesting agent operating with C:\\codex as the working agent folder.",
    "Analyze only targets the user is authorized to test.",
    authorizationConfirmed ? "The dashboard user explicitly confirmed they are authorized to test this target." : "",
    "",
    `Target: ${target}`,
    `Vulnerability type: ${vulnerabilityType}`,
    vulnerabilityDescription ? `Custom vulnerability description: ${vulnerabilityDescription}` : "",
    "",
    "Return a clear final answer with findings, evidence, and next steps. If you cannot run, explain the exact blocker."
  ]
    .filter(Boolean)
    .join("\n");
}

function permissionToApprovalPolicy(permissionMode) {
  if (permissionMode === "Auto / no approval") {
    return "never";
  }
  return "on-request";
}

function permissionToSandboxMode(permissionMode) {
  if (permissionMode === "Auto / no approval") {
    return "danger-full-access";
  }
  return "workspace-write";
}

function findExecutable(command) {
  const searchPath = process.env.PATH || "";
  for (const directory of searchPath.split(path.delimiter)) {
    if (!directory) {
      continue;
    }

    const candidate = path.join(directory, command);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {}

    if (process.platform === "win32") {
      const extensions = (process.env.PATHEXT || ".EXE;.CMD;.BAT")
        .split(";")
        .filter(Boolean);
      for (const extension of extensions) {
        try {
          const windowsCandidate = `${candidate}${extension}`;
          fs.accessSync(windowsCandidate, fs.constants.X_OK);
          return windowsCandidate;
        } catch {}
      }
    }
  }

  return "";
}

function splitLines(buffer, emit) {
  const lines = buffer.split(/\r?\n/);
  const tail = lines.pop() || "";
  for (const line of lines) {
    if (line.trim()) {
      emit(line);
    }
  }
  return tail;
}

function detectCargoBinName() {
  if (!fs.existsSync(AGENT_CLI_MANIFEST)) {
    return "codex";
  }

  const manifest = fs.readFileSync(AGENT_CLI_MANIFEST, "utf8");
  if (/name\s*=\s*"aiplc"/.test(manifest)) {
    return "aiplc";
  }
  if (/name\s*=\s*"codex"/.test(manifest)) {
    return "codex";
  }
  return "codex";
}

function buildInstalledCliArgs({ model, permissionMode, outputFile, prompt }) {
  return [
    "exec",
    "--model",
    model,
    "--config",
    `approval_policy=${permissionToApprovalPolicy(permissionMode)}`,
    "--sandbox",
    permissionToSandboxMode(permissionMode),
    "--cd",
    AGENT_ROOT,
    "--output-last-message",
    outputFile,
    prompt
  ];
}

function buildCargoFallbackArgs({ model, permissionMode, outputFile, prompt }) {
  return [
    "run",
    "--quiet",
    "--bin",
    detectCargoBinName(),
    "--",
    ...buildInstalledCliArgs({ model, permissionMode, outputFile, prompt })
  ];
}

function detectLaunchStrategy() {
  const installedPath = findExecutable(INSTALLED_CLI_NAME);
  if (installedPath) {
    return {
      executable: INSTALLED_CLI_NAME,
      executablePath: installedPath,
      mode: "installed-uxarion-cli",
      workingDirectory: AGENT_ROOT
    };
  }

  if (fs.existsSync(AGENT_ROOT) && fs.existsSync(AGENT_RS_ROOT)) {
    return {
      executable: "cargo",
      executablePath: "cargo",
      mode: "cargo-source-fallback",
      workingDirectory: AGENT_RS_ROOT
    };
  }

  return null;
}

function usefulLogLine(line) {
  const trimmed = line.trim();
  if (!trimmed) {
    return "";
  }

  const noisyPatterns = [
    /failed to warm featured plugin ids cache/,
    /<html/i,
    /<\/html/i,
    /<head/i,
    /<\/head/i,
    /<body/i,
    /<\/body/i,
    /<svg/i,
    /<\/svg/i,
    /<path/i,
    /window\._cf_chl_opt/,
    /cdn-cgi\/challenge-platform/,
    /challenge-error-text/,
    /fill="currentColor"/,
    /viewBox=/,
    /strokeWidth=/,
    /style global/,
    /class="scale-appear"/,
    /ignoring interface\.defaultPrompt/,
    /failed to unwatch/,
    /Failed to terminate MCP process group/,
    /Failed to delete shell snapshot/
  ];

  if (noisyPatterns.some((pattern) => pattern.test(trimmed))) {
    return "";
  }

  return trimmed.length > 900 ? `${trimmed.slice(0, 900)}...` : trimmed;
}

function extractErrorMessage(stderr, stdout, attemptedCommand, code, closeSignal) {
  const unsupportedModel = stderr.match(/The '[^']+' model is not supported when using Codex with a ChatGPT account\./);
  if (unsupportedModel) {
    return [
      "Agent command failed.",
      `Command attempted: ${attemptedCommand}`,
      `Exit code: ${code}`,
      closeSignal ? `Signal: ${closeSignal}` : "",
      `Useful error: ${unsupportedModel[0]}`,
      "Next step: select a ChatGPT-supported model such as gpt-5.2, or add an OpenAI API key for an account that has access to the selected Codex model."
    ]
      .filter(Boolean)
      .join("\n");
  }

  const invalidRequest = stderr.match(/"message":"([^"]+)"/);
  if (invalidRequest) {
    return [
      "Agent command failed.",
      `Command attempted: ${attemptedCommand}`,
      `Exit code: ${code}`,
      closeSignal ? `Signal: ${closeSignal}` : "",
      `Useful error: ${invalidRequest[1]}`
    ]
      .filter(Boolean)
      .join("\n");
  }

  return [
    "Agent command failed.",
    `Command attempted: ${attemptedCommand}`,
    `Exit code: ${code}`,
    closeSignal ? `Signal: ${closeSignal}` : "",
    stderr.trim() ? `stderr:\n${stderr.trim()}` : "stderr: <empty>",
    stdout.trim() ? `stdout:\n${stdout.trim()}` : "stdout: <empty>"
  ]
    .filter(Boolean)
    .join("\n");
}

function runAgent({ target, vulnerabilityType, vulnerabilityDescription, model, permissionMode, authorizationConfirmed, signal, onLog, onStatus }) {
  return new Promise((resolve, reject) => {
    const launchStrategy = detectLaunchStrategy();
    if (!launchStrategy) {
      reject(
        new Error(
          `Uxarion CLI not found on PATH, and source agent not found at ${WINDOWS_AGENT_PATH}. Install the uxarion CLI or restore the source agent folder.`
        )
      );
      return;
    }

    const prompt = buildPrompt({ target, vulnerabilityType, vulnerabilityDescription, authorizationConfirmed });
    const outputFile = path.join(os.tmpdir(), `uxarion-agent-final-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
    const args = launchStrategy.mode === "installed-uxarion-cli"
      ? buildInstalledCliArgs({ model, permissionMode, outputFile, prompt })
      : buildCargoFallbackArgs({ model, permissionMode, outputFile, prompt });

    const attemptedCommand = `${launchStrategy.executable} ${args.map((arg) => JSON.stringify(arg)).join(" ")}`;
    onStatus?.("Running");
    onLog?.(`Running: ${attemptedCommand}`);
    onLog?.(`Launch mode: ${launchStrategy.mode}`);
    onLog?.(`Executable: ${launchStrategy.executablePath}`);
    onLog?.(`Working directory: ${launchStrategy.workingDirectory}`);
    if (authorizationConfirmed) {
      onLog?.("Authorization confirmed by user before run start.");
    }

    const child = spawn(launchStrategy.executable, args, {
      cwd: launchStrategy.workingDirectory,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        RUST_LOG: process.env.RUST_LOG || "error"
      },
      windowsHide: true
    });

    let stdout = "";
    let stderr = "";
    let stdoutTail = "";
    let stderrTail = "";
    let stoppedByUser = false;
    let forceKillTimer = null;

    function removeOutputFile() {
      if (fs.existsSync(outputFile)) {
        fs.rmSync(outputFile, { force: true });
      }
    }

    function stopChild() {
      stoppedByUser = true;
      onLog?.("Stop requested by user.");

      if (child.exitCode !== null || child.killed) {
        return;
      }

      try {
        if (process.platform !== "win32") {
          process.kill(-child.pid, "SIGTERM");
        } else {
          child.kill("SIGTERM");
        }
      } catch {
        child.kill("SIGTERM");
      }

      forceKillTimer = setTimeout(() => {
        if (child.exitCode !== null) {
          return;
        }
        try {
          if (process.platform !== "win32") {
            process.kill(-child.pid, "SIGKILL");
          } else {
            child.kill("SIGKILL");
          }
        } catch {
          child.kill("SIGKILL");
        }
      }, 3000);
    }

    if (signal?.aborted) {
      stopChild();
    } else {
      signal?.addEventListener("abort", stopChild, { once: true });
    }

    child.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      stdout += text;
      stdoutTail = splitLines(stdoutTail + text, (line) => {
        const useful = usefulLogLine(line);
        if (useful) {
          onLog?.(useful);
        }
      });
    });

    child.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      stderr += text;
      stderrTail = splitLines(stderrTail + text, (line) => {
        const useful = usefulLogLine(line);
        if (useful) {
          onLog?.(`[stderr] ${useful}`);
        }
      });
    });

    child.on("error", (error) => {
      signal?.removeEventListener("abort", stopChild);
      removeOutputFile();
      reject(new Error(`Agent command failed to start.\nCommand attempted: ${attemptedCommand}\n${error.message}`));
    });

    child.on("close", (code, closeSignal) => {
      signal?.removeEventListener("abort", stopChild);
      if (forceKillTimer) {
        clearTimeout(forceKillTimer);
      }

      if (stdoutTail.trim()) {
        const useful = usefulLogLine(stdoutTail);
        if (useful) {
          onLog?.(useful);
        }
      }
      if (stderrTail.trim()) {
        const useful = usefulLogLine(stderrTail);
        if (useful) {
          onLog?.(`[stderr] ${useful}`);
        }
      }

      const output = stdout.trim();
      const finalAnswer = fs.existsSync(outputFile) ? fs.readFileSync(outputFile, "utf8").trim() : output;
      removeOutputFile();

      if (stoppedByUser) {
        reject(
          new Error(
            [
              "Run stopped by user.",
              `Command attempted: ${attemptedCommand}`,
              code === null ? "" : `Exit code: ${code}`,
              closeSignal ? `Signal: ${closeSignal}` : ""
            ]
              .filter(Boolean)
              .join("\n")
          )
        );
        return;
      }

      if (code !== 0) {
        reject(new Error(extractErrorMessage(stderr, stdout, attemptedCommand, code, closeSignal)));
        return;
      }

      if (!finalAnswer) {
        reject(new Error("Agent finished but produced no final answer."));
        return;
      }

      resolve(finalAnswer);
    });
  });
}

module.exports = { runAgent };
