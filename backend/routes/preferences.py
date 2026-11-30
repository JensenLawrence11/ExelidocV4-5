"""Authenticated account preference endpoints."""
from flask import Blueprint, g, jsonify, request

from services.account_preferences_service import (
    get_account_preferences,
    save_sheet_launcher_position,
)
from utils.auth_decorator import require_session

preferences_bp = Blueprint("preferences", __name__)


@preferences_bp.get("")
@require_session
def get_preferences():
    return jsonify(
        account_id=g.user["id"],
        preferences=get_account_preferences(g.user["id"]),
    )


@preferences_bp.put("/sheets-launcher")
@require_session
def save_sheets_launcher_position():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify(error="Preference data must be an object."), 400
    try:
        save_sheet_launcher_position(g.user["id"], data.get("position"))
    except ValueError as error:
        return jsonify(error=str(error)), 400
    return jsonify(
        account_id=g.user["id"],
        preferences=get_account_preferences(g.user["id"]),
    )
