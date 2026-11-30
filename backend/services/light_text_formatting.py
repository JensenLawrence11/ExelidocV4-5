"""Convert a small Markdown subset into safe, reviewable formatting metadata."""
import re


_BOLD_PATTERN = re.compile(r"\*\*([^*\n]+)\*\*")
_BULLET_PATTERN = re.compile(r"^\s*[-*]\s+(.+?)\s*$")


def _utf16_length(value: str) -> int:
    return len(value.encode("utf-16-le")) // 2


def _parse_inline(text: str) -> tuple[str, list[dict]]:
    pieces = []
    bold_ranges = []
    cursor = 0
    output_length = 0
    for match in _BOLD_PATTERN.finditer(text):
        prefix = text[cursor:match.start()]
        pieces.append(prefix)
        output_length += _utf16_length(prefix)

        bold_text = match.group(1)
        start = output_length
        pieces.append(bold_text)
        output_length += _utf16_length(bold_text)
        bold_ranges.append({"start": start, "end": output_length})
        cursor = match.end()

    pieces.append(text[cursor:])
    return "".join(pieces), bold_ranges


def format_lightly(text: str) -> tuple[str, dict]:
    """Return plain text plus subtle paragraph, bullet, and bold formatting."""
    raw_blocks = []
    active_list = None

    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        if not line.strip():
            active_list = None
            continue

        bullet = _BULLET_PATTERN.match(line)
        if bullet:
            if active_list is None:
                active_list = {"type": "list", "items": []}
                raw_blocks.append(active_list)
            item_text, bold_ranges = _parse_inline(bullet.group(1))
            active_list["items"].append({
                "text": item_text,
                "boldRanges": bold_ranges,
            })
            continue

        active_list = None
        paragraph_text, bold_ranges = _parse_inline(line.strip())
        raw_blocks.append({
            "type": "paragraph",
            "text": paragraph_text,
            "boldRanges": bold_ranges,
        })

    lines = []
    blocks = []
    bold_ranges = []
    offset = 0

    def append_line(value: str) -> tuple[int, int]:
        nonlocal offset
        if lines:
            offset += 1
        start = offset
        lines.append(value)
        offset += _utf16_length(value)
        return start, offset

    for raw_block in raw_blocks:
        if raw_block["type"] == "paragraph":
            start, end = append_line(raw_block["text"])
            blocks.append({"type": "paragraph", "start": start, "end": end})
            bold_ranges.extend({
                "start": start + item["start"],
                "end": start + item["end"],
            } for item in raw_block["boldRanges"])
            continue

        list_block = {"type": "list", "items": []}
        for item in raw_block["items"]:
            start, end = append_line(item["text"])
            list_block["items"].append({"start": start, "end": end})
            bold_ranges.extend({
                "start": start + item_range["start"],
                "end": start + item_range["end"],
            } for item_range in item["boldRanges"])
        list_block["start"] = list_block["items"][0]["start"]
        list_block["end"] = list_block["items"][-1]["end"]
        blocks.append(list_block)

    return "\n".join(lines), {"blocks": blocks, "boldRanges": bold_ranges}
