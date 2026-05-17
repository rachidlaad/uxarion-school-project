# Uxarion Local Agent Dashboard

This is a school project built with HTML, CSS, and vanilla JavaScript. It provides a local dark dashboard that sends vulnerability-testing requests to a small Node.js backend.

The backend connects the dashboard to the existing Uxarion agent at:

```text
C:\codex
```

This dashboard does not edit `C:\codex`; it only starts the agent as a subprocess from the backend.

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
- `agent/agentAdapter.js` starts the existing Uxarion agent and captures stdout/stderr.
- `data/runs.json` stores previous agent runs and chat messages.

## Notes

The dashboard does not mock agent output. If the Uxarion agent cannot run, the failed run shows the real command, exit code, stderr, and useful error text directly in the chat body.
