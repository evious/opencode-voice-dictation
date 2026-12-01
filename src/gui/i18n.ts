import { definition } from "./definition"

type Params = Record<string, string | number | boolean>

const catalog = (definition as unknown as { i18n?: Record<string, Record<string, string>> }).i18n

/** Interpolates `{name}` like the host's `ctx.t`. */
function format(template: string, params?: Params): string {
  if (!params) return template

  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name]
    return value === undefined ? match : String(value)
  })
}

/** Translates from the plugin catalog, falling back to English and then the key. */
export function translate(locale: string, key: string, params?: Params): string {
  const english = catalog?.en ?? {}
  const table = catalog?.[locale] ?? english
  return format(table[key] ?? english[key] ?? key, params)
}

/**
 * Returns a translator that follows the app language for `auto`, and the
 * plugin catalog for a forced language.
 */
export function createTranslator(
  ctx: { t(key: string, params?: Params): string },
  locale: () => string,
): (key: string, params?: Params) => string {
  return (key, params) => {
    const value = locale()
    if (!value || value === "auto") return ctx.t(key, params)
    return translate(value, key, params)
  }
}
