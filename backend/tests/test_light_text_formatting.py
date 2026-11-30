import json
from unittest.mock import patch

from services.ai_service import analyze_text
from services.light_text_formatting import format_lightly


@patch(
    "services.ai_service._call_gemini",
    return_value=json.dumps({
        "corrected": "Hello **world**.\n- First item",
        "suggestions": [],
    }),
)
def test_analysis_opt_in_adds_formatting_without_changing_shared_default(mock_provider):
    result = analyze_text("Hello world.", light_formatting=True)

    assert result["corrected"] == "Hello world.\nFirst item"
    assert result["formatting"]["boldRanges"] == [{"start": 6, "end": 11}]
    assert "light, restrained formatting" in mock_provider.call_args.args[0]


def test_formatting_metadata_tracks_paragraphs_bullets_and_utf16_bold_ranges():
    text, formatting = format_lightly(
        "Hello **world**.\n\n- First item\n- **😀** item\nLast paragraph."
    )

    assert text == "Hello world.\nFirst item\n😀 item\nLast paragraph."
    assert formatting == {
        "blocks": [
            {"type": "paragraph", "start": 0, "end": 12},
            {
                "type": "list",
                "items": [{"start": 13, "end": 23}, {"start": 24, "end": 31}],
                "start": 13,
                "end": 31,
            },
            {"type": "paragraph", "start": 32, "end": 47},
        ],
        "boldRanges": [
            {"start": 6, "end": 11},
            {"start": 24, "end": 26},
        ],
    }


def test_formatting_metadata_leaves_unmarked_text_unemphasized():
    text, formatting = format_lightly("Plain sentence.\n\nAnother sentence.")

    assert text == "Plain sentence.\nAnother sentence."
    assert formatting["boldRanges"] == []
    assert [block["type"] for block in formatting["blocks"]] == [
        "paragraph",
        "paragraph",
    ]
