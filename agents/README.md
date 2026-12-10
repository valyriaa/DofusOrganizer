# Organizer-Dofus agent integration

The application optionally hosts an MCP Streamable HTTP server, and `skills/organizer-dofus` describes how agents can use it. The endpoint is disabled unless `ORGANIZER_MCP_TOKEN` is set. The current server binds to all network interfaces and requires the bearer token for every request. Anyone holding this token can execute VM scripts and control game processes: keep it private.

## Setup

From the repository root, install the integration's dependencies before running the application from source or building it:

```powershell
npm --prefix agents install
```

Use Node 18 or newer. Electron 26's Node 18 is supported by the integration. Install the app/core dependencies as required by the main project, then set a long random token in the environment used to start both the app and OpenCode. For example, in PowerShell:

```powershell
$bytes = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
$rng.Dispose()
$env:ORGANIZER_MCP_TOKEN = [Convert]::ToBase64String($bytes)
Start-Process npm.cmd -ArgumentList '--prefix', 'app', 'start'
opencode
```

Start OpenCode from this repository with the same environment. The root `opencode.json` registers the skill path and `http://127.0.0.1:38471/mcp` with the token header. Restart OpenCode after changing configuration or skill files. Set `ORGANIZER_MCP_PORT` before starting the app to change its port, and update the client URL to match. The startup log reports the actual address; an invalid token/port or port conflict is reported in the app log. MCP is only started by the main interactive app, after the selected game instances are created.

For another MCP client, configure its Streamable HTTP transport with the same URL and `Authorization: Bearer <token>`. This is a stateless endpoint; GET server-initiated event streams are not supported. The tool list, `organizer://contexts`, and a catalog of bundled and administrator-installed knowledge are discoverable through MCP. Use `list_knowledge`/`get_knowledge` for skills and helpers and `read_world_state` for the app-maintained current map/character cache. Check Unity `protocolStatus` before packet actions; evaluate and confirm packet mappings only inside an already-open learning/recording session. If none is open, tell the user to open one. Confirmed mappings are saved for the game protocol version. Game scripts use the generic `run_script`/`call_script` interface; Node helpers run in the agent-client environment. Packet recording is separate from ordinary state and movement tasks. If the knowledge/state tools are missing, update/rebuild and restart the application hosting MCP, then reconnect the client; restarting only the client is insufficient. The Search skill and private agent memory are supplied by the agent/client.

The VM must have an active game connection for script tools; check `list_contexts`. Neither starting the endpoint nor installing the skill starts a game or turns on MITM. Test the integration with `npm --prefix agents test`. Tests use simulated game state; Windows, Electron and a connected game are needed to validate the full integration.

During training, `start_recording` writes the selected connection's full packet stream to its server-side `dumps.json`. `query_recording` searches it, including message text, while the script runs. `read_cache` and `call_script` also communicate with a running script without stopping it. `packet_evidence` exposes bounded field-value summaries and raw/mapped hypotheses; `inspect_protocol_schema` compares original and current exported Unity protobuf field structures without using packet dumps for mapping.

MCP tool failures contain the operation, error code, cause, applicable context and next step in readable text and `structuredContent.error`. SDK argument-validation failures may appear as text. Application startup and transport errors are reported in the application log; a 403 response indicates a missing or incorrect bearer token. An error from `list_contexts` is not an empty list of processes.

The skill includes shared conceptual basics and a recorder workflow. The full session dump lives on the application host under `~/.dofus-organizer/<IID>/recordings/<sessionId>/dumps.json`; reusable agent-owned training records live separately, by default under `~/.organizer-dofus-agent/recordings/`. The VM recorder also keeps bounded aggregate observations in script Cache. The agent records observations, attempts, failures, comments and user feedback incrementally in a durable draft. The user can request repeats; publication is allowed only after their explicit success verdict. See `skills/organizer-dofus/references/evaluation.md` and `recording.md`. The application does not automatically receive the conversation, infer gameplay or record an evaluation.

Reusable training can be shared as a portable JSON recording with two knowledge sections: `game_knowledge` and `protocol_knowledge`. New v3 records preserve generic discovery methods and reviewed summaries of every evaluation event; detailed session evidence stays local. Legacy v1/v2 records remain readable but need review before their knowledge is generalized. See `skills/organizer-dofus/references/portable-recordings.md` for schemas, compatibility rules and import workflow. From the repository root, validate a file with:

```powershell
npm --prefix agents run validate-recording -- "path/to/recording.json"
```

Use an absolute file path, or a path relative to `agents/` (where npm runs the command). Schema validation checks structure, not factual accuracy or whether free text contains private information. Review content before sharing.

Reviewed portable knowledge is indexed in `recordings/index.md` and stored under `recordings/records/`; the game-skills catalog discovers these bundled records by default as well as agent-owned records. See `PORTABILITY.md` for sharing the records, skills and optional helpers with another agent.

For a learned Markdown skill, `npm --silent --prefix agents run check-skill -- "ABSOLUTE_SKILL_FILE" "ABSOLUTE_LOCAL_IDENTIFIERS_JSON"` checks known local identifiers and common session-specific patterns. It does not replace manual review.

In-game skills can be ordinary Markdown files in `~/.organizer-dofus-agent/game-skills/` or reusable entries in portable recordings. The agent also has generic travel and fight workflows. `npm --silent --prefix agents run game-skills -- --query travel` discovers local skills and recordings; additional folders can be supplied with `--skills-dir` and `--recordings-dir`. For comparing known walking and teleport routes, `npm --silent --prefix agents run plan-route -- "ABSOLUTE_PATH_TO_ROUTE_INPUT.json"` computes a constrained shortest path over the supplied data. See `skills/organizer-dofus/references/in-game-skills.md` for formats, limitations and usage.
