from __future__ import annotations

import logging

import httpx

from app.config import Settings, get_settings

logger = logging.getLogger(__name__)

OTP_REQUEST_TIMEOUT_SECONDS = 15.0


class EmailService:
    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()

    def send_otp_email(self, to_email: str, otp_code: str) -> bool:
        """
        Sends a 6-digit OTP to the recipient email address via Google Apps Script.
        In non-production environments when Apps Script credentials are not configured,
        logs the OTP prominently to the terminal for local development.
        """
        settings = self.settings
        web_app_url = (settings.otp_web_app_url or "").strip()
        shared_secret = (settings.otp_shared_secret or "").strip()

        if not web_app_url and not shared_secret:
            if settings.environment == "production":
                logger.error("OTP email configuration missing in production environment")
                raise RuntimeError("OTP email service is not configured")
            print(
                f"\n{'='*60}\n"
                f" [DEV MODE] OTP WEB APP NOT CONFIGURED IN .env\n"
                f" Recipient: {to_email}\n"
                f" Verification OTP Code: {otp_code}\n"
                f" To receive real emails via Google Apps Script, configure OTP_WEB_APP_URL & OTP_SHARED_SECRET in backend/.env\n"
                f"{'='*60}\n"
            )
            logger.warning("[DEV MODE] Verification OTP for %s: %s", to_email, otp_code)
            return True

        if not web_app_url or not shared_secret:
            logger.error("Incomplete OTP email configuration: both OTP_WEB_APP_URL and OTP_SHARED_SECRET are required")
            raise RuntimeError("OTP email service is misconfigured")

        recipient = to_email.strip()
        payload = {
            "secret": shared_secret,
            "email": recipient,
            "otp": otp_code,
        }

        try:
            response = httpx.post(
                web_app_url,
                json=payload,
                follow_redirects=True,
                timeout=OTP_REQUEST_TIMEOUT_SECONDS,
            )
            response.raise_for_status()
        except httpx.TimeoutException as exc:
            logger.error("OTP email request timed out for %s", recipient)
            raise RuntimeError("OTP email request timed out") from exc
        except httpx.HTTPStatusError as exc:
            status_code = exc.response.status_code
            logger.error("OTP email service returned HTTP %s for %s", status_code, recipient)
            raise RuntimeError(f"OTP email service returned HTTP {status_code}") from exc
        except (httpx.RequestError, httpx.InvalidURL) as exc:
            logger.error("OTP email request failed (%s) for %s", type(exc).__name__, recipient)
            raise RuntimeError(f"OTP email request failed: {type(exc).__name__}") from exc

        try:
            data = response.json()
        except ValueError as exc:
            logger.error("OTP email service returned invalid JSON for %s", recipient)
            raise RuntimeError("OTP email service returned an invalid JSON response") from exc

        if not isinstance(data, dict):
            logger.error("OTP email service returned unexpected response type for %s", recipient)
            raise RuntimeError("OTP email service returned an unexpected response format")

        if data.get("success") is not True:
            raw_error = data.get("error")
            error_reason = "Email delivery failed"
            if isinstance(raw_error, str) and raw_error.strip():
                candidate = raw_error.strip()[:120]
                if shared_secret not in candidate and (not otp_code or otp_code not in candidate):
                    error_reason = candidate
            logger.error("OTP email delivery failed for %s: %s", recipient, error_reason)
            raise RuntimeError(f"Failed to send email: {error_reason}")

        logger.info("Verification OTP email sent successfully to %s", recipient)
        return True
