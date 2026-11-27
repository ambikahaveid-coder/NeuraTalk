from __future__ import annotations

from typing import Any, Dict, Optional

import requests

from ._http import _Http


def _drop_none(d: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in d.items() if v is not None}


class PartnerClient:
    """NeuraTalk Partner (reseller) API — like a WhatsApp Business Solution Provider's API.

    Make the key in your partner panel → Settings → Partner API::

        partner = PartnerClient(partner_key=os.environ["NEURATALK_PARTNER_KEY"])
        biz = partner.create_business("Sri Sai Sweets", owner_phone="+919876543210")["business"]
        partner.give_credit(biz["id"], 100_000)          # ₹1,000 from your wallet
        key = partner.create_business_api_key(biz["id"])["key"]
        BusinessClient(api_key=key).send_template(...)

    Prices are paise per delivered message; ``None`` means the default.
    """

    def __init__(self, partner_key: str, base_url: str = "https://neuratalk.in", max_retries: int = 3,
                 retry_base_delay: float = 0.3, session: Optional[requests.Session] = None, timeout: float = 30):
        if not partner_key:
            raise ValueError("partner_key is required")
        self._http = _Http(("X-Partner-Key", partner_key), base_url, max_retries, retry_base_delay, session, timeout)

    def _req(self, method: str, path: str, body: Any = None) -> Any:
        return self._http.request(method, "/api/v1/partner" + path, body)

    def endpoints(self) -> Dict[str, Any]:
        return self._req("GET", "/endpoints")

    def account(self) -> Dict[str, Any]:
        """Wallet, wholesale and selling prices, earnings, businesses, pending payments, ledger."""
        return self._req("GET", "")

    def set_selling_rates(self, marketing_paise: Optional[int] = None, utility_paise: Optional[int] = None,
                          otp_paise: Optional[int] = None) -> Dict[str, Any]:
        return self._req("PUT", "/selling-rates", {"marketingPaise": marketing_paise, "utilityPaise": utility_paise, "otpPaise": otp_paise})

    def list_businesses(self) -> Dict[str, Any]:
        return self._req("GET", "/businesses")

    def create_business(self, name: str, owner_phone: str, owner_name: Optional[str] = None,
                        category: Optional[str] = None, city: Optional[str] = None) -> Dict[str, Any]:
        body = {k: v for k, v in {"name": name, "ownerPhone": owner_phone, "ownerName": owner_name, "category": category, "city": city}.items() if v}
        return self._req("POST", "/businesses", body)

    def get_business(self, business_id: int) -> Dict[str, Any]:
        return self._req("GET", f"/businesses/{business_id}")

    def set_business_rates(self, business_id: int, marketing_paise: Optional[int] = None,
                           utility_paise: Optional[int] = None, otp_paise: Optional[int] = None) -> Dict[str, Any]:
        return self._req("PUT", f"/businesses/{business_id}/rates", {"marketingPaise": marketing_paise, "utilityPaise": utility_paise, "otpPaise": otp_paise})

    def give_credit(self, business_id: int, amount_paise: int, note: Optional[str] = None) -> Dict[str, Any]:
        return self._req("POST", f"/businesses/{business_id}/transfer", _drop_none({"amountPaise": amount_paise, "direction": "to_business", "note": note}))

    def take_back_credit(self, business_id: int, amount_paise: int, note: Optional[str] = None) -> Dict[str, Any]:
        return self._req("POST", f"/businesses/{business_id}/transfer", _drop_none({"amountPaise": amount_paise, "direction": "from_business", "note": note}))

    def start_plan(self, business_id: int, plan_id: int) -> Dict[str, Any]:
        return self._req("POST", f"/businesses/{business_id}/plan", {"planId": plan_id})

    def pause_business(self, business_id: int, reason: str) -> Dict[str, Any]:
        return self._req("POST", f"/businesses/{business_id}/pause", {"paused": True, "reason": reason})

    def resume_business(self, business_id: int) -> Dict[str, Any]:
        return self._req("POST", f"/businesses/{business_id}/pause", {"paused": False})

    def list_business_api_keys(self, business_id: int) -> Dict[str, Any]:
        return self._req("GET", f"/businesses/{business_id}/api-keys")

    def create_business_api_key(self, business_id: int, name: str = "Partner key") -> Dict[str, Any]:
        """A key to send messages for this business (use with BusinessClient). Shown once."""
        return self._req("POST", f"/businesses/{business_id}/api-keys", {"name": name})

    def revoke_business_api_key(self, business_id: int, key_id: int) -> Dict[str, Any]:
        return self._req("DELETE", f"/businesses/{business_id}/api-keys/{key_id}")

    def approve_payment(self, request_id: int) -> Dict[str, Any]:
        return self._req("POST", f"/payments/{request_id}/approve", {})

    def reject_payment(self, request_id: int, reason: str) -> Dict[str, Any]:
        return self._req("POST", f"/payments/{request_id}/reject", {"reason": reason})

    def request_topup(self, amount_paise: int, method: str, payment_reference: str) -> Dict[str, Any]:
        """method: "upi" | "bank_transfer" | "cheque" | "cash_deposit"."""
        return self._req("POST", "/topups", {"amountPaise": amount_paise, "method": method, "paymentReference": payment_reference})

    def set_webhook(self, url: Optional[str]) -> Dict[str, Any]:
        """Set (or with None remove) your webhook. Returns the signing secret once."""
        return self._req("PUT", "/webhook", {"url": url})

    def test_webhook(self) -> Dict[str, Any]:
        return self._req("POST", "/webhook/test", {})
