export interface LanguageVoice {
  locale?: string
}

/** Resolves `auto` to the app locale, then keeps only the base language (`es-ES` → `es`). */
export function resolveVoiceLanguage(locale: string | undefined, fallback: string | undefined): string {
  const value = locale && locale !== "auto" ? locale : fallback
  const base = value?.split("-")[0]?.trim().toLowerCase()
  return base && base.length > 0 ? base : "es"
}

/** Returns the voices for `language`, or every voice when that language has none. */
export function voicesForLanguage<T extends LanguageVoice>(voices: readonly T[], language: string): T[] {
  const base = language.toLowerCase()
  const matching = voices.filter((voice) => {
    const value = voice.locale?.toLowerCase()
    return value === base || value?.startsWith(`${base}-`)
  })

  return matching.length > 0 ? matching : [...voices]
}

/** Returns the first voice for `language`, or undefined when there is none. */
export function firstVoiceForLanguage<T extends LanguageVoice>(
  voices: readonly T[],
  language: string,
): T | undefined {
  const base = language.toLowerCase()
  return voices.find((voice) => {
    const value = voice.locale?.toLowerCase()
    return value === base || value?.startsWith(`${base}-`)
  })
}
