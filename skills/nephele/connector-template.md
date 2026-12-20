# Connector templates: Nephele (SwitchBot read, and optional write)

Copy this file into wherever your agent platform keeps custom connector
documents, replace the bracketed placeholders, and delete this introduction
and any notes in italics. What remains is the document the agent reads before
calling your bridge.

Two rules while filling it in:

1. **The base URL goes in the document; the token never does.** The bridge
   token belongs only in the platform's secure vault, entered through its
   secure credential flow. If your platform's connector format seems to want a
   token value in a file, you are looking at the wrong field — find the vault
   reference or credential binding instead, or stop and reconsider the
   platform.
2. **Keep the boundaries explicit.** Agents behave better when the document
   says what does not exist, not only what does. Reads and writes are
   separate connectors with separate tokens; never merge them into one
   document with two credentials, and skip the write template entirely if
   the deployment has no write configuration.

---

# Nephele — SwitchBot read bridge

Read-only access to the user's SwitchBot devices through Nephele, a
self-deployed Cloudflare Worker that holds the SwitchBot credentials and signs
SwitchBot OpenAPI v1.1 requests itself. This connector cannot control devices,
run scenes, or configure webhooks: its token is refused on the command route,
and the others do not exist in the bridge at all.

Behavior rules, response shapes, budget limits, and the error playbook are in
the Nephele agent skill (`skills/nephele/SKILL.md` in the Nephele repository).
Read that skill before first use. This document is the deployment-specific
half: where the bridge is and how it authenticates.

## Base URL

`https://nephele.<your-subdomain>.workers.dev`

*Replace with the real Worker URL from `wrangler deploy`. No trailing path,
no token in the URL, ever — URLs get logged.*

## Authentication

- Type: bearer token.
- Header: `Authorization: Bearer <token>`, presented by the platform from its
  secure vault.
- Credential reference: `<name or ID of the vault entry, if your platform uses one>`
- The token value is not in this document, not in chat, and not available to
  the agent. If authentication fails with `401 unauthorized`, the stored
  credential and the Worker are out of sync; the user fixes that in the vault
  and Wrangler per `docs/operations.md`. Never ask the user for the token.

## Routes

All routes are `GET`. Query strings are ignored by the bridge.

| Route | Auth | Description |
| --- | --- | --- |
| `/health` | none | `200 {"status":"ok"}`; `503 bridge_disabled` when the kill switch is on |
| `/switchbot/devices` | bearer | `body.deviceList` (physical) and `body.infraredRemoteList` (virtual infrared remotes) |
| `/switchbot/devices/:id/status` | bearer | Status of one physical device; fields vary by model |
| `/switchbot/scenes` | bearer | `body` array of `sceneId` / `sceneName`; listing only |

Success responses are SwitchBot's JSON unchanged
(`{"statusCode":100,"body":...,"message":"success"}`). Errors are
`{"error":{"code":"...","message":"..."}}`. Rule of thumb: 4xx, 500, and 503
are the bridge or the request; 502 and 504 are the vendor side. Full playbook
in the skill.

## Limits and etiquette

- SwitchBot allows 10,000 OpenAPI calls per day per account, shared across
  everything using the user's credentials; exceeding it returns an
  authorization error. Read on demand, cache the device list within a
  conversation, never poll in a loop, never blindly retry.
- Status is for physical devices only. Infrared remotes have no state
  feedback; never claim to know an infrared-controlled appliance's state.
- Status reflects SwitchBot's cloud copy, which can lag the hardware. Say so
  when a reading looks stale.
- Device names and sensor readings are the user's private home data. Use them
  for the task; do not copy them into unrelated services or public text.

## Deployment notes

*Optional, and only what helps the agent: for example, which rooms have
meters, a device that is known to be offline, or a standing instruction about
which device "the thermometer" means. Keep it factual and current, or delete
the section. Do not record secrets, and think twice before recording device
IDs — names resolve through the device list, and IDs in documents have a way
of traveling.*

- Deployed: `<YYYY-MM-DD>`
- Nephele version: `<for example v0.1>`
- Notes: `<none, or the useful minimum>`

## Troubleshooting pointers

- Setup and smoke tests: `docs/setup.md` in the Nephele repository.
- Error codes, rotation, leak response, teardown: `docs/operations.md`.
- Kill switch: `NEPHELE_DISABLED` set to `"true"` stops the bridge entirely.
  If you see `503 bridge_disabled`, stop and ask the user; do not work around
  it.

---

# Nephele write — SwitchBot allow-listed commands

*Only for a deployment where the operator configured write access. Register
this as a second connector, holding only the write token.*

Command access to an allow-listed few of the user's SwitchBot devices through
the same Nephele Worker. This connector reads nothing: its token is refused
on every read route, and status checks belong to the read connector. The
operator's allow-list decides which (device, command) pairs and which
learned-remote buttons exist; scenes, `toggle`, locks, and every other device
class do not exist here. Confirmation rules, command shapes, and the error
playbook are in the Nephele agent skill; read it before first use.

## Base URL

`https://nephele.<your-subdomain>.workers.dev`

## Authentication

- Type: bearer token, the write token only.
- Header: `Authorization: Bearer <token>`, presented by the platform from its
  secure vault.
- Credential reference: `<name or ID of the vault entry, if your platform uses one>`
- Never ask the user for the token. `403 insufficient_role` means the wrong
  connector was used; `503 write_not_configured` or `write_disabled` means
  the deployment is not accepting commands, and the answer is to stop and say
  so.

## Route

| Route | Auth | Description |
| --- | --- | --- |
| `POST /switchbot/devices/:id/commands` | write token | One typed command, JSON only, 1 KiB at most |

Success is `{"sent":true,"deviceId":...,"command":...,"vendorStatusCode":100}`
— sent and accepted by the vendor, not proof a device acted. Verify a bulb
through the read connector's status; infrared cannot be verified, so say
"sent." `504 command_outcome_unknown` may have executed: never resend it
blindly.

## Limits and etiquette

- A clear instruction needs no confirmation; an ambiguous one — which device,
  what temperature or mode, an inferred rather than requested action — is
  confirmed first, with the exact command stated.
- `setAll` sends an air conditioner's whole state and switches it on. Never
  guess a field the user did not state.
- A `403 command_not_allowed` is the operator's boundary. Do not probe.
- Commands and verifying reads spend the same 10,000 calls a day as everything
  else on the account. One command, one decision; no loops, no blind retries.
