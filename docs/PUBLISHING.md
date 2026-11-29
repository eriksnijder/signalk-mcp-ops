# Release procedure

The current published stable version is **1.1.0**; this procedure prepares **1.2.0**. Below, `<version>` means the version in package.json. A release candidate must not replace npm's `latest` tag. Publication, tagging and a GitHub Release require a separate release decision.

## 1. Verify the reviewed commit

- Start from a clean checkout of the reviewed commit and record its SHA.
- Confirm package metadata, MIT license, version and changelog. Runtime MCP/OpenAPI versions come from package.json.
- Run `npm ci --ignore-scripts`, `npm test`, `npm run audit:runtime`, and `npm run verify:package`.
- Confirm project CI and SignalK Plugin CI are green for that exact commit.
- Manually run SignalK Plugin CI integration against explicit versions `["2.31.0", "2.35.1"]` with Node 22 and 24. Record versions and run links; a historical `latest` result is not evidence for today's latest server.
- Run `npm pack`, retain the exact tarball, record its SHA-256 and inspect its contents. The published package must contain compiled code, the declared app icon, approved documentation, metadata and license only. No credentials, environment files, test fixtures or local configuration may ship.
- Test that exact artifact on the reference Signal K runtime. Verify Signal K admin and read-only user authentication, missing/wrong MCP key rejection, host/origin rejection, the sixteen tools (including `get_vessel_overview`, `search_paths` and `list_alarms` against real boat data, `get_plugin_status`, and `get_server_logs` both with `allowServerLogs` off and on, checking real log output for unredacted secrets), allowed/denied paths, provider projections, text withholding, stop/restart and proxy/body-limit behavior. `verify:package` proves clean consumer loading and an MCP exchange with a simulated host; it is not this live acceptance test.
- Record findings in the GitHub Release notes, using [the 1.0 acceptance checklist](RELEASE-1.0.md) as a template. Do not copy earlier operator validation as a new result.

## 2. Publishing identity and security reporting

Private vulnerability reporting is enabled for this repository, verified on 2026-10-26. Before release, check the [private reporting page](https://github.com/eriksnijder/signalk-mcp-ops/security/advisories/new) and review SECURITY.md.

Before publishing, confirm the active npm account and package ownership. If authentication has expired, complete an interactive browser login on a trusted machine:

```sh
npm login --auth-type=web --registry=https://registry.npmjs.org/
npm whoami --registry=https://registry.npmjs.org/
npm owner ls signalk-mcp-ops --registry=https://registry.npmjs.org/
```

Complete the browser login and required 2FA privately. Do not paste passwords, OTPs or registry tokens into chat, files, CI or Git. Confirm the signed-in account is authorized to publish this existing package. Authentication is not proof of ownership. For an alternative OIDC trusted-publishing setup, configure the exact repository/workflow on npm first; this project does not silently configure a publisher or store a registry token.

Check the intended version with `npm view signalk-mcp-ops versions --json` and verify it is unused. Registry/network/authentication errors are not evidence that a version is available.

## 3. Publish only after a release decision

After completing acceptance and receiving explicit publication approval, publish the exact inspected artifact:

```sh
npm publish ./signalk-mcp-ops-<version>.tgz --access public --tag latest
```

Verify the registry version, integrity and packaged files, then tag the matching source commit `v<version>` and create the stable GitHub Release from its CHANGELOG section. Record the actual publication date in the GitHub Release and release-verification report. If any packaged source or documentation changes after inspection, rebuild and revalidate the artifact before publication. Never overwrite or reuse a published version.

For a future approved prerelease, use a prerelease version and a non-default tag such as `next`, and create a GitHub prerelease. Keep `latest` on the previous stable version until stable publication is approved; App Store indexing of a prerelease is not assumed.

Finally verify Signal K App Store indexing and installation, configure the protected key, and repeat authenticated remote MCP acceptance. Record actual tested versions and remaining limits in the release notes.
