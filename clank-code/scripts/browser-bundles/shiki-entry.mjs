// Open Clank Shiki bundle entry — built with `bun build` into
// static/lib/shiki.bundle.js. Theme colors are CSS variables so the app's
// --hl-* theme contract (static/index.html, static/style.css) keeps driving
// code colors with zero repaint on theme switch.
//
// Language set is the common fence population (roughly highlight.js's common
// bundle + mermaid/diff). Unknown languages fall back to plain text in the
// facade (static/js/highlighter.js).
import { createHighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'

import bash from 'shiki/dist/langs/bash.mjs'
import c from 'shiki/dist/langs/c.mjs'
import cpp from 'shiki/dist/langs/cpp.mjs'
import csharp from 'shiki/dist/langs/csharp.mjs'
import css from 'shiki/dist/langs/css.mjs'
import diff from 'shiki/dist/langs/diff.mjs'
import dockerfile from 'shiki/dist/langs/dockerfile.mjs'
import go from 'shiki/dist/langs/go.mjs'
import graphql from 'shiki/dist/langs/graphql.mjs'
import html from 'shiki/dist/langs/html.mjs'
import ini from 'shiki/dist/langs/ini.mjs'
import java from 'shiki/dist/langs/java.mjs'
import javascript from 'shiki/dist/langs/javascript.mjs'
import json from 'shiki/dist/langs/json.mjs'
import jsonc from 'shiki/dist/langs/jsonc.mjs'
import jsx from 'shiki/dist/langs/jsx.mjs'
import kotlin from 'shiki/dist/langs/kotlin.mjs'
import lua from 'shiki/dist/langs/lua.mjs'
import makefile from 'shiki/dist/langs/makefile.mjs'
import markdown from 'shiki/dist/langs/markdown.mjs'
import mermaid from 'shiki/dist/langs/mermaid.mjs'
import nginx from 'shiki/dist/langs/nginx.mjs'
import objc from 'shiki/dist/langs/objective-c.mjs'
import perl from 'shiki/dist/langs/perl.mjs'
import php from 'shiki/dist/langs/php.mjs'
import powershell from 'shiki/dist/langs/powershell.mjs'
import python from 'shiki/dist/langs/python.mjs'
import r from 'shiki/dist/langs/r.mjs'
import ruby from 'shiki/dist/langs/ruby.mjs'
import rust from 'shiki/dist/langs/rust.mjs'
import scala from 'shiki/dist/langs/scala.mjs'
import sql from 'shiki/dist/langs/sql.mjs'
import swift from 'shiki/dist/langs/swift.mjs'
import toml from 'shiki/dist/langs/toml.mjs'
import tsx from 'shiki/dist/langs/tsx.mjs'
import typescript from 'shiki/dist/langs/typescript.mjs'
import vue from 'shiki/dist/langs/vue.mjs'
import xml from 'shiki/dist/langs/xml.mjs'
import yaml from 'shiki/dist/langs/yaml.mjs'

const v = (name) => `var(--hl-${name})`

const theme = {
  name: 'open-clank',
  type: 'dark',
  bg: v('bg'),
  fg: v('fg'),
  settings: [
    { scope: ['comment', 'punctuation.definition.comment', 'string.comment.documentation'], settings: { foreground: v('comment') } },
    { scope: ['keyword', 'storage.type', 'storage.modifier', 'entity.name.tag', 'markup.heading.entity.name'], settings: { foreground: v('keyword') } },
    { scope: ['string', 'string.regexp', 'constant.other.symbol', 'constant.character.escape', 'markup.inserted'], settings: { foreground: v('string') } },
    { scope: ['constant.numeric', 'constant.language', 'support.constant', 'variable.other.constant'], settings: { foreground: v('number') } },
    { scope: ['entity.name.function', 'support.function', 'meta.function-call', 'markup.heading', 'markup.underline.link'], settings: { foreground: v('function') } },
    { scope: ['entity.name.type', 'entity.name.class', 'support.type', 'support.class', 'entity.other.inherited-class'], settings: { foreground: v('builtin') } },
    { scope: ['variable', 'support.variable', 'variable.other.property', 'entity.name.attribute', 'markup.bold'], settings: { foreground: v('variable') } },
    { scope: ['variable.parameter'], settings: { foreground: v('params') } },
    { scope: ['markup.deleted'], settings: { foreground: 'var(--red)' } },
    { scope: ['markup.italic'], settings: { foreground: v('comment') } },
  ],
}

const ready = createHighlighterCore({
  themes: [theme],
  langs: [
    bash, c, cpp, csharp, css, diff, dockerfile, go, graphql, html, ini, java,
    javascript, json, jsonc, jsx, kotlin, lua, makefile, markdown, mermaid,
    nginx, objc, perl, php, powershell, python, r, ruby, rust, scala, sql,
    swift, toml, tsx, typescript, vue, xml, yaml,
  ],
  engine: createJavaScriptRegexEngine(),
})

window.__odysseusShiki = { ready, theme: 'open-clank' }
