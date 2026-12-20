# Nephele

A minimal, read-only authentication bridge that lets an AI agent read your
SwitchBot devices through a Cloudflare Worker you deploy and control yourself.

Nephele was a cloud nymph in Greek myth, which is about as much mythology as a
small Worker that signs requests needs.

## Status

**v0.1 was verified against a live SwitchBot account on 2026-12-20.**

The routing, authentication, signing, and error mapping are covered by tests
that never touch the network, and the deployed bridge has now been through a
real account as well. Verified live: `GET /health` returning
`200 {"status":"ok"}`; an unauthenticated read returning `401 unauthorized`;
the authenticated device list, device status, and scenes routes returning
SwitchBot `statusCode` 100; and, after authentication, an unknown route
returning `404` and a wrong method returning `405`.

The scope of that verification matters as much as the date. It was one
account, not every device type or firmware. The device types observed were a
Hub 3 (whose status included `temperature`, `humidity`, `lightLevel`,
`moveDetected`, `onlineStatus`, and `version`), Color Bulbs (status included
`power`, `brightness`, `color`, and `colorTemperature`), and infrared remotes
for an air conditioner and a light, which appear in the device list only and
have no status to read. The scenes list in that account was empty, so the
route is verified but individual scene entries were not observed. The kill
switch was not exercised in that run; it remains covered by tests, and the
drill in the setup guide is still worth doing on your own deployment. Write
access is still not implemented: v0.1 cannot operate devices or run scenes.

Still treat your own first deployment as a test, follow the
[first live test sequence](docs/setup.md#8-first-live-test-sequence), and
please report what you find, especially for device types not listed above. Do
not build anything safety-critical on v0.1.

## The problem

Many agent platforms can hold an API credential for you in a secure vault and
present it when a request is made, without ever revealing the value to the
model, the chat transcript, or the code the agent writes. That is a good
credential model, and it works well for APIs that accept a static value: a
bearer token, an API key header, a basic-auth pair.

SwitchBot's OpenAPI v1.1 is not one of those APIs. Every request must carry a
fresh HMAC-SHA256 signature computed from your open token, a millisecond
timestamp, and a random nonce, keyed by a separate secret. Computing that
signature requires holding the secret itself, in plain form, at request time.

A vault that never reveals a secret cannot compute a signature with it. That
is not a bug in the vault; it is the vault doing its job. But it leaves a gap:
either the secret gets pasted somewhere it should not be (a chat, a script, an
environment file on a laptop), or the API is unreachable from the agent.

Nephele closes the gap by moving the signing step to a place designed to hold
secrets: a single Cloudflare Worker in your own account. The Worker holds the
SwitchBot token and secret as Worker secrets, signs requests itself, and
exposes a deliberately tiny read-only surface protected by one static bearer
token. A static bearer token is exactly what an agent platform's vault *can*
present safely.

## Architecture

```mermaid
flowchart LR
    A["AI agent platform<br/>(holds one bearer token<br/>in its secure vault)"]
    W["Nephele Worker<br/>your Cloudflare account<br/>allow-list + HMAC signing"]
    S["SwitchBot OpenAPI v1.1<br/>api.switch-bot.com"]
    A -- "GET + Authorization: Bearer …" --> W
    W -- "signed request<br/>Authorization / sign / t / nonce" --> S
    S -- "SwitchBot JSON" --> W
    W -- "same JSON, unchanged" --> A
```

In text:

1. The agent platform makes an HTTPS `GET` request to your Worker, presenting
   the bridge token (`NEPHELE_TOKEN`) from its secure vault as a bearer token.
   The model never sees the value.
2. The Worker checks the kill switch, verifies the bearer token, and matches
   the path against a fixed allow-list of three read routes. Anything else is
   rejected. There is no general-purpose proxy here.
3. The Worker signs a request to the fixed upstream
   `https://api.switch-bot.com/v1.1` using the SwitchBot token and secret it
   holds as Worker secrets, with a 10-second timeout, no redirects followed,
   and no retries.
4. On success, the SwitchBot JSON is returned unchanged. On failure, the
   Worker returns a small, stable error shape that tells you whether the
   problem is on the bridge side or the vendor side.

The Worker has zero runtime dependencies, no database, no KV namespace, no
scheduled jobs, and no state between requests. If you delete the Worker,
nothing else is left behind.

## Routes

| Method | Path | Auth | What it does |
| --- | --- | --- | --- |
| `GET` | `/health` | none | `200 {"status":"ok"}`, or `503` with code `bridge_disabled` when the kill switch is on |
| `GET` | `/switchbot/devices` | bearer | List physical devices and virtual infrared remotes |
| `GET` | `/switchbot/devices/:id/status` | bearer | Current status of one physical device |
| `GET` | `/switchbot/scenes` | bearer | List manual scenes (listing only; v0.1 cannot run them) |

That is the entire surface. Query strings are not forwarded upstream.
Unauthenticated callers learn no route map: everything except `GET /health`
answers `401` without a valid token, so `404` and `405` only exist after
authentication. `/health` answers `200` even before secrets are set — it says
the Worker is up, and nothing else; the read routes answer
`503 not_configured` until all three secrets exist and `NEPHELE_TOKEN` is at
least 32 characters.
Successful responses are the SwitchBot JSON unchanged, sent with
`Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. There are no
CORS headers, on purpose: this bridge is for an agent platform, not for a web
page.

Errors are JSON in one shape:

```json
{ "error": { "code": "vendor_timeout", "message": "..." } }
```

Vendor failures may add `vendorStatus`, `vendorStatusCode`, and a
length-capped `vendorMessage` inside the error object; the vendor body itself
is never passed through.

Rule of thumb: **4xx, 500, and 503 mean the bridge or your request; 502 and
504 mean the vendor side.** The full table, with what to check for each code,
is in [docs/operations.md](docs/operations.md#troubleshooting-by-error-code).

## Security model

Read this section before deploying. It is short because the design is small,
not because the trade-offs are absent.

**What the Worker holds.** Three secrets, set with `wrangler secret put` and
never committed: `SWITCHBOT_TOKEN` and `SWITCHBOT_SECRET` (from the SwitchBot
app) and `NEPHELE_TOKEN` (a random bridge token you generate). One plain
variable, `NEPHELE_DISABLED`, acts as a kill switch when set to `"true"`.

**What a leaked bridge token costs.** The bridge token is a static bearer
token, so it can be replayed by anyone who obtains it, from anywhere, until
you rotate it or flip the kill switch. v0.1 is read-only, so a leak does not
let anyone operate your devices — but "read-only" is not "harmless." A leaked
token exposes your device list (names included, and people name devices after
rooms) and ongoing sensor readings. Temperature, humidity, motion, contact,
and light readings over time can imply whether someone is home and roughly
when the home is active. Treat the bridge token as a house key to your
telemetry: generate it with real entropy, store it in a password manager and
the agent platform's vault, and nowhere else.

**What the design does about that.**

- *Allow-list, not proxy.* Three read routes exist. Commands, scene execution,
  webhooks, and every other SwitchBot endpoint are unreachable through the
  bridge, token or no token. See
  [ADR 0002](docs/adr/0002-allow-list-not-proxy.md).
- *Read-only first.* Write access, if it ever ships, arrives behind separate
  role tokens and typed, validated parameters — never as a pass-through for
  arbitrary JSON. See
  [ADR 0003](docs/adr/0003-read-only-first.md).
- *Kill switch.* Setting `NEPHELE_DISABLED` to `"true"` stops the bridge,
  including `/health` returning `503`. The leak-response order is kill switch
  first, rotation second; see
  [docs/operations.md](docs/operations.md#if-a-token-leaks).
- *Fixed upstream.* The Worker talks to `https://api.switch-bot.com/v1.1` and
  nowhere else. The upstream host is not configurable, redirects are not
  followed, and requests time out after 10 seconds with no retries.
- *Small blast radius by construction.* Zero runtime dependencies, no stored
  state, no logging of secret values, no CORS, no route listing for
  unauthenticated callers beyond `/health`.

**What it does not do.** There is no per-request signature on the agent side
(the vault constraint above is the whole reason this project exists), no IP
allow-listing, no rate limiting inside the Worker, and no anomaly detection.
Cloudflare account-level protections and a high-entropy token are doing that
work. If that is not enough for your threat model, do not deploy this; run a
home server instead, as discussed in
[ADR 0001](docs/adr/0001-worker-bridge.md).

**Vendor limits.** SwitchBot's official API documentation limits the OpenAPI
to personal use and to 10,000 calls per day, and notes that going over the
limit returns an authorization error. A bridge does not change those terms.
Nephele makes one upstream call per request and never retries, but an agent
that polls in a loop can still burn a day's budget. The bundled
[agent skill](skills/nephele/SKILL.md) tells the agent not to.

## Quickstart

The full guide, with the safe way to handle each secret, is
[docs/setup.md](docs/setup.md). The short version:

1. Get your SwitchBot open token and secret from the app (version V9.0 or
   later: Profile → Preferences → About → tap App Version 10 times →
   Developer Options → Get Token).
2. Clone this repository and install dependencies with pnpm.
3. Log in to Cloudflare with `wrangler login`.
4. Generate a bridge token with `openssl rand -hex 32` and save it in your
   password manager.
5. Set the three secrets with `wrangler secret put`, typing each value at the
   interactive prompt so it never lands in shell history.
6. Deploy with `wrangler deploy`. Your Worker appears at a URL like
   `https://nephele.<your-subdomain>.workers.dev`.
7. Smoke-test `/health`, an unauthenticated request (expect `401`), the device
   list, one device status, and the kill switch.
8. Register the Worker URL and bridge token in your agent platform as a custom
   connector, with the token entered only into its secure vault.

Personal read traffic to a Worker like this is small; check Cloudflare's
current Workers pricing and limits rather than trusting any number printed in
a README, including this one.

## Documentation

- [docs/setup.md](docs/setup.md) — end-to-end setup, smoke tests, connector
  registration, and the first live test sequence.
- [docs/operations.md](docs/operations.md) — error-code troubleshooting, token
  rotation, leak response, updates, logs, rate limits, and teardown.
- [docs/adr/](docs/adr/README.md) — the decisions behind the design, in four
  short records.
- [skills/nephele/SKILL.md](skills/nephele/SKILL.md) — an agent skill: when to
  use the bridge, response shapes, safety rules, and what to tell the user for
  each error.
- [skills/nephele/connector-template.md](skills/nephele/connector-template.md)
  — a fill-in connector document for your agent platform.

## Roadmap

Deliberately short, and in order. Verifying v0.1 against a live account was
the first item; that is done (see [Status](#status) for the date and scope),
and everything below is still a plan, not a promise.

1. **Write access, typed.** Device commands and scene execution behind a
   separate write token, a fail-closed allow-list of specific devices and
   commands, and per-command parameter schemas with validated ranges. No
   arbitrary JSON pass-through, no wildcards, request body limits. The design
   constraints are recorded now, in
   [ADR 0003](docs/adr/0003-read-only-first.md), so the easy version never
   ships by accident.
2. **Maybe, later:** additional read routes if a concrete need appears, and
   only as explicit allow-list entries.

Non-goals: a general SwitchBot proxy, multi-account or multi-user support,
webhook ingestion, a dashboard, and commercial or large-scale use (SwitchBot's
OpenAPI terms limit it to personal use in any case).

## Credit

The design was informed by studying
[reinforce-lab/muse-auth-bridge](https://github.com/reinforce-lab/muse-auth-bridge)
(MIT), an earlier authentication bridge for the same credential-model problem.
Nephele is an independent, narrower implementation — SwitchBot only, read-only
first, no stored state — written from scratch, but the problem framing and
several defensive ideas (allow-listing, a kill switch, vendor error mapping)
owe that project a clear acknowledgment. See also
[ADR 0001](docs/adr/0001-worker-bridge.md).

SwitchBot API behavior described here follows the official documentation at
[OpenWonderLabs/SwitchBotAPI](https://github.com/OpenWonderLabs/SwitchBotAPI).

## Unofficial project

Nephele is an unofficial, personal project. It is not affiliated with,
endorsed by, or supported by SwitchBot, Cloudflare, or Meta. SwitchBot,
Cloudflare, Workers, Wrangler, Muse, and any other product names are
trademarks of their respective owners. You deploy this in your own accounts,
under those services' terms, at your own risk.

## License

MIT. See [LICENSE](LICENSE).
