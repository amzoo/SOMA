"""Properties of the parts (Material, MFG Process, Finish ...) from the app's Properties panel: properties.json.

The build only reads the file and reports what does not match the model, so an agent notices when it renamed a part that
has values. It never writes the file and never fails because of it. Same rules as app/src/shared/properties.ts.
"""
import json
import re
from pathlib import Path

FILE = "properties.json"
_SIDE = re.compile(r"(?:^|[_\s-]+)[LR]$")
_NUMBER = re.compile(r"(?:(?:^|[_\s-]+)|(?<=[^\W\d_]{2}))[0-9]+$")


def _stem(s):
    while True:
        new = _NUMBER.sub("", _SIDE.sub("", s))
        if new == s:
            return s
        s = new


def kind_of(name):
    """Kind of a part: the name after the last "__" without side and number (drawer1__side_panel_L -> side_panel)."""
    before, sep, after = name.rpartition("__")
    return _stem(after) or (_stem(before) if sep else "") or name


def _listed(names):
    names = sorted(names)
    return ", ".join(names[:8]) + (f" and {len(names) - 8} more" if len(names) > 8 else "")


def report(root, names):
    """Notes on properties.json for the output of `soma build`. Empty without the file."""
    p = Path(root) / FILE
    if not p.is_file():
        return []
    try:
        data = json.loads(p.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        return [f"{FILE} cannot be read ({e}). The Properties panel shows no values until it is fixed."]
    if not isinstance(data, dict):
        return [f"{FILE} is not a JSON object. The Properties panel shows no values until it is fixed."]
    kinds, parts = data.get("kinds", {}), data.get("parts", {})
    if not isinstance(kinds, dict) or not isinstance(parts, dict):
        return [f"{FILE} needs objects for \"kinds\" and \"parts\". The Properties panel shows no values until it is fixed."]
    colors = data.get("colors", {})
    ckinds, cparts = (colors.get("kinds", {}), colors.get("parts", {})) if isinstance(colors, dict) else (None, None)
    if not isinstance(ckinds, dict) or not isinstance(cparts, dict):
        return [f"{FILE} needs an object for \"colors\" with \"kinds\" and \"parts\". The Properties panel shows no values until it is fixed."]
    here = {}
    for n in names:
        here.setdefault(kind_of(n), []).append(n)
    notes = []
    lost = [k for k in {**kinds, **ckinds} if k not in here] + [n for n in {**parts, **cparts} if n not in set(names)]
    if lost:
        notes.append(f"{FILE} has values for kinds or parts that are not in the model: {_listed(lost)}. "
                     "If you renamed them, rename them in the file too.")
    bare = [k for k, ns in here.items() if not kinds.get(k) and not any(parts.get(n) for n in ns)]
    if bare:
        notes.append(f"Kinds of parts without properties: {_listed(bare)}.")
    return notes
