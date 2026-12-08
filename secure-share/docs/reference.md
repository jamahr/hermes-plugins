# Secure Share reference

Detail that does not fit the README. Back to the [README](../README.md).

Section order: destinations, behaviour worth knowing, limits, state, profiles, tests and harness.

## Destinations (`ask --to`, `send --save-to`)

| DEST | Goes to | Rules |
|---|---|---|
| `env:NAME` | the asking bot's `.env` (the profile that ran `ask`), through Hermes's own saver | Value must be one line of ASCII (no `\r`, `\n`, NUL or non-ASCII); otherwise the page says so, the item stays pending and `.env` is untouched. Write is read back through Hermes's loader and rolled back (previous value restored, or key removed) on a mismatch. `NAME` is checked at ask time: refused if Hermes's writer always refuses it (PATH, HERMES_HOME, `LD_*`, `PYTHON*`, launch-only keys) or if it redirects traffic or trust (`*_BASE_URL`, `*_API_BASE`, `*_PROXY`, `NO_PROXY`, `REQUESTS_CA_BUNDLE`, `SSL_CERT_*`, `CURL_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS`, `HERMES_DASHBOARD_*`, `*_ALLOWED_USERS`). Set non-secret settings with `hermes config set`. If the variable already has a value, `--overwrite` is required and the page says it replaces it. |
| `file:<profile home>/secrets/NAME` | a 0600 file in a flat 0700 folder | Absolute path (a leading `~/` is expanded). The profile home is the asking bot's own Hermes home (`~/.hermes/profiles/<bot>/secrets/NAME`, or `~/.hermes/secrets/NAME` for the default profile). Nothing else under it is allowed. |
| `file:<projects folder>/PROJECT/secrets/NAME` | a 0600 file in the project's own `secrets/` folder | The projects folder is `~/projects` unless `SECURE_SHARE_PROJECTS_ROOT` says otherwise. The project folder must already exist. `secrets/` is created 0700 at ask time, with a `.gitignore` containing `*` so nothing is committed. |
| `login:https://origin` | the browser-login vault (`browser_vault` fills it later), with an optional 2FA setup key | `https` only (`http` only for localhost or loopback). The host is shown as punycode, with a warning on the page when it uses look-alike characters. |

`NAME` for files matches `^[A-Za-z0-9._-]{1,100}$` and doesn't start with a dot. No `..`, no symlink in any part of
the path. The write walks the path from `/` with directory fds and `O_NOFOLLOW` at every step, creates the file with
`O_CREAT|O_EXCL` (or temp file + rename inside the same dir fd with `--overwrite`), so a folder swapped for a symlink
after the check cannot redirect it. Existing files are never replaced without `--overwrite`.

## Behaviour worth knowing

- `submit` marks the item `storing`, writes the destination **outside** the store lock, then finishes. A `storing`
  item older than 2 minutes goes back to pending, unless its writer still holds the per-item write lock
  (`blobs/<id>.writing`): a slow write is never re-opened for a second submit, and a crashed writer's lock dies with it.
  The lock wait is 3 s, then the API answers 503 "busy, try again".
- A damaged `items.json` is set aside (`items.json.corrupt-<time>`, with `blobs/` moved next to it), audited, and the
  call fails with `store_corrupt`. Nothing is deleted at that moment; the set-aside `blobs.corrupt-<time>` folder is
  removed after 7 days, since no link can still be valid by then. `items.json.corrupt-*` holds only hashes and stays.
- The page removes the link from the address bar as soon as it has read it. Its secret fields use
  `autocomplete="one-time-code"` so the browser does not offer to save them as a password. Over plain `http` on a
  non-local host the CLI warns on stderr and the page refuses to run.
- The key is created atomically (temp file + `link()`), and its 0600 mode, the state folder's 0700 and the owner are
  enforced on every load (wrong owner or type fails closed).
- `send --from-file` refuses symlinks and non-regular files, creates the link only after the read and encryption
  succeed, and revokes it when anything later fails (including `--delete-source`) but only while the source file
  still exists.
- `--delete-source` refuses a source with more than one hard link or in a folder Hermes can't write to, before any
  link is made. It then renames the file aside, unlinks it, and only then overwrites the bytes through the open
  handle, so a failed delete leaves the file whole. If the overwrite fails after the file is gone, or printing fails,
  the link stays alive (it may be the only copy) and the output says so.
- The API takes only `application/json` (415 otherwise) and stops reading a body past 200 KB.
- After a network error on **Reveal** the page says "ask Hermes to send a new one" instead of offering Retry: the reply
  may have been lost after the value was burned. The revealed value is dropped from the page on `pagehide`.

## Limits

The note on a send link is shown before Reveal, so never put the secret in it. Value max 64 KB (one trailing newline stripped). TTL default 24 h, max 7 days. Finished item records stay 30 days
(metadata only). `--save-to` takes `env:` and `file:` only. A revealed value stays in the page's memory until the tab
closes; it is hidden after 5 minutes, or after 60 s with the tab in the background, and "Show again" restores it.

## State

`<root home>/secure-share/` (0700), normally `~/.hermes/secure-share/`: `key` (Fernet, 0600, next to the ciphertext: a backup of this folder can decrypt pending links, so keep it out of backups), `items.json` (metadata and
token hashes only, atomic write under flock), `blobs/<id>.enc`, `audit.jsonl` (events with ids and class names, never
values or tokens). The folder is the same for every profile, whatever `HERMES_HOME` the caller has, because the dashboard
is one server running with the root home. Root home = `hermes_constants.get_default_hermes_root()` (else `~/.hermes`).
Test-only overrides: `SECURE_SHARE_STATE_DIR` (the folder) and `SECURE_SHARE_ROOT_HOME` (the root home).

Settings that are not in the README:

| Setting | Default | What it does |
|---|---|---|
| `SECURE_SHARE_DASHBOARD_ENV` | `<root home>/dashboard.env` | Read `HERMES_DASHBOARD_PUBLIC_URL` from another file. |
| `SECURE_SHARE_PROJECTS_ROOT` | `~/projects` | Folder whose children may hold `<project>/secrets/` for `file:` destinations. |
| `SECURE_SHARE_STATE_DIR` | `<root home>/secure-share` | Where the key, items and blobs live. |

## Profiles (bots)

Every Hermes profile (for example `digest-bot`) can run `secure-share` with its own `HERMES_HOME`.

- At `ask` / `send` the item records `profile_home` (the caller's `HERMES_HOME`) and a short `profile` name (`default`
  or the profile folder name). The caller must be the root home or a direct child of `<root>/profiles/`.
- At submit time (in the dashboard, which has the root home) every destination follows the item's `profile_home`:
  `env:` writes that profile's `.env`, `file:` must be under `<profile_home>/secrets/` (or `<projects folder>/<p>/secrets/`),
  `login:` goes to `<profile_home>/vault`. The dashboard's `os.environ` and home are not changed: the switch is
  context-local (`hermes_scope` home override plus a context variable), so concurrent requests for different bots don't mix.
- `profile_home` is re-validated on every submit: it must be the root home or an existing, non-symlink direct child
  of `<root>/profiles/`, otherwise nothing is written and the item stays pending.
- The owner sees the bot in the page ("Saved to the digest-bot bot as X_API_KEY"); `describe`/`status`/`list --json`
  carry a `profile` field and `list` has a profile column. `list`, `status`, `wait` and `revoke` work from any profile
  and see every item.
- Items written before this change have no `profile_home` and are treated as the root home.
- The dashboard loads the core module once, so a dashboard restart is needed to pick up changes to
  `secure_share_core.py`.

## Tests and harness

Run everything from the `secure-share/` folder, with the Python that runs Hermes (it already has `cryptography` and
FastAPI). Install the test tools next to it first (`pip install -r requirements-dev.txt`).

```bash
cd secure-share
HERMES_AGENT_ROOT=~/.hermes/hermes-agent python3 -m pytest -q -p no:cacheprovider tests   # about 90 seconds
```

`HERMES_AGENT_ROOT` is only needed when Hermes is not in `~/.hermes/hermes-agent`. Every test uses a temporary
`HERMES_HOME`; a session-wide check fails the run if a test touched the real `.env`, vault or Secure Share folder.

Other tools in `tests/`:

| Command | What it does |
|---|---|
| `HERMES_HOME=$(mktemp -d) python3 tests/dev_server.py 9822` | Serves the page and API on `127.0.0.1` without the dashboard's sign-in, for manual poking. Refuses to run against your real Hermes home. |
| `CHROME_BIN=<headless chrome> python3 tests/shoot.py tests/shots-out` | Drives the page in headless Chrome against fake links, saves screenshots, and runs 50 layout and behaviour checks. |
| `python3 tests/make_images.py` | Frames those captures into `docs/images/` (see `docs/images/README.md`). |
| `sh tests/live_check.sh [BASE_URL ...]` | After you enable the plugin and restart the dashboard: the public page answers 200, the Python files answer 404 and the API answers 401 when signed out. Read-only, no secrets. |

`tests/test_review.py` and `tests/test_review_sound.py` are the cases from an AI security review: one failing test per
defect it found (now fixed), plus checks that were sound. They stay as regression tests.
