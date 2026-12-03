import { isRecord, type SignalKAdapter } from './adapter.js'
import { KIP_GRID_COLUMNS, type KipConfig, type KipDashboard, type KipPath, type KipWidget } from './internal/kipConfig.js'
import { DiagnosticError, pathSchema } from './safety.js'

// Read-only analysis of KIP dashboards against the live Signal K data this
// caller may read. Nothing here writes KIP configuration.

// Keeps a full report under the 32 KiB / 2000-node response bound.
const MAX_FINDINGS = 80

export type PathStatus = 'ok' | 'stale' | 'unknown_freshness' | 'no_data' | 'unavailable' | 'outside_allowed_prefixes'
  | 'not_a_value' | 'source_not_reporting' | 'not_set' | 'other_context' | 'invalid_path'

/** KIP writes self paths as "self.a.b"; other vessel contexts are not checked. */
export function normalizeKipPath(raw: string | null): { path?: string; status?: PathStatus } {
  if (raw === null || raw.trim() === '') return { status: 'not_set' }
  const p = raw.trim()
  const self = p.startsWith('self.') ? p.slice(5) : p.startsWith('vessels.self.') ? p.slice(13) : null
  if (self === null) return { status: p.startsWith('vessels.') || p.startsWith('atons.') || p.startsWith('aircraft.') ? 'other_context' : 'invalid_path' }
  return pathSchema.safeParse(self).success ? { path: self } : { status: 'invalid_path' }
}

/** KIP addresses members of object values (position.latitude, attitude.roll);
 * Signal K stores those as one value on the parent path. */
function readForKip(adapter: SignalKAdapter, path: string) {
  try { return { path, reading: adapter.read(path) } } catch (e) {
    const dot = path.lastIndexOf('.')
    if (!(e instanceof DiagnosticError) || !['NOT_FOUND', 'PATH_UNAVAILABLE'].includes(e.code) || dot < 0) throw e
    const parent = path.slice(0, dot), member = path.slice(dot + 1)
    try {
      const reading = adapter.read(parent)
      if (isRecord(reading.value) && Object.hasOwn(reading.value, member) && reading.value[member] !== null) return { path: parent, reading }
    } catch (inner) { if (!(inner instanceof DiagnosticError)) throw inner }
    throw e
  }
}

function checkPath(adapter: SignalKAdapter, p: KipPath) {
  const norm = normalizeKipPath(p.path)
  if (!norm.path) return { status: norm.status as PathStatus }
  try {
    const { path, reading } = readForKip(adapter, norm.path)
    // "default" (or no source) follows Signal K's selected source.
    if (p.source && p.source !== 'default') {
      const { sources, selectedSource } = adapter.sources(path)
      const available = [...new Set([...(selectedSource ? [selectedSource] : []), ...sources])]
      if (!available.includes(p.source)) {
        return { status: 'source_not_reporting' as PathStatus, units: reading.units, ageSeconds: reading.ageSeconds === null ? null : Math.round(reading.ageSeconds), availableSources: available.slice(0, 5) }
      }
    }
    const status: PathStatus = reading.stale === null ? 'unknown_freshness' : reading.stale ? 'stale' : 'ok'
    return { status, units: reading.units, ageSeconds: reading.ageSeconds === null ? null : Math.round(reading.ageSeconds) }
  } catch (e) {
    const code = e instanceof DiagnosticError ? e.code : 'INTERNAL_ERROR'
    const map: Record<string, PathStatus> = { NOT_FOUND: 'no_data', PATH_UNAVAILABLE: 'unavailable', PATH_NOT_ALLOWED: 'outside_allowed_prefixes', NOT_A_VALUE_PATH: 'not_a_value' }
    if (map[code]) return { status: map[code] }
    throw e
  }
}

const overlaps = (a: KipWidget, b: KipWidget) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

function layoutFindings(d: KipDashboard) {
  const out: { widget: string; issue: string; title?: string | null; x?: number; w?: number }[] = []
  if (!d.widgets.length) out.push({ widget: '-', issue: 'empty_dashboard' })
  for (const w of d.widgets) {
    if (w.x < 0 || w.y < 0 || w.w < 1 || w.h < 1) out.push({ widget: w.id, issue: 'invalid_size_or_position' })
    else if (w.x + w.w > KIP_GRID_COLUMNS) out.push({ widget: w.id, issue: `wider_than_${KIP_GRID_COLUMNS}_column_grid`, title: w.title, x: w.x, w: w.w })
    if (w.type === 'unknown') out.push({ widget: w.id, issue: 'unrecognised_widget_entry' })
  }
  for (let i = 0; i < d.widgets.length; i++) for (let j = i + 1; j < d.widgets.length; j++) {
    if (overlaps(d.widgets[i], d.widgets[j])) out.push({ widget: `${d.widgets[i].id}+${d.widgets[j].id}`, issue: 'widgets_overlap' })
  }
  return out
}

export function dashboardSummary(c: KipConfig) {
  return { name: c.name, configVersion: c.configVersion, supported: c.supported, dashboardsTruncated: c.dashboardsTruncated,
    dashboards: c.dashboards.map(d => ({ index: d.index, name: d.name, icon: d.icon, widgetCount: d.widgets.length,
      widgetTypes: [...new Set(d.widgets.map(w => w.type))].sort() })) }
}

export function dashboardDetail(d: KipDashboard) {
  return { index: d.index, name: d.name, icon: d.icon, gridColumns: KIP_GRID_COLUMNS, widgetsTruncated: d.widgetsTruncated,
    widgets: d.widgets.map(w => ({ id: w.id, type: w.type, title: w.title, x: w.x, y: w.y, w: w.w, h: w.h,
      paths: w.paths.map(p => ({ key: p.key, path: p.path, source: p.source, convertUnitTo: p.convertUnitTo, sampleTime: p.sampleTime })) })) }
}

export function checkDashboards(adapter: SignalKAdapter, c: KipConfig, only?: KipDashboard[]) {
  const counts: Record<string, number> = {}
  const findings: Record<string, unknown>[] = []
  let truncated = false
  const uncheckedWidgetTypes: Record<string, number> = {}
  const add = (f: Record<string, unknown>) => { if (findings.length < MAX_FINDINGS) findings.push(f); else truncated = true }
  const cache = new Map<string, ReturnType<typeof checkPath>>()
  for (const d of only ?? c.dashboards) {
    for (const l of layoutFindings(d)) add({ dashboard: d.name, ...l })
    const titles = new Set<string>()
    for (const w of d.widgets) {
      if (w.title && titles.has(w.title)) add({ dashboard: d.name, widget: w.id, issue: 'duplicate_widget_title', title: w.title })
      if (w.title) titles.add(w.title)
      if (!w.paths.length) uncheckedWidgetTypes[w.type] = (uncheckedWidgetTypes[w.type] ?? 0) + 1
      for (const p of w.paths) {
        const key = `${p.path}|${p.source}`
        const result = cache.get(key) ?? checkPath(adapter, p)
        cache.set(key, result)
        counts[result.status] = (counts[result.status] ?? 0) + 1
        // not_set paths on optional inputs are normal; only report them for widgets with no usable path at all.
        if (result.status === 'ok' || result.status === 'not_set') continue
        add({ dashboard: d.name, widget: w.id, widgetType: w.type, title: w.title, pathKey: p.key, path: p.path, source: p.source, ...result })
      }
      if (w.paths.length && w.paths.every(p => normalizeKipPath(p.path).status === 'not_set')) add({ dashboard: d.name, widget: w.id, widgetType: w.type, title: w.title, issue: 'no_path_configured' })
    }
  }
  return { config: c.name, dashboardsChecked: (only ?? c.dashboards).length, pathStatusCounts: counts, uncheckedWidgetTypes, findings, findingsTruncated: truncated,
    notes: [
      'ok = the path has fresh data this user may read; stale uses the plugin freshness threshold.',
      'no_data can be normal when instruments are off; unavailable means absent or not permitted for this user.',
      'uncheckedWidgetTypes lists widgets without standard path settings (for example charts, AIS radar or labels); their data was not checked.',
      'source_not_reporting = the widget is pinned to a source that is not currently supplying this path.',
      'Layout checks assume KIP configVersion 12 (24-column grid). This tool never changes KIP configuration.'
    ] }
}

export function pickDashboard(c: KipConfig, dashboard: string | number | undefined) {
  if (dashboard === undefined) return undefined
  const found = typeof dashboard === 'number' ? c.dashboards.find(d => d.index === dashboard)
    : c.dashboards.find(d => d.name.toLowerCase() === dashboard.toLowerCase() || d.id === dashboard)
  if (!found) throw new DiagnosticError('NOT_FOUND')
  return found
}
