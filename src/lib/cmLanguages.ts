// 依副檔名挑選 CodeMirror 語法上色
import type { Extension } from "@codemirror/state";
import { StreamLanguage } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { xml } from "@codemirror/lang-xml";
import { yaml } from "@codemirror/lang-yaml";
import { sql } from "@codemirror/lang-sql";
import { python } from "@codemirror/lang-python";
import { php } from "@codemirror/lang-php";
import { properties } from "@codemirror/legacy-modes/mode/properties";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { powerShell } from "@codemirror/legacy-modes/mode/powershell";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { extname } from "./path";

export function languageFor(path: string | null): Extension {
  if (!path) return [];
  switch (extname(path)) {
    case "md":
    case "markdown":
    case "mdx":
      return markdown({ base: markdownLanguage, codeLanguages: languages });
    case "js":
    case "mjs":
    case "cjs":
      return javascript();
    case "jsx":
      return javascript({ jsx: true });
    case "ts":
    case "mts":
      return javascript({ typescript: true });
    case "tsx":
      return javascript({ typescript: true, jsx: true });
    case "json":
    case "jsonc":
    case "json5":
      return json();
    case "css":
    case "scss":
    case "less":
      return css();
    case "html":
    case "htm":
    case "vue":
      return html();
    case "xml":
    case "svg":
    case "xaml":
    case "csproj":
      return xml();
    case "yaml":
    case "yml":
      return yaml();
    case "sql":
      return sql();
    case "py":
      return python();
    case "php":
      return php();
    case "ini":
    case "cfg":
    case "conf":
    case "env":
    case "properties":
      return StreamLanguage.define(properties);
    case "sh":
    case "bash":
      return StreamLanguage.define(shell);
    case "ps1":
    case "psm1":
      return StreamLanguage.define(powerShell);
    case "toml":
      return StreamLanguage.define(toml);
    default:
      return [];
  }
}
