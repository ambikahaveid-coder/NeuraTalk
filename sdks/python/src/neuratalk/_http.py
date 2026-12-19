from __future__ import annotations

import time
import uuid
from typing import Any, Dict, Optional, Tuple

import requests

from .errors import NeuraTalkApiError, NeuraTalkNetworkError

_RETRYABLE = {429, 500, 502, 503, 504}


class _Http:
    """JSON-over-HTTP helper shared by BusinessClient and PartnerClient (one auth header)."""

    def __init__(self, auth_header: Tuple[str, str], base_url: str, max_retries: int, retry_base_delay: float,
                 session: Optional[requests.Session], timeout: float):
        self._auth = auth_header
        self.base_url = base_url.rstrip("/")
        self.max_retries = max_retries
        self.retry_base_delay = retry_base_delay
        self.timeout = timeout
        self._session = session or requests.Session()

    def request(self, method: str, path: str, body: Any = None, params: Optional[Dict[str, Any]] = None,
                idempotency_key: Optional[str] = None) -> Any:
        headers = {self._auth[0]: self._auth[1], "Accept": "application/json"}
        params = {k: v for k, v in (params or {}).items() if v is not None}
        # Business API (X-API-Key): every write carries one Idempotency-Key, kept on retries,
        # so NeuraTalk runs it once even if a timeout makes us send it again.
        keyed = self._auth[0].lower() == "x-api-key" and method != "GET"
        if keyed:
            headers["Idempotency-Key"] = idempotency_key or str(uuid.uuid4())
        # Retry 5xx / network errors only for safe-to-repeat requests; 429 always (the request was not processed).
        idempotent = keyed or method in ("GET", "PUT", "DELETE")
        attempt = 0
        while True:
            attempt += 1
            try:
                res = self._session.request(method, self.base_url + path, json=body, params=params or None,
                                            headers=headers, timeout=self.timeout)
            except requests.RequestException as exc:
                if attempt > self.max_retries or not idempotent:
                    raise NeuraTalkNetworkError(exc) from exc
                self._wait(attempt)
                continue
            if res.status_code >= 400:
                retry = (res.status_code == 429 or (idempotent and res.status_code in _RETRYABLE)
                         # The first try with this Idempotency-Key is still running: wait, then get its answer.
                         or (keyed and res.status_code == 409 and res.headers.get("Retry-After") is not None))
                if retry and attempt <= self.max_retries:
                    self._wait(attempt, res.headers.get("Retry-After"))
                    continue
                try:
                    err = res.json()
                except ValueError:
                    err = None
                raise NeuraTalkApiError(res.status_code, err)
            if not res.content:
                return None
            return res.json()

    def _wait(self, attempt: int, retry_after: Optional[str] = None) -> None:
        try:
            delay = float(retry_after) if retry_after else self.retry_base_delay * (2 ** (attempt - 1))
        except ValueError:
            delay = self.retry_base_delay * (2 ** (attempt - 1))
        time.sleep(delay)
