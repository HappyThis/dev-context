"""Bounded, literal excerpts shared by the two trace tools."""

import re


def _gap(n: int) -> str:
    return f"…[+{n}]…" if n else ""


def _head_tail(text: str, budget: int) -> str:
    # The number of digits in the marker can change as we make room for it.
    omitted = len(text) - budget
    while len(text) - omitted + len(_gap(omitted)) > budget:
        omitted = len(text) - budget + len(_gap(omitted))
    head = (len(text) - omitted + 1) // 2
    return text[:head] + _gap(omitted) + text[head + omitted :]


def _windows(text, anchors, radius, budget):
    """Render ordered windows, reserving space for both gap markers."""
    parts = []
    previous = 0
    for left, right in sorted(anchors):
        start = max(previous, left - radius)
        end = min(len(text), right + radius)
        if end <= previous:
            continue
        # Overlapping windows only append the new portion. Shrink the context
        # of the last window before sacrificing any part of its matched term.
        while True:
            prefix = _gap(start - previous)
            room = budget - len(prefix) - len(_gap(len(text) - end))
            if end - start <= room:
                break
            if room <= 0 or room < right - max(previous, left):
                return "".join(parts) + _gap(len(text) - previous)
            if start == previous and right <= start + room:
                end = start + room
            elif end == len(text) and end - room <= left:
                start = end - room
            else:
                start = max(start, left - (room - (right - left)) // 2)
                end = min(end, start + room)
        parts.extend((prefix, text[start:end]))
        budget -= len(prefix) + end - start
        previous = end
    return "".join(parts) + _gap(len(text) - previous)


def generate_excerpt(text, keywords, *, max_chars, radius, occurrences=None):
    """Count non-overlapping hits in the whole text, then select per-term anchors."""
    if occurrences is not None and (not keywords or not occurrences or 0 in occurrences):
        raise ValueError("occurrences 需要关键词和非零命中序号")
    result = {"total_chars": len(text)}
    hits, missing = {}, {}
    anchors = set()
    seen = set()
    for keyword in keywords or ():
        term = keyword.strip()
        if not term:
            raise ValueError("关键词不能为空")
        if term.lower() in seen:
            continue
        seen.add(term.lower())
        # Match on the original string so Unicode case conversion cannot
        # change character offsets. Only keep positions that we need.
        pattern = re.compile(re.escape(term), re.IGNORECASE)
        wanted = set(occurrences or [1])
        if any(i < 0 for i in wanted):
            count = sum(1 for _ in pattern.finditer(text))
            wanted = {i if i > 0 else count + i + 1 for i in wanted}
        count = 0
        for count, match in enumerate(pattern.finditer(text), 1):
            if count in wanted:
                anchors.add(match.span())
        if count:
            hits[term] = count
        if occurrences:
            invalid = [i for i in dict.fromkeys(occurrences) if abs(i) > count]
            if invalid:
                missing[term] = invalid
    if keywords:
        result["hits"] = hits
    if missing:
        result["missing_occurrences"] = missing
    if len(text) <= max_chars:
        excerpt = text
    elif not anchors:
        excerpt = _head_tail(text, max_chars)
    else:
        excerpt = _windows(text, anchors, radius, max_chars)
    result["excerpt"] = excerpt
    return result
