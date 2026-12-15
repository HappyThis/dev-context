"""Search and page the Markdown visible to a single analysis run."""

import json

from .core import extract_doc_meta, is_archive_path, valid_shared_remote
from .trace_excerpt import generate_excerpt

PAGE_CHARS = 8000
PAGE_ROWS = 20


def readable_shared_libraries(db, org, actor):
    """Use live account and library permissions, including explicit member overrides."""
    if actor is None:
        return []
    rows = db.execute(
        """SELECT p.id, p.remote, p.head
             FROM projects p
             JOIN accounts a ON a.org=p.org AND a.id=%s AND a.enabled
             LEFT JOIN reviewers r ON r.project=p.id AND r.account=a.id
            WHERE p.org=%s AND p.kind='shared'
              AND (a.org_role='org_admin' OR coalesce(r.role, p.default_access) <> 'none')
            ORDER BY (p.remote='@environment') DESC, p.remote""",
        (actor, org),
    ).fetchall()
    return [row for row in rows if valid_shared_remote(row["remote"])]


def shared_baselines(db, org, actor):
    # Use immutable IDs so deleting and recreating a slug cannot grant access
    # to the previous library's snapshot.
    return {str(row["id"]): row["head"] for row in readable_shared_libraries(db, org, actor)}


def _size(value):
    return len(json.dumps(value, ensure_ascii=False))


def read_page(path, markdown, offset):
    """Preserve the exact text, including frontmatter, across character offsets."""
    if not 0 <= offset <= len(markdown):
        raise ValueError("读取位置超出文档范围")
    page = {"path": path, "content": markdown[offset : offset + PAGE_CHARS]}
    if offset + len(page["content"]) == len(markdown) and _size(page) <= PAGE_CHARS:
        return page

    # JSON escaping can make the wire size larger than the source slice.
    low, high = offset, min(offset + PAGE_CHARS, len(markdown))
    while low < high:
        end = (low + high + 1) // 2
        page.update(content=markdown[offset:end], next_offset=end)
        if _size(page) <= PAGE_CHARS:
            low = end
        else:
            high = end - 1
    return {"path": path, "content": markdown[offset:low], "next_offset": low}


def search_page(documents, keywords, offset):
    """Search by any literal term, preferring wider coverage then metadata matches."""
    if not keywords or any(not word.strip() for word in keywords):
        raise ValueError("请提供非空的搜索关键词")
    if offset < 0:
        raise ValueError("offset 必须是非负整数")
    terms = {}
    for word in keywords:
        terms.setdefault(word.strip().lower(), word.strip())

    matches = []
    for path, markdown, reason in documents:
        meta = extract_doc_meta(path, markdown)
        metadata = "\n".join((path, meta["name"], meta["description"])).lower()
        body = meta["body"]
        if reason:
            body = f"归档原因：{reason}\n{body}"
        details = generate_excerpt(body, terms.values(), max_chars=300, radius=50)
        hits = details["hits"]
        metadata_hits = 0
        for term, original in terms.items():
            count = metadata.count(term)
            if count:
                metadata_hits += 1
                hits[original] = hits.get(original, 0) + count
        if not hits:
            continue
        # Cap repeats so a long, repetitive document does not dominate.
        frequency = sum(min(n, 3) for n in hits.values())
        rank = (-len(hits), -metadata_hits, -frequency, is_archive_path(path), path)
        matches.append(
            (
                rank,
                {
                    "path": path,
                    "description": meta["description"],
                    "hits": hits,
                    "excerpt": details["excerpt"],
                },
            )
        )

    matches.sort(key=lambda item: item[0])
    total = len(matches)
    result = {"total": total, "rows": []}
    for i, (_, row) in enumerate(matches[offset : offset + PAGE_ROWS], offset + 1):
        candidate = {"total": total, "rows": [*result["rows"], row]}
        if i < total:
            candidate["next_offset"] = i
        if _size(candidate) > PAGE_CHARS:
            if not result["rows"]:
                raise ValueError("单条搜索结果超过预算，请减少关键词")
            break
        result = candidate
    return result
