import pytest
from unittest.mock import patch

from app import create_app
from services.account_preferences_service import validate_sheet_launcher_position


USER = {"id": "user-1", "email": "person@example.com"}


def signed_in_client():
    return create_app().test_client()


def test_sheet_launcher_position_requires_normalized_finite_coordinates():
    assert validate_sheet_launcher_position({"x": 0.25, "y": 0.75}) == {
        "x": 0.25,
        "y": 0.75,
    }

    with pytest.raises(ValueError, match="between 0 and 1"):
        validate_sheet_launcher_position({"x": True, "y": 0.5})

    with pytest.raises(ValueError, match="between 0 and 1"):
        validate_sheet_launcher_position({"x": 0.5, "y": float("inf")})


def test_account_preferences_are_scoped_to_the_authenticated_user():
    with patch(
        "utils.auth_decorator.get_user_by_session_token",
        return_value=USER,
    ), patch(
        "routes.preferences.get_account_preferences",
        return_value={"sheets_launcher_position": {"x": 0.2, "y": 0.4}},
    ) as get_preferences:
        response = signed_in_client().get(
            "/api/preferences",
            headers={"X-Session-Token": "session-1"},
        )

    assert response.status_code == 200
    assert response.get_json()["account_id"] == "user-1"
    get_preferences.assert_called_once_with("user-1")


def test_sheets_launcher_position_update_requires_valid_coordinates():
    with patch(
        "utils.auth_decorator.get_user_by_session_token",
        return_value=USER,
    ), patch(
        "routes.preferences.save_sheet_launcher_position",
        side_effect=ValueError("Sheets launcher coordinates must be numbers between 0 and 1."),
    ) as save_position:
        response = signed_in_client().put(
            "/api/preferences/sheets-launcher",
            json={"position": {"x": 2, "y": 0.4}},
            headers={"X-Session-Token": "session-1"},
        )

    assert response.status_code == 400
    save_position.assert_called_once_with("user-1", {"x": 2, "y": 0.4})


def test_sheets_launcher_position_update_saves_the_account_preference():
    with patch(
        "utils.auth_decorator.get_user_by_session_token",
        return_value=USER,
    ), patch(
        "routes.preferences.save_sheet_launcher_position",
    ) as save_position, patch(
        "routes.preferences.get_account_preferences",
        return_value={"sheets_launcher_position": {"x": 0.2, "y": 0.4}},
    ):
        response = signed_in_client().put(
            "/api/preferences/sheets-launcher",
            json={"position": {"x": 0.2, "y": 0.4}},
            headers={"X-Session-Token": "session-1"},
        )

    assert response.status_code == 200
    assert response.get_json()["preferences"]["sheets_launcher_position"] == {
        "x": 0.2,
        "y": 0.4,
    }
    save_position.assert_called_once_with("user-1", {"x": 0.2, "y": 0.4})
