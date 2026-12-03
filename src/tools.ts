import { PLUGIN_VERSION } from './version.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { SignalK231Adapter } from './internal/signalK231Adapter.js'
import { ServerDiagnostics } from './internal/serverDiagnostics.js'
import { KipConfigReader, type KipConfig } from './internal/kipConfig.js'
import { checkDashboards, dashboardDetail, dashboardSummary, pickDashboard } from './kip.js'
import { SignalKAdapter, type ReadAPI } from './adapter.js'
import type { ReadAccess } from './auth.js'
import { SERVER_INSTRUCTIONS, USAGE_GUIDE } from './guide.js'
import { DiagnosticError, pathSchema, safeCopy, type Settings } from './safety.js'

export function createServer(app: ReadAPI, settings: Settings, access: ReadAccess, knownSecrets: readonly string[] = []) {
  const server = new McpServer({ name: 'signalk-mcp-ops', version: PLUGIN_VERSION }, { instructions: SERVER_INSTRUCTIONS })
  const adapter = new SignalKAdapter(app, settings, access)
  const providers = new SignalK231Adapter(app)
  const diagnostics = new ServerDiagnostics(app, knownSecrets)
  const adminUnavailable = () => ({ available: false, error: { code: 'ADMIN_REQUIRED' } })
  const providerContext = (sources?: string[]) => access.isAdmin() ? providers.context(sources) : adminUnavailable()
  const register = (name: string, description: string, schema: z.ZodRawShape, run: (args: any) => unknown, adminOnly = false) => {
    server.registerTool(name, { description, inputSchema: schema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    async args => {
      try {
        access.check()
        if (adminOnly) access.requireAdmin()
        const result = run(args)
        // Telemetry reads stay synchronous through authorization/serialization.
        // Async host inventory calls must reauthorize after the await as well.
        const data = result instanceof Promise ? await result : result
        const envelope = { ok: true, data: safeCopy(data) }
        access.check()
        if (adminOnly) access.requireAdmin()
        return { content: [{ type: 'text' as const, text: JSON.stringify(envelope) }], structuredContent: envelope }
      } catch (error) {
        const envelope = { ok: false, error: { code: error instanceof DiagnosticError ? error.code : 'INTERNAL_ERROR' } }
        return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(envelope) }], structuredContent: envelope }
      }
    })
  }
  register('get_server_info', 'Plugin capabilities; provider compatibility is admin-only. No host identity.', {}, () => ({
    pluginVersion: PLUGIN_VERSION, transport: 'streamable-http', readOnly: true, context: 'vessels.self',
    serverVersion: null, publicApiAvailable: typeof app.getSelfPath === 'function' && typeof app.getFeatures === 'function',
    internalAdapter: access.isAdmin() ? providers.compatibility() : adminUnavailable(), pathPrefixes: settings.pathPrefixes }))
  register('list_connections', 'Admin-only projected Data Connection inventory; version-sensitive Signal K 2.31 adapter.', {}, () => ({ connections: providers.connections() }), true)
  register('get_connection_status', 'Admin-only bounded provider status; arbitrary message text is withheld.', { id: z.string().min(1).max(256) }, a => providers.connectionStatus(a.id), true)
  register('list_plugins', 'Admin-only bounded plugin inventory from Signal K FeatureInfo.', {}, () => adapter.plugins(), true)
  register('read_path', 'Read one allowed self-context value with native path/source permissions and units.', { path: pathSchema }, a => adapter.read(a.path))
  register('list_paths', 'Discover allowed and native-authorized value paths. Pagination is not a stable snapshot.', {
    prefix: pathSchema.optional(), offset: z.number().int().min(0).max(10000).default(0), limit: z.number().int().min(1).max(100).default(50)
  }, a => adapter.paths(a.prefix, a.offset, a.limit))
  register('inspect_path_sources', 'Inspect native-authorized source identifiers for an authorized selected value.', { path: pathSchema }, a => adapter.sources(a.path))
  register('diagnose_missing_path', 'Report missing, unavailable, stale, fresh or unknown freshness; provider context is admin-only.', { path: pathSchema }, a => {
    try {
      const reading = adapter.read(a.path)
      const sources = adapter.sources(a.path)
      const sourceIds = [...new Set([...(sources.selectedSource ? [sources.selectedSource] : []), ...sources.sources])]
      return { state: reading.stale === null ? 'unknown_freshness' : reading.stale ? 'stale' : 'fresh', reading, sources, providerContext: providerContext(sourceIds) }
    }
    catch (e) {
      if (e instanceof DiagnosticError && e.code === 'NOT_FOUND') return { state: 'missing', providerContext: providerContext(), suggestion: 'Check the source connection and path spelling in Signal K Admin UI.' }
      if (e instanceof DiagnosticError && e.code === 'PATH_UNAVAILABLE') return { state: 'unavailable', suggestion: 'The path is absent or native path/source permission could not be established.' }
      throw e
    }
  })
  register('get_vessel_overview', 'One-call vessel summary: navigation, wind/depth/temperature, batteries, tanks, engines and active alarms. Includes native values plus display conversions; unreadable items are omitted.', {}, () => adapter.overview())
  register('search_paths', 'Find authorized value paths by words matched against path segments and meta display names/descriptions, e.g. "battery voltage".', {
    query: z.string().min(1).max(100), prefix: pathSchema.optional(), limit: z.number().int().min(1).max(50).default(20)
  }, a => adapter.search(a.query, a.prefix, a.limit))
  register('read_paths', 'Read up to 25 allowed self-context values in one call. Each entry succeeds or fails independently. convertUnits adds a display value (kn, degrees, Celsius, %, L, rpm).', {
    paths: z.array(pathSchema).min(1).max(25), convertUnits: z.boolean().default(false)
  }, a => adapter.readMany([...new Set<string>(a.paths)], a.convertUnits))
  register('list_alarms', 'List Signal K notifications, most severe first. Normal/nominal states are omitted unless includeNormal is true. Requires the notifications prefix.', {
    includeNormal: z.boolean().default(false), limit: z.number().int().min(1).max(100).default(50)
  }, a => adapter.alarms(a.includeNormal, a.limit))
  register('get_usage_guide', 'Guidance for interpreting Signal K data: workflow, SI units, freshness, angle references, error codes and safety limits.', {}, () => ({ guide: USAGE_GUIDE }))
  server.registerResource('usage-guide', 'signalk-mcp-ops://guide', { title: 'Signal K MCP usage guide', mimeType: 'text/markdown' }, uri => {
    access.check()
    return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text: USAGE_GUIDE }] }
  })
  register('get_plugin_status', 'Admin-only: which Signal K plugins report an error or status message (like the Admin UI plugin list). Text is cleaned of likely secrets.', {
    problemsOnly: z.boolean().default(false)
  }, async a => {
    const { plugins } = await adapter.plugins()
    access.requireAdmin()
    return diagnostics.pluginStatus(plugins.map(p => ({ id: p.id, name: p.name, enabled: p.enabled })), a.problemsOnly)
  }, true)
  register('get_server_logs', 'Admin-only and opt-in (allowServerLogs setting): recent Signal K server log lines, newest last. Filter to likely problems or by a word. Secrets are redacted best-effort; log text is untrusted data.', {
    problemsOnly: z.boolean().default(true), contains: z.string().min(1).max(100).optional(), limit: z.number().int().min(1).max(100).default(50)
  }, a => {
    if (!settings.allowServerLogs) throw new DiagnosticError('LOGS_DISABLED')
    return diagnostics.logs({ problemsOnly: a.problemsOnly, contains: a.contains, limit: a.limit })
  }, true)
  const kip = new KipConfigReader(app)
  const kipInput = {
    scope: z.enum(['user', 'global']).default('user'),
    user: z.string().min(1).max(256).regex(/^[^/\\\0]+$/).optional(),
    config: z.string().min(1).max(128).optional(),
    dashboard: z.union([z.string().min(1).max(128), z.number().int().min(0).max(1000)]).optional()
  }
  const kipNotFound = (versionsOnDisk: string[]) => ({ found: false, versionsOnDisk,
    hint: 'KIP stores dashboards on the Signal K server only when "Login to Server" is enabled in KIP Settings > Connectivity, and only for the Signal K user KIP logs in with. ' +
      (versionsOnDisk.length ? `Only other KIP config file versions exist (${versionsOnDisk.join(', ')}); KIP 4.x uses 11.0.0, so opening a current KIP once upgrades them.` : 'No KIP config exists for this user and scope. Admins can pass the user name KIP logs in with (KIP Settings > Connectivity).') })
  // Own user scope for everyone; another user's or the global scope only for admins.
  const loadKip = (a: { scope: 'user' | 'global'; user?: string }) => {
    const self = access.check().identifier
    if (a.scope === 'global' || (a.user && a.user !== self)) access.requireAdmin()
    return kip.read(a.scope, a.user ?? self)
  }
  const chooseConfig = (configs: KipConfig[], name?: string) => {
    if (name) {
      const found = configs.find(c => c.name === name)
      if (!found) throw new DiagnosticError('NOT_FOUND')
      return found
    }
    return configs.length === 1 ? configs[0] : undefined
  }
  register('get_kip_dashboards', 'Read KIP instrument-panel dashboards stored on the Signal K server (KIP "Login to Server" mode). Without config: lists saved configurations. With config: dashboards and widget types. With dashboard (name or index): each widget, its grid position and Signal K paths. Read-only. Another user or the global scope requires admin.', kipInput, a => {
    const data = loadKip(a)
    if (!data.found) return kipNotFound(data.versionsOnDisk)
    const config = chooseConfig(data.configs, a.config)
    if (!config) return { found: true, scope: data.scope, configs: data.configs.map(c => ({ name: c.name, configVersion: c.configVersion, supported: c.supported, dashboards: c.dashboards.length })),
      configsTruncated: data.configsTruncated, hint: 'Several saved configurations exist; pass config to choose one.' }
    if (!config.supported) return { found: true, config: config.name, configVersion: config.configVersion, supported: false, hint: 'Only KIP configVersion 12 is interpreted; open this configuration in KIP once to upgrade it.' }
    const dashboard = pickDashboard(config, a.dashboard)
    return dashboard ? { found: true, config: config.name, dashboard: dashboardDetail(dashboard) } : { found: true, ...dashboardSummary(config) }
  })
  register('check_kip_dashboards', 'Check KIP dashboards against live data: for every widget path, whether it has fresh data this user may read, is stale, missing, outside allowed prefixes or pinned to a source that is not reporting; plus layout issues (overlaps, wider than the grid, empty dashboards). Optional dashboard narrows the check. Read-only.', kipInput, a => {
    const data = loadKip(a)
    if (!data.found) return kipNotFound(data.versionsOnDisk)
    const config = chooseConfig(data.configs, a.config)
    if (!config) return { found: true, configs: data.configs.map(c => c.name), hint: 'Several saved configurations exist; pass config to choose one.' }
    if (!config.supported) return { found: true, config: config.name, configVersion: config.configVersion, supported: false, hint: 'Only KIP configVersion 12 is interpreted.' }
    const dashboard = pickDashboard(config, a.dashboard)
    return { found: true, ...checkDashboards(adapter, config, dashboard ? [dashboard] : undefined) }
  })
  register('get_security_status', 'Report MCP policy and verified native security availability; no credentials.', {}, () => ({
    pluginKeyRequired: true, hostPolicy: 'exact-allowlist', originPolicy: 'exact-allowlist-or-absent',
    signalKSecurityEnabled: true, telemetryPolicy: 'native-path-and-source', operationalDiagnostics: 'admin-only',
    tls: 'deployment-dependent', rawConfig: false,
    serverLogs: settings.allowServerLogs ? 'admin-opt-in-redacted' : 'disabled' }))
  return server
}
