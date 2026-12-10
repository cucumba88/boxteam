# BoxTeam Peticiones (server)

Small service the BoxTeam app talks to for requests ("peticiones"): members ask
for a film or a TV season, and asking for something already requested counts as
a vote. Group members sign themselves up through the Telegram bot.

Phase 1 (this crate today): app API + Telegram sign-up. The admin dashboard,
the app UI, Telegram notices and auto-closing on upload come next.

## API (app)

All bodies are JSON. Authenticated calls send `Authorization: Bearer <token>`.

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/api/health` | Liveness, no auth |
| POST | `/api/auth/login` | `{username, password}` → `{token, user}` (token valid 90 days) |
| POST | `/api/auth/logout` | Ends this session |
| GET | `/api/me` | Current user |
| GET | `/api/requests?filter=open\|all\|mine` | Requests, open and most voted first |
| POST | `/api/requests` | `{media_type: "movie"\|"tv", tmdb_id, season?}` → `{outcome: created\|voted\|already_voted, request}` |
| DELETE | `/api/requests/{id}/vote` | Withdraws your vote; the last vote on a pending request deletes it |

TV requests are per season (`season` required, 0 = specials). The server looks
the title up on TMDB and stores title, year and poster itself.

Request states: `pending` → `accepted` → `uploaded`, or `rejected` (with a
reason). Only `pending`/`accepted` requests take votes and block duplicates.

## Telegram bot

In a private chat with the bot:

- `/peticiones` (or opening `t.me/<bot>?start=peticiones`): if the sender is in
  the group, creates their user (their @, or `tg<id>`) and sends the URL, user
  and a generated password.
- `/nuevaclave`: new password; the old one and its sessions stop working.

When a member leaves or is removed from the group, their user is deactivated.
Telegram only reports that to group admins, so make the bot an admin of the
group. The bot long-polls `getUpdates`: use a bot token that nothing else polls
(a dedicated bot is simplest).

## Configuration

| Variable | Required | Meaning |
| --- | --- | --- |
| `PETICIONES_TMDB_API_KEY` | yes | TMDB v3 key or v4 read token |
| `PETICIONES_PUBLIC_URL` | yes | URL members put in the app (sent by the bot) |
| `PETICIONES_OWNER_USERNAME`, `PETICIONES_OWNER_PASSWORD` | first start | Creates the owner once (password ≥ 12 chars); ignored afterwards, remove them |
| `PETICIONES_TELEGRAM_BOT_TOKEN`, `PETICIONES_TELEGRAM_GROUP_ID` | for sign-up | Bot and group (supergroup ids start with `-100`) |
| `PETICIONES_REQUIRE_APPROVAL` | no | `1` = new sign-ups wait for an admin |
| `PETICIONES_MAX_OPEN_PER_USER` | no | Open requests one user can create (default 5, `0` = no limit) |
| `PETICIONES_ALLOWED_ORIGINS` | no | Comma-separated origins allowed by CORS (BoxTeam web mode). Never `*` |
| `PETICIONES_TRUSTED_PROXIES` | no | Proxies whose `X-Forwarded-For` is trusted (default `127.0.0.1,::1`) |
| `PETICIONES_BIND`, `PETICIONES_DATA_DIR` | no | Default `0.0.0.0:8787` and `./data` (`/data` in Docker) |

## Run

```bash
cargo test
docker build -t boxteam-peticiones server/peticiones
docker run -d --name peticiones --restart unless-stopped -p 127.0.0.1:8787:8787 \
  -v peticiones-data:/data --env-file peticiones.env boxteam-peticiones
```

Put a TLS reverse proxy (nginx) in front and forward to `127.0.0.1:8787`.
