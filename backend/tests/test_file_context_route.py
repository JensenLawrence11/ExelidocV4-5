import io
from unittest.mock import patch

from app import create_app


def test_file_context_extraction_requires_session_and_does_not_consume_ai_quota():
    app = create_app()
    user = {"id": "user-1", "tier": "free"}

    with app.test_client() as client:
        with patch("utils.auth_decorator.get_user_by_session_token", return_value=user), patch(
            "routes.ai.has_access", return_value=True
        ), patch("utils.auth_decorator.check_and_consume_quota") as consume_quota:
            response = client.post(
                "/api/ai/extract-context-files",
                headers={"X-Session-Token": "test-session"},
                data={"files": (io.BytesIO(b"Meeting agenda"), "agenda.txt")},
                content_type="multipart/form-data",
            )

    assert response.status_code == 200
    assert response.get_json()["context"] == "File: agenda.txt\nMeeting agenda"
    consume_quota.assert_not_called()


def test_file_context_extraction_rejects_requests_without_a_session():
    response = create_app().test_client().post(
        "/api/ai/extract-context-files",
        data={"files": (io.BytesIO(b"Meeting agenda"), "agenda.txt")},
        content_type="multipart/form-data",
    )

    assert response.status_code == 401
