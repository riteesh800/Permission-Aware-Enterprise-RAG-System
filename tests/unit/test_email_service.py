from __future__ import annotations

import json
import logging

import httpx
import pytest
from app.config import Settings
from app.services.email import EmailService

TEST_URL = "https://script.google.com/macros/s/test-deployment-id/exec"
TEST_SECRET = "super-secret-shared-value-123"
TEST_EMAIL = "user@gmail.com"
TEST_OTP = "482913"


def _make_settings(**overrides) -> Settings:
    defaults = {
        "environment": "production",
        "jwt_secret": "test-jwt-secret-must-be-32-chars-min",
        "session_secret": "test-session-secret-must-be-32-ch",
        "otp_web_app_url": TEST_URL,
        "otp_shared_secret": TEST_SECRET,
    }
    defaults.update(overrides)
    return Settings(**defaults)


def _assert_no_secrets_leaked(text: str) -> None:
    assert TEST_SECRET not in text
    assert TEST_OTP not in text


def test_send_otp_email_success(monkeypatch, caplog, capsys):
    captured: dict = {}

    def fake_post(url: str, *, json: dict, follow_redirects: bool, timeout: float):
        captured["url"] = url
        captured["json"] = json
        captured["follow_redirects"] = follow_redirects
        captured["timeout"] = timeout
        return httpx.Response(200, json={"success": True}, request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx, "post", fake_post)
    service = EmailService(_make_settings())

    with caplog.at_level(logging.DEBUG):
        result = service.send_otp_email(f"  {TEST_EMAIL}  ", TEST_OTP)

    assert result is True
    assert captured["url"] == TEST_URL
    assert captured["json"] == {
        "secret": TEST_SECRET,
        "email": TEST_EMAIL,
        "otp": TEST_OTP,
    }
    assert captured["follow_redirects"] is True
    assert captured["timeout"] == 15.0

    captured_io = capsys.readouterr()
    _assert_no_secrets_leaked(captured_io.out + captured_io.err)
    _assert_no_secrets_leaked(caplog.text)


def test_send_otp_email_follows_apps_script_redirect(monkeypatch, caplog):
    requests_seen: list[tuple[str, str, bytes]] = []
    redirect_url = "https://script.googleusercontent.com/macros/echo?user_content_key=abc123"

    def handler(request: httpx.Request) -> httpx.Response:
        requests_seen.append((request.method, str(request.url), request.content))
        if str(request.url) == TEST_URL:
            return httpx.Response(302, headers={"Location": redirect_url})
        if str(request.url) == redirect_url:
            return httpx.Response(200, json={"success": True})
        return httpx.Response(404)

    real_client = httpx.Client

    def fake_post(url: str, *, json: dict, follow_redirects: bool, timeout: float):
        with real_client(transport=httpx.MockTransport(handler)) as client:
            return client.post(url, json=json, follow_redirects=follow_redirects, timeout=timeout)

    monkeypatch.setattr(httpx, "post", fake_post)
    service = EmailService(_make_settings())

    with caplog.at_level(logging.DEBUG):
        assert service.send_otp_email(TEST_EMAIL, TEST_OTP) is True

    assert len(requests_seen) == 2
    assert requests_seen[0][0] == "POST"
    assert requests_seen[0][1] == TEST_URL
    assert json.loads(requests_seen[0][2].decode("utf-8")) == {
        "secret": TEST_SECRET,
        "email": TEST_EMAIL,
        "otp": TEST_OTP,
    }
    assert requests_seen[1][0] == "GET"
    assert requests_seen[1][1] == redirect_url
    assert requests_seen[1][2] == b""
    _assert_no_secrets_leaked(caplog.text)


@pytest.mark.parametrize(
    ("url", "secret"),
    [
        (None, None),
        ("", ""),
        ("   ", "   "),
        (TEST_URL, None),
        (TEST_URL, ""),
        (None, TEST_SECRET),
        ("", TEST_SECRET),
    ],
)
def test_send_otp_email_missing_env_vars_in_production_fails_closed(url, secret, monkeypatch, caplog, capsys):
    def fail_if_called(*args, **kwargs):
        raise AssertionError("HTTP request must not be made when configuration is missing")

    monkeypatch.setattr(httpx, "post", fail_if_called)
    service = EmailService(_make_settings(otp_web_app_url=url, otp_shared_secret=secret))

    with caplog.at_level(logging.DEBUG):
        with pytest.raises(RuntimeError):
            service.send_otp_email(TEST_EMAIL, TEST_OTP)

    captured_io = capsys.readouterr()
    _assert_no_secrets_leaked(captured_io.out + captured_io.err)
    _assert_no_secrets_leaked(caplog.text)


def test_send_otp_email_dev_mode_fallback_when_unconfigured(monkeypatch, caplog, capsys):
    def fail_if_called(*args, **kwargs):
        raise AssertionError("HTTP request must not be made in dev fallback mode")

    monkeypatch.setattr(httpx, "post", fail_if_called)
    service = EmailService(_make_settings(environment="development", otp_web_app_url=None, otp_shared_secret=None))

    with caplog.at_level(logging.WARNING):
        result = service.send_otp_email(TEST_EMAIL, TEST_OTP)

    assert result is True
    captured_io = capsys.readouterr()
    assert TEST_OTP in captured_io.out
    assert TEST_EMAIL in captured_io.out
    assert "DEV MODE" in caplog.text


@pytest.mark.parametrize(
    ("url", "secret"),
    [
        (TEST_URL, None),
        (None, TEST_SECRET),
    ],
)
def test_send_otp_email_partial_config_in_dev_raises(url, secret, monkeypatch):
    def fail_if_called(*args, **kwargs):
        raise AssertionError("HTTP request must not be made when configuration is incomplete")

    monkeypatch.setattr(httpx, "post", fail_if_called)
    service = EmailService(_make_settings(environment="development", otp_web_app_url=url, otp_shared_secret=secret))

    with pytest.raises(RuntimeError, match="misconfigured"):
        service.send_otp_email(TEST_EMAIL, TEST_OTP)


def test_send_otp_email_invalid_json_response(monkeypatch, caplog):
    def fake_post(url: str, *, json: dict, follow_redirects: bool, timeout: float):
        return httpx.Response(200, text="<html>Google Sign In</html>", request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx, "post", fake_post)
    service = EmailService(_make_settings())

    with caplog.at_level(logging.DEBUG):
        with pytest.raises(RuntimeError, match="invalid JSON"):
            service.send_otp_email(TEST_EMAIL, TEST_OTP)

    _assert_no_secrets_leaked(caplog.text)


@pytest.mark.parametrize(
    "body",
    [
        {"success": False, "error": "Unauthorized"},
        {"success": False, "error": "Email delivery failed"},
        {"success": False},
        {"success": "true"},
        {"success": 1},
        {},
        ["unexpected", "list"],
    ],
)
def test_send_otp_email_rejects_unsuccessful_or_unexpected_json(body, monkeypatch, caplog):
    def fake_post(url: str, *, json: dict, follow_redirects: bool, timeout: float):
        return httpx.Response(200, json=body, request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx, "post", fake_post)
    service = EmailService(_make_settings())

    with caplog.at_level(logging.DEBUG):
        with pytest.raises(RuntimeError) as exc_info:
            service.send_otp_email(TEST_EMAIL, TEST_OTP)

    _assert_no_secrets_leaked(str(exc_info.value))
    _assert_no_secrets_leaked(caplog.text)


def test_send_otp_email_scrubs_secret_or_otp_from_remote_error(monkeypatch, caplog):
    def fake_post(url: str, *, json: dict, follow_redirects: bool, timeout: float):
        return httpx.Response(
            200,
            json={"success": False, "error": f"bad secret {TEST_SECRET} and otp {TEST_OTP}"},
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(httpx, "post", fake_post)
    service = EmailService(_make_settings())

    with caplog.at_level(logging.DEBUG):
        with pytest.raises(RuntimeError) as exc_info:
            service.send_otp_email(TEST_EMAIL, TEST_OTP)

    _assert_no_secrets_leaked(str(exc_info.value))
    _assert_no_secrets_leaked(caplog.text)


@pytest.mark.parametrize("status_code", [302, 401, 403, 404, 500, 503])
def test_send_otp_email_http_error_status(status_code, monkeypatch, caplog):
    def fake_post(url: str, *, json: dict, follow_redirects: bool, timeout: float):
        return httpx.Response(status_code, text="error", request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx, "post", fake_post)
    service = EmailService(_make_settings())

    with caplog.at_level(logging.DEBUG):
        with pytest.raises(RuntimeError, match=f"HTTP {status_code}") as exc_info:
            service.send_otp_email(TEST_EMAIL, TEST_OTP)

    assert TEST_URL not in str(exc_info.value)
    assert TEST_URL not in caplog.text
    _assert_no_secrets_leaked(str(exc_info.value))
    _assert_no_secrets_leaked(caplog.text)


def test_send_otp_email_timeout(monkeypatch, caplog):
    def fake_post(url: str, *, json: dict, follow_redirects: bool, timeout: float):
        raise httpx.ReadTimeout("timed out")

    monkeypatch.setattr(httpx, "post", fake_post)
    service = EmailService(_make_settings())

    with caplog.at_level(logging.DEBUG):
        with pytest.raises(RuntimeError, match="timed out") as exc_info:
            service.send_otp_email(TEST_EMAIL, TEST_OTP)

    _assert_no_secrets_leaked(str(exc_info.value))
    _assert_no_secrets_leaked(caplog.text)


@pytest.mark.parametrize(
    "exc",
    [
        httpx.ConnectError("connection refused"),
        httpx.TooManyRedirects("redirect loop"),
        httpx.InvalidURL("bad url"),
        httpx.UnsupportedProtocol("ftp://invalid"),
    ],
)
def test_send_otp_email_network_failures(exc, monkeypatch, caplog):
    def fake_post(url: str, *, json: dict, follow_redirects: bool, timeout: float):
        raise exc

    monkeypatch.setattr(httpx, "post", fake_post)
    service = EmailService(_make_settings())

    with caplog.at_level(logging.DEBUG):
        with pytest.raises(RuntimeError, match=type(exc).__name__) as exc_info:
            service.send_otp_email(TEST_EMAIL, TEST_OTP)

    _assert_no_secrets_leaked(str(exc_info.value))
    _assert_no_secrets_leaked(caplog.text)


def test_settings_reads_render_env_var_names(monkeypatch):
    monkeypatch.setenv("OTP_WEB_APP_URL", TEST_URL)
    monkeypatch.setenv("OTP_SHARED_SECRET", TEST_SECRET)
    settings = Settings(
        _env_file=None,
        jwt_secret="test-jwt-secret-must-be-32-chars-min",
        session_secret="test-session-secret-must-be-32-ch",
    )
    assert settings.otp_web_app_url == TEST_URL
    assert settings.otp_shared_secret == TEST_SECRET


def test_send_otp_endpoint_returns_500_when_delivery_fails(client, monkeypatch):
    def fake_post(url: str, *, json: dict, follow_redirects: bool, timeout: float):
        raise httpx.ConnectError("network down")

    monkeypatch.setenv("OTP_WEB_APP_URL", TEST_URL)
    monkeypatch.setenv("OTP_SHARED_SECRET", TEST_SECRET)
    from app.config import get_settings

    get_settings.cache_clear()
    monkeypatch.setattr(httpx, "post", fake_post)
    try:
        res = client.post("/api/auth/register-admin/send-otp", json={"email": "failtest@gmail.com"})
    finally:
        get_settings.cache_clear()

    assert res.status_code == 500
    assert "Failed to send verification email" in res.text
