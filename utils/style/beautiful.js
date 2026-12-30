/**
 * 回答内容渲染：把模型输出的 Markdown 代码块变成带语言标签、语法高亮、
 * 一键复制按钮的代码卡片（颜色跟随主题变量）。
 */

const escapeHtml = (str = "") =>
  String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const parseContent = (content) => {
  if (typeof content !== "string") content = String(content ?? "");

  // 1. 函数调用直接返回的 Base64 图片数据
  if (isBase64Image(content)) {
    return `<img class="generated-image" src="${content}" alt="生成的图片" />`;
  }

  // 2. 普通文本：解析其中的代码块
  return parseCodeBlocks(content);
};

// 检查是否是 Base64 图片
const isBase64Image = (str) => str.startsWith("data:image/");

/**
 * 把 ```lang\n...``` 渲染成代码卡片
 * 注意：要求开头的 ``` 后跟换行，避免把正文里偶然出现的三个反引号误判
 */
const parseCodeBlocks = (content) => {
  // 前后紧挨代码块的换行一并吃掉：代码卡片本身是块级元素（有外边距），
  // 否则在 white-space: pre-wrap 下会多渲染出空行，把气泡撑得很松散
  const codeBlockRegex = /\n*```[ \t]*([\w+#.-]*)[ \t]*\r?\n([\s\S]*?)```[ \t]*\n*/g;

  return content.replace(codeBlockRegex, (match, lang, rawCode) => {
    const language = (lang || "text").toLowerCase();
    const code = rawCode.replace(/\r?\n$/, "");
    const highlightedCode = highlightCode(code, language);

    return (
      `<pre class="code-block">` +
      `<div class="code-head">` +
      `<span class="code-lang">${language}</span>` +
      `<button class="copy-btn" type="button" data-copy>复制</button>` +
      `</div>` +
      `<code class="language-${language}">${highlightedCode}</code>` +
      `</pre>`
    );
  });
};

/* ---------------- 语法高亮 ---------------- */

const KEYWORDS = {
  javascript:
    "function let const var if else return for while do switch case default break continue new class extends import export from default async await try catch finally throw typeof instanceof in of this null undefined true false delete yield static get set",
  typescript:
    "function let const var if else return for while do switch case default break continue new class extends import export from default async await try catch finally throw typeof instanceof in of this null undefined true false delete yield static get set interface type enum implements private public protected readonly abstract declare namespace as keyof infer is any string number boolean void never unknown",
  python:
    "def class return if elif else for while in import from as with try except finally raise lambda pass break continue and or not is None True False async await global nonlocal yield assert del match case self",
  java:
    "public private protected class interface enum extends implements static final abstract synchronized volatile transient native void boolean byte char short int long float double String var if else for while do switch case default break continue return new try catch finally throw throws import package this super null true false instanceof record",
  c:
    "int long short char float double void signed unsigned struct union enum typedef static extern const volatile register auto if else for while do switch case default break continue return goto sizeof NULL true false bool",
  cpp:
    "int long short char float double void bool auto signed unsigned struct union enum typedef static extern const volatile register if else for while do switch case default break continue return goto sizeof NULL true false class public private protected virtual override final template typename namespace using new delete this nullptr try catch throw operator friend inline constexpr std string vector",
  csharp:
    "using namespace class struct interface enum public private protected internal static readonly const void int string bool double float decimal var if else for while foreach switch case default break continue return new try catch finally throw this base null true false async await override virtual abstract sealed partial",
  go:
    "package import func var const type struct interface map chan go defer if else for range switch case default break continue return fallthrough select nil true false make new len cap append",
  rust:
    "fn let mut const static struct enum impl trait pub use mod crate self super match if else for while loop in return break continue as where dyn ref move async await unsafe true false Some None Ok Err String Vec",
  php:
    "function class public private protected static return if else elseif foreach for while as echo print new try catch finally throw array null true false use namespace extends implements",
  sql:
    "SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE ALTER DROP INDEX JOIN LEFT RIGHT INNER OUTER ON GROUP BY ORDER HAVING LIMIT OFFSET AS AND OR NOT NULL IS IN LIKE BETWEEN DISTINCT UNION ALL COUNT SUM AVG MAX MIN",
  json: "true false null",
  bash:
    "if then else elif fi for in do done while case esac function echo export local return exit",
  shell:
    "if then else elif fi for in do done while case esac function echo export local return exit",
};

// 需要「#」作为注释的语言
const HASH_COMMENT_LANGS = new Set(["python", "bash", "shell"]);
// 严格区分大小写的语言（其余统一小写比对）
const CASE_SENSITIVE_LANGS = new Set(["sql"]);

const LANG_ALIAS = {
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  ts: "typescript",
  tsx: "typescript",
  py: "python",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  h: "c",
  hpp: "cpp",
  cs: "csharp",
  golang: "go",
  rs: "rust",
  sh: "bash",
  zsh: "bash",
  mysql: "sql",
  postgresql: "sql",
  jsonc: "json",
};

const normalizeLanguage = (language = "") => {
  const lang = String(language).toLowerCase();
  return LANG_ALIAS[lang] || lang;
};

const keywordSetCache = new Map();
const getKeywordSet = (lang) => {
  if (!keywordSetCache.has(lang)) {
    const raw = KEYWORDS[lang] || "";
    const words = CASE_SENSITIVE_LANGS.has(lang)
      ? raw.split(/\s+/).filter(Boolean)
      : raw.toLowerCase().split(/\s+/).filter(Boolean);
    keywordSetCache.set(lang, new Set(words));
  }
  return keywordSetCache.get(lang);
};

// 一次扫描匹配：注释 | 字符串 | 数字 | 标识符
const TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\d+(?:\.\d+)?)|([A-Za-z_$][\w$]*)/g;

/**
 * 高亮代码（入参为未转义的原始代码，内部先做 HTML 转义，
 * 这样 HTML / Vue / XML 示例代码不会把页面结构冲坏）
 */
const highlightCode = (rawCode, language) => {
  const lang = normalizeLanguage(language);
  const code = escapeHtml(rawCode);

  if (!KEYWORDS[lang]) return code; // 不支持的语言：原样安全输出

  const keywords = getKeywordSet(lang);
  const hashComment = HASH_COMMENT_LANGS.has(lang);
  const caseSensitive = CASE_SENSITIVE_LANGS.has(lang);

  return code.replace(TOKEN_RE, (match, comment, str, num, ident, offset, whole) => {
    if (comment) {
      // 非「# 注释」语言里出现的 #（如 C 的 #include）保持普通文本
      if (comment.startsWith("#") && !hashComment) return match;
      return `<span class="tok-comment">${match}</span>`;
    }
    if (str) return `<span class="tok-string">${match}</span>`;
    if (num) return `<span class="tok-number">${match}</span>`;
    if (ident) {
      // SQL 关键字表按大写存放，统一转大写比对；其余语言不区分大小写
      const key = caseSensitive ? ident.toUpperCase() : ident.toLowerCase();
      if (keywords.has(key)) return `<span class="tok-keyword">${match}</span>`;
      const next = whole.slice(offset + match.length);
      if (/^\s*\(/.test(next)) return `<span class="tok-function">${match}</span>`;
      return match;
    }
    return match;
  });
};

export { parseContent };