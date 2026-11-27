from __future__ import annotations

from typing import Any, Dict, List, Optional

import requests

from ._http import _Http


def _to(customer_id: Optional[int], phone: Optional[str], name: Optional[str]) -> Dict[str, Any]:
    if bool(customer_id) == bool(phone):
        raise ValueError("Give either customer_id or phone")
    out: Dict[str, Any] = {"customerId": customer_id} if customer_id else {"phone": phone}
    if name:
        out["name"] = name
    return out


class BusinessClient:
    """NeuraTalk Business API — the business's own key (X-API-Key), like the WhatsApp Cloud API.

    A partner can make keys for its businesses (``PartnerClient.create_business_api_key``)::

        biz = BusinessClient(api_key=os.environ["NEURATALK_API_KEY"])
        biz.send_template(42, phone="+919876543210", variables={"name": "Ravi", "order": "A-17"})
    """

    def __init__(self, api_key: str, base_url: str = "https://neuratalk.in", max_retries: int = 3,
                 retry_base_delay: float = 0.3, session: Optional[requests.Session] = None, timeout: float = 30):
        if not api_key:
            raise ValueError("api_key is required")
        self._http = _Http(("X-API-Key", api_key), base_url, max_retries, retry_base_delay, session, timeout)

    # ---- Messages (/api/v1/messaging) ----

    def send_template(self, template_version_id: int, *, customer_id: Optional[int] = None, phone: Optional[str] = None,
                      name: Optional[str] = None, variables: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Send an approved template, any time."""
        body = {**_to(customer_id, phone, name), "templateVersionId": template_version_id}
        if variables:
            body["variables"] = variables
        return self._http.request("POST", "/api/v1/messaging/messages", body)

    def send_text(self, text: str, *, customer_id: Optional[int] = None, phone: Optional[str] = None,
                  buttons: Optional[List[Dict[str, Any]]] = None, list_menu: Optional[Dict[str, Any]] = None,
                  request_location: bool = False) -> Dict[str, Any]:
        """Free text (optionally buttons / a list / a location request). Only inside the 24-hour window."""
        body: Dict[str, Any] = {**_to(customer_id, phone, None), "text": text}
        if buttons:
            body["buttons"] = buttons
        if list_menu:
            body["list"] = list_menu
        if request_location:
            body["requestLocation"] = True
        return self._http.request("POST", "/api/v1/messaging/messages", body)

    def get_message(self, message_id: int) -> Dict[str, Any]:
        return self._http.request("GET", f"/api/v1/messaging/messages/{message_id}")

    def list_templates(self) -> Dict[str, Any]:
        return self._http.request("GET", "/api/v1/messaging/templates")

    def send_utility_event(self, event_type: str, event_reference: str, template_version_id: int, *,
                           customer_id: Optional[int] = None, phone: Optional[str] = None,
                           variables: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Order / account update. ``event_reference`` makes it safe to retry (sent once)."""
        body = {**_to(customer_id, phone, None), "eventType": event_type, "eventReference": event_reference,
                "templateVersionId": template_version_id}
        if variables:
            body["variables"] = variables
        return self._http.request("POST", "/api/v1/messaging/utility-events", body)

    def send_otp(self, purpose: str, *, customer_id: Optional[int] = None, phone: Optional[str] = None,
                 template_version_id: Optional[int] = None) -> Dict[str, Any]:
        body = {**_to(customer_id, phone, None), "purpose": purpose}
        if template_version_id:
            body["templateVersionId"] = template_version_id
        return self._http.request("POST", "/api/v1/messaging/otp", body)

    def verify_otp(self, challenge_id: int, code: str) -> Dict[str, Any]:
        return self._http.request("POST", f"/api/v1/messaging/otp/{challenge_id}/verify", {"code": code})

    # ---- Full business API (/api/v1/me) ----

    def me(self, method: str, path: str, body: Any = None, params: Optional[Dict[str, Any]] = None) -> Any:
        """Call any /api/v1/me endpoint, e.g. ``me("GET", "/catalog")``."""
        return self._http.request(method, "/api/v1/me" + (path if path.startswith("/") else "/" + path), body, params)

    def endpoints(self) -> Dict[str, Any]:
        return self._http.request("GET", "/api/v1/me")

    def list_conversations(self, **params: Any) -> Any:
        return self.me("GET", "/conversations", params=params)

    def conversation_messages(self, conversation_id: int, mark_read: bool = True) -> Any:
        return self.me("GET", f"/conversations/{conversation_id}/messages", params={"markRead": str(mark_read).lower()})

    def reply(self, conversation_id: int, content: str, **extras: Any) -> Any:
        return self.me("POST", f"/conversations/{conversation_id}/messages", {"content": content, **extras})

    def list_customers(self, **params: Any) -> Any:
        return self.me("GET", "/customers", params=params)

    def add_customer(self, phone: str, name: Optional[str] = None, email: Optional[str] = None) -> Any:
        return self.me("POST", "/customers", {k: v for k, v in {"phone": phone, "name": name, "email": email}.items() if v})

    def set_consent(self, customer_id: int, channel: str, granted: bool, source: str = "api") -> Any:
        """channel: "marketing" | "utility" | "authentication"."""
        return self.me("POST", f"/customers/{customer_id}/consent", {"channel": channel, "granted": granted, "source": source})

    def create_template(self, name: str, category: str, content: str, **extras: Any) -> Any:
        """category "marketing" | "utility"; extras: header, footer, buttons, mediaUrl. NeuraTalk reviews it first."""
        return self.me("POST", "/broadcast-templates", {"name": name, "category": category, "content": content, **extras})

    def credits(self) -> Any:
        return self.me("GET", "/credits")

    # ---- Webhooks ----

    def list_webhooks(self) -> Any:
        return self.me("GET", "/webhooks")

    def add_webhook(self, url: str, events: List[str]) -> Any:
        """Returns the signing secret once; check deliveries with verify_webhook_signature."""
        return self.me("POST", "/webhooks", {"url": url, "subscribedEvents": events})

    def remove_webhook(self, webhook_id: int) -> Any:
        return self.me("DELETE", f"/webhooks/{webhook_id}")
