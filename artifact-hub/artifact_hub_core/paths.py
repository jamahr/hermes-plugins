"""Roots, settings and safe file access for artifact-hub.

Everything that decides "may this file be published or read" lives here so the rules are in one place.
The confinement approach (resolve, stay inside a root, refuse hidden names, regular files only) follows
MrSakal/hermes-artifacts ``store.confine`` (MIT), re-written for this plugin's allowed-roots model.
"""

from __future__ import annotations

import os
import re
import secrets
import stat
import time
from pathlib import Path

VERSION = "0.4.0"
PLUGIN_ID = "artifact-hub"
MAX_HTML = 16 * 1024 * 1024
DEFAULT_BASE = "https://dashboard.example.com"
HTML_SUFFIXES = (".html", ".htm")


class Refused(Exception):
    """A path or request the plugin will not act on. ``status`` is the HTTP code the API maps it to."""

    def __init__(self, code: str, detail: str, status: int = 400):
        super().__init__(detail)
        self.code, self.detail, self.status = code, detail, status


def hermes_home() -> Path:
    try:
        from hermes_constants import get_hermes_home
        return Path(get_hermes_home())
    except Exception:  # noqa: BLE001 - standalone use (CLI script, tests without hermes on the path)
        return Path(os.environ.get("HERMES_HOME") or os.path.expanduser("~/.hermes"))


def default_allowed() -> list[Path]:
    """Folders HTML may be published from by default: ``~/projects`` and ``~/artifacts`` (the Hermes workspace
    folders and the store are added by ``allowed_roots``)."""
    home = Path.home()
    return [home / "projects", home / "artifacts"]


def store_root() -> Path:
    env = os.environ.get("ARTIFACT_HUB_ROOT")
    return Path(env) if env else hermes_home() / "artifact-hub"


_settings_cache: tuple[float, dict] | None = None
SETTINGS_OVERRIDE: dict | None = None  # tests / harness


def settings() -> dict:
    """``plugins.entries.artifact-hub.settings`` from the Hermes config (cached 30 s), plus env overrides."""
    global _settings_cache
    if SETTINGS_OVERRIDE is not None:
        return dict(SETTINGS_OVERRIDE)
    now = time.monotonic()
    if _settings_cache and now - _settings_cache[0] < 30:
        return dict(_settings_cache[1])
    data: dict = {}
    try:
        from hermes_cli.config import load_config
        cfg = load_config()
        got = (((cfg.get("plugins") or {}).get("entries") or {}).get(PLUGIN_ID) or {}).get("settings") or {}
        if isinstance(got, dict):
            data = dict(got)
    except Exception:  # noqa: BLE001 - config is optional
        data = {}
    _settings_cache = (now, data)
    return dict(data)


def public_base() -> str:
    base = os.environ.get("ARTIFACT_HUB_PUBLIC_BASE") or settings().get("public_base") or DEFAULT_BASE
    return str(base).rstrip("/")


def viewer_url(item_id: str) -> str:
    return f"{public_base()}/dashboard-plugins/{PLUGIN_ID}/app/index.html#/a/{item_id}"


def deliverable_url(did: str) -> str:
    return f"{public_base()}/dashboard-plugins/{PLUGIN_ID}/app/index.html#/d/{did}"


def _real(p) -> Path:
    return Path(os.path.realpath(os.path.expanduser(str(p))))


def allowed_roots() -> list[Path]:
    """Resolved folders HTML may be published from. Env ``ARTIFACT_HUB_ALLOWED_ROOTS`` (colon list) replaces
    the defaults (tests); the store root is always allowed (owned copies)."""
    env = os.environ.get("ARTIFACT_HUB_ALLOWED_ROOTS")
    raw: list = [p for p in env.split(":") if p] if env is not None else default_allowed()
    home = hermes_home()
    if env is None:
        raw.append(home / "workspace")
        try:
            raw.extend(sorted(home.glob("plugin-data/*/workdir")))
        except OSError:
            pass
    extra = settings().get("allowed_roots")
    if isinstance(extra, (list, tuple)):
        raw.extend(str(x) for x in extra if isinstance(x, str) and x.startswith("/"))
    raw.append(store_root())
    out: list[Path] = []
    for r in raw:
        rp = _real(r)
        if rp not in out and str(rp) != "/":
            out.append(rp)
    return out


def is_job_scratch(path) -> bool:
    """True for anything under ``<store>/tmp/``: the work dirs of comment jobs (``tmp/job-*/work``) hold scratch copies of an
    existing page and must never become artifacts of their own."""
    try:
        return _within(_real(path), _real(store_root() / "tmp"))
    except (OSError, ValueError):
        return False


def _within(p: Path, root: Path) -> bool:
    try:
        p.relative_to(root)
        return True
    except ValueError:
        return False


_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]")


def has_control(s: str) -> bool:
    return bool(_CONTROL.search(s))


def check_source_path(path: str) -> Path:
    """Resolve and vet a source HTML path. Returns the real path or raises Refused."""
    if not isinstance(path, str) or not path.strip() or "\0" in path or len(path) > 4096:
        raise Refused("bad_path", "path must be a non-empty string")
    if has_control(path):  # a newline in a file name rides into prompts and headers
        raise Refused("bad_path", "paths with control characters are refused")
    raw = os.path.expanduser(path.strip())
    if not os.path.isabs(raw):
        raw = os.path.join(os.getcwd(), raw)
    if not raw.lower().endswith(HTML_SUFFIXES):
        raise Refused("not_html", "only .html and .htm files can be published")
    real = _real(raw)
    if not str(real).lower().endswith(HTML_SUFFIXES):
        raise Refused("not_html", "the file this path points to is not .html or .htm")
    home = _real(hermes_home())
    roots = allowed_roots()
    inside = [r for r in roots if _within(real, r)]
    if not inside:
        raise Refused("outside_roots", "that path is outside the folders artifacts can be published from", 403)
    # Hermes home is off limits except the store itself and the agent workdirs / workspace.
    if _within(real, home):
        ok = any(_within(real, r) and _within(r, home) for r in roots)
        if not ok:
            raise Refused("hermes_home", "files inside the Hermes home cannot be published", 403)
    root = max(inside, key=lambda r: len(str(r)))
    rel = real.relative_to(root)
    for part in rel.parts:
        if part.startswith(".") or part.lower() in {"node_modules"}:
            raise Refused("hidden_path", f"hidden folders and files are refused ({part})", 403)
    return real


def open_regular(real: Path, limit: int = MAX_HTML):
    """Open ``real`` with O_NOFOLLOW|O_NONBLOCK; returns (fd, stat_result). Refuses non-regular and oversize."""
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | os.O_NONBLOCK | getattr(os, "O_CLOEXEC", 0)
    try:
        fd = os.open(str(real), flags)
    except FileNotFoundError:
        raise
    except OSError as exc:
        raise Refused("unreadable", f"cannot open the file ({exc.strerror})", 403)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise Refused("not_regular", "only regular files can be published", 400)
        if st.st_nlink > 1:  # a hard link can alias a file outside every allowed root
            raise Refused("hardlink", "files with more than one hard link are refused", 400)
        if st.st_size > limit:
            raise Refused("too_large", f"file is larger than {limit // (1024 * 1024)} MiB", 413)
        return fd, st
    except BaseException:
        os.close(fd)
        raise


def read_regular(real: Path, limit: int = MAX_HTML) -> tuple[bytes, os.stat_result]:
    fd, st = open_regular(real, limit)
    try:
        chunks = []
        total = 0
        while True:
            b = os.read(fd, 1 << 20)
            if not b:
                break
            total += len(b)
            if total > limit:
                raise Refused("too_large", f"file is larger than {limit // (1024 * 1024)} MiB", 413)
            chunks.append(b)
        return b"".join(chunks), st
    finally:
        os.close(fd)


def stat_regular(real: Path) -> os.stat_result:
    fd, st = open_regular(real)
    os.close(fd)
    return st


def _root_of(path: Path) -> tuple[Path, tuple[str, ...]]:
    """The allowed root that contains ``path`` and the components below it, or Refused."""
    inside = [r for r in allowed_roots() if _within(path, r)]
    if not inside:
        raise Refused("outside_roots", "that path is outside the folders artifacts can be published from", 403)
    root = max(inside, key=lambda r: len(str(r)))
    parts = path.relative_to(root).parts
    if not parts:
        raise Refused("bad_path", "not a file path")
    for part in parts:
        if part.startswith(".") or part.lower() == "node_modules" or has_control(part):
            raise Refused("hidden_path", f"hidden folders and files are refused ({part})", 403)
    return root, parts


def safe_write(path, data: bytes, mode: int | None = None) -> None:
    """Replace the regular file ``path`` (or create it) without ever following a symlink below its allowed root.

    The allowed root is opened by its resolved path; every component below it is then opened with
    ``O_DIRECTORY|O_NOFOLLOW`` relative to the previous one, so swapping a folder for a symlink after publish cannot
    redirect the write. The target must be a regular file with one link (or absent). The data goes to a temp file in the
    same folder and is renamed over the target. Raises Refused otherwise."""
    path = Path(path)
    if not path.is_absolute():
        raise Refused("bad_path", "path must be absolute")
    root, parts = _root_of(path)
    nofollow = getattr(os, "O_NOFOLLOW", 0)
    try:
        dfd = os.open(str(root), os.O_RDONLY | os.O_DIRECTORY | getattr(os, "O_CLOEXEC", 0))
    except OSError as exc:
        raise Refused("source_missing", f"the folder is not available ({exc.strerror})", 409)
    try:
        for comp in parts[:-1]:
            try:
                nfd = os.open(comp, os.O_RDONLY | os.O_DIRECTORY | nofollow | getattr(os, "O_CLOEXEC", 0), dir_fd=dfd)
            except FileNotFoundError:
                raise Refused("source_missing", "the source folder no longer exists", 409)
            except OSError:
                raise Refused("symlink", "a folder on the way to this file is a symlink or not a folder", 403)
            os.close(dfd)
            dfd = nfd
        name = parts[-1]
        try:
            st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
        except FileNotFoundError:
            st = None
        if st is not None:
            if not stat.S_ISREG(st.st_mode):
                raise Refused("not_regular", "the target is not a regular file", 403)
            if st.st_nlink != 1:
                raise Refused("hardlink", "the target has more than one hard link", 403)
            if mode is None:
                mode = st.st_mode & 0o777
        tmp = f".{name}.{secrets.token_hex(4)}.tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | nofollow, mode if mode is not None else 0o644, dir_fd=dfd)
        try:
            with os.fdopen(fd, "wb") as fh:
                fh.write(data)
                fh.flush()
                os.fsync(fh.fileno())
            if mode is not None:
                os.chmod(tmp, mode, dir_fd=dfd)
            os.rename(tmp, name, src_dir_fd=dfd, dst_dir_fd=dfd)
        except BaseException:
            try:
                os.unlink(tmp, dir_fd=dfd)
            except OSError:
                pass
            raise
    finally:
        os.close(dfd)
