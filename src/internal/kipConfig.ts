import fs from 'node:fs'
import path from 'node:path'
import { DiagnosticError } from '../safety.js'
import { field } from './signalK231Adapter.js'

// Source contracts:
// - SignalK/signalk-server 2.31.0-2.38.0 src/interfaces/applicationData: files at
//   <configPath>/applicationData/users/<principal identifier>/<appid>/<semver>.json
//   or .../applicationData/global/<appid>/<semver>.json.
// - KIP (@mxtommy/kip 4.x): stores file version 11 (11.0.0.json; 11.99.0.json is
//   its pre-upgrade backup) whose content has app.configVersion 12. The file maps config names
//   to { app, theme, dashboards: [{ id, name, icon?, configuration: [gridstack
//   widgets { id, x, y, w, h, input: { widgetProperties: { type, uuid, config } } }] }] }.
// This is KIP's internal format, not a stable API: everything is shape-checked,
// only configVersion 12 is interpreted, and the file is never written.

export const KIP_FILE_VERSION = '11.0.0'
export const KIP_GRID_COLUMNS = 24
const MAX_FILE_BYTES = 2 * 1024 * 1024
const MAX_CONFIGS = 50, MAX_DASHBOARDS = 50, MAX_WIDGETS = 200, MAX_PATHS = 20

export type KipScope = 'user' | 'global'
export type KipPath = { key: string; path: string | null; source: string | null; convertUnitTo: string | null; sampleTime: number | null }
export type KipWidget = { id: string; type: string; title: string | null; x: number; y: number; w: number; h: number; paths: KipPath[] }
export type KipDashboard = { index: number; id: string; name: string; icon: string | null; widgets: KipWidget[]; widgetsTruncated: boolean }
export type KipConfig = { name: string; configVersion: number | null; supported: boolean; dashboards: KipDashboard[]; dashboardsTruncated: boolean }

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown, max: number) => typeof v === 'string' ? v.slice(0, max) : null
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : null
const safeSegment = (v: string) => v.length > 0 && v.length <= 256 && v !== '.' && v !== '..' && !/[/\\\0]/.test(v)

export class KipConfigReader {
  constructor(private runtime: unknown) {}

  private root(): string {
    try {
      const configPath = field(field(this.runtime, 'config'), 'configPath')
      if (typeof configPath !== 'string' || !path.isAbsolute(configPath)) throw new DiagnosticError('UNSUPPORTED')
      return path.resolve(configPath, 'applicationData')
    } catch (e) {
      if (e instanceof DiagnosticError) throw e
      throw new DiagnosticError('UNSUPPORTED')
    }
  }

  private dir(scope: KipScope, identifier: string): { root: string; dir: string } {
    const root = this.root()
    if (scope === 'user' && !safeSegment(identifier)) throw new DiagnosticError('UNSUPPORTED')
    const dir = scope === 'user' ? path.join(root, 'users', identifier, 'kip') : path.join(root, 'global', 'kip')
    return { root, dir }
  }

  /** Raw file contents for one scope, or null with the versions that do exist. */
  private load(scope: KipScope, identifier: string): { file: Record<string, unknown> | null; versionsOnDisk: string[] } {
    const { root, dir } = this.dir(scope, identifier)
    let versionsOnDisk: string[] = []
    try {
      versionsOnDisk = fs.readdirSync(dir).filter(f => /^\d+\.\d+\.\d+\.json$/.test(f)).map(f => f.slice(0, -5)).sort().slice(0, 20)
    } catch { /* directory absent: no KIP server-side config for this scope */ }
    const file = path.join(dir, `${KIP_FILE_VERSION}.json`)
    if (!versionsOnDisk.includes(KIP_FILE_VERSION)) return { file: null, versionsOnDisk }
    try {
      // Never follow a link out of the applicationData tree.
      const real = fs.realpathSync(file)
      if (!real.startsWith(fs.realpathSync(root) + path.sep)) throw new DiagnosticError('UNSUPPORTED')
      const stat = fs.statSync(real)
      if (!stat.isFile()) throw new DiagnosticError('UNSUPPORTED')
      if (stat.size > MAX_FILE_BYTES) throw new DiagnosticError('RESULT_TOO_LARGE')
      const parsed: unknown = JSON.parse(fs.readFileSync(real, 'utf8'))
      if (!isRecord(parsed)) throw new DiagnosticError('INVALID_DATA')
      return { file: parsed, versionsOnDisk }
    } catch (e) {
      if (e instanceof DiagnosticError) throw e
      throw new DiagnosticError(e instanceof SyntaxError ? 'INVALID_DATA' : 'UNSUPPORTED')
    }
  }

  private parsePaths(config: Record<string, unknown>): KipPath[] {
    const raw = config.paths
    const entries: [string, unknown][] = Array.isArray(raw) ? raw.map((p, i) => [String(i), p] as [string, unknown])
      : isRecord(raw) ? Object.entries(raw) : []
    return entries.slice(0, MAX_PATHS).filter(([, p]) => isRecord(p)).map(([key, p]) => {
      const r = p as Record<string, unknown>
      return { key: key.slice(0, 64), path: text(r.path, 256), source: text(r.source, 256),
        convertUnitTo: text(r.convertUnitTo, 64), sampleTime: num(r.sampleTime) }
    })
  }

  private parseWidget(raw: unknown, i: number): KipWidget | null {
    if (!isRecord(raw)) return null
    const props = isRecord(raw.input) && isRecord(raw.input.widgetProperties) ? raw.input.widgetProperties : null
    if (!props) return null
    const config = isRecord(props.config) ? props.config : {}
    return { id: text(raw.id, 64) ?? text(props.uuid, 64) ?? `#${i}`, type: text(props.type, 64) ?? 'unknown',
      title: text(config.displayName, 128), x: num(raw.x) ?? 0, y: num(raw.y) ?? 0, w: num(raw.w) ?? 1, h: num(raw.h) ?? 1,
      paths: this.parsePaths(config) }
  }

  private parseConfig(name: string, raw: unknown): KipConfig {
    if (!isRecord(raw)) throw new DiagnosticError('INVALID_DATA')
    const configVersion = isRecord(raw.app) ? num(raw.app.configVersion) : null
    const supported = configVersion === 12 && Array.isArray(raw.dashboards)
    const list = supported ? raw.dashboards as unknown[] : []
    const dashboards = list.slice(0, MAX_DASHBOARDS).map((d, index): KipDashboard => {
      const r = isRecord(d) ? d : {}
      const widgets = Array.isArray(r.configuration) ? r.configuration : []
      return { index, id: text(r.id, 64) ?? `#${index}`, name: text(r.name, 128) ?? `Dashboard ${index + 1}`, icon: text(r.icon, 64),
        widgets: widgets.slice(0, MAX_WIDGETS).map((w, i) => this.parseWidget(w, i)).filter((w): w is KipWidget => w !== null),
        widgetsTruncated: widgets.length > MAX_WIDGETS }
    })
    return { name: name.slice(0, 128), configVersion, supported, dashboards, dashboardsTruncated: list.length > MAX_DASHBOARDS }
  }

  /** All named configurations in one scope, parsed and bounded. */
  read(scope: KipScope, identifier: string) {
    const { file, versionsOnDisk } = this.load(scope, identifier)
    if (!file) return { scope, found: false as const, versionsOnDisk, configsTruncated: false, configs: [] as KipConfig[] }
    const names = Object.keys(file).filter(n => !['__proto__', 'constructor', 'prototype'].includes(n)).sort()
    return { scope, found: true as const, versionsOnDisk, configsTruncated: names.length > MAX_CONFIGS,
      configs: names.slice(0, MAX_CONFIGS).map(n => this.parseConfig(n, file[n])) }
  }
}
