# ADR 0003: Read-only first, and the constraints on write access

- Status: Accepted
- Date: 2026-12-20

## Context

Reading a home and operating a home are different risk categories. A leaked
read token exposes telemetry, which is a real privacy harm. A leaked or
misused write path can unlock, open, heat, cool, and switch physical devices,
can be driven by a confused agent as easily as by an attacker, and interacts
with devices whose state the API cannot always confirm — infrared remotes, in
particular, accept commands with no state feedback at all.

There is also an epistemic problem: v0.1 has not been verified against a live
SwitchBot account. Shipping write access in the same release that first meets
reality would mean debugging signing, error mapping, and device commands
simultaneously, with physical side effects as the error signal.

At the same time, "read-only forever" is not the honest plan. Write access is
the obvious next request, and the dangerous version of it is easy to build by
accident: accept a command name and an arbitrary JSON parameter object, check
the command against a list, and forward. That design looks allow-listed while
leaving the actual operating range — temperatures, positions, modes, key
material, whatever a parameter can express — completely unvalidated. This ADR
exists to close that door before anyone walks through it, including us.

## Decision

**v0.1 is read-only.** No commands, no scene execution, no webhooks, no write
token, no disabled-but-present write code waiting for a flag.

Any future write access must satisfy all of the following, or supersede this
ADR explicitly with reasoning:

1. **Separate role tokens.** Write access uses a different token from read
   access, generated separately, stored separately, and revocable separately.
   A deployment that never sets the write token has no write surface at all.
   Tokens for different roles must never be the same value, and the code should
   treat duplicate role tokens as a configuration error rather than silently
   granting the broader role.
2. **Fail-closed allow-list.** Writes are permitted only for specific
   (device, command) pairs the operator has explicitly listed. An empty or
   missing list denies everything. Scenes, if supported, are listed by
   individual scene ID. **No wildcards** — not for devices, not for commands,
   not for scenes. A wildcard is a proxy that has learned to fill in forms.
3. **Typed, validated parameters, never arbitrary JSON.** Each supported
   command gets a schema in code: known fields only, correct types, and
   validated ranges (a target temperature is a number in a sane interval, a
   curtain position is an integer from 0 to 100). Unknown fields are rejected,
   not forwarded. The upstream request body is constructed by the bridge from
   validated values; caller JSON is never passed through.
4. **Body limits and strict parsing.** Write requests have a small maximum
   body size, must be valid JSON of the expected shape, and fail with a bridge
   error code — not a vendor call — when they are not.
5. **No automatic retries of commands, ever.** A timed-out command may or may
   not have executed. The bridge reports the ambiguity; it does not resend.
   The agent skill must say the same to the agent: read status afterward where
   the device supports it, and ask the human when it does not.
6. **The kill switch covers writes first.** `NEPHELE_DISABLED` stops
   everything, and if a write-only disable ever exists, it must be at least as
   easy to flip as the global one.
7. **Sensitive device classes get explicit thought, not default inclusion.**
   Locks and similar devices are not just another command schema. Supporting
   them requires its own decision, and "we do not support locks" is an
   acceptable permanent answer.

## Consequences

Good:

- v0.1 can be verified against a live account with no physical side effects,
  and its leak impact is bounded and describable in one paragraph.
- The write design constraints are recorded while everyone is calm, rather
  than negotiated later under feature pressure.
- Operators who only ever want reads are never asked to trust dormant write
  code; the safest write implementation in v0.1 is its absence.

Bad, accepted:

- The most-requested feature is not in v0.1, and when it arrives it will be
  more work than a passthrough would have been: a schema per command, an
  allow-list format, role handling, and tests for the refusal paths, which are
  the paths that matter.
- Typed schemas lag the vendor. New devices and commands work only after
  someone writes and reviews their schema. That is the intended trade.
- A strict allow-list is operational friction: adding a device to the agent's
  control means editing configuration and redeploying. For physical devices,
  a deliberate step is a feature.

## Alternatives considered

**Read and write together in v0.1.** Rejected: unverified signing plus
physical side effects plus a brand-new error model is too many unknowns in one
release.

**Command allow-list with pass-through parameters.** The specific failure this
ADR is written against. Command names are not the risk boundary; parameters
are where the operating range lives. Allowing `setAll` or a position command
by name while forwarding arbitrary JSON is allow-listing as theater.

**One token, scopes in configuration.** A single token that configuration
promotes to write access means every read deployment is one configuration
mistake from a write deployment, and a leaked read token's impact depends on
config state. Separate tokens make the boundary cryptographic rather than
administrative.

**Confirmation flows inside the bridge** (the Worker asks the human to approve
each command). Attractive, but the Worker has no channel to the human, no
state, and no identity model; building one turns a small bridge into a
product. Confirmation belongs in the agent platform, which has the
conversation. The bridge's job is to make the set of possible commands small
and explicit; the agent's job is to ask before using them.
