"""Dashboard-only snapshot management. The public server never imports this module."""
from __future__ import annotations

import fcntl
import json
import os
import secrets
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

from . import paths, render, store
from .paths import Refused


def root():
    return Path(os.environ.get('ARTIFACT_HUB_SHARE_ROOT') or paths.settings().get('share_root') or '/var/lib/artifact-hub/shares')


def base():
    value = str(os.environ.get('ARTIFACT_HUB_SHARE_BASE') or paths.settings().get('share_base') or 'https://share.example.com').rstrip('/')
    try:
        url = urlsplit(value)
        dashboard = urlsplit(paths.public_base())
        if (url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password or url.path or url.query or url.fragment
                or url.hostname.lower() == 'dashboard.example.com'
                or (url.scheme, url.hostname, url.port or (443 if url.scheme == 'https' else 80)) ==
                   (dashboard.scheme, dashboard.hostname, dashboard.port or (443 if dashboard.scheme == 'https' else 80))):
            raise ValueError()
    except ValueError:
        raise Refused('bad_share_base', 'share_base must be a separate origin', 400)
    return value


@contextmanager
def item_lock(s, item_id):
    with store._LOCK:
        d = s.idir(item_id)
        fd = os.open(d / '.share-lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            os.close(fd)


def active(share):
    if not isinstance(share, dict):
        return False
    try:
        expires = share.get('expires_at')
        return expires is None or datetime.fromisoformat(expires.replace('Z', '+00:00')) > datetime.now(timezone.utc)
    except (ValueError, TypeError, AttributeError):
        return False


def current(s, item_id):
    share = s.meta(item_id).get('share')
    return {**share, 'url': base() + '/s/' + share['token']} if active(share) else None


def _write(path, data):
    store.write_atomic(path, data, 0o644)
    os.chmod(path, 0o644)


def _json(path, data):
    _write(path, json.dumps(data, indent=1).encode())


def _document(s, meta):
    try:
        source = s.verified_source(meta).parent
    except Refused:
        source = None
    page, _ = render.compose(s.read_snapshot(meta['id'], meta['current_version']), meta['id'], source, capture=True)
    return page


def create(s, item_id, expires_in_days):
    base()  # validate before creating any public files
    if expires_in_days is not None and (type(expires_in_days) is not int or expires_in_days not in (1, 7, 30)):
        raise Refused('bad_expiry', 'expires_in_days must be null, 1, 7 or 30')
    with item_lock(s, item_id):
        meta = s.refresh(item_id)
        old = current(s, item_id)
        if old:
            return old
        token = secrets.token_urlsafe(24)
        now = datetime.now(timezone.utc)
        ts = now.isoformat(timespec='seconds')
        expiry = (now + timedelta(days=expires_in_days)).isoformat(timespec='seconds') if expires_in_days else None
        directory = root()
        directory.mkdir(parents=True, exist_ok=True, mode=0o755)
        os.chmod(directory, 0o755)
        share_dir = directory / token
        share_dir.mkdir(mode=0o755)
        os.chmod(share_dir, 0o755)
        page = _document(s, meta)
        record = {'token': token, 'item_id': item_id, 'version': meta['current_version'], 'created_at': ts,
                  'updated_at': ts, 'expires_at': expiry, 'revoked': False}
        _write(share_dir / 'index.html', page)
        _json(share_dir / 'meta.json', record)
        meta['share'] = {'token': token, 'version': record['version'], 'expires_at': expiry}
        s._save(meta)
        s.event(item_id, 'shared', f"Shared version {record['version']}", version=record['version'])
        return current(s, item_id)


def set_expiry(s, item_id, days):
    if days is not None and (type(days) is not int or days not in (1, 7, 30)):
        raise Refused('bad_expiry', 'expires_in_days must be null, 1, 7 or 30')
    with item_lock(s, item_id):
        meta = s.meta(item_id)
        share = current(s, item_id)
        if not share:
            raise Refused('not_found', 'no active share', 404)
        directory = root() / share['token']
        record = store.read_json(directory / 'meta.json')
        if not isinstance(record, dict) or record.get('revoked') is not False:
            raise Refused('not_found', 'no active share', 404)
        now = datetime.now(timezone.utc)
        expires = (now + timedelta(days=days)).isoformat(timespec='seconds') if days else None
        record['expires_at'] = expires
        record['updated_at'] = now.isoformat(timespec='seconds')
        _json(directory / 'meta.json', record)
        meta['share']['expires_at'] = expires
        s._save(meta)
        return current(s, item_id)


def update(s, item_id):
    with item_lock(s, item_id):
        meta = s.refresh(item_id)
        share = current(s, item_id)
        if not share:
            raise Refused('not_found', 'no active share', 404)
        directory = root() / share['token']
        record = store.read_json(directory / 'meta.json')
        if not isinstance(record, dict) or record.get('revoked') is not False:
            raise Refused('not_found', 'no active share', 404)
        _write(directory / 'index.html', _document(s, meta))
        record['version'] = meta['current_version']
        record['updated_at'] = store.now_iso()
        _json(directory / 'meta.json', record)
        meta['share']['version'] = record['version']
        s._save(meta)
        s.event(item_id, 'share_updated', f"Updated shared link to version {record['version']}", version=record['version'])
        return current(s, item_id)


def revoke(s, item_id):
    with item_lock(s, item_id):
        meta = s.meta(item_id)
        share = meta.get('share')
        if not share:
            return None
        directory = root() / share['token']
        record = store.read_json(directory / 'meta.json')
        if isinstance(record, dict):
            record['revoked'] = True
            record['updated_at'] = store.now_iso()
            _json(directory / 'meta.json', record)
        try:
            (directory / 'index.html').unlink()
        except FileNotFoundError:
            pass
        meta['share'] = None
        s._save(meta)
        s.event(item_id, 'unshared', 'Stopped sharing')
        return None
