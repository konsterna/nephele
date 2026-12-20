# Operations

Running Nephele day to day: what each error means, how to rotate tokens, what
to do if one leaks, how to update, and how to remove the whole thing cleanly.
Setup lives in [setup.md](setup.md); design reasoning in [the ADRs](adr/README.md).

## Troubleshooting by error code

Every error is JSON in one shape:

```json
{ "error": { "code": "vendor_timeout", "message": "..." } }
```

Rule of thumb: **4xx, 500, and 503 mean the bridge or your request; 502 and
504 mean the vendor side.** The bridge deliberately maps SwitchBot failures to
502/504 rather than passing vendor status codes through, so a `401` from
Nephele always means *your bridge token*, never your SwitchBot credentials.
That one distinction resolves most debugging confusion.

| HTTP | Code | Meaning | Whose fault | What to check |
| --- | --- | --- | --- | --- |
| 401 | `unauthorized` | Missing or wrong bridge token | Caller | The `Authorization: Bearer …` header is present; the token in the agent platform's vault matches the current `NEPHELE_TOKEN` secret; you did not rotate one side without the other. Never debug this by pasting the token into a chat. |
| 400 | `invalid_device_id` | The `:id` in a status path is not a plausible device ID | Caller | Copy the ID exactly from `GET /switchbot/devices`. Watch for truncated IDs, stray whitespace, URL-encoding accidents, and using a scene ID or an infrared remote ID where a physical device ID belongs. |
| 404 | `not_found` | No such route | Caller | The path is one of the three read routes plus `/health` (see [README](../README.md#routes)). Commands, scene execution, and webhooks do not exist in v0.1; a 404 for those is the allow-list working. Check for typos and doubled prefixes. |
| 405 | `method_not_allowed` | Real route, wrong method | Caller | Everything in v0.1 is `GET`. If a client or agent is sending `POST`, fix the client; do not go looking for a write route to satisfy it. |
| 503 | `not_configured` | Required secrets are missing, or `NEPHELE_TOKEN` is under 32 characters | Deployment | `SWITCHBOT_TOKEN`, `SWITCHBOT_SECRET`, and `NEPHELE_TOKEN` are all set with `wrangler secret put` on the Worker you are actually calling. Common cause: secrets set before a rename, or on a different Cloudflare account. `pnpm exec wrangler secret list` shows names (never values). |
| 503 | `bridge_disabled` | The kill switch is on | Operator, deliberately | `NEPHELE_DISABLED` is `"true"`. If you turned it on, this is success. If you did not, find out who or what did before turning it off — check `wrangler.jsonc`, the dashboard, and recent deploys. `/health` also returns this, by design. |
| 502 | `vendor_auth_error` | SwitchBot rejected the signed request's authentication | Vendor credentials, or budget | The SwitchBot token/secret in the Worker are current and were pasted without truncation; the secret was not regenerated in the app since; **and you have not exhausted the 10,000 calls/day limit**, which SwitchBot's documentation says also returns an authorization error. A bridge that worked all day and starts failing this way in the evening (UTC) is often the daily limit, not a credential problem. |
| 502 | `vendor_rate_limited` | SwitchBot explicitly rate-limited the request | Caller volume, vendor enforcement | Something is polling too hard. Find the loop before retrying: an agent retrying on error, a scheduled job with a short interval, several consumers sharing one account. Back off; the bridge itself never retries. |
| 502 | `vendor_error` | SwitchBot answered, but with an error — including HTTP 200 with `statusCode` other than 100 | Vendor, or the device | SwitchBot uses `statusCode` 100 for success and other values for problems such as a device not found, a device offline, a hub offline, or device state not synchronized with the server (190 in the official documentation). Check the device and its hub in the SwitchBot app first; if the app cannot see it either, the bridge is reporting reality. |
| 502 | `vendor_server_error` | SwitchBot returned a server-side (5xx) failure | Vendor | Usually transient. Wait and try one request, not a loop. If it persists, check whether the SwitchBot app works; an outage there is your answer. |
| 502 | `vendor_unreachable` | The Worker could not complete the request to SwitchBot at all (network failure, unexpected redirect, unusable response) | Vendor or network | Transient in most cases. The bridge does not follow redirects, so a vendor-side redirect lands here rather than silently sending your signed request somewhere new. Persistent failures are worth an issue report with timestamps in UTC. |
| 504 | `vendor_timeout` | SwitchBot did not answer within 10 seconds | Vendor | The request was abandoned, not retried. For a read, trying again once after a pause is fine. Repeated timeouts usually mean vendor trouble or a device/hub path that is struggling; check the app. |
| 500 | `internal_error` | The Worker itself failed unexpectedly | Bridge | This is a bug until proven otherwise. Note the route, the time in UTC, and whether it reproduces; check [logs](#logs-and-observability); file an issue without any token values or device IDs you consider private. Do not work around a 500 by loosening authentication. |

Two general habits make all of the above easier:

- **Test `/health` first, then authentication, then the vendor.** Each step
  rules out a layer. The sequence in
  [setup.md](setup.md#8-first-live-test-sequence) is a good debugging script,
  not just a first-run ritual.
- **Compare with the SwitchBot app.** If the app shows the same stale or
  missing data, you have a device, hub, or vendor problem wearing a bridge
  costume.

## Token rotation

There are two independent credentials, and they rotate independently. Know
which one you are rotating and why.

### The bridge token (`NEPHELE_TOKEN`)

Rotate it on suspicion of exposure, when someone who had access no longer
should, or simply on a schedule you can keep. Rotation is a hard cutover —
v0.1 accepts one bridge token, so there is a short window where the agent
cannot read. For a personal read-only bridge that window is a feature: no
overlap period in which a leaked token still works.

1. Generate a new token: `openssl rand -hex 32`. Save it in your password
   manager, replacing the old entry only after the cutover works (keep the old
   value until step 4 passes, marked as outgoing).
2. `pnpm exec wrangler secret put NEPHELE_TOKEN` and paste the new value at
   the prompt. The old token stops working as soon as the new version deploys.
3. Update the credential in your agent platform's secure vault, through its
   secure capture flow only.
4. Verify: the old token returns `401 unauthorized`, the new token reads the
   device list, and the agent can do one verified read.
5. Delete the old value from your password manager.

### The SwitchBot token and secret

These are account credentials, issued by SwitchBot, and they grant more than
the bridge uses. Rotate them if the Worker or your password manager was
exposed, or if you ever pasted them somewhere you regret.

1. In the SwitchBot app, go back to Developer Options (Profile → Preferences
   → About → tap App Version 10 times → Developer Options, on V9.0 or later)
   and generate fresh credentials. Follow whatever the app says about the old
   ones; if the app offers a way to invalidate previous credentials, use it,
   and if the behavior is unclear, assume the old secret may still work until
   you have evidence otherwise and treat exposure accordingly.
2. Save the new values in your password manager.
3. `pnpm exec wrangler secret put SWITCHBOT_TOKEN` and
   `pnpm exec wrangler secret put SWITCHBOT_SECRET`, pasting at the prompts.
4. Verify with one device-list read. A `502 vendor_auth_error` here usually
   means a truncated paste or a token/secret pair that do not belong together.

Note what rotation does *not* require: redeploying code, changing
`wrangler.jsonc`, or touching the agent platform (for SwitchBot credentials).
Secrets are deliberately outside configuration as code; see
[ADR 0004](adr/0004-configuration-as-code.md).

## If a token leaks

Order matters: **stop the bridge first, then rotate.** Rotation takes minutes
and careful pasting; the kill switch takes seconds and stops the bleeding
while you think.

1. **Flip the kill switch.** Fastest paths, in rough order:
   - Cloudflare dashboard: your Worker → settings → variables, set
     `NEPHELE_DISABLED` to `true`, and deploy the change. No local checkout
     needed, which matters if the leak involves your laptop.
   - Or from your checkout: set `NEPHELE_DISABLED` to `"true"` in
     `wrangler.jsonc` and run `pnpm exec wrangler deploy`. A one-off
     `wrangler deploy --var NEPHELE_DISABLED:true` also works, but then your
     committed configuration and the deployed state disagree until you
     reconcile them — write down that you did it.
2. **Confirm it is actually off.** `GET /health` should return
   `503 bridge_disabled`, and a read route with the (leaked) token should
   refuse. Do not skip this; a kill switch you have not observed working is a
   hope.
3. **Work out what leaked.** A bridge token in a screenshot is one incident; a
   compromised laptop or Cloudflare account is another, because the SwitchBot
   secret sits behind them. When in doubt, rotate both.
4. **Rotate** the bridge token, and the SwitchBot credentials if they may have
   been exposed, per [Token rotation](#token-rotation). If your Cloudflare
   account itself is in question, secure the account first (password, second
   factor, API tokens, active sessions) — rotating Worker secrets inside an
   account someone else controls accomplishes little.
5. **Reconcile configuration.** Make `wrangler.jsonc` match reality before the
   next deploy, so a routine update does not silently flip the kill switch
   back on or off.
6. **Turn the bridge back on** only after the new token is in the vault and
   the old one is confirmed dead (`401`).

Be clear-eyed about impact while you do this: a leaked bridge token cannot
operate devices in v0.1, but it can read your device list and sensor readings,
which can imply presence and routines. If the token was exposed publicly for
any real length of time, assume it was used.

## Updating Nephele

1. Read the release notes or the diff. This is code that holds your SwitchBot
   secret; "pull and deploy" without reading is a habit to not have. Pay
   special attention to any change in routes, authentication, the upstream
   host, logging, or dependencies. A new runtime dependency in this project
   should surprise you and deserves a reason.
2. `git pull`, `pnpm install`, run the tests.
3. Check `wrangler.jsonc` diffs against your local changes (Worker name, kill
   switch state). Your kill switch state is yours; an update must not change
   it by accident.
4. `pnpm exec wrangler deploy`.
5. Re-run the short smoke test: `/health`, a `401`, the device list. Secrets
   survive deploys; you should not need to re-enter them, and a
   `503 not_configured` after an update means something else changed (name,
   account) and is worth understanding before re-pasting credentials.

**GitHub Actions deployment is optional and not enabled.** Automating deploys
means creating a Cloudflare API token, storing it in CI, and trusting the CI
environment — plus everyone and everything that can influence your workflows —
with the ability to replace the code that holds your SwitchBot secret. For a
personal bridge updated a few times a year, manual deploys from your own
machine are a reasonable default. If you choose CI anyway: scope the
Cloudflare token as narrowly as Cloudflare allows, store it only in the CI
secret store, pin third-party actions, require review on workflow changes, and
remember that the token is now part of your leak-response inventory. See
[ADR 0004](adr/0004-configuration-as-code.md).

## Logs and observability

Nephele is quiet on purpose: no secret values in logs, no request bodies to
log in the first place, and no analytics. When you need to see what the Worker
is doing:

- `pnpm exec wrangler tail` streams live logs from the deployed Worker. Useful
  while reproducing a `500`; remember it shows request metadata, so do not
  paste raw tails into public issues without reading them first.
- The Cloudflare dashboard shows invocation counts and errors for the Worker.
  Invocation volume is your best early warning for a polling loop or a token
  being used by something that is not your agent: a personal read bridge has a
  recognizable, boring traffic pattern, and a sudden change deserves a look.
- Timestamps: reason in UTC when comparing Worker logs, vendor behavior, and
  the daily API limit. Local-time arithmetic across three systems is how
  "it broke at midnight" mysteries are made.

There is no built-in audit log of who read what, because there is one token and
no stored state. If you need that, you have outgrown v0.1's design; see the
non-goals in the [README](../README.md#roadmap).

## Vendor rate limit

SwitchBot's official documentation states a limit of **10,000 OpenAPI calls
per day** for personal use, with an authorization error returned beyond it.
Practical consequences:

- The budget is per SwitchBot account, shared by everything using your
  credentials — this bridge, home automation platforms, scripts you forgot
  about. Nephele makes exactly one upstream call per request and never
  retries, but it cannot see the other consumers.
- 10,000 sounds large until something polls. One status read per minute is
  1,440 calls a day; per 10 seconds is 8,640, for a single device, before the
  agent asks anything interesting. Sensor data does not change fast enough to
  justify that. The [agent skill](../skills/nephele/SKILL.md) instructs the
  agent to cache the device list, read on demand, and never loop.
- Exhaustion can present as `502 vendor_auth_error`, not an obvious
  rate-limit code. Before rotating credentials in a panic, ask what has been
  calling the API today.
- If you hit the limit, the fix is to stop the loop and wait for the budget to
  reset, not to add retries. Retries against a daily cap are just a faster way
  to stay capped.

## Teardown

Removing Nephele completely, in an order that never leaves a live credential
pointing at nothing you control:

1. **Kill switch on** (`NEPHELE_DISABLED` = `"true"`), and confirm `503`. Now
   nothing can read through the bridge while you dismantle it.
2. **Remove the connector** from your agent platform, including the stored
   bridge token in its vault. Confirm the agent no longer offers SwitchBot
   reads.
3. **Delete the Worker** in the Cloudflare dashboard, or with Wrangler from
   your checkout. Deleting the Worker deletes its secrets with it; there is no
   database, KV namespace, or scheduled job to clean up afterward. If you
   created a Cloudflare API token for CI deploys, revoke it now.
4. **Deal with the SwitchBot credentials.** The token and secret still exist
   and still grant full OpenAPI access. If nothing else uses them, regenerate
   or invalidate them in the app's Developer Options if the app provides that,
   and in any case remove them from places you no longer need them. If other
   systems share the credentials, consider whether this is the moment to
   rotate anyway — teardown is a natural rotation point.
5. **Clean your records.** Delete or archive the password manager entries
   (bridge token, Worker URL), remove the local checkout if you are done with
   it, and check shell history and notes for anything you improvised during
   setup.

After teardown, `https://nephele.<your-subdomain>.workers.dev/health` should
no longer answer as Nephele. Verify that, rather than assuming it.
