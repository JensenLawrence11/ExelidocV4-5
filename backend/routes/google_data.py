"""Authenticated Google data endpoints shared by Chrome and Office clients."""
from flask import Blueprint, g, jsonify, request

from services.google_gmail_service import (
    clear_gmail_account_data,
    enable_gmail_sync,
    gmail_sync_enabled,
    gmail_sync_status,
    sanitize_gmail_message_ids,
    search_gmail_messages,
    sync_gmail_messages,
)
from utils.auth_decorator import require_session

google_data_bp = Blueprint("google_data", __name__)


@google_data_bp.get("/gmail/status")
@require_session
def gmail_status():
    return jsonify(sync=gmail_sync_status(g.user["id"]), account_id=g.user["id"])


@google_data_bp.post("/gmail/consent")
@require_session
def gmail_consent():
    data = request.get_json(silent=True) or {}
    if not isinstance(data, dict):
        return jsonify(error="Gmail sync consent must be an object"), 400
    if data.get("enabled") is not True or data.get("acknowledged") is not True:
        return jsonify(error="Explicitly confirm Gmail content sync to continue."), 400
    enable_gmail_sync(g.user["id"])
    return jsonify(sync=gmail_sync_status(g.user["id"]), account_id=g.user["id"])


@google_data_bp.delete("/gmail")
@require_session
def delete_gmail_account_data():
    clear_gmail_account_data(g.user["id"])
    return "", 204


@google_data_bp.post("/gmail/messages")
@require_session
def sync_gmail_account_messages():
    data = request.get_json(silent=True) or {}
    if not isinstance(data, dict):
        return jsonify(error="Gmail sync data must be an object"), 400
    messages = data.get("messages", [])
    try:
        deleted_ids = sanitize_gmail_message_ids(data.get("deleted_ids", []))
        uploaded = sync_gmail_messages(g.user["id"], messages, deleted_ids)
    except ValueError as error:
        return jsonify(error=str(error)), 400
    except PermissionError as error:
        return jsonify(error=str(error)), 403
    return jsonify(uploaded=uploaded, deleted=len(deleted_ids))


@google_data_bp.get("/gmail/search")
@require_session
def search_gmail_account_messages():
    if not gmail_sync_enabled(g.user["id"]):
        return jsonify(error="Shared Gmail search is not enabled for this account."), 403
    try:
        messages = search_gmail_messages(g.user["id"], request.args.get("q", ""))
    except ValueError as error:
        return jsonify(error=str(error)), 400
    return jsonify(messages=messages)
