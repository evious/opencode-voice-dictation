#!/usr/bin/env node
const { readFileSync } = require("node:fs")
const { join } = require("node:path")
const ts = require("typescript")

const root = join(__dirname, "..")

function loadTs(file, requireFn = require) {
  const source = readFileSync(file, "utf8")
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const module = { exports: {} }
  new Function("exports", "module", "require", output)(module.exports, module, requireFn)
  return module.exports
}

const locales = loadTs(join(root, "src", "gui", "locales.ts"))

const definition = loadTs(
  join(root, "src", "gui", "definition.ts"),
  (name) => {
    if (name === "effect") {
      return { Schema: { Struct: () => ({}), Record: () => ({}), Number: {}, Boolean: {}, String: {} } }
    }
    if (name === "@opencode/plugin/gui") {
      return { Plugin: { define: (value) => value }, Store: { global: () => ({}) } }
    }
    if (name === "./locales") return locales
    return require(name)
  },
).definition

const catalog = definition.i18n
const base = catalog.en
const expectedLocales = ["es", "pt", "ru", "zh", "fr"]

const languages = loadTs(join(root, "src", "languages.ts"))
const { createTranslator, translate } = loadTs(
  join(root, "src", "gui", "i18n.ts"),
  (name) => {
    if (name === "./definition") return { definition }
    return require(name)
  },
)

let failures = 0

function test(name, fn) {
  try {
    fn()
    console.log(`ok - ${name}`)
  } catch (error) {
    console.error(`FAIL - ${name}: ${error.message}`)
    failures++
  }
}

const placeholders = (value) => [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()

test("every interface locale has every English key", () => {
  for (const locale of expectedLocales) {
    const table = catalog[locale]
    if (!table) throw new Error(`missing locale ${locale}`)
    for (const key of Object.keys(base)) {
      if (!(key in table)) throw new Error(`${locale} missing ${key}`)
    }
    for (const key of Object.keys(table)) {
      if (!(key in base)) throw new Error(`${locale} has unknown key ${key}`)
    }
  }
})

test("placeholders match the English template", () => {
  for (const locale of expectedLocales) {
    const table = catalog[locale]
    for (const [key, value] of Object.entries(table)) {
      const expected = placeholders(base[key] ?? "")
      const actual = placeholders(value)
      if (expected.join(",") !== actual.join(",")) {
        throw new Error(`${locale} ${key}: expected ${expected}, got ${actual}`)
      }
    }
  }
})

test("regional catalog aliases resolve to the base locale", () => {
  for (const [alias, base] of [
    ["ru-RU", "ru"],
    ["zh-CN", "zh"],
    ["zh-TW", "zh"],
    ["fr-FR", "fr"],
  ]) {
    if (catalog[alias] !== catalog[base]) throw new Error(`${alias} not aliased`)
  }
})

test("every literal t() key used by the window exists", () => {
  const keys = new Set()
  for (const file of ["src/gui/window.tsx", "src/gui/settings.tsx", "src/gui/speak.ts"]) {
    const source = readFileSync(join(root, file), "utf8")
    for (const match of source.matchAll(/\bt\(\s*"([^"]+)"\s*[,)]/g)) keys.add(match[1])
  }
  for (const key of keys) {
    if (!(key in base)) throw new Error(`missing ${key}`)
  }
})

test("auto delegates to ctx.t with the params", () => {
  let received
  const t = createTranslator(
    {
      t: (key, params) => {
        received = { key, params }
        return "host"
      },
    },
    () => "auto",
  )
  if (t("settings.microphone.level", { level: 42 }) !== "host") {
    throw new Error("auto must use ctx.t")
  }
  if (received?.key !== "settings.microphone.level" || received.params?.level !== 42) {
    throw new Error("params were not forwarded")
  }
})

test("explicit locales interpolate double-brace placeholders", () => {
  const es = createTranslator({ t: () => "host" }, () => "es")
  if (es("settings.microphone.level", { level: 42 }) !== "Nivel de entrada: 42 %") {
    throw new Error("spanish placeholder")
  }

  const en = createTranslator({ t: () => "host" }, () => "en")
  if (en("whispercpp.ffmpeg.ready", { version: "7.1" }) !== "ffmpeg ready: 7.1") {
    throw new Error("english placeholder")
  }
  if (en("nemotron.test.ready", { model: "Q5", backend: "Vulkan" }) !== "Nemotron ready: Q5 (Vulkan)") {
    throw new Error("nemotron placeholder")
  }
})

test("translate() formats the plugin catalog", () => {
  if (translate("en", "settings.microphone.level", { level: 7 }) !== "Input level: 7%") {
    throw new Error("translate en")
  }
  if (translate("ru", "settings.microphone.level", { level: 7 }) !== "Уровень входа: 7%") {
    throw new Error("translate ru")
  }
})

test("shared app keys fall back to ctx.t for a forced locale", () => {
  const t = createTranslator({ t: (key) => `app:${key}` }, () => "es")
  if (t("common.not-defined-by-the-plugin") !== "app:common.not-defined-by-the-plugin") {
    throw new Error("ctx.t fallback")
  }
})

if (failures > 0) process.exit(1)
