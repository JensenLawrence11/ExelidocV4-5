from unittest.mock import patch

from app import create_app
from routes.ai import _get_request_context


USER = {"id": "user-1", "email": "person@example.com"}


def signed_in_client():
    app = create_app()
    return app.test_client()


def test_gmail_sync_consent_requires_an_explicit_confirmation():
    with patch(
        "utils.auth_decorator.get_user_by_session_token",
        return_value=USER,
    ), patch("routes.google_data.enable_gmail_sync") as enable_sync:
        response = signed_in_client().post(
            "/api/google/gmail/consent",
            json={"enabled": True},
            headers={"X-Session-Token": "session-1"},
        )

    assert response.status_code == 400
    enable_sync.assert_not_called()


def test_gmail_sync_consent_is_recorded_for_the_authenticated_account():
    with patch(
        "utils.auth_decorator.get_user_by_session_token",
        return_value=USER,
    ), patch("routes.google_data.enable_gmail_sync") as enable_sync, patch(
        "routes.google_data.gmail_sync_status",
        return_value={"enabled": True, "message_count": 0},
    ):
        response = signed_in_client().post(
            "/api/google/gmail/consent",
            json={"enabled": True, "acknowledged": True},
            headers={"X-Session-Token": "session-1"},
        )

    assert response.status_code == 200
    enable_sync.assert_called_once_with("user-1")


def test_gmail_message_sync_requires_an_enabled_account_consent():
    with patch(
        "utils.auth_decorator.get_user_by_session_token",
        return_value=USER,
    ), patch(
        "routes.google_data.sync_gmail_messages",
        side_effect=PermissionError("Gmail account sync is not enabled."),
    ) as sync_messages:
        response = signed_in_client().post(
            "/api/google/gmail/messages",
            json={"messages": []},
            headers={"X-Session-Token": "session-1"},
        )

    assert response.status_code == 403
    sync_messages.assert_called_once_with("user-1", [], [])


def test_shared_gmail_search_is_scoped_to_the_authenticated_account():
    with patch(
        "utils.auth_decorator.get_user_by_session_token",
        return_value=USER,
    ), patch("routes.google_data.gmail_sync_enabled", return_value=True), patch(
        "routes.google_data.search_gmail_messages",
        return_value=[{"message_id": "message_1", "subject": "Budget update"}],
    ) as search_messages:
        response = signed_in_client().get(
            "/api/google/gmail/search?q=budget",
            headers={"X-Session-Token": "session-1"},
        )

    assert response.status_code == 200
    assert response.get_json()["messages"][0]["message_id"] == "message_1"
    search_messages.assert_called_once_with("user-1", "budget")


def test_office_ai_context_loads_only_the_selected_account_gmail_refs():
    with patch(
        "routes.ai.get_gmail_context",
        return_value="Email: Budget update\nMessage:\nApproved",
    ) as load_context:
        context = _get_request_context({
            "context": "Current document context",
            "shared_gmail_refs": [{
                "provider": "google",
                "kind": "gmail_message",
                "id": "message_1",
            }],
        }, "user-1")

    assert context == "Current document context\n\nEmail: Budget update\nMessage:\nApproved"
    load_context.assert_called_once_with("user-1", ["message_1"])
