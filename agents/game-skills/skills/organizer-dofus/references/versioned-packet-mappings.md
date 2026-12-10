---
name: versioned-packet-mappings
description: Check Unity protocol mapping versions and validate packet types before sending.
game: unity
game_version: null
status: guidance
---

# Versioned packet mappings

Packet type/field names are scoped to the Dofus client protocol version. A mapped name from another version is a candidate, not permission to send.

1. **Use existing confirmation for ordinary actions.** Check the current context's `protocolStatus` and already-confirmed mappings. Do not search packet mappings, inspect schemas, compare dumps or investigate a missing type outside an open recording.
2. **Mapping requires an open recording and explicit approval.** If an unknown/unconfirmed mapping blocks the action and no recording is open, tell the user: “To investigate this, open a recording session.” Stop the mapping investigation there. Opening a recording does not itself authorize analysis: clarify the intended character action, state the investigation scope and wait for the user's explicit approval before searching, inspecting schemas, comparing packets or confirming a mapping. If the user asked only to record, capture only. Mapping evaluation is part of that learning/recording session, not a separate mapping-only session.
3. **Use evidence from that same open session.** Query only the demonstrated action's outgoing/incoming packets. Record the exact raw type URL, direction and sequence. Keep the session open during evaluation and confirmation; avoid broad dump searches.
4. **Validate meaning and fields.** Compare the observed raw type against `inspect_protocol_schema` for the current realm, original and obfuscated schemas. Check packet direction, repeated/oneof structure and field numbers/types; compare the packet's observed payload and resulting server event. If a semantic schema differs from the current obfuscated wire shape, record the warning and preserve the confirmed raw shape.
5. **Confirm before closing the recording.** Call `confirm_packet_mapping` with the still-open session ID, current VM, observed type URL, semantic type, direction, exact `evidenceSeq`, and verified semantic-to-raw `fields`. Confirmation is written to the versioned registry and applied to the running realm immediately. It remains reusable for that game protocol version; a different version requires new recorded evidence and confirmation. `search_mappings` shows `mappingEvidence` and `confirmedForVersion`.
6. **Use only what was confirmed.** A matching exact confirmation can authorize that type for its recorded runtime version even if other exported mappings are stale. Other heuristic `deterministic`, `propagate`, `fuzzy-weak` and `llm` matches remain hypotheses. Confirmation does not extend to neighboring types or unlisted fields.

If no matching obfuscated schema is available, the open recording can establish observed packet types/direction, but it cannot validate a send recipe by itself. Report the missing current-version schema and request a protocol export/update rather than replaying a candidate. A confirmed entry applies only to its recorded protocol version, realm, type and listed fields; it does not confirm neighboring packet types.
