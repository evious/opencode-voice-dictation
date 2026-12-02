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
      return { Schema: { Struct: () => ({}), Number: {}, Boolean: {}, String: {} } }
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

if (failures > 0) process.exit(1)
