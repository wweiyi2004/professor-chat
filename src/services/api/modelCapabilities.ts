import type { ModelCapabilities } from '../modelServices.js'
export function catalogCapabilities(raw: unknown): ModelCapabilities {
  const m = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const caps = (
    m.capabilities && typeof m.capabilities === 'object' ? m.capabilities : {}
  ) as Record<string, unknown>
  const architecture = m.architecture as { input_modalities?: string[] } | undefined
  const modalities =
    m.input_modalities ??
    architecture?.input_modalities ??
    (m.modalities as { input?: string[] } | undefined)?.input
  const imageInput = (Array.isArray(modalities) && modalities.includes('image')) ||
    caps.vision === true || m.vision === true
  const declaresImageInput = Array.isArray(modalities) || typeof caps.vision === 'boolean' || typeof m.vision === 'boolean'
  const tools = Array.isArray(m.supported_tools) ? m.supported_tools : []
  const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : []
  return {
    deepSeek: false,
    attachments: true,
    ...(declaresImageInput ? { vision: imageInput } : {}),
    thinking:
      m.thinking === true ||
      caps.reasoning === true ||
      caps.thinking === true ||
      m.supports_reasoning === true ||
      m.supportsThinking === true ||
      (Array.isArray(m.supported_reasoning_levels) && m.supported_reasoning_levels.length > 0) ||
      params.includes('reasoning') || params.includes('reasoning_effort') || params.includes('thinking'),
    search:
      caps.web_search === true ||
      m.supports_web_search === true ||
      m.supportsWebSearch === true ||
      params.includes('web_search_options') ||
      tools.includes('web_search') ||
      tools.includes('googleSearch') ||
      m.web_search_tool_type === 'web_search',
  }
}
