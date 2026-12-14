# WA Gateway backend

A small HTTP API for WhatsApp messaging, written with Node.js, Express and [Baileys](https://github.com/WhiskeySockets/Baileys). By [NextCore BD](https://nextcorebd.com).

Baileys is an unofficial library and is not endorsed by WhatsApp. Automated use can get a number banned. For business messaging, use the official WhatsApp Cloud API.

## Run

Node.js 20 or newer.

```bash
npm install
BACKEND_API_TOKEN=your-long-random-token npm start
```

**Always set `BACKEND_API_TOKEN`.** Without it the server falls back to a public default, and anyone who can reach it can send messages from your number.

| Variable | Default | Purpose |
|---|---|---|
| `BACKEND_API_TOKEN` | insecure placeholder | Bearer token for every `/api` route |
| `PORT` | `3000` | Listening port |
| `AUTH_DIR` | `./auth_sessions` | Where login sessions are stored; keep it private and out of git |

## API

| Method and path | Body | Result |
|---|---|---|
| `GET /health` | | Server status |
| `POST /api/sessions` | `{ "sessionId": "shop1" }` | Starts a session and returns a QR code |
| `GET /api/sessions/:id` | | Status, QR code, phone number |
| `DELETE /api/sessions/:id` | | Logs out and removes the session |
| `POST /api/send-message` | `{ "sessionId", "to", "type", "text", "mediaUrl", "caption" }` | Sends text, image, video or document |

Send messages only to people who agreed to receive them.
