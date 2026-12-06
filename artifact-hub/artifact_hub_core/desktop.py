"""Read-only summaries for the desktop bridge; never read Space data files."""
import json
import os
import re
from pathlib import Path

from .paths import Refused

_ID = re.compile(r'^[a-z0-9][a-z0-9-]{0,47}$')


def root():
    from hermes_constants import get_hermes_home
    return Path(os.environ.get('HERMES_SPACES_ROOT') or get_hermes_home() / 'spaces').expanduser().resolve()


def space_dir(space_id):
    if not isinstance(space_id, str) or not _ID.fullmatch(space_id):
        raise Refused('bad_space', 'invalid space id', 400)
    base = root()
    path = base / space_id
    if path.is_symlink() or not path.is_dir() or path.resolve().parent != base:
        raise Refused('not_found', 'space not found', 404)
    return path.resolve()


def _json(path):
    try:
        if path.is_symlink() or not path.is_file():
            return {}
        with path.open('rb') as f:
            data = f.read(2 * 1024 * 1024 + 1)
        if len(data) > 2 * 1024 * 1024:
            return {}
        obj = json.loads(data)
        return obj if isinstance(obj, dict) else {}
    except (OSError, ValueError):
        return {}


def spaces():
    base = root()
    try:
        children = sorted(base.iterdir())
    except OSError:
        return []
    result = []
    for child in children:
        try:
            folder = space_dir(child.name)
        except Refused:
            continue
        meta = _json(folder / 'space.json')
        if not meta:
            continue
        brief = _json(folder / 'brief.json')
        result.append({'id': child.name, 'title': meta.get('title') or child.name,
                       'status': brief.get('status'), 'status_call': brief.get('status_call') or brief.get('headline'),
                       'updated_at': brief.get('updated_at'), 'icon': meta.get('icon')})
    return result
