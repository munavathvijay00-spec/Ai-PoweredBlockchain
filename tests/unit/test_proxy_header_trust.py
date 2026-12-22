from starlette.requests import Request

from src.api.security import AbuseProtectionMiddleware
from src.api.robustness_routes import _secure_cookie


def request(scheme="http", headers=()):
    return Request({
        "type": "http", "method": "GET", "path": "/api/test",
        "scheme": scheme, "server": ("example.test", 80),
        "client": ("192.0.2.1", 12345), "headers": list(headers),
        "query_string": b"",
    })


def test_forwarded_for_cannot_change_rate_limit_identity():
    plain = request()
    spoofed = request(headers=[(b"x-forwarded-for", b"198.51.100.2")])
    assert AbuseProtectionMiddleware._ip_key(None, plain) == AbuseProtectionMiddleware._ip_key(None, spoofed)


def test_cookie_security_uses_asgi_scheme():
    assert not _secure_cookie(request(headers=[(b"x-forwarded-proto", b"https")]))
    assert _secure_cookie(request("https", [(b"x-forwarded-proto", b"http")]))
