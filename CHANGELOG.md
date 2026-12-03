# Changelog

## 1.3.0

**Upgrade note:** no settings changes are needed. To use the KIP tools, turn on *Login to Server* in KIP.

- Add `get_kip_dashboards` and `check_kip_dashboards` (read-only): read KIP instrument-panel dashboards stored in Signal K applicationData (KIP "Login to Server" mode, configVersion 12) and check every widget's path against live data (fresh, stale, no data, not allowed, unavailable, pinned to a source that isn't reporting), plus layout problems. Callers see their own KIP configuration; another user or the global scope requires admin. The KIP file is never written.
- README: KIP section with example questions and an example conversation; the usage guide explains how to turn findings into steps in KIP.
- The KIP check lists widget types it cannot check (such as charts, BMS and AIS radar).
- Update `cross-spawn` (through the MCP SDK) and the development-only `ws` package to clear security audit findings.

## 1.2.0

**Upgrade note:** no settings changes are needed. Server log reading stays off until you enable *Allow admins to read the server log* (`allowServerLogs`). `get_security_status` reports `serverLogs` instead of `rawConfigAndLogs`.

- Add `get_plugin_status` (admin): which plugins report an error or status message, joined with the plugin inventory, with secrets cleaned from the text.
- Add `get_server_logs` (admin, opt-in via the new `allowServerLogs` setting, default off): recent Signal K server log lines from the in-memory buffer. Lines are filtered to likely problems or by a word, and passwords, tokens, keys, JWTs, URL credentials, private keys and the plugin's own MCP key are redacted before output. Searches run on redacted text. Static web-asset paths (content-hashed `.js`, `.css`, font files) in access-log lines are kept readable; this was found during live acceptance on Signal K 2.38.0.
- `get_security_status` now reports `serverLogs` (`disabled` or `admin-opt-in-redacted`) instead of `rawConfigAndLogs`.
- The usage guide and server instructions explain how to troubleshoot with plugin status and logs.
- README: what boaters use the plugin for; three example conversations (at anchor, checking from home, troubleshooting); a token-versus-MCP-key table; step-by-step token creation with `signalk-generate-token` and a choice between Read Only and Admin users; advice on using a VPN away from the boat; notes for updating from older versions; and the 1.2.0 live test on Signal K 2.38.0.

## 1.1.0

**Upgrade note:** installs that saved their own path prefixes must add `notifications` for `list_alarms` and the alarm part of `get_vessel_overview`. Existing admin-token clients keep working unchanged.

- Rewrite the README for boaters who aren't technical: example questions and a sample answer, what the plugin never does, a privacy note, step-by-step OpenPlotter setup, AI app examples, a plain-language troubleshooting table and the version each feature needs. Plain Markdown only, because the Signal K Appstore shows HTML as text.
- Add Home Assistant-style read tools: `get_vessel_overview` (one-call vessel summary), `search_paths` (find paths by words and meta labels), `read_paths` (batch reads with optional display units), `list_alarms` (notifications by severity) and `get_usage_guide`, plus a guide resource and server instructions. All stay read-only and use the same prefix and native ACL checks.
- Add `notifications` to the default path prefixes.
- Rename the isolated-server permission test script from `test:integration` to `test:native-auth`. Signal K's shared plugin CI runs any `test:integration` script against its own running server, which this test does not use.
- Allow dedicated Signal K read-only/read-write users and devices to access read-only MCP telemetry using their existing bearer tokens, while retaining the additional MCP key and Host/Origin policies.
- Enforce native self-context path/source read permissions on values, path discovery and source identifiers, including for administrators. Fail closed when native security or permission-aware routing is unavailable; guest/cookie/query-only authentication is not accepted.
- Keep connection and plugin inventories/status admin-only. Omit provider context for non-admin diagnoses, and make missing/denied paths indistinguishable when source permission cannot be established.
- Revalidate identities on tool calls and after asynchronous inventory reads. Add native Signal K 2.31.0/2.35.1 authentication/ACL integration tests and a Node 22/24 CI matrix.

## 1.0.1

- Remove the duplicate HTML logo from the README: Signal K renders it as text and already displays the app icon in its header. Start directly with the example questions.
- Clarify version-specific registry audit evidence and stale App Store indicators. The 1.0.0 registry scan dated 2026-10-29 reports zero high/moderate/critical findings; the older high warning belongs to 0.1.0. No dependency changes are needed for that cached warning.

## 1.0.0

- Lead the README with practical questions; move setup and validation history into focused guides.
- Add an app icon, Signal K metadata and package verification of the shipped asset.

- Update MCP SDK to 1.32.2, migrate to Zod 4.6.7, require Express >=4.22.3 within major 4, and refresh compatible locked dependencies.
- Return generic plugin JSON parser errors instead of default error pages; add malformed/oversized/pre-parsed request coverage.
- Derive MCP and OpenAPI versions from package metadata.
- Add production dependency auditing and a clean consumer tarball check exercising MCP discovery/authentication and telemetry.
- Enable private vulnerability reporting and define reporting/support policy, npm login recovery and stable 1.0 acceptance requirements.
- Verify Signal K server-log access in 2.31.0/2.35.1 source and add a development-only probe that returns no log text. The nine-tool MCP scope is unchanged.
- Verify the candidate live on Signal K 2.31.0 / Node 22.23.2: all nine tools, independent admin/token/key rejection, Host/Origin restrictions, request-size rejection, restart, disable/re-enable and MCP-key rotation.
- Verify live admin log access and valid non-admin denial without printing or saving log contents.
- Document the accepted hosting limitation: Signal K 2.31.0 may emit a stack trace for malformed JSON before plugin middleware runs. The plugin does not patch the host error handler.
- Prepare the stable version and release notes; final artifact validation and publication approval remain separate.

## 0.1.0 — 2026-09-29

First public npm and GitHub release.

- Streamable HTTP MCP endpoint under the plugin route, reusing Signal K HTTP/TLS and admin authentication without an extra listener.
- Nine read-only tools, protected by a second, environment-held MCP key plus host/origin and path restrictions.
- Public telemetry tools for native values, freshness, path/source discovery, plugin inventory and server/security information.
- Isolated, runtime-checked provider diagnostics based on Signal K Server v2.31.0: safe connection inventory, provider status and evidence-only missing-path context.
- Live validation on Signal K 2.31.0 / Node.js 22.23.2 / OpenPlotter Raspberry Pi from a remote Windows client over authenticated HTTPS.
- Security boundaries: allowlisted configuration projection, arbitrary status-text withholding, bounded output, unproven source correlations, and no write/configuration/control operations or log/file access.
- Automated protocol, security, lifecycle and diagnostic tests; project CI and official Signal K Plugin CI on Node 22/24. Manual server-integration testing is opt-in; latest Signal K is not live-validated.
- Signal K App Store metadata, tarball installation, protected systemd key deployment, two-header client authentication and a concrete publication checklist.
