#!/usr/bin/env python3
"""secure-share: pass a secret between the owner and Hermes through a one-time link.

    secure-share ask  --label "OpenAI API key" --to env:OPENAI_API_KEY      # the owner types it; goes to the .env
    secure-share send --label "Viewer password" --generate --save-to env:VIEWER_PW   # the owner reveals it once
    secure-share status ID | wait ID | list | revoke ID

The value never passes through this CLI's output. `ask` prints a link to paste into chat; `send` reads the value
from a file / env var / generator, encrypts it, and prints a link. Exit codes: 0 ok, 1 error, 2 declined, 3 expired.
"""

from __future__ import annotations

import argparse
import contextlib
import importlib.util
import json
import os
import stat
import sys
import time
from pathlib import Path

_HERE = Path(__file__).resolve().parent


def _load_core():
    name = "secure_share_core_cli"
    spec = importlib.util.spec_from_file_location(name, _HERE / "secure_share_core.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


core = _load_core()
ShareError = core.ShareError


def _emit(args, payload: dict, text_lines: list[str]) -> None:
    if "url" in payload:  # a new link: warn (stderr, so --json output stays clean) if it is plain http on a remote host
        warning = core.insecure_base_url_warning()
        if warning:
            print(warning, file=sys.stderr)
    if getattr(args, "json", False):
        print(json.dumps(payload))
    else:
        print("\n".join(text_lines))


def _link_lines(res: dict, what: str) -> list[str]:
    return [what, f"link: {res['url']}", f"id: {res['id']}", f"expires: {res['expires_at']}",
            f"destination: {res['dest_display']}"]


def cmd_ask(args) -> int:
    res = core.create_ask(args.label, args.to, purpose=args.purpose or "", ttl=args.ttl, overwrite=args.overwrite)
    _emit(args, res, _link_lines(res, "Paste this link to the owner. They type the value there; you never see it."))
    return 0


def _check_deletable(path: str, st: os.stat_result) -> None:
    """Refuse --delete-source when it could destroy something else, or can't finish. Nothing is changed here."""
    if st.st_nlink != 1:
        raise ShareError("bad_input", f"the source file has {st.st_nlink} hard links, so --delete-source would wipe the "
                                      "other names too. Nothing was sent. Copy the value to a new file or drop the flag.")
    folder = os.path.dirname(os.path.abspath(path))
    if not os.access(folder, os.W_OK | os.X_OK):
        raise ShareError("bad_input", "the source file's folder isn't writable, so --delete-source can't remove the "
                                      "file. Nothing was sent and the file is untouched. Fix the folder or drop the flag.")


def _open_source(path: str):
    """Open a --from-file source for reading: a plain file, never a symlink or device. Returns (fd, identity)."""
    try:
        lst = os.lstat(path)
    except OSError:
        raise ShareError("bad_input", "the source file doesn't exist") from None
    if stat.S_ISLNK(lst.st_mode):
        raise ShareError("bad_input", "the source file is a symlink, so it was not used")
    if not stat.S_ISREG(lst.st_mode):
        raise ShareError("bad_input", "the source isn't a plain file")
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError:
        raise ShareError("bad_input", "the source file couldn't be opened") from None
    st = os.fstat(fd)
    if not stat.S_ISREG(st.st_mode) or (st.st_dev, st.st_ino) != (lst.st_dev, lst.st_ino):
        os.close(fd)
        raise ShareError("bad_input", "the source file changed while it was being opened")
    return fd, (st.st_dev, st.st_ino)


def _read_source_file(path: str) -> tuple[str, tuple[int, int]]:
    fd, ident = _open_source(path)
    with os.fdopen(fd, "rb") as fh:
        raw = fh.read(core.MAX_VALUE_BYTES + 1)
    if len(raw) > core.MAX_VALUE_BYTES:
        raise ShareError("too_large", "the source file is larger than 64 KB")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise ShareError("bad_input", "the source file isn't text") from None
    if text.endswith("\r\n"):
        text = text[:-2]
    elif text.endswith("\n"):
        text = text[:-1]
    return text, ident


def _destroy_file(path: str, ident: tuple[int, int]) -> bool:
    """Delete the source file the safe way round: remove the name first, then overwrite the data through the open
    handle. Only called after the encrypted copy is written and read back.

    Nothing is zeroed until the file is already unlinked, so a failure before that leaves the file whole. Raises
    ShareError and changes nothing if the file can't be removed (changed since it was read, other hard links, folder
    not writable, unlink refused). Once the file is gone it never raises: it returns True if the old bytes were
    overwritten, False if the overwrite failed (the file is deleted either way)."""
    path = os.path.abspath(path)
    folder, name = os.path.split(path)
    try:
        dfd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    except OSError:
        raise ShareError("delete_failed", "couldn't open the source file's folder") from None
    fd = -1
    try:
        try:
            fd = os.open(name, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dfd)
        except OSError:
            raise ShareError("delete_failed", "couldn't open the source file for writing") from None
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or (st.st_dev, st.st_ino) != ident:
            raise ShareError("delete_failed", "the source file changed, so it was not deleted")
        if st.st_nlink != 1:
            raise ShareError("delete_failed", f"the source file has {st.st_nlink} hard links, so it was not deleted")
        # Move the name aside, check it is still our file, then unlink. If anything fails the name is put back.
        aside = f".secure-share-del-{os.urandom(8).hex()}"
        try:
            os.rename(name, aside, src_dir_fd=dfd, dst_dir_fd=dfd)
        except OSError:
            raise ShareError("delete_failed", "the folder doesn't allow removing the file") from None
        try:
            now = os.stat(aside, dir_fd=dfd, follow_symlinks=False)
            if (now.st_dev, now.st_ino) != ident:
                raise ShareError("delete_failed", "the source file changed, so it was not deleted")
            os.unlink(aside, dir_fd=dfd)
        except BaseException as exc:
            with contextlib.suppress(OSError):
                os.rename(aside, name, src_dir_fd=dfd, dst_dir_fd=dfd)  # put it back: nothing was lost
            if isinstance(exc, ShareError):
                raise
            raise ShareError("delete_failed", "the system refused to remove the file") from None
        # From here the file is gone. Never raise: the link may now hold the only copy.
        scrubbed = True
        try:
            done = 0
            while done < st.st_size:
                done += os.pwrite(fd, b"\0" * (st.st_size - done), done)
            os.fsync(fd)
        except Exception:  # noqa: BLE001
            scrubbed = False
        with contextlib.suppress(Exception):
            os.fsync(dfd)
        return scrubbed
    finally:
        if fd >= 0:
            os.close(fd)
        os.close(dfd)


def cmd_send(args) -> int:
    sources = [bool(args.from_file), bool(args.from_env), bool(args.generate)]
    if sum(sources) != 1:
        raise ShareError("bad_input", "choose exactly one of --from-file, --from-env, --generate")
    if args.delete_source and not args.from_file:
        raise ShareError("bad_input", "--delete-source only works with --from-file")
    if args.save_to and not args.generate:
        raise ShareError("bad_input", "--save-to only works with --generate")
    source_id = None
    if args.from_file:
        if args.delete_source:  # refuse early, before anything is read, sealed or created
            with contextlib.suppress(OSError):  # a missing file is reported by the read below
                lst = os.lstat(args.from_file)
                if stat.S_ISREG(lst.st_mode):  # symlinks and non-files are refused by the read below
                    _check_deletable(args.from_file, lst)
        value, source_id = _read_source_file(args.from_file)
    elif args.from_env:
        if not core.ENV_RE.match(args.from_env):
            raise ShareError("bad_input", "env names look like OPENAI_API_KEY")
        from hermes_cli.config import load_env

        value = load_env().get(args.from_env) or ""
        if not value:
            raise ShareError("bad_input", f"{args.from_env} isn't set in the Hermes .env")
    else:
        value = core.generate_password(args.length)
    saved_note = []
    if args.save_to:  # save first: if the destination refuses, nothing has been shared yet
        spec = core.parse_dest(args.save_to, args.overwrite)
        if spec["type"] == "login":
            raise ShareError("bad_dest", "--save-to supports env: and file: only")
        core.write_secret_to_dest(spec, value)
        saved_note.append(spec["display"])
    res = core.create_send(args.label, value, note=args.note or "", ttl=args.ttl)  # created only after the value was read and sealed
    source_gone = False  # once True the link may hold the only copy: it must never be revoked
    try:
        if saved_note:
            res["saved_to"] = saved_note[0]
        if args.delete_source:
            try:
                scrubbed = _destroy_file(args.from_file, source_id)
            except Exception as exc:  # noqa: BLE001 - nothing was removed, so the link is cancelled below
                why = exc.message if isinstance(exc, ShareError) else "the file couldn't be removed"
                raise ShareError("delete_failed", f"couldn't delete the source file ({why}). The file is untouched "
                                                  "and the link was cancelled. Fix the folder and send again.") from None
            source_gone = True
            res["source_deleted"] = True
            if not scrubbed:
                res["source_overwritten"] = False
        lines = _link_lines(res, "Paste this link to the owner. They can reveal the value once.")
        if saved_note:
            lines.append(f"also: {saved_note[0]}")
        if res.get("source_deleted"):
            lines.append("source file: overwritten and deleted" if scrubbed else
                         "source file: deleted, but the overwrite failed. This link is now the only copy: use it")
        _emit(args, res, lines)
    except BaseException:
        if not source_gone:
            with contextlib.suppress(Exception):
                core.revoke(res["id"])  # never leave a live link nobody was told about
        raise
    return 0


def cmd_status(args) -> int:
    st = core.status(args.id)
    lines = [f"{st['state']}"]
    if st.get("received_at"):
        lines.append(f"received_at: {st['received_at']}")
    lines.append(f"destination: {st['dest_display']}")
    _emit(args, st, lines)
    return 0


def cmd_wait(args) -> int:
    deadline = time.time() + args.timeout
    while True:
        st = core.status(args.id)
        state = st["state"]
        if state in ("received", "revealed"):
            _emit(args, st, [state])
            return 0
        if state == "declined":
            _emit(args, st, [state])
            return 2
        if state in ("expired", "revoked") or time.time() >= deadline:
            st = dict(st, state=state if state != "pending" else "timeout")
            _emit(args, st, [st["state"]])
            return 3
        time.sleep(2)


def cmd_list(args) -> int:
    rows = core.list_items(include_all=args.all)
    if args.json:
        print(json.dumps(rows))
    elif not rows:
        print("nothing pending" if not args.all else "no items")
    else:
        for r in rows:
            print(f"{r['id']}  {r['state']:<9}  {r['mode']:<4}  {r.get('profile', 'default'):<16}  {r['label']}  "
                  f"(expires {r['expires_at']})")
    return 0


def cmd_revoke(args) -> int:
    st = core.revoke(args.id)
    _emit(args, st, [f"{st['state']}"])
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="secure-share", description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)

    a = sub.add_parser("ask", help="get a secret from the owner via a one-time link")
    a.add_argument("--label", required=True, help="what you're asking for, e.g. 'OpenAI API key'")
    a.add_argument("--purpose", help="why, e.g. 'for the digest bot'")
    a.add_argument("--to", required=True, metavar="DEST",
                   help="env:VAR_NAME | file:/abs/path (only $HERMES_HOME/secrets/NAME or <projects folder>/PROJECT/secrets/NAME) | login:https://origin")
    a.add_argument("--ttl", default="24h", help="30m, 24h, 2d (max 7d)")
    a.add_argument("--overwrite", action="store_true", help="let the submit replace an existing file (file:) or .env value (env:)")
    a.add_argument("--json", action="store_true")
    a.set_defaults(fn=cmd_ask)

    s = sub.add_parser("send", help="give the owner a secret via a one-time reveal link")
    s.add_argument("--label", required=True)
    s.add_argument("--note", help="shown above the Reveal button")
    s.add_argument("--from-file", metavar="PATH")
    s.add_argument("--delete-source", action="store_true", help="after sending, delete the --from-file source and overwrite its bytes with zeros (refused if the file has other hard links or its folder isn't writable)")
    s.add_argument("--from-env", metavar="VAR", help="read VAR from the Hermes profile .env")
    s.add_argument("--generate", action="store_true", help="make a strong random password")
    s.add_argument("--length", type=int, default=24)
    s.add_argument("--save-to", metavar="DEST", help="with --generate: also store it at env:VAR or file:/path")
    s.add_argument("--overwrite", action="store_true", help="replace an existing file (file:) or an existing .env value (env:)")
    s.add_argument("--ttl", default="24h")
    s.add_argument("--json", action="store_true")
    s.set_defaults(fn=cmd_send)

    t = sub.add_parser("status", help="pending | received | declined | expired | revoked | revealed")
    t.add_argument("id")
    t.add_argument("--json", action="store_true")
    t.set_defaults(fn=cmd_status)

    w = sub.add_parser("wait", help="poll until done; exit 0 received, 2 declined, 3 expired/timeout")
    w.add_argument("id")
    w.add_argument("--timeout", type=int, default=600)
    w.add_argument("--json", action="store_true")
    w.set_defaults(fn=cmd_wait)

    ls = sub.add_parser("list", help="metadata only")
    ls.add_argument("--all", action="store_true", help="include finished items")
    ls.add_argument("--json", action="store_true")
    ls.set_defaults(fn=cmd_list)

    r = sub.add_parser("revoke", help="kill a link and delete its encrypted copy")
    r.add_argument("id")
    r.add_argument("--json", action="store_true")
    r.set_defaults(fn=cmd_revoke)
    return p


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return args.fn(args)
    except ShareError as exc:
        print(f"error: {exc.message}", file=sys.stderr)
        return 1
    except Exception as exc:  # class name only: a message could echo a value
        print(f"error: {type(exc).__name__}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
