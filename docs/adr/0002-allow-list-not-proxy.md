# ADR 0002: An allow-list of routes, not a proxy

- Status: Accepted
- Date: 2026-12-20

## Context

The shortest path from "the Worker can sign SwitchBot requests" to a working
bridge is a proxy: take a path (and maybe a method and body) from the caller,
sign it, forward it, return the answer. It is perhaps fifty lines, it supports
every current and future SwitchBot endpoint, and it is the wrong thing to
build.

A signing proxy converts the bridge token into the SwitchBot credentials for
all practical purposes. Whoever holds the token can call any OpenAPI endpoint
the account can call: device commands, scene execution, webhook
configuration, lock-adjacent operations, whatever SwitchBot ships next. The
careful credential separation in [ADR 0001](0001-worker-bridge.md) would
survive in form and die in substance. It also invites the classic proxy
hazards — path injection, unexpected upstream URLs, forwarded query strings
and headers, redirects carrying signed requests to new hosts — each of which
then needs its own defense.

The actual need is much smaller: an agent that can list devices, read one
device's status, and list scenes.

## Decision

Nephele exposes a fixed allow-list and nothing else:

- `GET /health` (unauthenticated, minimal)
- `GET /switchbot/devices`
- `GET /switchbot/devices/:id/status`
- `GET /switchbot/scenes`

After authentication, everything else is `404 not_found` and a wrong method
on a real route is `405 method_not_allowed`. Before authentication, everything
except `GET /health` is `401`, so the route map itself is not public. There is no route listing for unauthenticated
callers, no generic forwarding, and no configuration that adds routes at
runtime. Adding a route is a code change, reviewed and deployed like one.

Supporting rules, all in service of the same idea:

- The upstream is fixed to `https://api.switch-bot.com/v1.1`. It is not an
  environment variable, because a configurable upstream is a proxy wearing a
  smaller hat.
- Query strings from the caller are not forwarded.
- The one caller-supplied path segment, the device ID, is validated for shape
  before use (`400 invalid_device_id` otherwise) and encoded into the upstream
  path; it cannot traverse or inject path segments.
- Upstream requests time out after 10 seconds, do not follow redirects, and
  are never retried automatically.
- Success responses are the vendor JSON unchanged, with `no-store` and
  `nosniff`; errors are mapped to the bridge's own stable codes so callers can
  tell bridge failures from vendor failures. No CORS headers: browsers are not
  a supported caller.

## Consequences

Good:

- The bridge token's value to an attacker is capped at three reads. That is
  still real exposure — device names and sensor telemetry can imply presence —
  but it is categorically different from account control.
- The security review question becomes small and answerable: are these four
  routes, this authentication check, and this signing code correct?
- New SwitchBot endpoints are opt-in by code review, never inherited by
  accident. A vendor feature launch cannot silently widen the bridge.
- Error semantics stay stable and documentable, which matters because the
  primary caller is an agent that needs a playbook, not a human reading raw
  vendor responses.

Bad, accepted:

- Every new capability is a code change and a deploy. That friction is the
  point, but it is still friction, and it will occasionally tempt someone to
  ask for "just a temporary passthrough." The answer recorded here is no.
- The bridge must know a little about vendor shapes (what a device ID looks
  like, that `statusCode` 100 means success) rather than being vendor-blind.
  If SwitchBot changes those, the bridge changes too, deliberately.
- Users who need an endpoint Nephele does not expose must fork or wait. A
  personal, auditable bridge optimizes for the operator who deploys it, not
  for feature coverage.

## Alternatives considered

**Authenticated signing proxy.** Rejected above: it makes the bridge token
equivalent to the account credentials and imports the whole proxy hazard
class for convenience the use case does not need.

**Proxy with a deny-list** (block commands, webhooks, and other dangerous
paths). Deny-lists fail open against the endpoints you forgot, the encodings
you did not normalize, and the features the vendor ships next quarter. For a
component holding broad credentials, the list must enumerate what is allowed.

**Configurable allow-list** (routes in a variable or KV, editable without a
deploy). This moves security-critical surface area into runtime configuration,
where it is harder to review, diff, and test, and where a configuration
mistake has the same effect as a code vulnerability. Routes are code. The one
runtime switch that exists, `NEPHELE_DISABLED`, can only make the bridge do
less.

**GraphQL or a normalized device model.** Normalizing SwitchBot's per-model
status fields into a tidy schema is attractive and premature: v0.1 has not yet
met a live account, and inventing a model before observing real responses
would bake in guesses. Returning vendor JSON unchanged keeps the bridge honest
and puts interpretation in the agent skill, where variance can be described
instead of hidden.
