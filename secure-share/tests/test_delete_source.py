"""--delete-source must never lose the only copy of a secret (review findings M1 and M2).

M1: the old code zeroed the file first and unlinked second. If the unlink failed, the file was all zeros and the link
was revoked, so the value was gone. M2: zeroing wrote through every hard link to the file.
"""
import importlib.util
import io
import json
import os
import sys
from contextlib import redirect_stderr, redirect_stdout

import pytest

from conftest import HERE, PLANTED, split_url


@pytest.fixture
def cli(home):
    spec = importlib.util.spec_from_file_location("secure_share_cli_delete_source", HERE / "cli.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["secure_share_cli_delete_source"] = mod
    spec.loader.exec_module(mod)
    return mod


def run_cli(cli, *args):
    out, err = io.StringIO(), io.StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        rc = cli.main(list(args))
    return rc, out.getvalue(), err.getvalue()


def send(cli, src):
    return run_cli(cli, "send", "--label", "x", "--from-file", str(src), "--delete-source", "--json")


def left(folder):
    """Names in the folder, ignoring the fake Hermes home the fixture keeps there."""
    return sorted(p.name for p in folder.iterdir() if p.name != "home")


def states(cli):
    return [r["state"] for r in cli.core.list_items(include_all=True)]


# ---- M1: a failed unlink must not cost the only copy ---------------------------------------------------------------


def test_m1_failed_unlink_leaves_the_source_whole(cli, tmp_path, monkeypatch):
    """The reviewer's probe: os.unlink fails for the source (bind mount, immutable folder). Before the fix the source
    ended up as zeros and the link was revoked."""
    src = tmp_path / "s.txt"
    src.write_text(PLANTED + "\n")
    real_unlink = os.unlink

    def failing_unlink(path, *a, **kw):
        if "s.txt" in str(path) or ".secure-share-del-" in str(path):
            raise OSError(16, "Device or resource busy")
        return real_unlink(path, *a, **kw)

    monkeypatch.setattr(os, "unlink", failing_unlink)
    rc, out, err = send(cli, src)
    assert rc == 1 and PLANTED not in out + err
    assert "untouched" in err and "link was cancelled" in err  # clear message, says what state things are in
    assert src.read_text() == PLANTED + "\n"  # NOT zeros
    assert states(cli) == ["revoked"]
    assert left(tmp_path) == ["s.txt"]  # the temporary name was put back


def test_m1_folder_not_writable_is_refused_before_anything_is_created(cli, tmp_path, monkeypatch):
    src = tmp_path / "s.txt"
    src.write_text(PLANTED)
    monkeypatch.setattr(os, "access", lambda *a, **k: False)  # root ignores chmod, so simulate the answer
    rc, out, err = send(cli, src)
    assert rc == 1 and "folder isn't writable" in err and "untouched" in err and PLANTED not in out + err
    assert src.read_text() == PLANTED
    assert states(cli) == []  # no link was ever created


def test_m1_refused_rename_leaves_the_source_whole_and_cancels_the_link(cli, tmp_path, monkeypatch):
    src = tmp_path / "s.txt"
    src.write_text(PLANTED)

    def failing_rename(*a, **kw):
        raise PermissionError(1, "Operation not permitted")

    monkeypatch.setattr(os, "rename", failing_rename)
    rc, out, err = send(cli, src)
    assert rc == 1 and "untouched" in err and PLANTED not in out + err
    assert src.read_text() == PLANTED and states(cli) == ["revoked"]


def test_m1_failed_overwrite_after_delete_keeps_the_link(cli, tmp_path, monkeypatch):
    """Once the file is gone the link may be the only copy: it must stay alive and be reported."""
    src = tmp_path / "s.txt"
    src.write_text(PLANTED)
    real_pwrite = os.pwrite

    def failing_pwrite(fd, data, off):
        if set(data) == {0}:
            raise OSError(5, "Input/output error")
        return real_pwrite(fd, data, off)

    monkeypatch.setattr(os, "pwrite", failing_pwrite)
    rc, out, err = send(cli, src)
    assert rc == 0 and PLANTED not in out + err
    payload = json.loads(out)
    assert payload["source_deleted"] is True and payload["source_overwritten"] is False
    assert not src.exists()
    assert states(cli) == ["pending"]
    assert cli.core.reveal(*split_url(payload["url"]))["value"] == PLANTED


def test_m1_a_failed_print_after_delete_does_not_revoke_the_link(cli, tmp_path, monkeypatch):
    src = tmp_path / "s.txt"
    src.write_text(PLANTED)

    def broken_emit(*a, **kw):
        raise BrokenPipeError()

    monkeypatch.setattr(cli, "_emit", broken_emit)
    rc, out, err = send(cli, src)
    assert rc == 1 and not src.exists()
    assert states(cli) == ["pending"]  # the file is gone, so the link is the only copy


def test_m1_happy_path_deletes_and_overwrites(cli, tmp_path):
    src = tmp_path / "s.txt"
    src.write_text(PLANTED + "\n")
    keeper = os.open(src, os.O_RDONLY)  # an open handle sees the old bytes: they must have been zeroed
    try:
        rc, out, err = send(cli, src)
        assert rc == 0 and json.loads(out)["source_deleted"] is True and "source_overwritten" not in json.loads(out)
        assert not src.exists()
        assert os.pread(keeper, 100, 0) == b"\0" * (len(PLANTED) + 1)
    finally:
        os.close(keeper)
    assert left(tmp_path) == []  # no leftover temporary name


# ---- M2: hard links and symlinks -----------------------------------------------------------------------------------


def test_m2_hard_linked_source_is_refused_and_both_names_survive(cli, tmp_path):
    a = tmp_path / "a.txt"
    a.write_text(PLANTED + "\n")
    b = tmp_path / "b-backup.txt"
    os.link(a, b)
    rc, out, err = send(cli, a)
    assert rc == 1 and "hard link" in err and PLANTED not in out + err
    assert a.read_text() == PLANTED + "\n" and b.read_text() == PLANTED + "\n"
    assert states(cli) == []  # refused before a link was made


def test_m2_hard_link_added_after_reading_is_caught_at_delete_time(cli, tmp_path):
    a = tmp_path / "a.txt"
    a.write_text(PLANTED)
    b = tmp_path / "late.txt"
    real_read = cli._read_source_file

    def read_then_link(path):
        got = real_read(path)
        os.link(path, b)
        return got

    cli._read_source_file = read_then_link
    rc, out, err = send(cli, a)
    assert rc == 1 and "hard link" in err
    assert a.read_text() == PLANTED and b.read_text() == PLANTED
    assert states(cli) == ["revoked"]


def test_m2_symlinked_source_is_refused_and_target_survives(cli, tmp_path):
    real = tmp_path / "real.txt"
    real.write_text(PLANTED)
    link = tmp_path / "link.txt"
    os.symlink(real, link)
    rc, out, err = send(cli, link)
    assert rc == 1 and "symlink" in err and PLANTED not in out + err
    assert real.read_text() == PLANTED and link.is_symlink()
    assert states(cli) == []


def test_without_delete_source_a_hard_linked_file_can_still_be_sent(cli, tmp_path):
    a = tmp_path / "a.txt"
    a.write_text(PLANTED)
    os.link(a, tmp_path / "b.txt")
    rc, out, err = run_cli(cli, "send", "--label", "x", "--from-file", str(a), "--json")
    assert rc == 0 and a.read_text() == PLANTED
