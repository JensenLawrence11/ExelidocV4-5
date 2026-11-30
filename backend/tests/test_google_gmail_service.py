import pytest

from services.google_gmail_service import sanitize_gmail_messages


def valid_message():
    return {
        "id": "message_1",
        "threadId": "thread_1",
        "subject": "Budget update",
        "from": "person@example.com",
        "date": "Mon, 1 Jan 2026 12:00:00 +0000",
        "internalDate": 1_767_268_800_000,
        "snippet": "The budget was approved.",
        "body": "The budget was approved.",
        "labelIds": ["INBOX"],
    }


def test_gmail_sync_sanitizes_and_scopes_records_to_the_authenticated_user():
    message = valid_message()
    message["subject"] = "Budget\x00 update"
    rows = sanitize_gmail_messages([message], "user-1")

    assert len(rows) == 1
    assert rows[0]["user_id"] == "user-1"
    assert rows[0]["message_id"] == "message_1"
    assert rows[0]["body"] == "The budget was approved."
    assert rows[0]["subject"] == "Budget update"


def test_gmail_sync_rejects_oversized_message_bodies():
    message = valid_message()
    message["body"] = "x" * 20_001

    with pytest.raises(ValueError, match="body"):
        sanitize_gmail_messages([message], "user-1")


def test_gmail_sync_rejects_malformed_message_identifiers():
    message = valid_message()
    message["id"] = "../other-account"

    with pytest.raises(ValueError, match="ID"):
        sanitize_gmail_messages([message], "user-1")
