# Incremental recording and user evaluation

Recording is a continuing training session, not a single flush after the user finishes playing. The agent must observe, learn, attempt the user's task, receive the user's evaluation, and retry when requested. The user alone decides whether the attempt succeeded. An observed game result or the agent's judgment is evidence but is not the user's success verdict.

## Lifecycle

1. Start a private **draft journal** before observation, using a unique session ID and a task description that can be shared. Start the live VM recorder separately. Append meaningful notes during observation, including player comments, timing uncertainty, observations, errors and coverage gaps. Poll the VM cache and append relevant derived facts before its bounded windows roll off. This is incremental and durable; the journal is not a published training record.
2. When the user asks the agent to do something, begin an attempt with a unique attempt ID and the request. Execute using the currently verified skills, live state and available APIs. Append the plan, individual actions, resulting observations, errors, failed/partial results, uncertainty, user comments and any revisions as they happen. When the attempt ends, ask a normal question such as "Did that work, or should I try again?"
3. An explicit user `repeat` verdict closes the attempt without discarding anything. Record their feedback, note what changed, then begin a new attempt. Repeat as many times as needed. A user `success` verdict closes the attempt and permits publication. If feedback is ambiguous, ask; don't infer success from the agent's own observations. If the user pauses, stops without success or disconnects, keep the draft and resume it later using `show`; no reusable recording is published.
4. After success, append any remaining observations and comments, finalize relevant knowledge, then publish a version 3 portable record. It has one generic, reviewed summary for each local journal event and preserves their order, attempt relationships and verdicts. The original detailed timeline remains local. The journal is sealed after publication. Do not convert a user success verdict into automatic confirmation of all packet meanings or general rules.

## How comments enter the session

User comments and evaluations arrive through the conversation with the external agent. The VM script has no chat-input callback and the session CLI does not read the conversation. The agent must explicitly append each task-relevant comment/feedback and each observation or error. For a delayed comment, call MCP `clock`, then `read_cache`, and append its relevant meaning with `observed_at` set to the host-clock reading; record timing uncertainty. `at` is when the journal entry was written, not necessarily when the action occurred. The journal's append order is authoritative if clocks or comments are delayed.

Every local journal entry is retained in local evidence. The portable output must contain one reviewed summary for every entry: don't replace earlier failures with the final success, merge away retries, or omit inconvenient feedback. Preserve the meaning and reasoning behind packet/field relationships, evidence, partial successes, failures and corrections without including local session names, dates, server/player/map/cell/object IDs, current obfuscated names or captured bytes. The system can retain only details the agent actually records; it cannot reconstruct missed packets or messages, and validation cannot confirm that the user truly authored a verdict. Record gaps and uncertainty explicitly.

## Session commands

The commands run on the agent side, outside the application. Install dependencies with `npm --prefix agents install`. The default journal directory is `~/.organizer-dofus-agent/recordings/drafts/`; use `--dir` to choose another agent-owned location. Each event is appended as a JSON line and synced before the command returns. A per-session lock prevents simultaneous updates. A stale `.lock` after a process crash requires investigation/removal by the operator; an incomplete journal is reported rather than silently truncated.

From the repository root, an illustrative sequence is:

```text
npm --silent --prefix agents run recording-session -- start --id fight-01 --task "Learn the fight"
npm --silent --prefix agents run recording-session -- note --id fight-01 --kind comment --source user --detail "The monster moved first"
npm --silent --prefix agents run recording-session -- attempt --id fight-01 --attempt first --request "Defeat the monster"
npm --silent --prefix agents run recording-session -- note --id fight-01 --kind error --source game --detail "The attack did not succeed"
npm --silent --prefix agents run recording-session -- evaluate --id fight-01 --verdict repeat --feedback "Try a different position"
npm --silent --prefix agents run recording-session -- attempt --id fight-01 --attempt second --request "Try the fight again"
npm --silent --prefix agents run recording-session -- note --id fight-01 --kind result --source game --detail "The monster was defeated"
npm --silent --prefix agents run recording-session -- evaluate --id fight-01 --verdict success --feedback "That worked"
npm --silent --prefix agents run recording-session -- show --id fight-01
npm --silent --prefix agents run recording-session -- publish --id fight-01 --knowledge "ABSOLUTE_PATH_TO_V3_KNOWLEDGE_DRAFT.json" --review "ABSOLUTE_PATH_TO_REVIEW.json" --output "ABSOLUTE_PATH_TO_RECORDS/generic-skill.json"
```

Only call `evaluate` after the actual user provides the corresponding verdict. `note` accepts kinds `plan`, `action`, `observation`, `result`, `error`, `comment`, `uncertainty`, `revision`; sources are `user`, `agent`, `game`, `external`. It automatically associates the note with the active attempt, or with the session between attempts. Optional `--observed-at` is Unix milliseconds. `show` returns the full journal and current state; it can be used after an agent restart. `attempt` is blocked until the preceding attempt is evaluated, and duplicate attempt IDs are rejected.

After explicit success, prepare a **v3 knowledge draft** with the two reusable knowledge slices and scope; see [the synthetic example](../examples/portable-knowledge-v3.example.json). Keep it outside the indexed `records/` folder. Create a separate local review JSON object with `summaries` (one non-empty generic description per event returned by `show`, in exactly the same order) and `local_identifiers` (a string array of the actual session IDs, server/player/map/cell/object IDs, obfuscated type/field names and captured values that must not appear in the portable output). Include all relevant observations, reasons, failures, corrections and feedback in those summaries without copying their local identifiers. The original journal and packet dumps remain unchanged locally.

For the eight-event sequence above, the review's shape is:

```json
{
  "summaries": [
    "Learn a fight action.",
    "The opponent moved first.",
    "Attempt the requested action.",
    "The attempted action did not succeed.",
    "The user requested another attempt with different positioning.",
    "Retry the action with adjusted positioning.",
    "The expected outcome was observed.",
    "The user confirmed success."
  ],
  "local_identifiers": ["REPLACE_WITH_ACTUAL_LOCAL_IDENTIFIERS"]
}
```

This is only a shape example: use the actual journal length/order, retain the meaning of each original event and supply all relevant concrete identifiers from the real session. Keep this review and the identifier list local.

`publish` requires `--knowledge`, `--review` and `--output`. It verifies user success, preserves event order, attempts, sources and verdicts, replaces local timestamps/IDs and text with the reviewed summaries, checks the v3 schema and audits for obvious local details and supplied identifiers. It writes without overwriting an existing file, then seals the journal. The audit cannot identify every unknown local value: the agent must manually review the draft, summaries and known-identifier list before publishing. Add the resulting file to the recording index; an optional Markdown skill needs the same generic review. The CLI does not write the index, perform game actions, receive comments, infer knowledge, or authenticate a verdict.

For a learned Markdown skill, keep its draft and local identifier array outside the portable skill folder, then after explicit success use:

```text
npm --silent --prefix agents run recording-session -- publish-skill --id fight-01 --input "ABSOLUTE_SKILL_DRAFT.md" --identifiers "ABSOLUTE_LOCAL_IDENTIFIERS.json" --output "ABSOLUTE_SKILLS_FOLDER/generic-skill.md"
```

`publish-skill` checks the session's success verdict, reviews the text against obvious and supplied local identifiers, and creates the destination without overwriting. It does not seal the journal, so the corresponding portable JSON can still be published. The check is not a semantic proof: manually verify that the skill explains how to rediscover and validate the current protocol and omits every session-specific detail.

Use `--dir "ABSOLUTE_DRAFT_DIRECTORY"` with every command if using a non-default location. `--knowledge`, `--review` and `--output` should be absolute paths because npm runs the command from `agents/`. If any append, validation or publishing operation fails, report it and retain the journal. If the output file was created but the journal could not be sealed, inspect both before retrying; never overwrite existing user data.
