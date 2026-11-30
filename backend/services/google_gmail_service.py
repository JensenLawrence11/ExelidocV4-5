"""Account-scoped storage for Gmail content explicitly synced from Chrome."""
import re
from datetime import datetime, timezone

from services.supabase_client import get_supabase

MAX_GMAIL_MESSAGE_CHARS = 20_000
MAX_GMAIL_SYNC_BATCH = 100
MAX_GMAIL_SYNC_DELETE_BATCH = 100
MAX_GMAIL_CONTEXT_CHARS = 18_000
MAX_GMAIL_SEARCH_CHARS = 200
MAX_GMAIL_SEARCH_RESULTS = 20
GMAIL_CONTENT_SYNC_CONSENT_VERSION = "gmail-content-sync-2026-11-v1"
GMAIL_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,256}$")


def _required_text(message: dict, key: str, limit: int, default: str = "") -> str:
    value = message.get(key, default)
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError(f"Gmail message field '{key}' is invalid.")
    return value.replace("\x00", "")


def sanitize_gmail_messages(messages: object, user_id: str) -> list[dict]:
    if not isinstance(messages, list) or len(messages) > MAX_GMAIL_SYNC_BATCH:
        raise ValueError(f"Sync no more than {MAX_GMAIL_SYNC_BATCH} Gmail messages per request.")

    sanitized = []
    seen = set()
    for message in messages:
        if not isinstance(message, dict):
            raise ValueError("A Gmail message in the sync request is invalid.")
        message_id = message.get("id")
        if not isinstance(message_id, str) or not GMAIL_ID_PATTERN.fullmatch(message_id):
            raise ValueError("A Gmail message ID in the sync request is invalid.")
        if message_id in seen:
            continue
        seen.add(message_id)

        internal_date = message.get("internalDate", 0)
        if (
            isinstance(internal_date, bool)
            or not isinstance(internal_date, int)
            or internal_date < 0
            or internal_date > 9_223_372_036_854_775_807
        ):
            raise ValueError("A Gmail message date in the sync request is invalid.")
        labels = message.get("labelIds", [])
        if (
            not isinstance(labels, list)
            or len(labels) > 50
            or any(not isinstance(label, str) or len(label) > 100 for label in labels)
        ):
            raise ValueError("A Gmail message label list is invalid.")

        sanitized.append({
            "user_id": user_id,
            "message_id": message_id,
            "thread_id": _required_text(message, "threadId", 256),
            "subject": _required_text(message, "subject", 1000),
            "sender": _required_text(message, "from", 1000),
            "sent_at": _required_text(message, "date", 200),
            "internal_date": internal_date,
            "snippet": _required_text(message, "snippet", 2000),
            "body": _required_text(message, "body", MAX_GMAIL_MESSAGE_CHARS),
            "labels": labels,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        })
    return sanitized


def sanitize_gmail_message_ids(message_ids: object) -> list[str]:
    if not isinstance(message_ids, list) or len(message_ids) > MAX_GMAIL_SYNC_DELETE_BATCH:
        raise ValueError(
            f"Delete no more than {MAX_GMAIL_SYNC_DELETE_BATCH} Gmail messages per request."
        )
    sanitized = []
    for message_id in message_ids:
        if not isinstance(message_id, str) or not GMAIL_ID_PATTERN.fullmatch(message_id):
            raise ValueError("A Gmail message ID in the delete request is invalid.")
        if message_id not in sanitized:
            sanitized.append(message_id)
    return sanitized


def gmail_sync_enabled(user_id: str) -> bool:
    result = (
        get_supabase()
        .table("gmail_sync_consents")
        .select("enabled")
        .eq("user_id", user_id)
        .limit(1)
        .execute()
    )
    return bool(result.data and result.data[0].get("enabled"))


def enable_gmail_sync(user_id: str) -> None:
    get_supabase().table("gmail_sync_consents").upsert(
        {
            "user_id": user_id,
            "enabled": True,
            "consent_version": GMAIL_CONTENT_SYNC_CONSENT_VERSION,
            "consented_at": datetime.now(timezone.utc).isoformat(),
        },
        on_conflict="user_id",
    ).execute()


def gmail_sync_status(user_id: str) -> dict:
    supabase = get_supabase()
    consent = (
        supabase.table("gmail_sync_consents")
        .select("enabled,consented_at,last_synced_at")
        .eq("user_id", user_id)
        .limit(1)
        .execute()
    )
    count = (
        supabase.table("gmail_synced_messages")
        .select("message_id", count="exact", head=True)
        .eq("user_id", user_id)
        .execute()
    )
    state = consent.data[0] if consent.data else {}
    return {
        "enabled": bool(state.get("enabled")),
        "consented_at": state.get("consented_at"),
        "last_synced_at": state.get("last_synced_at"),
        "message_count": count.count or 0,
    }


def sync_gmail_messages(user_id: str, messages: list[dict], deleted_ids: list[str]) -> int:
    rows = sanitize_gmail_messages(messages, user_id)
    if not isinstance(deleted_ids, list) or len(deleted_ids) > MAX_GMAIL_SYNC_DELETE_BATCH:
        raise ValueError(
            f"Delete no more than {MAX_GMAIL_SYNC_DELETE_BATCH} Gmail messages per request."
        )
    if any(not isinstance(message_id, str) or not GMAIL_ID_PATTERN.fullmatch(message_id) for message_id in deleted_ids):
        raise ValueError("A Gmail message ID in the delete request is invalid.")
    result = get_supabase().rpc(
        "sync_gmail_synced_messages",
        {
            "p_user_id": user_id,
            "p_messages": rows,
            "p_deleted_ids": deleted_ids,
        },
    ).execute()
    if result.data == -1:
        raise PermissionError("Enable Gmail account sync before uploading indexed messages.")
    return int(result.data or 0)


def clear_gmail_account_data(user_id: str) -> None:
    get_supabase().rpc(
        "delete_gmail_account_data",
        {"p_user_id": user_id},
    ).execute()


def search_gmail_messages(user_id: str, query: str, limit: int = 20) -> list[dict]:
    if not isinstance(query, str) or not query.strip() or len(query) > MAX_GMAIL_SEARCH_CHARS:
        raise ValueError(f"Enter a Gmail search with 1 to {MAX_GMAIL_SEARCH_CHARS} characters.")
    search_query = query.strip()
    if not re.search(r"[\w]{2,}", search_query, flags=re.UNICODE):
        raise ValueError("Use at least one search term with two or more characters.")

    result = get_supabase().rpc(
        "search_gmail_synced_messages",
        {
            "p_user_id": user_id,
            "p_query": search_query,
            "p_limit": max(1, min(limit, MAX_GMAIL_SEARCH_RESULTS)),
        },
    ).execute()
    return result.data or []


def get_gmail_context(user_id: str, message_ids: object) -> str:
    if not gmail_sync_enabled(user_id):
        raise ValueError("Shared Gmail sync is disabled for this account.")
    ids = sanitize_gmail_message_ids(message_ids)
    if not ids:
        return ""
    if len(ids) > 10:
        raise ValueError("Select no more than 10 shared Gmail messages.")

    result = (
        get_supabase()
        .table("gmail_synced_messages")
        .select("message_id,subject,sender,sent_at,snippet,body")
        .eq("user_id", user_id)
        .in_("message_id", ids)
        .execute()
    )
    messages = result.data or []
    if len(messages) != len(ids):
        raise ValueError("A selected shared Gmail message is no longer available.")

    by_id = {message["message_id"]: message for message in messages}
    sources = []
    for message_id in ids:
        message = by_id[message_id]
        content = (
            f"Email: {message.get('subject') or '(no subject)'}\n"
            f"From: {message.get('sender') or 'Unknown'}\n"
            f"Date: {message.get('sent_at') or 'Unknown'}\n"
            f"Message:\n{message.get('body') or message.get('snippet') or ''}"
        )
        sources.append(content)
    context = "\n\n---\n\n".join(sources)
    return context[:MAX_GMAIL_CONTEXT_CHARS]
