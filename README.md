# PortBook

A zero-dependency Node.js web app to track deployed websites, occupied ports, live Docker container ports, and the next available port for new deployments.

## Features

- **Next Available Port Finder**: Suggests the next free port from configurable base presets (`3000`, `4000`, `5000`, `8000`, `8080`, or custom) with one-click copy and pre-filled deploy modal.
- **Live Docker Port Detection**: Reads host-published ports from `docker ps`, avoids port collisions with running containers, and lets you save containers to your tracked list.
- **Website & Port Directory**: Sortable, searchable, and responsive table with primary + additional ports, conflict detection, JSON export/import, and light/dark mode.
- **Admin Authentication**: `.env`-configured `PORT` and `ADMIN_PASSWORD` with `HttpOnly` session cookies and login rate limiting.

## Quick Start

```bash
cp .env.example .env
# Edit .env and set your PORT and ADMIN_PASSWORD
npm start
```

Open `http://127.0.0.1:4173` (or your configured `PORT`).

## Tests

```bash
npm test
```
