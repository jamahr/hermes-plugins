"""Secure Share core: one-time secret links between the owner and Hermes.

All logic lives here (store, crypto, tokens, destinations). ``dashboard/plugin_api.py`` and ``cli.py`` load this
file by path. Nothing in this module ever prints, logs or returns a secret value except ``reveal()``, whose whole
job is to hand the value to the one caller that presented a valid token.

State: ``<root home>/secure-share/`` (0700). One store for every profile: the dashboard is a single server running
with the root home, so a link made by any bot must live where the dashboard looks. (``SECURE_SHARE_STATE_DIR``
sets the folder and ``SECURE_SHARE_ROOT_HOME`` the root home; tests use both.) Each item records the ``profile_home`` of the caller that made it, and its
destination is resolved against THAT home at submit time (its ``.env``, ``secrets/`` and vault).
    key          Fernet key, 0600, created on first use
    items.json   metadata only (never a value, never a token; only sha256(token))
    blobs/<id>.enc   ciphertext for agent-to-owner shares (deleted on reveal, expiry, revoke)
    audit.jsonl  events without values or tokens
"""

from __future__ import annotations

import calendar
import contextlib
import errno
import fcntl
import hashlib
import hmac
import json
import os
import re
import secrets
import stat
import string
import sys
import tempfile
import time
from contextvars import ContextVar
from pathlib import Path
from typing import Any, Iterator, Optional
from urllib.parse import urlsplit

# Where the Hermes Agent checkout lives (needed for hermes_cli, hermes_scope and the vault). Default: ~/.hermes/hermes-agent.
HERMES_AGENT_ROOT = os.environ.get("HERMES_AGENT_ROOT") or str(Path.home() / ".hermes" / "hermes-agent")
# Folder whose children may hold <project>/secrets/ for `file:` destinations. Default: ~/projects.
DEFAULT_PROJECTS_ROOT = os.environ.get("SECURE_SHARE_PROJECTS_ROOT", "").strip() or str(Path.home() / "projects")
EXTRA_FILE_ROOTS = (DEFAULT_PROJECTS_ROOT,)  # parents of <project>/secrets/; tests point this at a temp dir

MAX_VALUE_BYTES = 64 * 1024
DEFAULT_TTL = 24 * 3600
MAX_TTL = 7 * 24 * 3600
MAX_STRIKES = 5
KEEP_TERMINAL_SECONDS = 30 * 24 * 3600
STORING_TIMEOUT = 120  # a "storing" item older than this goes back to pending on the next sweep
LOCK_TIMEOUT = 3.0  # seconds to wait for the store lock before answering "busy"
LOCK_TIMEOUT_FINISH = 20.0  # finishing a submit that already wrote its value is worth waiting for
ENV_RE = re.compile(r"^[A-Z][A-Z0-9_]{1,63}$")
ID_RE = re.compile(r"^[A-Za-z0-9_-]{12}$")
FILE_NAME_RE = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
TERMINAL_STATES = {"received", "declined", "expired", "revoked", "revealed"}
# env: names that point Hermes's traffic or TLS trust somewhere else, or change who may use the dashboard.
# Not a security boundary (an agent with a shell can edit .env); it stops a mistake or a nudged one-off.
_REDIRECT_EXACT = {"ALL_PROXY", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
                   "NODE_EXTRA_CA_CERTS"}
_REDIRECT_PREFIXES = ("SSL_CERT_", "HERMES_DASHBOARD_")
_REDIRECT_SUFFIXES = ("_BASE_URL", "_API_BASE", "_PROXY", "_ALLOWED_USERS")
ENV_VALUE_REJECTED = ("This value has a line break or special characters, so Hermes can't save it as a setting. "
                      "Ask Hermes for a file link instead.")
USE_CONFIG_SET = "Set non-secret settings with `hermes config set` instead."


class ShareError(Exception):
    """A failure with a stable ``code`` and a message that is safe to show (never contains a value)."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


# ---------------------------------------------------------------------------------------------------------------
# Hermes imports and paths


def _bootstrap_hermes() -> None:
    """Make Hermes modules (and the runtime venv's packages) importable when run outside the dashboard."""
    if HERMES_AGENT_ROOT not in sys.path:
        sys.path.insert(0, HERMES_AGENT_ROOT)
    try:
        import hermes_bootstrap  # noqa: F401  (adds the runtime venv's site-packages)
    except Exception:
        pass


_bootstrap_hermes()


def hermes_home() -> Path:
    try:
        from hermes_constants import get_hermes_home

        return Path(get_hermes_home())
    except Exception:
        env = os.environ.get("HERMES_HOME", "").strip()
        return Path(env).expanduser() if env else Path.home() / ".hermes"


def root_home() -> Path:
    """The default (root) Hermes home that owns ``profiles/<name>/`` and the shared Secure Share store."""
    override = os.environ.get("SECURE_SHARE_ROOT_HOME", "").strip()  # tests only: pytest's tmp dir sits under ~/.hermes
    if override:
        return Path(override).expanduser()
    try:
        from hermes_constants import get_default_hermes_root

        return Path(get_default_hermes_root())
    except Exception:
        return Path.home() / ".hermes"


def _same_dir(a: Path, b: Path) -> bool:
    try:
        return a.resolve() == b.resolve()
    except OSError:
        return False


def valid_profile_home(home: Any) -> Optional[Path]:
    """``home`` as a Path when it is the root home or an existing direct child of ``<root>/profiles/``, else None.
    A tampered items.json cannot point a destination anywhere else."""
    if not isinstance(home, str) or not home.startswith("/") or "\x00" in home or ".." in home.split("/"):
        return None
    h = Path(home)
    root = root_home()
    try:
        if _same_dir(h, root):
            return h
        if h.is_dir() and not h.is_symlink() and _same_dir(h.parent, root / "profiles") and h.parent.name == "profiles":
            return h
    except OSError:
        pass
    return None


def profile_name(home: Path) -> str:
    return "default" if _same_dir(home, root_home()) else home.name


def caller_profile() -> tuple[Path, str]:
    """The calling process's profile: (home, short name). Refuses a home that is not a Hermes profile."""
    home = hermes_home().expanduser()
    if not home.is_absolute():
        home = home.resolve()
    if valid_profile_home(str(home)) is None:
        raise ShareError("bad_profile", "Secure Share only works from the main Hermes home or a profile under "
                                        "its profiles/ folder.")
    return home, profile_name(home)


_TARGET_HOME: ContextVar[Optional[Path]] = ContextVar("secure_share_target_home", default=None)


def target_home() -> Path:
    """The profile home destinations resolve against: the item's home inside ``as_profile``, else the caller's."""
    return _TARGET_HOME.get() or hermes_home()


@contextlib.contextmanager
def as_profile(home: Path) -> Iterator[None]:
    """Resolve every destination (env, files, vault) against ``home`` for the body, thread-safely.

    Uses context variables only (this module's, and Hermes's own ``hermes_scope`` home override that
    ``get_hermes_home()`` / ``get_env_path()`` read), so the dashboard's ``os.environ`` is never changed and a
    concurrent request for another profile is unaffected. Hermes does not mirror a write into ``os.environ`` while
    another profile's home is the override."""
    token = _TARGET_HOME.set(home)
    state = None
    try:
        if not _same_dir(home, hermes_home()):
            try:
                from hermes_scope import push_state
            except ImportError:
                raise ShareError("store_failed", "Hermes couldn't switch to that bot's folder. Nothing was stored.") from None
            state = push_state(home=str(home))
        yield
    finally:
        if state is not None:
            state.reset()
        _TARGET_HOME.reset(token)


def item_home(it: dict) -> Path:
    """The profile home an item's destination resolves against (legacy items: the root home). Fails closed."""
    recorded = it.get("profile_home")
    if recorded is None:
        return root_home()
    home = valid_profile_home(recorded)
    if home is None:
        raise ShareError("store_failed", "This link points to a bot folder that isn't valid, so nothing was stored.")
    return home


def _item_profile(it: dict) -> str:
    return it.get("profile") if isinstance(it.get("profile"), str) and it.get("profile") else "default"


def _check_own_dir(d: Path) -> None:
    """Fail closed unless ``d`` is a real directory (not a symlink) owned by us; tighten its mode to 0700."""
    st = os.lstat(d)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode) or st.st_uid != os.geteuid():
        raise ShareError("state_unsafe", "Secure Share's data folder has the wrong owner or type, so it was not used.")
    if stat.S_IMODE(st.st_mode) != 0o700:
        os.chmod(d, 0o700)


def state_dir() -> Path:
    override = os.environ.get("SECURE_SHARE_STATE_DIR", "").strip()
    d = Path(override).expanduser() if override else root_home() / "secure-share"
    with contextlib.suppress(FileExistsError):
        d.parent.mkdir(parents=True, exist_ok=True)
        os.mkdir(d, 0o700)
    _check_own_dir(d)
    blobs = d / "blobs"
    with contextlib.suppress(FileExistsError):
        os.mkdir(blobs, 0o700)
    _check_own_dir(blobs)
    return d


def _now() -> float:
    return time.time()


def _iso(ts: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts))


def _fsync_dir(path: Any) -> None:
    """Flush a directory entry (a create, rename or unlink) to disk. ``path`` is a path or an open dir fd."""
    try:
        if isinstance(path, int):
            os.fsync(path)
            return
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    except OSError:
        pass


def _read_key(path: Path) -> bytes:
    """Read the key through one fd: regular file, ours, mode forced to 0600 (a restore can lose modes)."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    except OSError:
        raise ShareError("key_unusable", "Secure Share's key file can't be opened safely, so it was not used.") from None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid():
            raise ShareError("key_unusable", "Secure Share's key file has the wrong owner or type, so it was not used.")
        if stat.S_IMODE(st.st_mode) != 0o600:
            os.fchmod(fd, 0o600)
        with os.fdopen(os.dup(fd), "rb") as fh:
            return fh.read().strip()
    finally:
        os.close(fd)


def _new_key_file(d: Path, replace: bool) -> None:
    """Write a fresh key to a temp file (0600, fsynced), then publish it: link() fails if a key already
    exists, so a concurrent first use never sees a half-written or empty key."""
    from cryptography.fernet import Fernet

    fd, tmp = tempfile.mkstemp(prefix=".key-", dir=str(d))
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "wb") as fh:
            fh.write(Fernet.generate_key())
            fh.flush()
            os.fsync(fh.fileno())
        if replace:
            os.replace(tmp, d / "key")
        else:
            try:
                os.link(tmp, d / "key")
            except FileExistsError:
                pass
    finally:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
    _fsync_dir(d)


def _fernet():
    from cryptography.fernet import Fernet

    d = state_dir()
    path = d / "key"
    if not os.path.lexists(path):
        _new_key_file(d, replace=False)
    data = _read_key(path)
    if not data:
        # Only ours can be empty after a crash with an old build. Regenerate when nothing depends on it.
        if any(p.suffix == ".enc" for p in (d / "blobs").iterdir()):
            raise ShareError("key_unusable", "Secure Share's key file is empty, so it was not used.")
        _new_key_file(d, replace=True)
        data = _read_key(path)
    try:
        return Fernet(data)
    except (ValueError, TypeError):
        raise ShareError("key_unusable", "Secure Share's key file is damaged, so it was not used.") from None


def _atomic_write(path: Path, data: bytes) -> None:
    fd, tmp = tempfile.mkstemp(prefix=".tmp-", dir=str(path.parent))
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise
    _fsync_dir(path.parent)


# ---------------------------------------------------------------------------------------------------------------
# Item store (items.json under an flock)


def _audit(event: str, **fields: Any) -> None:
    """Append one event. Callers pass only ids, kinds and error class names, never values or tokens."""
    rec = {"ts": _iso(_now()), "event": event}
    rec.update({k: v for k, v in fields.items() if v is not None})
    line = (json.dumps(rec, separators=(",", ":")) + "\n").encode()
    try:
        fd = os.open(state_dir() / "audit.jsonl", os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "ab") as fh:
            fh.write(line)
    except OSError:
        pass


def _blob_path(item_id: str) -> Path:
    if not ID_RE.match(item_id):
        raise ShareError("invalid", "invalid")
    return state_dir() / "blobs" / f"{item_id}.enc"


def _delete_blob(item_id: str) -> None:
    with contextlib.suppress(OSError, ShareError):
        os.unlink(_blob_path(item_id))


def _quarantine_store(d: Path) -> None:
    """items.json is unreadable: set it (and the ciphertext it described) aside, never delete, and say so."""
    stamp = time.strftime("%Y%m%dT%H%M%S", time.gmtime(_now()))
    with contextlib.suppress(OSError):
        os.rename(d / "items.json", d / f"items.json.corrupt-{stamp}")
    with contextlib.suppress(OSError):
        os.rename(d / "blobs", d / f"blobs.corrupt-{stamp}")
    _audit("store_corrupt", moved=f"corrupt-{stamp}")


def _load_db(d: Path) -> tuple[dict, bool]:
    """Return (db, existed). A missing file is an empty store; an unreadable one raises ``store_corrupt``."""
    path = d / "items.json"
    try:
        raw = path.read_text("utf-8")
    except FileNotFoundError:
        return {"items": {}}, False
    except OSError:
        raise ShareError("busy", "Secure Share can't read its data right now. Try again in a moment.") from None
    try:
        db = json.loads(raw)
        if not isinstance(db, dict) or not isinstance(db.get("items"), dict):
            raise ValueError
    except ValueError:
        _quarantine_store(d)
        raise ShareError("store_corrupt", "Secure Share's data file was damaged and has been set aside. "
                                          "Ask Hermes for a new link.") from None
    return db, True


@contextlib.contextmanager
def _locked(timeout: Optional[float] = None):
    """Yield the items dict under an exclusive lock; it is written back atomically if the block succeeds.
    Waits at most ``timeout`` seconds (default LOCK_TIMEOUT), then raises ``busy`` instead of blocking forever."""
    d = state_dir()
    deadline = time.monotonic() + (LOCK_TIMEOUT if timeout is None else timeout)
    with open(d / ".lock", "a+") as lock:
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError as exc:
                if exc.errno not in (errno.EAGAIN, errno.EACCES, errno.EWOULDBLOCK):
                    raise
                if time.monotonic() >= deadline:
                    raise ShareError("busy", "Secure Share is busy. Try again in a moment.") from None
                time.sleep(0.05)
        try:
            db, existed = _load_db(d)
            before = json.dumps(db, sort_keys=True)
            _sweep(db, orphans=existed)
            try:
                yield db
            finally:  # saved even when the block raises: strikes and expiry must stick after a rejected call
                if json.dumps(db, sort_keys=True) != before:
                    _atomic_write(d / "items.json", json.dumps(db, indent=1, sort_keys=True).encode())
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


def _sweep(db: dict, orphans: bool = True) -> None:
    """Revert stale "storing" items, expire pending ones (deleting their blobs), delete orphan blobs and drop old
    terminal records. Orphan blobs are only judged against an items.json that actually loaded."""
    now = _now()
    items = db["items"]
    for item_id, it in list(items.items()):
        if (it.get("state") == "storing" and now - it.get("storing_ts", 0) > STORING_TIMEOUT
                and not _writer_active(item_id)):  # a slow write that is still running keeps its item (L1)
            it["state"] = "pending"
            it.pop("storing_ts", None)
            it.pop("storing_nonce", None)
            _audit("store_timeout", id=item_id)
        if it.get("state") == "pending" and it.get("expires_at_ts", 0) <= now:
            it["state"] = "expired"
            it["closed_ts"] = now
            it["blob"] = False
            _delete_blob(item_id)
            _audit("expired", id=item_id)
        elif it.get("state") in TERMINAL_STATES:
            if it.get("blob"):
                it["blob"] = False
            _delete_blob(item_id)
            it.setdefault("closed_ts", now)
            if now - it["closed_ts"] > KEEP_TERMINAL_SECONDS:
                del items[item_id]
    _sweep_quarantine(state_dir())
    if not orphans:
        return
    blobs = state_dir() / "blobs"
    with contextlib.suppress(OSError):
        for p in blobs.iterdir():
            if p.suffix == ".enc" and items.get(p.stem, {}).get("state") != "pending":
                with contextlib.suppress(OSError):
                    p.unlink()
            elif p.suffix == ".writing" and items.get(p.stem, {}).get("state") != "storing" and not _writer_active(p.stem):
                with contextlib.suppress(OSError):
                    p.unlink()


def _writer_active(item_id: str) -> bool:
    """True while a submit still holds this item's write lock (L1). The lock dies with its process, so a crashed
    writer never blocks the revert to ``pending``."""
    try:
        fd = os.open(_blob_path(item_id).with_suffix(".writing"), os.O_RDONLY | os.O_NOFOLLOW)
    except (OSError, ShareError):
        return False
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return False
    except OSError:
        return True
    finally:
        os.close(fd)


def _take_writer_lock(item_id: str) -> int:
    """Create and lock ``blobs/<id>.writing``. Called under the store lock, so nobody else can hold it."""
    try:
        fd = os.open(_blob_path(item_id).with_suffix(".writing"), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    except OSError:
        raise ShareError("busy", "Secure Share can't write its data right now. Try again in a moment.") from None
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(fd)
        raise ShareError("not_pending", "This link can't take a value any more.") from None
    return fd


def _release_writer_lock(fd: int, item_id: str) -> None:
    with contextlib.suppress(OSError, ShareError):
        os.unlink(_blob_path(item_id).with_suffix(".writing"))
    with contextlib.suppress(OSError):
        os.close(fd)


def _sweep_quarantine(d: Path) -> None:
    """Delete quarantined ciphertext (``blobs.corrupt-<stamp>``) once it is older than MAX_TTL: no link could still
    be valid, and the old blobs sit next to the key (L7). ``items.json.corrupt-*`` holds only hashes and stays."""
    with contextlib.suppress(OSError):
        for q in d.glob("blobs.corrupt-*"):
            try:
                made = calendar.timegm(time.strptime(q.name.split("corrupt-", 1)[1], "%Y%m%dT%H%M%S"))
            except ValueError:
                continue
            if _now() - made <= MAX_TTL or q.is_symlink() or not q.is_dir():
                continue
            for p in q.iterdir():
                if p.suffix == ".enc" and not p.is_symlink():
                    with contextlib.suppress(OSError):
                        p.unlink()
            with contextlib.suppress(OSError):  # only goes if nothing unexpected is left inside
                q.rmdir()


def sweep() -> None:
    with _locked():
        pass


def _close(it: dict, state: str) -> None:
    it["state"] = state
    it["closed_ts"] = _now()
    it["blob"] = False
    _delete_blob(it["id"])


# ---------------------------------------------------------------------------------------------------------------
# Tokens


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def new_id() -> str:
    return "".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(12))


def new_token() -> str:
    return secrets.token_urlsafe(32)


_DUMMY_HASH = hash_token("dummy")


def _authenticate(db: dict, item_id: Any, token: Any) -> Optional[dict]:
    """Return the item when the token matches. Unknown id and bad token are indistinguishable to callers.
    A wrong token on a live item counts a strike; the fifth revokes it and deletes any blob."""
    if not isinstance(item_id, str) or not isinstance(token, str) or not ID_RE.match(item_id) or len(token) > 200:
        hmac.compare_digest(_DUMMY_HASH, hash_token("x"))
        return None
    it = db["items"].get(item_id)
    expected = it["token_hash"] if it else _DUMMY_HASH
    ok = hmac.compare_digest(expected, hash_token(token))
    if it is None:
        return None
    if ok:
        return it
    if it.get("state") == "pending":
        it["strikes"] = int(it.get("strikes", 0)) + 1
        _audit("bad_token", id=item_id, strikes=it["strikes"])
        if it["strikes"] >= MAX_STRIKES:
            _close(it, "revoked")
            _audit("revoked", id=item_id, reason="strikes")
    return None


# ---------------------------------------------------------------------------------------------------------------
# Destinations


def _host_of(origin: str) -> str:
    return urlsplit(origin).hostname or origin


def _vault_store():
    from agent.vault_store import VaultStore

    return VaultStore(base_dir=target_home() / "vault")


def infer_identifier_type(identifier: str) -> str:
    ident = identifier.strip()
    if "@" in ident:
        return "email"
    if ident and re.fullmatch(r"[+\d][\d\s().-]*", ident) and re.search(r"\d", ident):
        return "phone"
    return "username"


# ---- env: destinations ------------------------------------------------------------------------------------------


def _env_name_redirects(name: str) -> bool:
    return (name in _REDIRECT_EXACT or name.startswith(_REDIRECT_PREFIXES) or name.endswith(_REDIRECT_SUFFIXES))


def check_env_name(name: str) -> None:
    """Refuse env names at ask time that would fail at submit (Hermes's own refusals) or that redirect traffic."""
    if not isinstance(name, str) or not ENV_RE.match(name):
        raise ShareError("bad_dest", "env names look like OPENAI_API_KEY (A-Z, 0-9, _; 2-64 chars)")
    try:
        from hermes_constants import is_launch_only_env_key
        from hermes_cli.config import require_env_writable, validate_env_var_name_for_write

        if is_launch_only_env_key(name):
            raise ValueError
        validate_env_var_name_for_write(name)
        require_env_writable(name, "set")
    except (ValueError, ImportError):
        raise ShareError("bad_dest", f"Hermes doesn't let {name} be saved this way. {USE_CONFIG_SET}") from None
    if _env_name_redirects(name):
        raise ShareError("bad_dest", f"{name} changes where Hermes sends traffic or who it trusts, so Secure Share "
                                     f"won't set it. {USE_CONFIG_SET}")


def check_env_value(value: str) -> None:
    """env: values must survive Hermes's .env writer byte for byte: no line breaks, NUL or non-ASCII."""
    if not isinstance(value, str) or "\r" in value or "\n" in value or "\x00" in value or not value.isascii():
        raise ShareError("bad_input", ENV_VALUE_REJECTED)


def _env_current(var: str) -> Optional[str]:
    from hermes_cli.config import load_env

    return load_env().get(var)


def _write_env(spec: dict, value: str) -> None:
    from hermes_cli.config import remove_env_value, save_env_value_secure

    var = spec["var"]
    check_env_name(var)
    check_env_value(value)  # never hand Hermes a value its saver would mangle or print characters of
    old = _env_current(var)
    if old is not None and not spec.get("overwrite"):
        raise ShareError("store_failed", f"{var} already has a value, so nothing was stored.")

    def restore() -> None:
        try:
            if old is None:
                remove_env_value(var)
            else:
                try:
                    check_env_value(old)
                except ShareError:  # Hermes's saver would mangle or print it: don't call it
                    _audit("restore_skipped", dest="env", var=var)
                    return
                save_env_value_secure(var, old)
        except Exception as exc:  # noqa: BLE001 - class name only
            _audit("restore_failed", dest="env", var=var, error=type(exc).__name__)

    try:
        save_env_value_secure(var, value)
        stored = _env_current(var)
    except BaseException:
        restore()
        raise
    if stored != value:
        restore()
        raise ShareError("store_failed", "Hermes didn't save it. Nothing was stored.")


# ---- file: destinations -----------------------------------------------------------------------------------------


def _lexical_parts(path: str) -> list[str]:
    return [p for p in path.split("/") if p not in ("", ".")]


def _classify_file_dest(parts: list[str]) -> tuple[str, str]:
    """Return (kind, name) for an allowed path, else raise. Allowed, and only these:
    ``<profile home>/secrets/<name>`` and ``<projects root>/<project>/secrets/<name>``."""
    name = parts[-1]
    if not FILE_NAME_RE.match(name) or name.startswith("."):
        raise ShareError("bad_dest", "file names use letters, digits, dot, dash and underscore (no leading dot, "
                                     "100 characters at most)")
    home = _lexical_parts(str(target_home()))
    if parts[:-1] == home + ["secrets"]:
        return "home", name
    for root in EXTRA_FILE_ROOTS:
        rp = _lexical_parts(str(root))
        if (len(parts) == len(rp) + 3 and parts[:len(rp)] == rp and parts[-2] == "secrets"
                and FILE_NAME_RE.match(parts[len(rp)]) and not parts[len(rp)].startswith(".")):
            return "project", name
    raise ShareError("bad_dest", "files can only go in <this bot's home>/secrets/<name> or "
                                 "<projects folder>/<project>/secrets/<name>")


def check_file_dest(path: str, overwrite: bool, *, create_parents: bool = False) -> Path:  # noqa: ARG001
    """Validate a file destination (no writing). Returns the absolute path. Raises ShareError.

    Rules: absolute (``~/`` expands), no '..', an allowed location (see ``_classify_file_dest``), no symlink in any
    existing component, not a folder, and not an existing file unless overwrite. The write itself walks the path
    with directory fds, so this check is advice and the write is the enforcement."""
    if isinstance(path, str) and path.startswith("~/"):
        path = str(Path.home()) + path[1:]
    if not isinstance(path, str) or not path.startswith("/") or "\x00" in path:
        raise ShareError("bad_dest", "file: destinations need an absolute path")
    parts = _lexical_parts(path)
    if ".." in parts or not parts:
        raise ShareError("bad_dest", "that file path isn't allowed")
    kind, _name = _classify_file_dest(parts)
    target = Path("/" + "/".join(parts))
    cur = Path("/")
    for part in parts:
        cur = cur / part
        if cur.is_symlink():
            raise ShareError("bad_dest", "that file path goes through a symlink")
        if not os.path.lexists(cur):
            break
    if kind == "project" and not target.parent.parent.is_dir():
        raise ShareError("bad_dest", "that project folder doesn't exist")
    if target.is_dir():
        raise ShareError("bad_dest", "that path is a folder")
    if os.path.lexists(target) and not overwrite:
        raise ShareError("exists", "that file already exists")
    if target.parent.exists() and not target.parent.is_dir():
        raise ShareError("bad_dest", "that location isn't a folder")
    return target


def _open_dir(parts: list[str], create_last: bool = False) -> int:
    """Open a directory by walking it from "/" with one dir fd per component and O_NOFOLLOW at every step, so
    a component swapped for a symlink after the check can't redirect the write. Returns an open fd."""
    fd = os.open("/", os.O_RDONLY | os.O_DIRECTORY)
    try:
        for i, part in enumerate(parts):
            if create_last and i == len(parts) - 1:
                with contextlib.suppress(FileExistsError):
                    os.mkdir(part, 0o700, dir_fd=fd)
            nxt = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = nxt
        return fd
    except OSError:
        os.close(fd)
        raise ShareError("bad_dest", "that file path goes through a symlink or a missing folder") from None


def _open_secrets_dir(target: Path, kind: str) -> int:
    """Open (creating 0700 when missing) the secrets/ folder that holds ``target``; enforce 0700 and ownership."""
    parts = _lexical_parts(str(target.parent))
    fd = _open_dir(parts, create_last=True)
    try:
        st = os.fstat(fd)
        if st.st_uid != os.geteuid():
            raise ShareError("bad_dest", "that secrets folder belongs to someone else")
        if stat.S_IMODE(st.st_mode) != 0o700:
            os.fchmod(fd, 0o700)
        if kind == "project":  # keep secrets out of git
            try:
                gfd = os.open(".gitignore", os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
            except FileExistsError:
                pass
            else:
                with os.fdopen(gfd, "wb") as fh:
                    fh.write(b"*\n")
        return fd
    except BaseException:
        os.close(fd)
        raise


def prepare_file_dest(spec: dict) -> None:
    """Ask-time step: make sure the secrets/ folder exists (0700, with a .gitignore for projects)."""
    target = Path(spec["path"])
    kind, _ = _classify_file_dest(_lexical_parts(str(target)))
    os.close(_open_secrets_dir(target, kind))


def _write_private_file(target: Path, value: bytes, overwrite: bool) -> None:
    kind, name = _classify_file_dest(_lexical_parts(str(target)))
    dfd = _open_secrets_dir(target, kind)
    try:
        if overwrite:
            try:
                st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
            except FileNotFoundError:
                st = None
            if st is not None and not stat.S_ISREG(st.st_mode):
                raise ShareError("bad_dest", "that path isn't a plain file")
            tmp = f".ss-{secrets.token_hex(8)}"
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=dfd)
            try:
                os.fchmod(fd, 0o600)
                with os.fdopen(fd, "wb") as fh:
                    fh.write(value)
                    fh.flush()
                    os.fsync(fh.fileno())
                os.replace(tmp, name, src_dir_fd=dfd, dst_dir_fd=dfd)
            except BaseException:
                with contextlib.suppress(OSError):
                    os.unlink(tmp, dir_fd=dfd)
                raise
        else:
            fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=dfd)
            try:
                os.fchmod(fd, 0o600)
                with os.fdopen(fd, "wb") as fh:
                    fh.write(value)
                    fh.flush()
                    os.fsync(fh.fileno())
            except BaseException:
                with contextlib.suppress(OSError):
                    os.unlink(name, dir_fd=dfd)
                raise
        _fsync_dir(dfd)
    finally:
        os.close(dfd)


# ---- login: destinations ----------------------------------------------------------------------------------------

_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}


def _login_origin(rest: str) -> tuple[str, str, str]:
    """Return (origin, ascii host, warning). https only (http for loopback), host shown as punycode."""
    from agent.vault_store import normalize_origin

    text = rest.strip()
    if "://" not in text:
        raise ValueError
    parts = urlsplit(text)
    scheme = (parts.scheme or "").lower()
    host = (parts.hostname or "").lower()
    port = parts.port
    if not host:
        raise ValueError
    if scheme != "https" and not (scheme == "http" and host in _LOOPBACK_HOSTS):
        raise ShareError("bad_dest", "login: needs an https:// address like https://github.com")
    ascii_host = host if host.isascii() else host.encode("idna").decode("ascii")
    netloc = f"[{ascii_host}]" if ":" in ascii_host else ascii_host
    if port:
        netloc += f":{port}"
    warning = ""
    if ascii_host != host or "xn--" in ascii_host:
        warning = ("This web address contains look-alike characters. Check that it is really the site you mean "
                   "before you send anything.")
    return normalize_origin(f"{scheme}://{netloc}"), ascii_host, warning


def _bot_phrase(profile: str) -> str:
    return "Hermes" if profile == "default" else f"the {profile} bot"


def parse_dest(dest: str, overwrite: bool = False) -> dict:
    """Validate a DEST string and return the stored (non-secret) destination spec plus its display text."""
    if not isinstance(dest, str) or ":" not in dest:
        raise ShareError("bad_dest", "DEST must look like env:NAME, file:/abs/path or login:https://origin")
    kind, _, rest = dest.partition(":")
    who = _bot_phrase(profile_name(target_home()))
    if kind == "env":
        check_env_name(rest)
        replaces = _env_current(rest) is not None
        if replaces and not overwrite:
            raise ShareError("exists", f"{rest} already has a value. Add --overwrite to replace it.")
        spec = {"type": "env", "var": rest, "overwrite": bool(overwrite),
                "display": f"Saved to {who} as {rest}" + (" (replaces the current value)" if replaces else "")}
        return spec
    if kind == "file":
        target = check_file_dest(rest, overwrite)
        return {"type": "file", "path": str(target), "overwrite": bool(overwrite),
                "display": (f"Saved to a private file on the server ({target.name})" if who == "Hermes"
                            else f"Saved to a private file for {who} ({target.name})")}
    if kind == "login":
        try:
            origin, host, warning = _login_origin(rest)
        except ShareError:
            raise
        except Exception:
            raise ShareError("bad_dest", "login: needs an origin like https://github.com") from None
        spec = {"type": "login", "origin": origin, "display": (f"Saved to Hermes's password vault for {host}" if who == "Hermes"
                                      else f"Saved to {who}'s password vault for {host}")}
        if warning:
            spec["warning"] = warning
        return spec
    raise ShareError("bad_dest", "DEST must start with env:, file: or login:")


def write_secret_to_dest(spec: dict, value: str) -> None:
    """Write a value to a validated destination. Raises ShareError('store_failed') without echoing the value."""
    t = spec["type"]
    try:
        if t == "env":
            _write_env(spec, value)
        elif t == "file":
            try:
                target = check_file_dest(spec["path"], spec.get("overwrite", False))
            except ShareError as exc:
                raise ShareError("store_failed", exc.message[:1].upper() + exc.message[1:] + ".") from None
            try:
                _write_private_file(target, value.encode("utf-8"), spec.get("overwrite", False))
            except ShareError as exc:
                raise ShareError("store_failed", exc.message[:1].upper() + exc.message[1:] + ".") from None
        else:
            raise ShareError("store_failed", "Unsupported destination.")
    except ShareError:
        raise
    except FileExistsError:
        raise ShareError("store_failed", "That file already exists.") from None
    except Exception as exc:  # never include str(exc): it could echo the value
        _audit("store_failed", dest=t, error=type(exc).__name__)
        raise ShareError("store_failed", "Hermes couldn't save it. Nothing was stored.") from None


def write_login_to_vault(spec: dict, label: str, identifier: str, password: str, otp_secret: str = "") -> None:
    secret: dict[str, Any] = {"identifier_type": infer_identifier_type(identifier), "identifier": identifier.strip(),
                              "password": password}
    if otp_secret.strip():
        secret["otp_secret"] = otp_secret.strip()
    try:
        _vault_store().add_item("login", label, secret, origin=spec["origin"])
    except Exception as exc:
        _audit("store_failed", dest="login", error=type(exc).__name__)
        raise ShareError("store_failed", "Hermes couldn't save the login. Nothing was stored.") from None


# ---------------------------------------------------------------------------------------------------------------
# Public base URL


def public_base_url() -> str:
    override = os.environ.get("SECURE_SHARE_BASE_URL", "").strip()
    if override:
        return override.rstrip("/")
    path = os.environ.get("SECURE_SHARE_DASHBOARD_ENV", "").strip() or str(root_home() / "dashboard.env")
    try:
        for line in Path(path).read_text("utf-8").splitlines():
            line = line.strip()
            if line.startswith("HERMES_DASHBOARD_PUBLIC_URL="):
                return line.split("=", 1)[1].strip().strip("'\"").rstrip("/")
    except OSError:
        pass
    return "http://127.0.0.1:9119"


def insecure_base_url_warning() -> Optional[str]:
    """A warning when links point at plain http on a host that isn't this machine (L4), else None."""
    parts = urlsplit(public_base_url())
    host = (parts.hostname or "").lower()
    if parts.scheme == "http" and host not in ("127.0.0.1", "localhost", "::1"):
        return ("warning: the link base URL is plain http on a non-local host, so the value would cross the network "
                "unencrypted. Set SECURE_SHARE_BASE_URL to an https address before sending anything real.")
    return None


def make_url(item_id: str, token: str) -> str:
    return f"{public_base_url()}/dashboard-plugins/secure-share/app/index.html#{item_id}.{token}"


# ---------------------------------------------------------------------------------------------------------------
# Creating items


def parse_ttl(text: Any) -> int:
    if isinstance(text, (int, float)):
        secs = int(text)
    else:
        m = re.fullmatch(r"\s*(\d+)\s*([smhd]?)\s*", str(text).lower())
        if not m:
            raise ShareError("bad_ttl", "ttl looks like 30m, 24h or 2d")
        secs = int(m.group(1)) * {"": 1, "s": 1, "m": 60, "h": 3600, "d": 86400}[m.group(2)]
    if secs <= 0 or secs > MAX_TTL:
        raise ShareError("bad_ttl", "ttl must be between 1 second and 7 days")
    return secs


def _clean_text(value: Any, limit: int, what: str, required: bool = False) -> str:
    text = str(value or "").strip()
    if required and not text:
        raise ShareError("bad_input", f"{what} is required")
    return re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", " ", text)[:limit]


def _new_item(db: dict, mode: str, kind: str, label: str, ttl: Any, **extra: Any) -> tuple[dict, str]:
    secs = parse_ttl(ttl)
    now = _now()
    item_id, token = new_id(), new_token()
    while item_id in db["items"]:  # a collision would overwrite someone else's item
        item_id = new_id()
    it = {"id": item_id, "mode": mode, "kind": kind, "label": label, "state": "pending", "strikes": 0,
          "token_hash": hash_token(token), "created_at": _iso(now), "expires_at": _iso(now + secs),
          "expires_at_ts": now + secs, "blob": False}
    it.update(extra)
    return it, token


def create_ask(label: str, dest: str, purpose: str = "", ttl: Any = DEFAULT_TTL, overwrite: bool = False) -> dict:
    label = _clean_text(label, 120, "label", required=True)
    home, pname = caller_profile()
    with as_profile(home):  # destinations are checked against the asking bot's own home
        spec = parse_dest(dest, overwrite)
        parse_ttl(ttl)
        if spec["type"] == "file":
            try:
                prepare_file_dest(spec)  # the secrets/ folder (0700) exists before the owner is asked for anything
            except ShareError as exc:
                raise ShareError("bad_dest", exc.message) from None
            except OSError:
                raise ShareError("bad_dest", "couldn't prepare that secrets folder") from None
    extra = {"purpose": _clean_text(purpose, 300, "purpose"), "dest": spec, "dest_display": spec["display"],
             "profile_home": str(home), "profile": pname}
    if spec.get("warning"):
        extra["dest_warning"] = spec["warning"]
    with _locked() as db:
        it, token = _new_item(db, "ask", "login" if spec["type"] == "login" else "secret", label, ttl, **extra)
        db["items"][it["id"]] = it
    _audit("created", id=it["id"], mode="ask", kind=it["kind"], dest=spec["type"])
    return {"id": it["id"], "url": make_url(it["id"], token), "expires_at": it["expires_at"],
            "dest_display": it["dest_display"]}


def create_send(label: str, value: str, note: str = "", ttl: Any = DEFAULT_TTL) -> dict:
    label = _clean_text(label, 120, "label", required=True)
    if not isinstance(value, str) or not value:
        raise ShareError("bad_input", "there is no value to send")
    raw = value.encode("utf-8")
    if len(raw) > MAX_VALUE_BYTES:
        raise ShareError("too_large", "value is larger than 64 KB")
    parse_ttl(ttl)
    note = _clean_text(note, 600, "note")
    home, pname = caller_profile()
    fernet = _fernet()
    sealed = fernet.encrypt(raw)
    with _locked() as db:  # blob and record appear together, so a concurrent sweep can't see an orphan
        it, token = _new_item(db, "send", "secret", label, ttl, note=note, dest=None,
                              dest_display="Shown to you once, then deleted", profile_home=str(home),
                              profile=pname)
        path = _blob_path(it["id"])
        _atomic_write(path, sealed)
        try:  # read back before anything depends on it (--delete-source relies on this)
            if fernet.decrypt(path.read_bytes()) != raw:
                raise ValueError
        except Exception:
            with contextlib.suppress(OSError):
                path.unlink()
            raise ShareError("store_failed", "couldn't store the encrypted copy") from None
        it["blob"] = True
        db["items"][it["id"]] = it
    _audit("created", id=it["id"], mode="send", kind="secret")
    return {"id": it["id"], "url": make_url(it["id"], token), "expires_at": it["expires_at"],
            "dest_display": it["dest_display"]}


def generate_password(length: int = 24) -> str:
    length = max(12, min(int(length), 128))
    alphabet = string.ascii_letters + string.digits
    symbols = "-_.!@#"
    while True:
        pw = "".join(secrets.choice(alphabet + symbols * 2) for _ in range(length))
        if (any(c.islower() for c in pw) and any(c.isupper() for c in pw) and any(c.isdigit() for c in pw)
                and any(c in symbols for c in pw) and pw[0] not in symbols):
            return pw


# ---------------------------------------------------------------------------------------------------------------
# Owner-side (CLI) views


def _public_status(it: dict) -> dict:
    out = {"id": it["id"], "mode": it["mode"], "kind": it["kind"], "label": it["label"], "state": it["state"],
           "created_at": it["created_at"], "expires_at": it["expires_at"], "dest_display": it.get("dest_display"),
           "profile": _item_profile(it)}
    if it.get("received_at"):
        out["received_at"] = it["received_at"]
    return out


def status(item_id: str) -> dict:
    with _locked() as db:
        it = db["items"].get(item_id) if isinstance(item_id, str) else None
        if not it:
            raise ShareError("not_found", "no such item")
        return _public_status(it)


def list_items(include_all: bool = False) -> list[dict]:
    with _locked() as db:
        rows = [_public_status(it) for it in db["items"].values() if include_all or it["state"] in ("pending", "storing")]
    return sorted(rows, key=lambda r: r["created_at"], reverse=True)


def revoke(item_id: str) -> dict:
    with _locked() as db:
        it = db["items"].get(item_id) if isinstance(item_id, str) else None
        if not it:
            raise ShareError("not_found", "no such item")
        if it["state"] == "pending":
            _close(it, "revoked")
            _audit("revoked", id=item_id, reason="owner")
        return _public_status(it)


# ---------------------------------------------------------------------------------------------------------------
# Owner-side (API) operations. Every one authenticates with id + token first.


def _invalid() -> ShareError:
    return ShareError("invalid", "invalid")


def describe(item_id: Any, token: Any) -> dict:
    with _locked() as db:
        it = _authenticate(db, item_id, token)
        if it is None:
            raise _invalid()
        out = {"ok": True, "mode": it["mode"], "kind": it["kind"], "label": it["label"],
               "dest_display": it.get("dest_display"), "expires_at": it["expires_at"], "state": it["state"],
               "profile": _item_profile(it)}
        out["note" if it["mode"] == "send" else "purpose"] = it.get("note" if it["mode"] == "send" else "purpose", "")
        if it.get("dest_warning"):
            out["warning"] = it["dest_warning"]
        return out


def _clean_value(value: Any, what: str = "value") -> str:
    if not isinstance(value, str):
        raise ShareError("bad_input", f"{what} must be text")
    if len(value.encode("utf-8")) > MAX_VALUE_BYTES:
        raise ShareError("too_large", "That's larger than 64 KB.")
    if value.endswith("\r\n"):
        value = value[:-2]
    elif value.endswith("\n"):
        value = value[:-1]
    return value


def _storing_to_pending(item_id: str, nonce: str) -> None:
    with _locked(LOCK_TIMEOUT_FINISH) as db:
        it = db["items"].get(item_id)
        if it and it.get("state") == "storing" and it.get("storing_nonce") == nonce:
            it["state"] = "pending"
            it.pop("storing_ts", None)
            it.pop("storing_nonce", None)


def submit(item_id: Any, token: Any, value: Any = None, identifier: Any = None, password: Any = None,
           otp_secret: Any = None) -> dict:
    """The owner hands over a value. Three steps so the global lock is never held while a destination is written:
    (1) under the lock, check everything and mark the item ``storing``; (2) write outside the lock;
    (3) under the lock, finish (``received``) or put the item back to ``pending``."""
    nonce = secrets.token_hex(8)
    with _locked() as db:
        it = _authenticate(db, item_id, token)
        if it is None:
            raise _invalid()
        if it["mode"] != "ask" or it["state"] != "pending":
            raise ShareError("not_pending", "This link can't take a value any more.")
        spec, label, kind, display = it["dest"], it["label"], it["kind"], it["dest_display"]
        home = item_home(it)  # fails closed (state untouched, item stays pending) if profile_home was tampered with
        if kind == "login":
            ident = _clean_value(identifier, "identifier").strip()
            pw = _clean_value(password, "password")
            otp = _clean_value(otp_secret, "setup key") if otp_secret else ""
            if not ident or not pw:
                raise ShareError("bad_input", "Enter the username and the password.")
        else:
            val = _clean_value(value)
            if not val:
                raise ShareError("bad_input", "Enter a value first.")
            if spec["type"] == "env":
                check_env_value(val)  # rejected here: the item stays pending and nothing is written
        wfd = _take_writer_lock(item_id)  # held until the write is over, so a sweep can't re-open a slow submit (L1)
        it["state"] = "storing"
        it["storing_ts"] = _now()
        it["storing_nonce"] = nonce
    try:
        try:
            with as_profile(home):
                if kind == "login":
                    write_login_to_vault(spec, label, ident, pw, otp)
                else:
                    write_secret_to_dest(spec, val)
        except BaseException:
            _storing_to_pending(item_id, nonce)
            raise
    finally:
        _release_writer_lock(wfd, item_id)
    with _locked(LOCK_TIMEOUT_FINISH) as db:
        it = db["items"].get(item_id)
        if it is not None and it.get("state") in ("storing", "pending"):
            it["state"] = "received"
            it["received_at"] = _iso(_now())
            it["closed_ts"] = _now()
            it.pop("storing_ts", None)
            it.pop("storing_nonce", None)
            _audit("received", id=item_id, kind=kind, dest=spec["type"])
        else:  # revoked or expired while the write was in flight: the value is already stored, say so in the audit
            _audit("received_late", id=item_id, kind=kind, dest=spec["type"])
    return {"ok": True, "dest_display": display}


def decline(item_id: Any, token: Any) -> dict:
    with _locked() as db:
        it = _authenticate(db, item_id, token)
        if it is None:
            raise _invalid()
        if it["state"] == "pending":
            _close(it, "declined")
            _audit("declined", id=item_id)
        return {"ok": True, "state": it["state"]}


def reveal(item_id: Any, token: Any) -> dict:
    with _locked() as db:
        it = _authenticate(db, item_id, token)
        if it is None:
            raise _invalid()
        if it["mode"] != "send":
            raise ShareError("not_pending", "Nothing to reveal here.")
        if it["state"] == "revealed":
            raise ShareError("already_revealed", "This link was already used.")
        if it["state"] != "pending":
            raise ShareError("not_pending", "This link no longer works.")
        try:
            value = _fernet().decrypt(_blob_path(it["id"]).read_bytes()).decode("utf-8")
        except Exception:
            _close(it, "revoked")
            _audit("reveal_failed", id=item_id)
            raise ShareError("unavailable", "The secret isn't available any more.") from None
        _close(it, "revealed")  # state change and blob deletion happen before the value leaves this function
        it["revealed_at"] = _iso(_now())
        _audit("revealed", id=item_id)
        return {"ok": True, "value": value}
