# Uxarion Local Agent Dashboard

This is a school project built with HTML, CSS, and vanilla JavaScript. It provides a local dark dashboard that sends vulnerability-testing requests to a small Node.js backend.

The backend connects the dashboard to the copied Uxarion agent. `C:\codex` is the original Uxarion pentesting agent and is not edited by this project. The editable copy used by this dashboard is:

```text
C:\uxarion-school-project\uxarion-agent-copy
```

The `uxarion-agent-copy` folder is intentionally not committed to Git because it is a large local copy of the existing agent. Create it locally by copying `C:\codex` before running real agent jobs.

## Installation

```bash
npm install
```

## Run

```bash
npm start
```

Open:

```text
http://localhost:3000
```

## Project Files

- `public/index.html` contains the dashboard markup.
- `public/style.css` contains the dark responsive dashboard styling.
- `public/app.js` contains the vanilla JavaScript frontend behavior.
- `server.js` contains the Express API, settings endpoints, and run persistence.
- `agent/agentAdapter.js` starts the copied Uxarion agent and captures stdout/stderr.
- `data/runs.json` stores previous agent runs and chat messages.

## Notes

The dashboard does not mock agent output. If the copied Uxarion agent cannot run, the failed run shows the real command, exit code, stderr, and useful error text directly in the chat body.
