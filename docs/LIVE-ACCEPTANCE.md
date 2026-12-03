# Candidate live acceptance: 2026-10-27–28

## Deployment and evidence boundaries

- Plugin reported by MCP and plugin inventory: **1.0.0-rc.1**.
- Candidate source/artifact prepared for this installation: commit `3f6cd5217a9881a714e6f384a6c295c297ec0547`; tarball SHA-256 `8e4f42bb367dfde22c6fc41f7134735fdd322883bcf0a7dd854c9345e9296eb4`.
- The installed version was confirmed by the operator's `npm ls` and by live MCP calls. Installed file hashes have not been compared with the tarball, so exact artifact identity is not independently proven.
- Signal K Server **2.31.0**, verified from its public discovery response on 2026-10-28. The MCP tool deliberately returns `serverVersion: null`; its adapter reference version is not server-version evidence.
- Node **22.23.2**, operator terminal evidence on 2026-10-27; OpenPlotter on Raspberry Pi. Exact OS release and architecture were not recorded.
- Client: Codex desktop on Windows using Streamable HTTP over the existing HTTPS endpoint. Exact desktop version was not recorded.
- No hostnames, credentials, vessel readings or raw log text are included in this report.

## Successful live checks

On 2026-10-27, all nine advertised tools returned successful responses: `get_server_info`, `list_plugins`, `read_path`, `list_paths`, `inspect_path_sources`, `diagnose_missing_path`, `get_security_status`, `list_connections`, and `get_connection_status`.

The plugin reported read-only mode, public API availability and a compatible internal provider adapter. A telemetry sample was fresh, its selected source was reported, a configured NMEA0183 connection was available, and arbitrary provider status text was withheld. An empty list of additional sources was not treated as an error or proof of source ownership.

On 2026-10-28, an out-of-policy path returned `PATH_NOT_ALLOWED`, and a deliberately nonexistent allowed path returned `state: missing` with bounded provider context. These are read-only requests and create no paths.

Independent requests against the same live HTTPS endpoint produced:

| Request | Expected | Observed |
| --- | --- | --- |
| Valid admin token and MCP key | MCP initialization succeeds | HTTP 200 |
| Missing admin token, valid MCP key | Rejected | HTTP 401 |
| Invalid admin token, valid MCP key | Rejected | HTTP 401 |
| Valid non-admin token, valid MCP key | Rejected | HTTP 401; token validity and non-admin role independently confirmed |
| Valid admin token, missing MCP key | Rejected | HTTP 401, `UNAUTHORIZED` |
| Valid admin token, incorrect MCP key | Rejected | HTTP 401, `UNAUTHORIZED` |
| Both valid credentials, unapproved Origin | Rejected | HTTP 403, `FORBIDDEN_ORIGIN_OR_HOST` |
| Both valid credentials, unapproved Host | Rejected | HTTP 403, `FORBIDDEN_ORIGIN_OR_HOST`; TLS verification retained |
| Both valid credentials, malformed JSON | Rejected | HTTP 400; response includes a stack trace (see below) |
| Both valid credentials, 66,000-character padding in a JSON object | Rejected | HTTP 413; 17-byte response |

Requests used normal TLS certificate verification and did not follow redirects. No failed-authentication response bodies were copied into this report beyond the plugin's fixed error enums.

At 09:46 UTC on 2026-10-28, a separate operator-provided temporary token was confirmed by `/skServer/loginStatus` as authenticated, non-admin and subject to enabled authentication. An admin initialization baseline returned HTTP 200 with the same MCP key; replacing only the bearer token with the confirmed non-admin token returned HTTP 401. The non-admin token was held only in memory, did not replace the client's saved credentials, and was not saved in the results.

## Open finding: host parser error disclosure

The malformed JSON request was rejected, but its 1,100-byte response contained `SyntaxError` and stack-frame patterns. Only classification booleans and response size were saved; no stack text or server filesystem paths were printed or saved. This is not a successful generic-error acceptance check.

The tagged [Signal K 2.31.0 server entry point](https://github.com/SignalK/signalk-server/blob/v2.31.0/src/index.ts) installs its JSON body parser before security and plugin routes. Its configuration loader installs the `errorhandler` middleware in both [development](https://github.com/SignalK/signalk-server/blob/v2.31.0/src/config/development.js) and [production](https://github.com/SignalK/signalk-server/blob/v2.31.0/src/config/production.js). The candidate's route-local parser cannot sanitize an error raised and handled before its route is reached. This source ordering explains the observed host-level response. Merely setting `NODE_ENV=production` does not remove that middleware and is not a verified fix. A host or ingress remediation remains to be implemented and tested, or this upstream limitation must be explicitly reviewed before stable release acceptance.

## Live server log access

On 2026-10-28, the development-only WebSocket probe received one valid `LOG` record with an admin token and terminated immediately. It returned only `verified / LOG_ENTRY_OBSERVED` and a count; no raw log contents were printed or saved. An invalid token was rejected at the HTTP handshake (`denied / HTTP_AUTH_DENIED`).

The independently confirmed valid non-admin token was also denied the log subscription (`denied / SUBSCRIPTION_REJECTED`); no log chunks were observed or returned. This verifies admin access and non-admin denial for Signal K's recent server-output stream on the live 2.31.0 installation. It does not verify journald/file access or complete log retention. No MCP log tool was added.

## Setup finding

The plugin was enabled in the Admin UI but returned HTTP 503 while startup validation failed. The operator confirmed a 64-character MCP key in the service's main-process environment. After correcting the nonempty `allowedOrigins` setting, startup and MCP connection succeeded. The exact original value was not captured: do not infer that every nonempty origins list is invalid. Valid nonempty URL allowlists are supported; an empty-string entry fails validation.

## Service restart recovery

On 2026-10-28, the operator reported completing a deliberate Signal K service restart. At approximately 10:04 UTC, the existing Codex MCP connection successfully called `get_server_info`, `list_plugins`, `list_connections`, `read_path` and `get_connection_status` without re-entering credentials or reconfiguring the plugin. The plugin reported 1.0.0-rc.1, enabled/read-only state, the same allowed path prefixes, public API availability and a compatible provider adapter. A telemetry sample was less than one second old, and the configured NMEA0183 provider had no recorded last error. No vessel reading or provider message text is reproduced here.

This verifies post-restart recovery through the existing saved client configuration, with the restart action itself operator-reported. It does not measure downtime or establish disable/re-enable or key-rotation behavior.

## Disable/re-enable recovery

At 10:08 UTC on 2026-10-28, after the operator reported disabling the plugin, both `get_server_info` and `read_path` failed with HTTP 503 and the fixed `PLUGIN_DISABLED` error. A separate authenticated initialization request returned the same status/error while public Signal K discovery remained reachable with HTTP 200. This distinguishes the plugin's disabled state from a server outage or credential failure.

After the operator reported enabling the plugin again, at approximately 11:58 UTC the existing Codex connection successfully called `get_server_info`, `read_path`, `list_connections` and `list_plugins` without re-entering credentials. The plugin reported 1.0.0-rc.1, enabled/read-only state and a compatible adapter. A telemetry sample was less than one second old. This verifies the observed disable/re-enable cycle; it does not establish key-rotation behavior.

## MCP-key rotation and client recovery

At 12:39 UTC on 2026-10-28, after the operator replaced the server's MCP key and restarted Signal K, the local rotation probe sent the same initialization request with the same admin token and two different MCP keys. The previously saved key returned HTTP 401 / `UNAUTHORIZED`; the replacement key returned HTTP 200 with the expected MCP server identity. Only after both checks passed did the helper replace the encrypted client-side key. The admin token was unchanged. Neither plaintext key was written into this report or diagnostic output.

The existing Codex MCP connection then successfully called `get_server_info`, `read_path` and `list_connections`, without restarting Codex or re-entering the admin token. The plugin remained at 1.0.0-rc.1 and telemetry was fresh. This verifies server-side key revocation, acceptance of the replacement key and recovery of the client's helper-based connection.

## Host and ingress checks

At 12:40 UTC on 2026-10-28, a Node HTTPS probe sent an unapproved HTTP Host header while keeping the endpoint hostname for TLS SNI and normal certificate verification. The server returned HTTP 403 / `FORBIDDEN_ORIGIN_OR_HOST` in a 36-byte response. This completes the check that was previously inconclusive with the PowerShell client; TLS verification was never disabled.

Combined live evidence verifies Host and Origin rejection and rejection of a 66 KB JSON body at the exposed HTTPS endpoint. The malformed JSON response still has the documented host stack-trace finding. No broader proxy deployment matrix or unsupported live provider shape was exercised; local/CI coverage remains separate.

## Remaining acceptance work

- Record exact client/platform versions and, if required for artifact traceability, compare installed runtime files with the candidate artifact.
- Review/merge the release changes, validate the final versioned release commit and package, reconfirm npm publication access/2FA, obtain stable-release approval, then verify the published installation.

On 2026-10-28 the maintainer selected preparation of stable 1.0 with the documented upstream host error-handler limitation. That review does not mean the host was fixed or authorize publication.

The successful connection and negative authentication tests advance candidate acceptance; they do not constitute stable-release approval or a comprehensive security audit.

# 1.2.0 candidate live acceptance: 2026-11-29

- Server: the operator's OpenPlotter Raspberry Pi, **Signal K 2.38.0**, Node.js 22.23.2, reached over the operator's VPN through the existing HTTPS endpoint. The 2.38.0 `logging.js`, `getProviderStatus()` and plugin facade (`_.assign({}, app, …)`) were compared with the source and are identical to 2.35.1 for the parts this plugin reads.
- Artifact: the locally packed `signalk-mcp-ops-1.2.0.tgz` from the `release/1.2.0` branch, installed with `npm install --ignore-scripts` in the Signal K configuration directory.
- Client: a scripted MCP client on Windows, using a newly generated admin token and the existing MCP key, both entered at hidden prompts and never written to the report. The report masked any remaining credential-like strings before saving.

**Unauthenticated request:** HTTP 401.

**With `allowServerLogs` off:** plugin 1.2.0 with 16 tools; internal adapter compatible; `get_security_status.serverLogs = disabled`; overview returned navigation and two batteries; `list_alarms` returned `PATH_NOT_ALLOWED` because the saved prefixes predated `notifications` (the documented upgrade step); `search_paths` found the house battery voltage; `get_plugin_status` listed 22 plugins (0 errors, 18 normal statuses, 4 without status); `get_server_logs` returned `LOGS_DISABLED`.

**After adding `notifications` and enabling `allowServerLogs`:** `serverLogs = admin-opt-in-redacted`; alarms readable (0 active); `get_server_logs` returned 100 lines (no stderr, no binary chunks). The maintainer-side scan found no credential-like remnants, and manual review found no IP addresses, e-mail addresses, positions or passwords in the log lines.

**Finding, fixed before release:** the 3 redaction markers were false positives. Long content-hashed static asset paths in HTTP access-log lines (for example `/@signalk/…/remoteEntry.js`) matched the base64-run rule. Both run rules now skip the path part of tokens ending in a static file extension, and the base64 rule requires the run itself to mix character classes. Regression tests use these line shapes.

**Observation:** plugin status text is shown as written by each plugin, after cleaning. On this boat one plugin includes the vessel's public WAN IP address in its status, which redaction intentionally does not remove.

This was an operator-supervised test of a candidate build, not a security audit.

# 1.3.0 candidate live acceptance: 2026-12-03

- Server: the operator's OpenPlotter Raspberry Pi with **KIP 4.8.5** and "Login to Server" on.
- Artifact: locally packed test builds `1.3.0-dev.1` to `1.3.0-dev.3`. The final 1.3.0 package was not installed on the boat.
- Client: a scripted MCP client on Windows. Credentials were entered at hidden prompts and never written to the report.

**Result with dev.3:** 18 tools; five KIP configurations read (two global, three for the KIP user, as admin). Findings covered paths without data, widgets pinned to a source that was not reporting, and widgets wider than the grid. Unchecked widget types were listed.

**Findings, fixed before release:** KIP 4.8.5 keeps its configuration in file version 11.0.0 (not 12.0.0); members of object values such as `position.latitude` were wrongly reported as no data; the list of available sources was empty for a single source.

**Not verified:** many instrument paths had no data during the test, and it was not recorded which instruments were on. The operator did not compare every finding with KIP's screen.

This was an operator-supervised test of candidate builds, not a security audit.
