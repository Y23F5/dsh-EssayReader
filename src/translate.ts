import type { Context } from '@deepseek-ai/cordis'
import type { AuxiliaryModel } from '@deepseek-ai/dsh-auxiliary-model'
import { z } from 'zod'
import { translationPrompt, parseTranslations } from './translationFormat.ts'
import { route } from './document.ts'

const line = z.object({ id: z.string().min(1), text: z.string() })
const spec = z.object({
  auxiliary: z.boolean(),
  provider: z.string().min(1),
  model: z.string().min(1),
  reasoningEffort: z.string().min(1).optional(),
  sentences: z.array(line).min(1).max(24),
})

export function translate(ctx: Context) {
  ctx.inject(['llm', 'auxiliaryModel'], (scope) => {
    // Use the host's instance so registration and preference edits share its lifetime.
    const Model = scope.auxiliaryModel.constructor as typeof AuxiliaryModel
    const translation = Model.bindSlot(scope, {
      id: 'essay-translation',
      label: { en: 'Paper translation', zh: '论文逐句翻译' },
      defaultModel: 'auxiliary',
      defaultEffort: 'inherit',
    })
    const shutdown = new AbortController()
    scope.effect(() => {
      const release = scope.connection.fetch.register({
        path: route + 'translate',
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(req) {
          const input = spec.safeParse(await req.json().catch(() => null))
          if (!input.success) return new Response(null, { status: 400 })
          const { provider, model, reasoningEffort, sentences, auxiliary } = input.data
          if (auxiliary && reasoningEffort) return new Response(null, { status: 400 })
          const signal = AbortSignal.any([req.signal, shutdown.signal, AbortSignal.timeout(180000)])
          try {
            const selected = auxiliary ? await translation.resolve({ provider, model }, signal) : undefined
            const call = await scope.llm.prepareCall(
              selected?.route ?? { provider, model },
              signal,
              selected?.configure ??
                ((controls, info) => {
                  if (!reasoningEffort) return controls
                  const level = info.reasoning?.efforts.find((e) => e.id === reasoningEffort)
                  if (!level) throw new UnsupportedEffort()
                  return { ...controls, reasoningEffort: level.id }
                }),
            )
            const parts = new Map<number, string>()
            for await (const e of call.stream({
              ...call.config,
              signal,
              messages: [
                {
                  role: 'user',
                  content: [{ type: 'text', text: translationPrompt(sentences, call.config.model) }],
                },
              ],
            })) {
              if (e.type === 'text-delta') parts.set(e.index, (parts.get(e.index) ?? '') + e.text)
              if (e.type === 'block-end' && e.block.type === 'text') parts.set(e.index, e.block.text)
              if (e.type === 'finish' && (e.reason.kind === 'error' || e.reason.kind === 'aborted'))
                return new Response(null, { status: signal.aborted ? 408 : 502 })
              if (e.type === 'finish' && e.reason.kind === 'max-tokens')
                return new Response(null, { status: 413 })
              if (e.type === 'finish' && e.reason.kind === 'stop') {
                const raw = Array.from(parts.values()).join('').trim()
                if (raw === '{' || raw === '{"') return new Response(null, { status: 413 })
                const translated = parseTranslations(sentences, raw)
                return Response.json({
                  provider: call.config.provider,
                  model: call.config.model,
                  reasoningEffort: call.config.reasoningEffort,
                  sentences: translated,
                })
              }
            }
          } catch (e) {
            if (signal.aborted) return new Response(null, { status: 408 })
            if (
              e instanceof UnsupportedEffort ||
              (e as { code?: string })?.code === 'UNSUPPORTED_REASONING_EFFORT'
            )
              return new Response(null, { status: 409 })
            if (!(e instanceof SyntaxError)) return new Response(null, { status: 502 })
          }
          return new Response(null, { status: 422 })
        },
      })
      return () => {
        shutdown.abort()
        release()
      }
    }, 'Paper translations')
  })
}

class UnsupportedEffort extends Error {}
