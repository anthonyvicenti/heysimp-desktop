# Continuing an offered story

`createSessionWriter(offer, { localOnly, allow })` returns an F2 bound writer. The host supplies only deliberately offered stories. Display `writer.choice` and check current permissions with C2 at execution. The connector must expose one stable story ID per provider conversation. The host must use unique choice IDs across its inventory. Grants address the provider and story together. Restart or reconnect never chooses a different conversation.

A connector's `bind(ticket)` prepares a local handle. It must have no external effects. The ticket contains a stable session ID and a fresh request ID for correlation. Only the bound handle's `send({ text, signal })` dispatches prose. The adapter accepts a final assistant frame with matching IDs and exact nonempty text. It rejects tool actions, unexpected fields, partial results and mismatches without resending.

The host must signal Stop or call `writer.cancel()` before rebinding, revoking access or leaving the scene. An already dispatched turn can still complete remotely. If acknowledgment is lost, show uncertainty and check the selected session before any explicit new attempt. Only the user can choose to send a separate recap. When `writer.manual` is true, the host can offer a user-controlled copy and paste path. No clipboard access occurs here.

## Capability table

| Offered source | Exact session | Assistant only | Correlated | Processing and grant destination | Result |
| --- | --- | --- | --- | --- | --- |
| North · Simulated | Yes | Yes | Yes | Remote, fixture:story-north | Ready when connected |
| South · Simulated | Yes | Yes | Yes | Remote, fixture:story-south | Ready when connected |
| Missing any required capability | Required | Required | Required | Declared destination | Manual |
| Unknown processing or disconnected | — | — | — | Unknown or unavailable | Manual |
| Other vendors and personal sessions | Unverified | Unverified | Unverified | Unverified | No live support claimed |

## Synthetic evidence

Run `npm run test:area -- src/writers/session`. `createSessionFixture()` supplies two offers, a synthetic call log, a replaceable answer function and explicit disconnect and reconnect controls. Use synthetic text only. The adapter performs no discovery, networking, command execution, installation or personal session access.

| Check | Observed trace |
| --- | --- |
| A09 South selected | Attempt with extra fields blocked → Hello → one South dispatch with text and signal → exact Unicode and paragraphs. North calls 0, extra input fields 0, tools 0. |
| A09 Local-only | Repeat after enabling local-only → zero additional remote sends. South's grant cannot select North. |
| A10 Rebind | South pending → cancel → North selected → late South answer ignored. North receives only its own matching response. |
| Lost acknowledgment | One dispatch → disconnect → uncertain → reconnect. Automatic resends 0. |
| Duplicate or tool output | Wrong session, stale request ID, partial result, extra tool metadata or tool role → no accepted reply. |

These are component observations. I3 checks history transfer, previews, permission revocation and persistence in the integrated host. A real provider still needs separate authorization and verification of addressing, correlation, cancellation, tool isolation and where processing occurs.

Connector `connected()` must read local status synchronously without probing or opening a session. A status read failure makes only that story unavailable. Stop releases the active request immediately, so an explicit new send may use the same story before the old promise settles.
