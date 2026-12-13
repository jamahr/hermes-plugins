"""Decision forms: a page lists decisions, Andrew picks, one Submit sends them as a thread message.

The page (opaque-origin frame) can only ask the viewer; the viewer and this module both clean and cap the data. Every
string is untrusted page/user text: it is stored as plain text and reaches an agent prompt only through the comment
thread block of ``jobs.build_prompt`` (which wraps it in BEGIN/END UNTRUSTED PAGE CONTENT markers).
"""
from __future__ import annotations

from .jobs import multi_line, one_line
from .paths import Refused

MAX_ANSWERS = 30
MAX_STUDY = 120
MAX_ID = 60
MAX_QUESTION = 300
MAX_CHOICE = 200
MAX_NOTE = 2000
KIND = "decisions"


def _text(v, limit: int, field: str, required: bool = False) -> str:
    if v is not None and not isinstance(v, (str, int, float)) or isinstance(v, bool):
        raise Refused("bad_request", f"{field} must be text")
    out = one_line(v, limit)
    if required and not out:
        raise Refused("bad_request", f"{field} is required")
    return out


def clean(body) -> dict:
    """Validate and cap a submission. Returns {study, answers:[{id, question, choice, recommended}], note}.
    ``recommended`` on the wire is true (this choice is the recommended one), false, or the text of the recommended
    option; it is stored as {recommended: bool, recommended_choice: str|None}."""
    if not isinstance(body, dict):
        raise Refused("bad_request", "send an object {study, answers, note}")
    answers = body.get("answers")
    if not isinstance(answers, list) or not answers:
        raise Refused("bad_request", "answers must be a non-empty list")
    if len(answers) > MAX_ANSWERS:
        raise Refused("too_many_answers", f"at most {MAX_ANSWERS} decisions per submission", 413)
    out, seen = [], set()
    for i, a in enumerate(answers, 1):
        if not isinstance(a, dict):
            raise Refused("bad_request", f"answer {i} must be an object")
        aid = _text(a.get("id"), MAX_ID, f"answer {i} id", True)
        if aid in seen:
            raise Refused("bad_request", f"duplicate decision id {aid!r}")
        seen.add(aid)
        question = _text(a.get("question"), MAX_QUESTION, f"answer {i} question", True)
        choice = _text(a.get("choice"), MAX_CHOICE, f"answer {i} choice", True)
        rec = a.get("recommended")
        rec_choice = None
        if isinstance(rec, str):
            rec_choice = one_line(rec, MAX_CHOICE) or None
            is_rec = rec_choice == choice
        elif rec is None or isinstance(rec, bool):
            is_rec = rec is True
        else:
            raise Refused("bad_request", f"answer {i} recommended must be true/false or the recommended option's text")
        out.append({"id": aid, "question": question, "choice": choice, "recommended": is_rec,
                    "recommended_choice": None if is_rec else rec_choice})
    note = body.get("note")
    if note is not None and not isinstance(note, str):
        raise Refused("bad_request", "note must be text")
    return {"study": _text(body.get("study"), MAX_STUDY, "study"), "answers": out, "note": multi_line(note, MAX_NOTE).strip()}


def format_body(d: dict) -> str:
    """The comment text: a header, one line per decision, then the note. Plain text; the viewer shows it as is."""
    lines = ["Decisions" + (f": {d['study']}" if d.get("study") else "")]
    for a in d["answers"]:
        mark = " (recommended)" if a["recommended"] else (f" (recommended was: {a['recommended_choice']})" if a.get("recommended_choice") else "")
        lines.append(f"- [{a['id']}] {a['question']} → {a['choice']}{mark}")
    if d.get("note"):
        lines.append("Note: " + d["note"])
    return "\n".join(lines)
