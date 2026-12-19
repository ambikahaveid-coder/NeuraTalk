# neuratalk

Official Python SDK for the NeuraTalk API.

## Business messaging and partners (v1.1)

```python
from neuratalk import BusinessClient, PartnerClient

# A business's own key (like the WhatsApp Cloud API): docs/api/BUSINESS_API.md
biz = BusinessClient(os.environ["NEURATALK_API_KEY"])
biz.send_template(42, phone="+919812345678", variables={"name": "Ravi", "order": "A-17"})
biz.send_otp("login", phone="+919812345678")

# Resellers (X-Partner-Key): docs/api/PARTNER_API.md
partner = PartnerClient(os.environ["NEURATALK_PARTNER_KEY"])
b = partner.create_business("Sri Sai Sweets", owner_phone="+919876543210")["business"]
partner.give_credit(b["id"], 100_000)  # paise
key = partner.create_business_api_key(b["id"])["key"]
```

## Install

```bash
pip install neuratalk
```

## Authenticate

```python
from neuratalk import NeuraTalkClient

client = NeuraTalkClient()  # unauthenticated, for login/OTP endpoints

# Password login
result = client.login("myusername", "mypassword")

# Or OTP login (auto-registers new users)
client.request_otp("+919876543210", "mobile")
result = client.verify_otp("+919876543210", "mobile", "123456")

authed = client.with_token(result["token"])
```

## Make a call

```python
session = authed.create_call(
    callee_identifier="+919876543210",
    call_type="voice",
    my_language="en",
    their_language="es",
)
# session["livekitUrl"] / session["livekitToken"] — hand these to a LiveKit client SDK
```

## Search and export transcripts

```python
page = authed.search_transcripts("invoice", limit=20)
for segment in page["results"]:
    print(segment["originalText"], "->", segment["translatedText"])

pdf_bytes = authed.export_transcript(session["callId"], "pdf")
with open("transcript.pdf", "wb") as f:
    f.write(pdf_bytes)
```

## Verify a webhook

```python
from neuratalk import verify_webhook_signature
from flask import Flask, request

app = Flask(__name__)

@app.post("/webhooks/neuratalk")
def handle_webhook():
    signature = request.headers.get("X-NeuraTalk-Signature", "")
    if not verify_webhook_signature(request.get_data(), signature, WEBHOOK_SECRET):
        return "", 401
    # ... handle event
    return "", 200
```

## Error handling

Every non-2xx response raises `NeuraTalkApiError` with `.status` and `.body` (the parsed JSON error payload — shape varies by module). Network failures raise `NeuraTalkNetworkError`.

```python
from neuratalk import NeuraTalkApiError

try:
    authed.create_call(callee_identifier="+91...", call_type="voice")
except NeuraTalkApiError as e:
    if e.status == 402:
        print("Insufficient balance")
    raise
```

## Retries

Network errors and `429`/`500`/`502`/`503`/`504` responses are retried automatically with exponential backoff (respecting a `Retry-After` header when present). Configure via `max_retries`/`retry_base_delay` in the constructor. Disable with `max_retries=0`.

**Safe retries for sends.** With `BusinessClient` (X-API-Key), every write (`POST`/`PATCH`/`PUT`/`DELETE`) carries one `Idempotency-Key` header, and the same key is reused on each retry. NeuraTalk keeps the first answer for 24 hours, so a timed-out send that is retried reaches the customer once and is charged once. That is why writes are retried too (on network errors, `5xx`, and `409 IDEMPOTENCY_IN_PROGRESS`). `PartnerClient` writes are not retried on `5xx`.

## Versioning

There is currently no URL-based API versioning on the NeuraTalk server (all routes are flat `/api/...`) — this SDK is versioned at the package level instead.

## Development

```bash
pip install -e ".[dev]"
pytest tests/
```
