# ADR 0005: Write access for a closed set of devices, under a separate token

- Status: Accepted
- Date: 2026-12-20

## Context

ADR 0003 shipped v0.1 read-only and wrote down seven constraints on any future
write access. v0.1 has since been verified against a live account, so the
epistemic problem that motivated the delay — debugging signing and device
commands simultaneously, with physical side effects as the error signal — is
gone for the read path. This record is the write design answering those seven
constraints one by one.

Two facts from the vendor's official documentation shape everything below.
First, the same token and endpoint that switch a bulb also reach locks,
garage doors, and keypad passcodes; the boundary has to be in this bridge,
because the vendor does not draw one. Second, the vendor's success answer
(`statusCode` 100) promises acceptance, not physical action, and infrared
devices have no state feedback at all. A bridge that reports "done" would be
inventing knowledge.

The documentation also has holes that only hardware can fill: no example says
whether brightness and color-temperature parameters are JSON numbers or
strings, no range is given for an air conditioner's temperature, and some
learned-remote types are not documented at all. Those unknowns are named in
the code and the README rather than papered over.

## Decision

**Scope: only device classes the maintainer can verify against live
hardware.** A color bulb with absolute commands (`turnOn`, `turnOff`,
`setBrightness`, `setColor`, `setColorTemperature` — no `toggle`, whose
effect depends on state nobody may know), an infrared air conditioner
(`setAll` with the power field fixed on by the bridge, plus `turnOff`; a bare
`turnOn` would restore whatever state came last, so it is not offered), and
named buttons on a learned infrared remote. Scene execution is excluded: a
scene is an indirect path to whatever the app put in it, including devices
this bridge refuses directly, and a device allow-list cannot bound it. Plugs,
bots, and curtains wait until someone can verify them. Locks, keypads, and
garage doors are a permanent no (constraint 7) — "we do not support locks"
is the answer, not a backlog item.

Against ADR 0003's constraints, in order:

1. **Separate role tokens, and the roles do not nest.** `NEPHELE_WRITE_TOKEN`
   is generated, stored, and revoked separately, and it is write-only: it
   reads nothing. A superset token would mean every routine read is made with
   a credential that can also operate the home. Both tokens are compared in
   constant time on every request, so timing does not say which matched, or
   whether a write token exists. Duplicate or too-short write tokens never
   open writes. One wording deviation from ADR 0003, taken knowingly: an
   authenticated caller asking for the command route in a deployment with no
   write configuration gets `503 write_not_configured`, not a pretended 404.
   The surface does not exist as a function — nothing can be commanded — but
   the code is public, the caller is already authenticated, and a diagnosable
   answer beats theater.
2. **Fail-closed allow-list.** Specific (device, command) pairs, and for a
   learned remote, specific buttons by name. No wildcards. An empty list
   denies everything; a missing or malformed one disables writes entirely
   while reads continue. Parsing is all-or-nothing: an unknown type, field,
   or command, a command the declared type does not have, or a duplicated id
   makes the whole list unusable rather than partly effective. An unlisted
   device and an unlisted command get the identical response, so the route
   cannot be used to inventory a home. The operator declares each device's
   type; the bridge does not ask the vendor first, which would spend a call,
   open a gap between answer and command, and still trust a type string.
3. **Typed, validated parameters.** One route, a discriminated union of
   commands, known fields only, integers in range. Ranges are the vendor's
   where documented; where it documents none, the bridge chooses
   conservatively (whole degrees, 16 to 30 C, for an air conditioner). Modes
   and fan speeds are names, never the vendor's numeric codes. The upstream
   body is constructed by the bridge; caller JSON is never forwarded.
4. **Body limits.** JSON only, 1 KiB at most, counted in bytes rather than
   trusted from a header, and every refusal is a bridge error code with no
   vendor call.
5. **No automatic retries, ever.** A command is sent exactly once. A timeout
   or a dropped connection is `command_outcome_unknown`: the bridge cannot
   tell an unexecuted command from one whose answer was lost, so it says so.
   Success is worded as sent — `{"sent": true, ...}` — never as effective.
   The agent skill carries the same rules: verify by status where a status
   exists, ask the human where one does not, never resend an ambiguous
   command.
6. **Kill switches.** The global switch still stops everything first.
   `NEPHELE_WRITE_DISABLED` stops commands alone, flipped the same way,
   because stopping operation while keeping telemetry is a real operation.
7. **Sensitive classes.** Excluded above, permanently for locks and their
   kin, until verifiable for the rest.

**The allow-list lives in a Worker secret, and that is a compromise.** ADR
0004 puts configuration in code, but device ids are account-specific and this
repository is public; committing them would publish an inventory of someone's
home. The alternatives were worse: local variable overrides make the public
template and the real deployment diverge, with an accidental commit as the
failure mode; a KV namespace introduces state this bridge has never had, for
one small document; a dashboard variable silently reverts on the next deploy.
A secret (`NEPHELE_WRITE_ALLOWLIST`, JSON) keeps the bridge stateless,
survives deploys, and never appears in a log or a repository. What it costs
is the diff: nobody can review a change to the list in a pull request. The
mitigations are that the name and shape are documented in `wrangler.jsonc`
and the setup guide, the value belongs in the operator's password manager
where its history is kept, and the parser refuses anything it does not
exactly understand.

**Smaller decisions.** One structured log line per parsed command — device,
command name, result; no token, no parameters — because operating a home
with no record is its own carelessness, and reads stay silent. No rate
limiting inside the Worker: honest counters need state, and a per-isolate
counter is theater; token entropy, the vendor's daily limit, and Cloudflare's
own protections do this work, and a rate-limiting binding can get its own
record if the need becomes real. No confirmation flow in the bridge, for the
reasons ADR 0003 gave; confirmation lives in the agent skill, where the
conversation is. A write configuration mistake disables writes only — reads
are the telemetry that says what is going on, and a typo should not cost
them. Agent platforms that hold one credential per connector need a second
connector for the write token; that is a feature of the boundary, not a
workaround, and the read client's types gain no write variants.

## Consequences

Good:

- The set of things a leaked write token can do is small, explicit, and
  describable: the listed commands on the listed devices, nothing read,
  nothing else in the account, and two kill switches in front of it.
- A deployment that never sets the write secrets keeps exactly the v0.1
  risk profile; the write code is present but unreachable, and the tests
  assert that.
- Ambiguity is a first-class answer. An agent is told a command's outcome is
  unknown instead of being handed a success it would repeat to the human.

Bad, accepted:

- The allow-list has no reviewable diff, as discussed above.
- Typed schemas lag the vendor, and the verifiable-only rule lags further:
  common devices are missing until someone with the hardware does the work.
- Two vendor details ship as documented unknowns (parameter types, learned
  remotes the vendor does not document). v0.2 is not called verified until
  live hardware settles them, and a fix may be needed in the open.
- Infrared commands remain unverifiable by construction. The bridge can say
  "sent"; only a person in the room, or a sensor that notices, can say more.

## Alternatives considered

**Scene execution by individual scene id.** Defensible under ADR 0003, and
still rejected for v0.2: a scene's contents can change in the app after the
id was allow-listed, so the reviewed thing and the executed thing drift
apart silently. Revisit only with a concrete need.

**Shipping unverified device classes** (plugs, bots, curtains) because the
schemas look easy. Rejected: the honest verification scope is this project's
main claim, and an unverified command schema is exactly where a vendor's
undocumented parameter form bites.

**A write token that also reads.** Rejected above; convenience is not worth
making the everyday credential the dangerous one.

**Asking the vendor for a device's type before commanding it.** Rejected:
an extra call against a daily quota, a race between the answer and the
command, and trust in a type string the operator's declaration already
states more deliberately.

**In-Worker rate limiting.** Rejected for now, as above. If it arrives, it
arrives as a Cloudflare binding in configuration as code, with its own
record.
