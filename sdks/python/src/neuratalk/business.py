from __future__ import annotations

from typing import Any, Dict, List, Optional

import requests

from ._http import _Http
from .errors import NeuraTalkApiError, NeuraTalkNetworkError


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
                      name: Optional[str] = None, variables: Optional[Dict[str, Any]] = None,
                      ttl_seconds: Optional[int] = None, offer_expires_at: Optional[str] = None,
                      location: Optional[Dict[str, Any]] = None,
                      header_media_url: Optional[str] = None) -> Dict[str, Any]:
        """Send an approved template, any time. ttl_seconds: updates 30-43200, offers 43200-2592000.
        offer_expires_at: ISO time a limited-time offer ends; location: {latitude, longitude, name?, address?}
        for a location-header template (else the template's saved pin).
        header_media_url: this customer's own photo/video/PDF ("/objects/..." from upload_media) for a
        media-header template, e.g. their lab report or bill. Only they and your team can open it."""
        body = {**_to(customer_id, phone, name), "templateVersionId": template_version_id}
        if variables:
            body["variables"] = variables
        if ttl_seconds:
            body["ttlSeconds"] = ttl_seconds
        if offer_expires_at:
            body["offerExpiresAt"] = offer_expires_at
        if location:
            body["location"] = location
        if header_media_url:
            body["headerMediaUrl"] = header_media_url
        return self._http.request("POST", "/api/v1/messaging/messages", body)

    def upload_media(self, name: str, content_type: str, data: bytes) -> str:
        """Upload a photo, video or PDF and get its "/objects/..." path, e.g. a customer's lab report to send
        with send_template(..., header_media_url=path). Files sent that way are private to that customer and your team."""
        up = self._http.request("POST", "/api/v1/me/media", {"name": name, "size": len(data), "contentType": content_type})
        try:
            res = self._http._session.put(up["uploadURL"], data=data, headers={"Content-Type": content_type}, timeout=self._http.timeout)
        except requests.RequestException as exc:
            raise NeuraTalkNetworkError(exc) from exc
        if not res.ok:
            raise NeuraTalkApiError(res.status_code, {"error": f"Upload failed ({res.status_code})"})
        return up["objectPath"]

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
                 template_version_id: Optional[int] = None, ttl_seconds: Optional[int] = None) -> Dict[str, Any]:
        """ttl_seconds 30-900 (default 600): a code not on the phone by then is dropped and refunded."""
        body = {**_to(customer_id, phone, None), "purpose": purpose}
        if template_version_id:
            body["templateVersionId"] = template_version_id
        if ttl_seconds:
            body["ttlSeconds"] = ttl_seconds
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

    def send_carousel(self, conversation_id: int, text: str, cards: List[Dict[str, Any]]) -> Any:
        """Media carousel: 2-10 cards {media: {url, mimeType}, body?, buttons}."""
        return self.me("POST", f"/conversations/{conversation_id}/messages", {"content": text, "carousel": {"cards": cards}})

    def send_contacts(self, conversation_id: int, contacts: List[Dict[str, str]]) -> Any:
        """Up to 257 contact cards {name, phone, email?, organization?}."""
        return self.me("POST", f"/conversations/{conversation_id}/messages", {"contacts": contacts})

    def request_address(self, conversation_id: int, text: str = "Please share your delivery address.") -> Any:
        """Ask for a delivery address (India); the answer arrives as message.received with `address`."""
        return self.me("POST", f"/conversations/{conversation_id}/messages", {"content": text, "requestAddress": True})

    def ask_to_call(self, conversation_id: int, text: Optional[str] = None) -> Any:
        """Ask the customer to allow your calls (7 days / always / no). 1 request a day, 2 a week; 24-hour rule."""
        return self.me("POST", f"/conversations/{conversation_id}/call-permission", {"text": text} if text else {})

    def call_permission(self, customer_id: int) -> Any:
        """A customer's call permission: status none / temporary / permanent, expiresAt, canRequest."""
        return self.me("GET", f"/customers/{customer_id}/call-permission")

    def create_form(self, name: str, title: str, fields: List[Dict[str, Any]], intro: Optional[str] = None,
                    screens: Optional[List[Dict[str, str]]] = None) -> Any:
        """A form (like WhatsApp Flows): up to 8 screens [{title}], up to 50 fields {id, label, type, required?, options?, screen?, link?}.
        Types: text, long_text, number, date, phone, email, choice, dropdown, checkboxes, opt_in, photo, document."""
        body: Dict[str, Any] = {"name": name, "title": title, "fields": fields}
        if intro:
            body["intro"] = intro
        if screens:
            body["screens"] = screens
        return self.me("POST", "/forms", body)

    def send_form(self, conversation_id: int, form_id: int) -> Any:
        """Send a form in a chat; answers arrive as message.received with formResponse."""
        return self.me("POST", f"/conversations/{conversation_id}/form", {"formId": form_id})

    def form_responses(self, form_id: int) -> Any:
        return self.me("GET", f"/forms/{form_id}/responses")

    def account_health(self) -> Any:
        """Quality, daily limit, what NeuraTalk has in force (restricted / locked / disabled, until), strikes and notices."""
        return self.me("GET", "/messaging/health")

    def appeals(self) -> Any:
        """Your review requests, and which rejected templates / notices you can still ask NeuraTalk to review."""
        return self.me("GET", "/appeals")

    def request_review(self, kind: str, target_id: int, message: str) -> Any:
        """kind "template" (template version id) or "policy" (notice id). Once per decision; message 20-2000 characters."""
        return self.me("POST", "/appeals", {"kind": kind, "targetId": target_id, "message": message})

    def withdraw_review(self, appeal_id: int) -> Any:
        return self.me("DELETE", f"/appeals/{appeal_id}")

    def profile(self) -> Any:
        return self.me("GET", "/profile")

    def update_profile(self, **fields: Any) -> Any:
        """name, description, industry, website, website2, email, address, addressCity, about.
        A new name waits for NeuraTalk's review (pendingName); customers see the old name until it is approved."""
        return self.me("PATCH", "/profile", fields)

    def name_review(self) -> Any:
        """The name change waiting for NeuraTalk's review (change it with update_profile(name=...)), or the last decision."""
        return self.me("GET", "/name-review")

    def withdraw_name_change(self) -> Any:
        return self.me("DELETE", "/name-review")

    def list_invoices(self) -> Any:
        """GST tax invoices for your payments to NeuraTalk."""
        return self.me("GET", "/invoices")

    def invoice_link(self, invoice_id: int) -> Any:
        """A 15-minute link to open / print one invoice."""
        return self.me("GET", f"/invoices/{invoice_id}/link")

    def tax_details(self) -> Any:
        return self.me("GET", "/tax-details")

    def set_tax_details(self, legal_name: str, address: str, gstin: Optional[str] = None, state_code: Optional[str] = None) -> Any:
        """Used on new invoices. The state comes from the GSTIN when one is given."""
        return self.me("PUT", "/tax-details", {"gstin": gstin, "legalName": legal_name, "address": address, "stateCode": state_code})

    def webhook_deliveries(self, webhook_id: int, only_failed: bool = False) -> Any:
        return self.me("GET", f"/webhooks/{webhook_id}/deliveries" + ("?status=failed" if only_failed else ""))

    def retry_webhook_delivery(self, webhook_id: int, delivery_id: int) -> Any:
        return self.me("POST", f"/webhooks/{webhook_id}/deliveries/{delivery_id}/retry", {})

    def verification(self) -> Any:
        """Blue tick: status, the eligibility checklist and the latest request."""
        return self.me("GET", "/verification")

    def delete_template(self, template_id: int) -> Any:
        """Delete a template: frees a slot (250, or 6,000 with the blue tick); its name is free again after 30 days."""
        return self.me("DELETE", f"/broadcast-templates/{template_id}")

    # Groups (verified businesses): up to 8 customers join with the invite link; you can't add people yourself.
    def list_groups(self) -> Any:
        return self.me("GET", "/groups")

    def create_group(self, subject: str, description: Optional[str] = None, join_approval_mode: str = "auto_approve") -> Any:
        body: Dict[str, Any] = {"subject": subject, "joinApprovalMode": join_approval_mode}
        if description:
            body["description"] = description
        return self.me("POST", "/groups", body)

    def group(self, group_id: int) -> Any:
        return self.me("GET", f"/groups/{group_id}")

    def update_group(self, group_id: int, **fields: Any) -> Any:
        """fields: subject, description, joinApprovalMode ("auto_approve" | "approval_required"), iconUrl."""
        return self.me("PATCH", f"/groups/{group_id}", fields)

    def delete_group(self, group_id: int) -> Any:
        """Removes every participant and turns the invite link off."""
        return self.me("DELETE", f"/groups/{group_id}")

    def group_invite_link(self, group_id: int) -> Any:
        return self.me("GET", f"/groups/{group_id}/invite-link")

    def reset_group_invite_link(self, group_id: int) -> Any:
        """New link; the old one stops working."""
        return self.me("POST", f"/groups/{group_id}/invite-link", {})

    def remove_group_participants(self, group_id: int, user_ids: List[int]) -> Any:
        """Up to 8 at a time; removed people can't rejoin with the link."""
        return self.me("DELETE", f"/groups/{group_id}/participants", {"userIds": user_ids})

    def group_join_requests(self, group_id: int) -> Any:
        return self.me("GET", f"/groups/{group_id}/join-requests")

    def approve_group_join_requests(self, group_id: int, request_ids: List[int]) -> Any:
        return self.me("POST", f"/groups/{group_id}/join-requests", {"requestIds": request_ids})

    def reject_group_join_requests(self, group_id: int, request_ids: List[int]) -> Any:
        return self.me("DELETE", f"/groups/{group_id}/join-requests", {"requestIds": request_ids})

    def group_messages(self, group_id: int, **params: Any) -> Any:
        return self.me("GET", f"/groups/{group_id}/messages", params=params)

    def send_group_message(self, group_id: int, content: Optional[str] = None, **attachment: Any) -> Any:
        """Text and media only. attachment: attachmentUrl, attachmentMime, attachmentTitle, attachmentSize."""
        body: Dict[str, Any] = dict(attachment)
        if content:
            body["content"] = content
        return self.me("POST", f"/groups/{group_id}/messages", body)

    def send_products(self, conversation_id: int, item_ids: Optional[List[int]] = None, sections: Optional[List[Dict[str, Any]]] = None,
                      header: Optional[str] = None, text: Optional[str] = None, layout: Optional[str] = None) -> Any:
        """Up to 30 products, optionally in up to 10 sections {title, itemIds}, or layout="carousel" (2-10)."""
        body = {k: v for k, v in {"itemIds": item_ids, "sections": sections, "header": header, "text": text, "layout": layout}.items() if v}
        return self.me("POST", f"/conversations/{conversation_id}/products", body)

    def list_customers(self, **params: Any) -> Any:
        return self.me("GET", "/customers", params=params)

    def add_customer(self, phone: str, name: Optional[str] = None, email: Optional[str] = None) -> Any:
        return self.me("POST", "/customers", {k: v for k, v in {"phone": phone, "name": name, "email": email}.items() if v})

    def set_consent(self, customer_id: int, channel: str, granted: bool, source: str = "api") -> Any:
        """channel: "marketing" | "utility" | "authentication"."""
        return self.me("POST", f"/customers/{customer_id}/consent", {"channel": channel, "granted": granted, "source": source})

    def create_template(self, name: str, category: str, content: str, **extras: Any) -> Any:
        """category "marketing" | "utility"; extras: header, footer, buttons, mediaUrl, and one layout:
        carousel={"cards": [...]}, offer={"text", "validHours"} (marketing), headerLocation={latitude, longitude, ...},
        callPermission=True (asks to allow calls; no buttons; not for broadcasts).
        NeuraTalk reviews it first."""
        return self.me("POST", "/broadcast-templates", {"name": name, "category": category, "content": content, **extras})

    def credits(self) -> Any:
        return self.me("GET", "/credits")

    def template_analytics(self, days: int = 30, template_ids: Optional[List[int]] = None) -> Any:
        """Per template, by day: sent, delivered, read, failed, quick-reply taps, link clicks (days 1-90, up to 10 ids)."""
        params: Dict[str, Any] = {"days": days}
        if template_ids:
            params["templateIds"] = ",".join(str(i) for i in template_ids)
        return self.me("GET", "/template-analytics", params=params)

    def template_quality(self) -> Any:
        return self.me("GET", "/template-quality")

    def block_users(self, customer_ids: Optional[List[int]] = None, phones: Optional[List[str]] = None) -> Any:
        """Block customers who wrote in the last 24 hours (up to 1,000). Per-customer results."""
        return self.me("POST", "/block-users", {k: v for k, v in {"customerIds": customer_ids, "phones": phones}.items() if v})

    def unblock_users(self, customer_ids: Optional[List[int]] = None, phones: Optional[List[str]] = None) -> Any:
        return self.me("DELETE", "/block-users", {k: v for k, v in {"customerIds": customer_ids, "phones": phones}.items() if v})

    def blocked_users(self, limit: int = 100, offset: int = 0) -> Any:
        return self.me("GET", "/block-users", params={"limit": limit, "offset": offset})

    # ---- Webhooks ----

    def list_webhooks(self) -> Any:
        return self.me("GET", "/webhooks")

    def add_webhook(self, url: str, events: List[str]) -> Any:
        """Returns the signing secret once; check deliveries with verify_webhook_signature."""
        return self.me("POST", "/webhooks", {"url": url, "subscribedEvents": events})

    def remove_webhook(self, webhook_id: int) -> Any:
        return self.me("DELETE", f"/webhooks/{webhook_id}")
