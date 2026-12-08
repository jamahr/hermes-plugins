![Three phone screens: Hermes asks for an API key, Hermes sends a password you tap Reveal on, and the password shown once.](docs/images/01-phone-ask-send-reveal.png)

# Secure share

**One-time links that keep your passwords and API keys out of the agent chat.**

[Hermes Agent](https://hermes-agent.nousresearch.com) is the open-source AI agent from Nous Research that you run on your own server.

**Who it is for:** people who run their own Hermes and give it API keys or logins.

**Both directions work:** you give Hermes a secret (`ask`), or Hermes gives you one (`send`).

**How it stays safe:** a `send` value is encrypted at rest, the link's token sits only in the URL fragment (after the `#`), each link works once, and it expires after 24 hours by default.

[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![status: prototype](https://img.shields.io/badge/status-prototype-informational)

> **Prototype:** built with AI, not security-audited. See [Limits](#limits).

## Quick start

Three steps, about a minute. You need a running Hermes dashboard and shell access to its server.

```bash
# 1. Install and enable it, then restart the Hermes dashboard once
git clone https://github.com/jamahr/hermes-plugins.git
cp -r hermes-plugins/secure-share ~/.hermes/plugins/secure-share
hermes plugins enable secure-share
hermes dashboard --stop     # stop the running dashboard ...
hermes dashboard            # ... and start it again (or restart the service or process you normally use)

# 2. Tell it the address you open the dashboard at
export SECURE_SHARE_BASE_URL=https://hermes.example.com

# 3. Ask for a key
~/.hermes/plugins/secure-share/bin/secure-share ask --label "Demo API key" --to env:DEMO_API_KEY
```

You should see:

```text
Paste this link to the owner. They type the value there; you never see it.
link: https://hermes.example.com/dashboard-plugins/secure-share/app/index.html#<id>.<token>
id: <id>
expires: 2026-12-05T22:48:17Z
destination: Saved to Hermes as DEMO_API_KEY
```

Open the link on your phone, sign in to the dashboard, type the value and tap **Send securely**. Then `secure-share status <id>` says `received` and `DEMO_API_KEY` is in the Hermes `.env`. The value never passed through the CLI output or the chat.

> **Note:** without step 2, links point at `http://127.0.0.1:9119`, which a phone cannot reach. If `python3` cannot import `cryptography`, set `SECURE_SHARE_PYTHON` to the Python that runs Hermes.

## Why use it

- **Ask:** Hermes asks for an API key or a website login. You type it on a page. It goes straight to a Hermes `.env` variable, a private file or the browser-login vault. The agent only ever sees a status: pending, received, declined, expired or revoked.
- **Send:** Hermes gives you a generated password or the contents of a file. The value is encrypted, you tap **Reveal** once, and the encrypted copy is deleted.
- **Made for a phone:** the page is one screen, follows light and dark mode, and was checked at 390 px and 1280 px wide.

## Limits

- **A dashboard session is worth root.** Someone signed in to your dashboard can already run a root-equivalent agent that reads the key, the pending blobs and the `.env`. Secure share protects secrets from the chat, the model, logs and a forwarded link, not from that session, from root on the server, or from a compromised browser.
- **Prototype, one server, built with AI.** The author has run it on one Hermes server (Hermes Agent 0.23.6; `plugin.yaml` asks for 0.21.5 or newer). Nobody else has used it yet. 223 tests pass, and the cases from an AI security review of an earlier version are kept as regression tests. No human has audited the crypto or the one-time-link code.
- **The agent can read where the value lands.** The CLI and the API return only a status, but a value saved to the `.env` is readable by the agent like any other `.env` secret. That is the point of `ask`.
- **The key sits next to the ciphertext.** The key (`secure-share/key`) is in the same folder as the encrypted blobs. It only protects a copy of `blobs/` taken without the key. A backup or snapshot of the whole `~/.hermes/secure-share/` folder (or all of `~/.hermes`) can decrypt any link that was pending when it ran, and a snapshot keeps that value after Reveal deletes the live copy. Exclude `secure-share/` from backups, and keep link lifetimes short; the default is 24 hours.
- **No clean erase.** `--delete-source` deletes the file first, then overwrites its bytes with zeros through the open handle. That is not a secure erase on journaling, copy-on-write or SSD storage. It refuses a file that has other hard links or sits in a folder Hermes can't change, so a failed delete never costs you the only copy.
- **It leans on Hermes internals.** It imports `hermes_cli.config`, `hermes_scope` and `agent.vault_store`. `hermes plugins validate` passes but warns about these private imports, and a Hermes release can break them.
- **It needs the dashboard.** The page and API come from the Hermes dashboard, so it does not work without one. The page refuses to render inside a frame; a response-header `frame-ancestors` would have to come from the dashboard or a reverse proxy.
- **Check the address before you type.** Links use the base URL from your settings, so a changed setting could point them at a look-alike site. Make sure the link opens your own dashboard address. The CLI warns, and the page refuses to run, when the address is plain `http` on a remote host.
- **The browser may keep the original link.** The page removes the token from the address bar as soon as it loads, but the browser may already have saved the full link in its history (or synced history), and a sign-in page in front of the dashboard sees it in the redirect. Each link works once, so a saved copy is only a risk until it is used.
- **A link's id can be probed.** Whoever holds a dashboard session and a link's id can cancel that link with five wrong tries, and the reply is slightly slower for a real id. That is a denial of service only; the 256-bit token is not exposed.

## What it touches

| Area | What it does |
|---|---|
| Network | No outbound calls. The Hermes dashboard serves the page (`/dashboard-plugins/secure-share/app/`) and four POST routes (`/api/plugins/secure-share/{describe,submit,decline,reveal}`). |
| Files read | Its own state folder, one line of `~/.hermes/dashboard.env` (`HERMES_DASHBOARD_PUBLIC_URL`), the `--from-file` source you name, and the Hermes `.env` through Hermes's own loader (`--from-env`, and the check before an overwrite). |
| Files written | `~/.hermes/secure-share/` (mode 0700): `key`, `items.json`, `blobs/<id>.enc`, `audit.jsonl`, `.lock`. Plus the destination you chose: a Hermes `.env` variable, a 0600 file in `<profile home>/secrets/` or `<projects folder>/<project>/secrets/`, or an entry in the Hermes vault. Project `secrets/` folders get a `.gitignore` containing `*`. |
| Background processes or ports | None of its own. `secure-share wait` polls every 2 seconds while it runs. |
| Credentials | Creates one Fernet key (0600) next to the ciphertext, so a backup of that folder can decrypt pending links (see Limits). Each link has a random 256-bit token; only its SHA-256 is stored. Needs the dashboard's cookie sign-in. It reads no Hermes credential except the one `.env` variable you name with `--from-env`. |

## How it works

```text
 Hermes (CLI)                  Hermes dashboard (your server)              You (phone or computer)
 ------------                  ------------------------------              -----------------------
 secure-share ask  --------->  items.json: id + sha256(token) only
        |
        +-- prints a link ...#<id>.<token>
              |  (you carry it to yourself; the part after # never reaches the server)
              +--------------------------------------------------------->  open link, sign in
                                                                             type the value
                               /api/plugins/secure-share/submit  <--------   id + token in the body
                                 token checked in constant time
                                 value written to .env / file / vault
 secure-share wait  <--------  status only: "received"
```

The part of the link after `#` never reaches the server or a proxy log. The page sends it in a JSON body, and the dashboard's own sign-in must pass too. `send` runs the other way: the CLI encrypts the value into `blobs/<id>.enc`; the one **Reveal** call decrypts it, deletes the blob and returns the value in the same reply. Destination rules and profiles are in [docs/reference.md](docs/reference.md).

**What it protects against:**

- The value landing in the chat transcript, session database, shell history, tool results or logs.
- A leaked or forwarded link used by someone who is not signed in to the dashboard.
- Guessing and replay: 256-bit token, only its SHA-256 stored, constant-time compare, 5 wrong tries revoke the link, and submit and reveal work once.
- Path tricks on `file:` destinations (`O_NOFOLLOW` at every step) and a mangled `.env` value (read back, rolled back on a mismatch).
- Script injection and cross-site requests: strict CSP, no inline code, JSON-only API, `SameSite=Lax` cookie.

What it does not protect against is under [Limits](#limits). Report problems as described in [SECURITY.md](SECURITY.md).

## Configuration

| Setting | Default | What it does |
|---|---|---|
| `SECURE_SHARE_PYTHON` | `python3` | Python used by `bin/secure-share`. Use the one that runs Hermes. |
| `HERMES_AGENT_ROOT` | `~/.hermes/hermes-agent` | Where the Hermes Agent checkout is. |
| `SECURE_SHARE_BASE_URL` | none | Public address used in links. Wins over `HERMES_DASHBOARD_PUBLIC_URL`. |
| `HERMES_DASHBOARD_PUBLIC_URL` (in `dashboard.env`) | `http://127.0.0.1:9119` | Public address of your dashboard. |
| `--ttl` | `24h` | Link lifetime, from 1 second to 7 days. |

Three more settings (dashboard env file, projects folder, state folder) are in [docs/reference.md](docs/reference.md#state).

## Troubleshooting

**The link says "This link doesn't work".**
It may be wrong, expired or already used, or five wrong tries revoked it. Ask Hermes for a new one. `secure-share list --all` shows the state.

**The page says it can't save the value as a setting.**
`env:` values must be one line of plain ASCII. Ask for a `file:` destination instead.

**Why does `ask --to env:NAME` refuse my variable?**
Names that Hermes refuses to write, or that redirect traffic or trust (`*_BASE_URL`, `*_PROXY`, `SSL_CERT_*` and similar), are refused on purpose. Use `hermes config set` for those.

## Built with AI

Designed and directed by the repo owner. Written with Hermes Agent and Claude, then tested by running the test suite and a headless-browser harness. No human has read every line or audited the security-sensitive code, so review it before you trust it with real secrets.

## Contributing

Issues are welcome. Pull requests are reviewed when time allows. Run the tests first: see [docs/reference.md](docs/reference.md#tests-and-harness).

Security issues: see [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
