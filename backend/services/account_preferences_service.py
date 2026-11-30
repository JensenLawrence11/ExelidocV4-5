"""Account-scoped preferences shared by Exelidoc clients."""
import math
from datetime import datetime, timezone

from services.supabase_client import get_supabase


def validate_sheet_launcher_position(position: object) -> dict[str, float]:
    if not isinstance(position, dict) or set(position) != {"x", "y"}:
        raise ValueError("Sheets launcher position must contain x and y coordinates.")

    coordinates = {}
    for key in ("x", "y"):
        value = position[key]
        if (
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or value < 0
            or value > 1
            or not math.isfinite(value)
        ):
            raise ValueError("Sheets launcher coordinates must be numbers between 0 and 1.")
        coordinates[key] = float(value)
    return coordinates


def get_account_preferences(user_id: str) -> dict:
    result = (
        get_supabase()
        .table("account_preferences")
        .select("sheets_launcher_x,sheets_launcher_y")
        .eq("user_id", user_id)
        .limit(1)
        .execute()
    )
    if not result.data:
        return {"sheets_launcher_position": None}

    row = result.data[0]
    x = row.get("sheets_launcher_x")
    y = row.get("sheets_launcher_y")
    position = {"x": x, "y": y} if x is not None and y is not None else None
    return {"sheets_launcher_position": position}


def save_sheet_launcher_position(user_id: str, position: object) -> None:
    coordinates = validate_sheet_launcher_position(position)
    get_supabase().table("account_preferences").upsert(
        {
            "user_id": user_id,
            "sheets_launcher_x": coordinates["x"],
            "sheets_launcher_y": coordinates["y"],
            "updated_at": datetime.now(timezone.utc).isoformat(),
        },
        on_conflict="user_id",
    ).execute()
