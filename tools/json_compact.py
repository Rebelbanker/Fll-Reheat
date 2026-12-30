"""Write JSON the way the project's hand-written data files are laid out: lists of numbers and small groups on one line, everything
else indented by two spaces. Used by the tools that edit content files (tools/rcs/rcs_po.py and others), so a tool's edit does not
reformat a whole file.

    python3 tools/json_compact.py FILE...   (rewrites the files in place)
"""
import json
import sys

WIDTH = 180


def _scalar(v):
    return v is None or isinstance(v, (bool, int, float, str))


def _inline(v):
    return json.dumps(v, ensure_ascii=False, separators=(", ", ": "))


def _small(v):
    if isinstance(v, list):
        return all(_scalar(x) or (isinstance(x, list) and all(_scalar(y) for y in x)) for x in v)
    if isinstance(v, dict):
        return all(_scalar(x) or (isinstance(x, list) and all(_scalar(y) for y in x)) for x in v.values())
    return True


def _fmt_obj_inline(v):
    if isinstance(v, dict):
        return "{ " + ", ".join(f"{json.dumps(k)}: {_inline(x)}" for k, x in v.items()) + " }" if v else "{}"
    return _inline(v)


def dumps(v, indent=0, key_len=0):
    pad = "  " * indent
    if _scalar(v):
        return _inline(v)
    if _small(v):
        one = _fmt_obj_inline(v)
        if len(one) + len(pad) + key_len <= WIDTH or (isinstance(v, list) and all(_scalar(x) or isinstance(x, list) for x in v) and not isinstance(v, dict)):
            if isinstance(v, list) or len(one) + len(pad) + key_len <= WIDTH:
                return one
    inner = "  " * (indent + 1)
    if isinstance(v, list):
        if not v:
            return "[]"
        return "[\n" + ",\n".join(inner + dumps(x, indent + 1) for x in v) + "\n" + pad + "]"
    if not v:
        return "{}"
    parts = []
    for k, x in v.items():
        kk = json.dumps(k, ensure_ascii=False) + ": "
        parts.append(inner + kk + dumps(x, indent + 1, len(kk)))
    return "{\n" + ",\n".join(parts) + "\n" + pad + "}"


def write(path, data):
    with open(path, "w") as f:
        f.write(dumps(data) + "\n")


if __name__ == "__main__":
    for p in sys.argv[1:]:
        write(p, json.load(open(p)))


# ---- Editing a file in place without reformatting the rest of it ----

def value_spans(text):
    """Map each JSON path (tuple of keys and indexes) to (start, end) character offsets of its value in `text`."""
    spans = {}
    i = 0
    n = len(text)

    def ws(j):
        while j < n and text[j] in " \t\r\n":
            j += 1
        return j

    def string_end(j):
        j += 1
        while text[j] != '"':
            j += 2 if text[j] == "\\" else 1
        return j + 1

    def parse(j, path):
        j = ws(j)
        start = j
        c = text[j]
        if c == "{":
            j = ws(j + 1)
            if text[j] == "}":
                spans[path] = (start, j + 1)
                return j + 1
            while True:
                j = ws(j)
                k_end = string_end(j)
                key = json.loads(text[j:k_end])
                j = ws(k_end)
                assert text[j] == ":"
                j = parse(j + 1, path + (key,))
                j = ws(j)
                if text[j] == ",":
                    j += 1
                    continue
                assert text[j] == "}"
                spans[path] = (start, j + 1)
                return j + 1
        if c == "[":
            j = ws(j + 1)
            if text[j] == "]":
                spans[path] = (start, j + 1)
                return j + 1
            idx = 0
            while True:
                j = parse(j, path + (idx,))
                idx += 1
                j = ws(j)
                if text[j] == ",":
                    j += 1
                    continue
                assert text[j] == "]"
                spans[path] = (start, j + 1)
                return j + 1
        if c == '"':
            e = string_end(j)
        else:
            e = j
            while e < n and text[e] not in ",}] \t\r\n":
                e += 1
        spans[path] = (start, e)
        return e

    parse(i, ())
    return spans


def _indent_of(text, pos):
    line_start = text.rfind("\n", 0, pos) + 1
    line = text[line_start:pos]
    return (len(line) - len(line.lstrip(" "))) // 2


def set_value(text, path, value):
    """Replace the value at `path` (which must exist) with `value`, formatted compactly at its own indent."""
    s, e = value_spans(text)[tuple(path)]
    return text[:s] + dumps(value, _indent_of(text, s), 0) + text[e:]


def insert_key_before(text, parent, before_key, key, value):
    """Insert `"key": value` into the object at `parent`, just before its member `before_key`."""
    spans = value_spans(text)
    s, _ = spans[tuple(parent) + (before_key,)]
    k_start = text.rfind(json.dumps(before_key), 0, s)
    ind = _indent_of(text, k_start)
    pad = "  " * ind
    entry = f'{json.dumps(key)}: {dumps(value, ind, len(json.dumps(key)) + 2)},\n{pad}'
    return text[:k_start] + entry + text[k_start:]


def delete_key(text, parent, key):
    """Remove the member `key` (and its comma) from the object at `parent`."""
    spans = value_spans(text)
    _, e = spans[tuple(parent) + (key,)]
    k_start = text.rfind(json.dumps(key), 0, spans[tuple(parent) + (key,)][0])
    # Take the whole line(s) and the comma on either side.
    line_start = text.rfind("\n", 0, k_start)
    after = e
    while after < len(text) and text[after] in " \t":
        after += 1
    if after < len(text) and text[after] == ",":
        return text[:line_start] + text[after + 1:]
    # Last member: drop the comma before it instead.
    before = text.rfind(",", 0, k_start)
    return text[:before] + text[e:]


def append_items(text, path, items):
    """Append entries to the list at `path`, one per line at the list's item indent."""
    s, e = value_spans(text)[tuple(path)]
    close = e - 1
    ind = _indent_of(text, s) + 1
    pad = "  " * ind
    body = text[s + 1:close].rstrip()
    sep = "," if body.strip() else ""
    added = "".join(f"{sep if i == 0 else ','}\n{pad}{dumps(it, ind)}" for i, it in enumerate(items))
    return text[:s + 1] + body + added + "\n" + "  " * (ind - 1) + text[close:]


def delete_item(text, path, index):
    """Remove one entry from the list at `path`, with its line and comma."""
    spans = value_spans(text)
    s, e = spans[tuple(path) + (index,)]
    line_start = text.rfind("\n", 0, s)
    after = e
    while after < len(text) and text[after] in " \t":
        after += 1
    if after < len(text) and text[after] == ",":
        return text[:line_start] + text[after + 1:]
    before = text.rfind(",", 0, s)
    return text[:before] + text[e:]
