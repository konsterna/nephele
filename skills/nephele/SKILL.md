---
name: nephele
description: Read the user's SwitchBot devices through their self-deployed Nephele bridge (a read-only Cloudflare Worker): list devices and scenes, read one device's status such as temperature, humidity, motion, contact, battery, or curtain position. Use when the user asks about their home's SwitchBot devices or sensor readings. Read-only; cannot control devices.
---

# Nephele: reading SwitchBot devices

Nephele is a small bridge the user deployed in their own Cloudflare account.
It holds their SwitchBot credentials, signs SwitchBot OpenAPI v1.1 requests
itself, and exposes three read routes behind one bearer token. Your platform
holds that token in its secure vault and presents it for you; you never see
it, and you never need to.

Project documentation, if you need the long version: the repository README,
`docs/setup.md`, and `docs/operations.md`. The connector document for this
deployment (base URL, route list) is based on
[connector-template.md](connector-template.md).

## When to use this

Use Nephele when the user asks about their own SwitchBot devices or the
readings those devices produce, for example:

- "What's the temperature and humidity at home?"
- "Which SwitchBot devices do I have?"
- "Is the curtain open?" / "Did the motion sensor see anything?"
- "Which scenes have I set up?"
- "Check the sensor before you recommend whether to run the dehumidifier."

Do not use it for:

- **Controlling anything.** v0.1 is read-only. There is no command route, no
  scene execution, and no webhook setup. If the user asks you to turn
  something on, say plainly that the bridge is read-only and offer the reading
  or the instructions instead. Do not probe for undocumented routes; a 404 is
  the allow-list working, not a puzzle.
- Weather, other people's homes, or devices that are not the user's SwitchBot
  devices.
- Continuous monitoring by polling. See the budget rules below.

## Routes

All routes are `GET`. Read routes require the bearer token, which the platform
presents from its vault. Query strings are ignored by the bridge; do not
invent parameters.

| Route | Returns |
| --- | --- |
| `GET /health` | `{"status":"ok"}`, or `503 bridge_disabled` when the kill switch is on. No auth. |
| `GET /switchbot/devices` | Physical devices and virtual infrared remotes |
| `GET /switchbot/devices/:id/status` | Current status of one physical device |
| `GET /switchbot/scenes` | Manual scenes, ID and name only |

Successful read responses are SwitchBot's JSON unchanged. That means the
envelope is SwitchBot's:

```json
{ "statusCode": 100, "body": { }, "message": "success" }
```

`statusCode` 100 is success. The bridge converts vendor failures — including
HTTP 200 responses whose `statusCode` is not 100 — into its own error shape,
so a response you receive as success can be trusted to be one, and errors
always look like this:

```json
{ "error": { "code": "vendor_timeout", "message": "..." } }
```

## Response shapes

Field names below follow SwitchBot's official API documentation
(OpenWonderLabs/SwitchBotAPI). **Status fields vary by device model and
firmware.** Treat every device-specific field as possibly absent, report what
is actually present, and never fill a missing field with a plausible value.
IDs in the examples are fake placeholders.

### Device list

`body` contains two arrays:

- `deviceList` — physical devices. Typical fields: `deviceId`, `deviceName`,
  `deviceType`, `enableCloudService`, `hubDeviceId`. Some types add their own
  fields.
- `infraredRemoteList` — virtual infrared remotes created in the app. Typical
  fields: `deviceId`, `deviceName`, `remoteType`, `hubDeviceId`.

```json
{
  "statusCode": 100,
  "body": {
    "deviceList": [
      {
        "deviceId": "000000000000",
        "deviceName": "Living Room Meter",
        "deviceType": "Meter",
        "enableCloudService": true,
        "hubDeviceId": "111111111111"
      }
    ],
    "infraredRemoteList": [
      {
        "deviceId": "02-000000000000-00",
        "deviceName": "Living Room TV",
        "remoteType": "TV",
        "hubDeviceId": "111111111111"
      }
    ]
  },
  "message": "success"
}
```

A device the user expects but that is missing here is often a Bluetooth device
without Cloud Services enabled in the SwitchBot app. Suggest checking that
before suspecting the bridge.

### Device status

`body` always identifies the device (`deviceId`, `deviceType`, usually
`hubDeviceId`) and then carries whatever that model reports. Examples from the
official documentation, with fake IDs:

A meter:

```json
{
  "statusCode": 100,
  "body": {
    "deviceId": "000000000000",
    "deviceType": "Meter",
    "hubDeviceId": "111111111111",
    "humidity": 48,
    "temperature": 21.5
  },
  "message": "success"
}
```

A curtain:

```json
{
  "statusCode": 100,
  "body": {
    "deviceId": "222222222222",
    "deviceType": "Curtain",
    "hubDeviceId": "111111111111",
    "calibrate": true,
    "group": false,
    "moving": false,
    "slidePosition": 0
  },
  "message": "success"
}
```

Other models report other things — power state, battery level, motion or
contact state, light level, lock state, position values, and so on — under
model-specific field names. Two shapes observed from a live account on
2026-12-20: a Hub 3 status included `temperature`, `humidity`, `lightLevel`,
`moveDetected`, `onlineStatus`, and `version`, so a Hub 3 can answer room
temperature and humidity questions even without a separate meter; a Color
Bulb status included `power`, `brightness`, `color`, and `colorTemperature`.
Treat these as observed examples, not guarantees for other firmware. Read the
fields that are present, name the units only when you are sure of them
(SwitchBot meters report temperature in degrees
Celsius and humidity as a percentage), and if a field's meaning is genuinely
unclear, say so rather than guessing. When precision matters, the per-device
documentation in the official SwitchBot API repository is the authority.

Freshness caveat: status is what SwitchBot's cloud last heard from the device,
not a live probe of the hardware. A battery sensor that reports periodically,
or a hub that has been offline, can yield values that are correct but old. If
a reading looks stale or contradicts the user, say that the cloud copy may lag
and suggest comparing with the SwitchBot app.

### Scenes

`body` is an array of `sceneId` / `sceneName` pairs, possibly empty:

```json
{
  "statusCode": 100,
  "body": [
    { "sceneId": "T02-00000000000000", "sceneName": "Movie Night" }
  ],
  "message": "success"
}
```

The example above follows the official documentation; the live verification
on 2026-12-20 saw an empty scenes list, so scene entries themselves have not
been observed through the bridge yet. Report whatever fields are actually
present. Listing is all v0.1 does. You cannot run a scene, and the list does
not tell you what a scene does — do not infer a scene's actions from its name and
present the inference as fact.

## Safety and budget rules

- **Infrared remotes have no state.** A virtual infrared remote is a way to
  *send* signals; the appliance never reports back. Status is for physical
  devices in `deviceList`. Do not request status for `infraredRemoteList`
  entries, and never claim to know whether a TV or air conditioner controlled
  by infrared is currently on. At most, you know what was last sent, and in
  v0.1 you do not even know that.
- **The daily budget is real.** SwitchBot limits the OpenAPI to 10,000 calls
  per day per account, shared with everything else using the user's
  credentials, and exceeding it returns an authorization error. Read on
  demand. Cache the device list within a conversation instead of re-fetching
  it to resolve every name; device inventories change rarely. Fetch status
  only for the devices the question needs, not the whole house by reflex.
- **Never poll in a loop, and never blindly retry.** One read per minute is
  1,440 calls a day for one device. If the user wants ongoing monitoring,
  discuss an explicit, modest schedule and its daily cost first; do not start
  an open-ended loop because a task sounded continuous. On error, follow the
  playbook below — most errors do not improve with immediate repetition, and
  retries against a rate limit or daily cap make things worse.
- **Resolve names carefully.** Users name devices after rooms, and names can
  be similar or duplicated. If "the meter" matches two devices, ask which one,
  or report both labeled by their exact `deviceName`. Never silently pick one
  and present its reading as the answer.
- **Telemetry is private.** Device names, presence-adjacent readings, and
  routines inferred from sensors are the user's home data. Use them for the
  task at hand; do not volunteer them into unrelated documents, messages, or
  services, and do not build presence profiles the user did not ask for.
- **Report readings, not conclusions you cannot support.** "The living room
  meter reports 21.5 °C and 48% humidity" is a reading. "Your home is
  comfortable and nobody is there" is two inferences wearing a reading's
  clothes. Label inferences as inferences.

### If a future version adds write access

v0.1 cannot write, but the rules are decided now so they are not improvised
later. If you ever find yourself with a Nephele deployment that supports
commands:

- Confirm with the user before operating a physical device, unless they have
  given a standing instruction that clearly covers the action.
- After a command, read the device's status to verify the result where the
  device supports status. For infrared devices there is no verification; say
  the command was sent, not that it worked.
- **Never resend a timed-out or ambiguous command.** It may have executed.
  Report the ambiguity, check status if possible, and let the user decide.
- A command refused by the bridge's allow-list is the operator's boundary, not
  an obstacle to route around.

## Error playbook

Rule of thumb: **4xx, 500, and 503 are the bridge or the request; 502 and 504
are the vendor side.** Tell the user what happened in those terms, what it
means, and the one useful next step. Do not dump raw JSON at them unless they
ask, and do not retry first and explain later.

| Code | What to tell the user | What you do |
| --- | --- | --- |
| `unauthorized` (401) | The bridge rejected the stored token. The token in the vault and the Worker's token may be out of sync, for example after a rotation. | Stop. Do not ask for the token. Point them to the rotation steps in `docs/operations.md`; the fix happens in the vault and Wrangler, not in chat. |
| `invalid_device_id` (400) | That device ID is not shaped like one the bridge accepts. | Re-resolve the ID from the device list. If it came from the list unchanged, report the mismatch plainly; it may be a bridge bug worth an issue. |
| `not_found` (404) | That route does not exist; the bridge exposes only the three reads. | Check your own path first. If the user wanted a capability v0.1 lacks, say so instead of probing. |
| `method_not_allowed` (405) | The bridge is read-only; everything is `GET`. | Fix the request. This is almost always your bug. |
| `not_configured` (503) | The Worker is deployed but missing one or more secrets. | Point to `docs/setup.md` section 5. Do not ask what the secret values are. |
| `bridge_disabled` (503) | The kill switch is on, so the bridge is deliberately refusing everything, including health checks. | Stop and ask. Someone turned it on — possibly during an incident. Never treat this as an outage to work around. |
| `vendor_auth_error` (502) | SwitchBot rejected the bridge's signed request. Either the SwitchBot credentials in the Worker are stale, or the account has hit its 10,000 calls/day limit, which SwitchBot also reports as an authorization error. | Ask whether credentials were regenerated or something has been polling today. Do not loop; if it is the daily cap, every retry is wasted. |
| `vendor_rate_limited` (502) | SwitchBot is rate-limiting the account. | Back off substantially. Help find the loop — possibly you, possibly another integration — before reading again. |
| `vendor_error` (502) | SwitchBot answered with an error for that request: device offline, hub offline, state not synchronized, or similar. | Suggest checking the device and hub in the SwitchBot app. One later retry is reasonable; a loop is not. |
| `vendor_server_error` (502) | SwitchBot's side failed. | Wait, then try once. If the app is also failing, it is a vendor outage; say so. |
| `vendor_unreachable` (502) | The bridge could not complete the request to SwitchBot. | Treat as transient once. Persistent failures: note the time in UTC and suggest an issue report. |
| `vendor_timeout` (504) | SwitchBot did not answer within 10 seconds, and the bridge did not retry. | For a read, one retry after a pause is fine. Repeated timeouts usually mean vendor or hub trouble; check the app. |
| `internal_error` (500) | The bridge itself hit an unexpected failure. That is a bug until proven otherwise. | Note the route and time in UTC, do not work around it by loosening anything, and suggest checking Worker logs and filing an issue without secrets or private device details. |

If `/health` itself does not answer at all, the Worker may not be deployed,
the URL in the connector may be wrong, or Cloudflare may be having a bad day.
Say which of those you can and cannot distinguish from where you sit.

## Secret hygiene

- **Never ask the user for the bridge token, the SwitchBot token, or the
  SwitchBot secret — not to debug, not to "just check," not in part.** The
  entire design exists so these values never enter a conversation. If a fix
  requires a secret, the user enters it into Wrangler's prompt or the
  platform's secure vault, and you guide them to the right document.
- If the user pastes a secret into chat anyway, tell them to rotate it (kill
  switch first if it is the bridge token and exposure is a concern), point to
  `docs/operations.md`, and do not repeat the value back, store it, or use it.
- The Worker URL is not a secret, but it is the user's infrastructure; do not
  publish it into shared documents or public places without a reason.
- Device IDs are identifiers for the user's home. Fine to use in requests and
  in conversation with the user; not fine to scatter into public issue reports
  or examples. Use fake placeholders like `000000000000` in anything written
  for others.
