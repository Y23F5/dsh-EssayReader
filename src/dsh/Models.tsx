import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ModelDirectory } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import {
  Button,
  IconChevronDownOutlineRegular,
  Menu,
  type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelSelection } from '@deepseek-ai/dsh-api-session-controller/types'

type Props = {
  directory: ModelDirectory
  disabled: boolean
  initialOpen: boolean
  report: (value: string) => void
}

export function Models({ directory, disabled, initialOpen, report }: Props) {
  const { current, groups, pending, status, error, failures, retainedEffort, routable } =
    useSyncExternalStore(directory.store.subscribe, directory.store.getSnapshot)
  const [open, toggle] = useState(initialOpen)
  const [filter, search] = useState('')
  const [efforts, showEfforts] = useState(false)
  useEffect(() => {
    void directory.load().catch((e) => report(String(e)))
  }, [directory, report])

  const available = groups.flatMap((group) =>
    group.models.map((model) => ({
      id: JSON.stringify([group.id, model.id]),
      provider: group.id,
      group: group.name,
      model,
    })),
  )
  const active = available.find(
    (item) => item.provider === current?.provider && item.model.id === current.model,
  )
  const reasoning = active?.model.reasoning
  const level = current?.reasoningEffort ?? reasoning?.defaultEffort
  const items: MenuEntry[] = []
  let provider: string | undefined
  const query = filter.trim().toLowerCase()
  for (const item of available) {
    const { model, group, id } = item
    if (
      query &&
      ![model.name, model.id, group, item.provider].some((value) => value.toLowerCase().includes(query))
    )
      continue
    if (provider !== item.provider) {
      provider = item.provider
      items.push({ id: 'group-' + provider, type: 'label', text: group || provider })
    }
    items.push({ id, label: model.name || model.id })
  }
  if (!query && !available.length)
    items.push({
      id: 'empty',
      label: status === 'loading' ? '正在读取…' : '请在 DSH 设置模型',
      disabled: true,
    })
  if (!query && (error || failures.length || !available.length))
    items.push({ id: 'reload', label: '重新读取模型' })

  async function select(next: ModelSelection) {
    report('')
    try {
      const result = await directory.select(next)
      if (!result.ok) report(result.error.message)
    } catch (e) {
      report(String(e))
    }
  }
  const close = () => {
    toggle(false)
    search('')
  }
  const caption = pending ? '正在切换…' : active?.model.name || current?.model || '选择模型'
  const locked = disabled || !!pending
  return (
    <div className="er-chat-models">
      <Menu
        compact
        side="top"
        align="start"
        portal
        selection="check"
        open={open}
        onClose={close}
        items={items}
        search={
          available.length > 7
            ? { value: filter, onChange: search, label: '查找模型', emptyMessage: '无匹配模型' }
            : undefined
        }
        selectedId={active?.id}
        maxVisibleRows={9}
        onSelect={(id) => {
          close()
          if (id === 'reload') {
            void directory.load().catch((e) => report(String(e)))
            return
          }
          const item = available.find((item) => item.id === id)
          if (item && item !== active)
            void select({
              provider: item.provider,
              model: item.model.id,
              reasoningEffort: item.model.reasoning?.defaultEffort,
            })
        }}
        anchor={
          <Button
            size="sm"
            aria-label={'选择回答模型 · ' + caption}
            aria-haspopup="menu"
            aria-expanded={open}
            title={error || (current && current.provider + ' / ' + current.model) || caption}
            disabled={locked}
            onClick={() => (open ? close() : toggle(true))}
          >
            <span>
              {caption}
              {routable === false && current ? ' · 不可用' : ''}
            </span>
            <IconChevronDownOutlineRegular />
          </Button>
        }
      />
      {current && reasoning && reasoning.efforts.length > 0 && (
        <Menu
          compact
          portal
          side="top"
          align="start"
          selection="check"
          open={efforts}
          onClose={() => showEfforts(false)}
          selectedId={level}
          items={reasoning.efforts.map((e) => ({ id: e.id, label: e.name }))}
          onSelect={(id) => {
            showEfforts(false)
            void select({ ...current, reasoningEffort: id })
          }}
          anchor={
            <Button
              size="sm"
              aria-label="思考强度"
              title="思考强度"
              disabled={locked}
              onClick={() => showEfforts(!efforts)}
            >
              <span>
                {reasoning.efforts.find((e) => e.id === level)?.name || retainedEffort || '思考强度'}
              </span>
            </Button>
          }
        />
      )}
    </div>
  )
}
