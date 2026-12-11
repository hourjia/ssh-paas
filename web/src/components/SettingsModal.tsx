import { useCallback, useRef, useState } from 'react'
import * as api from '../api'
import type { FullImportPreview, Settings } from '../types'
import { Modal } from './Modal'

interface SettingsModalProps {
  open: boolean
  onClose: () => void
  settings: Settings
  onChange: (settings: Settings) => void
  onToast: (message: string) => void
}

type ImportState = {
  data: unknown
  preview: FullImportPreview | null
  result: { created: number; failed: string[] } | null
}

export function SettingsModal({ open, onClose, settings, onChange, onToast }: SettingsModalProps) {
  const patch = (p: Partial<Settings>) => onChange({ ...settings, ...p })

  const [exporting, setExporting] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importState, setImportState] = useState<ImportState | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const exportFull = useCallback(async () => {
    if (exporting) return
    setExporting(true)
    try {
      const backup = await api.exportFullBackup()
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `ourjia-paas-full-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      onToast('完整备份已导出（含 SSH 凭据与环境变量明文，请加密保管）')
    } catch (e) {
      onToast(e instanceof Error ? e.message : '导出失败')
    } finally {
      setExporting(false)
    }
  }, [exporting, onToast])

  const pickFile = useCallback(async (file: File | null) => {
    setImportState(null)
    setImportError(null)
    if (!file) return
    try {
      let parsed: unknown
      try {
        parsed = JSON.parse(await file.text())
      } catch {
        throw new Error('文件不是合法的 JSON')
      }
      const { preview } = await api.importFullBackup(parsed, true)
      setImportState({ data: parsed, preview: preview ?? null, result: null })
    } catch (e) {
      setImportError(e instanceof Error ? e.message : '读取备份文件失败')
    }
  }, [])

  const runImport = useCallback(async () => {
    if (!importState?.preview || importing) return
    setImporting(true)
    setImportError(null)
    try {
      const result = await api.importFullBackup(importState.data, false)
      const created = result.created
      const total = (created?.servers.length || 0) + (created?.apps.length || 0) + (created?.scripts.length || 0)
      setImportState({ ...importState, result: { created: total, failed: result.failed || [] } })
      onToast(`已恢复 ${total} 条记录，刷新页面后生效`)
    } catch (e) {
      setImportError(e instanceof Error ? e.message : '恢复失败')
    } finally {
      setImporting(false)
    }
  }, [importState, importing, onToast])

  const resetImport = () => {
    setImportState(null)
    setImportError(null)
    if (fileRef.current) fileRef.current.value = ''
  }

  const preview = importState?.preview
  const result = importState?.result
  const actionLabel = (action: string) =>
    action === 'create' ? '新增' : action === 'skip' ? '跳过' : action === 'reuse' ? '复用' : '失败'

  return (
    <Modal open={open} onClose={onClose} title="设置">
      <div className="settings-list">
        <div className="setting-row">
          <div className="txt">
            <strong>外观</strong>
            <span>在浅色与深色材质之间切换</span>
          </div>
          <div className="segmented">
            <button
              className={settings.theme === 'light' ? 'active' : ''}
              onClick={() => patch({ theme: 'light' })}
            >
              浅色
            </button>
            <button
              className={settings.theme === 'dark' ? 'active' : ''}
              onClick={() => patch({ theme: 'dark' })}
            >
              深色
            </button>
          </div>
        </div>

        <div className="setting-row">
          <div className="txt">
            <strong>玻璃质感</strong>
            <span>调整材质的模糊与通透程度</span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={settings.glass}
            onChange={(e) => patch({ glass: Number(e.target.value) })}
          />
        </div>

        <div className="setting-row">
          <div className="txt">
            <strong>降低透明度</strong>
            <span>提升文字对比度与可读性</span>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              checked={settings.reduceTrans}
              onChange={(e) => patch({ reduceTrans: e.target.checked })}
            />
            <span className="track" />
          </label>
        </div>

        <div className="setting-row">
          <div className="txt">
            <strong>自动刷新</strong>
            <span>定期重新检测服务器连接状态</span>
          </div>
          <select
            value={settings.autoRefresh}
            onChange={(e) => patch({ autoRefresh: e.target.value as Settings['autoRefresh'] })}
          >
            <option value="off">关闭</option>
            <option value="30">30 秒</option>
            <option value="60">60 秒</option>
            <option value="300">5 分钟</option>
          </select>
        </div>

        <div className="setting-row">
          <div className="txt">
            <strong>完整备份</strong>
            <span>服务器（含 SSH 凭据）、应用与脚本一次性打包，换机器导入即可直接使用</span>
          </div>
          <div className="setting-actions">
            <button className="btn ghost" onClick={exportFull} disabled={exporting}>
              {exporting ? '导出中…' : '导出'}
            </button>
            <button className="btn ghost" onClick={() => fileRef.current?.click()} disabled={importing}>
              恢复
            </button>
          </div>
          <input
            type="file"
            accept="application/json,.json"
            ref={fileRef}
            style={{ display: 'none' }}
            onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
          />
        </div>

        {importError && <div className="form-error">{importError}</div>}

        {result ? (
          <>
            <p className="muted-note">
              已恢复 {result.created} 条记录 · 失败 {result.failed.length} 条
            </p>
            {result.failed.length > 0 && (
              <ul className="confirm-list">
                {result.failed.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            )}
            <div className="modal-foot">
              <button className="btn ghost" onClick={resetImport}>
                关闭
              </button>
              <button className="btn primary" onClick={() => window.location.reload()}>
                刷新页面
              </button>
            </div>
          </>
        ) : preview ? (
          <>
            <p className="muted-note">
              服务器 新增 {preview.summary.servers.create} · 复用 {preview.summary.servers.reuse} · 失败{' '}
              {preview.summary.servers.error} ｜ 应用 新增 {preview.summary.apps.create} · 跳过{' '}
              {preview.summary.apps.skip} · 失败 {preview.summary.apps.error} ｜ 脚本 新增{' '}
              {preview.summary.scripts.create} · 跳过 {preview.summary.scripts.skip} · 失败{' '}
              {preview.summary.scripts.error}
            </p>
            <ul className="res-list scroll">
              {[...preview.servers, ...preview.apps, ...preview.scripts].map((item, index) => (
                <li key={`${index}:${item.name}`} className="res-row static">
                  <span className="res-kind">{actionLabel(item.action)}</span>
                  <span className="mono">{item.label || item.name}</span>
                  <span className="res-meta">{item.reason || ''}</span>
                </li>
              ))}
            </ul>
            <p className="form-hint">
              备份文件里的凭据与环境变量是明文；导入后平台会用本机密钥重新加密存储，原文件请自行妥善保管或删除。
            </p>
            <div className="modal-foot">
              <button className="btn ghost" onClick={resetImport} disabled={importing}>
                取消
              </button>
              <button
                className="btn primary"
                onClick={runImport}
                disabled={
                  importing ||
                  preview.summary.servers.create + preview.summary.apps.create + preview.summary.scripts.create === 0
                }
              >
                {importing
                  ? '恢复中…'
                  : `恢复 ${preview.summary.servers.create + preview.summary.apps.create + preview.summary.scripts.create} 条记录`}
              </button>
            </div>
          </>
        ) : (
          <p className="form-hint">
            完整备份包含服务器登录凭据、应用环境变量与脚本正文，文件本身等同于全部服务器的操作权限，请只放在可信位置。
          </p>
        )}
      </div>

      {!importState && (
        <div className="modal-foot">
          <button className="btn primary" onClick={onClose}>
            完成
          </button>
        </div>
      )}
    </Modal>
  )
}
