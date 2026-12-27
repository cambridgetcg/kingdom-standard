// The deliberately small kingdom.yaml subset shared by the evidence reader
// and kingdom-check. It parses only the canonical top-level `adopts` list.
// Anything outside this subset remains unknown; no general YAML is executed.

export const MAX_ADOPTION_ENTRIES = 64;

const ADOPTION_ID_RE =
  /^[a-z0-9][a-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

function validAdoptionIds(values) {
  return (
    values.length <= MAX_ADOPTION_ENTRIES &&
    new Set(values).size === values.length &&
    values.every((value) => ADOPTION_ID_RE.test(value))
  );
}

function valueWithoutComment(raw) {
  let quote = null;
  let escaped = false;
  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (character === "'" && raw[index + 1] === "'") index += 1;
      else if (character === "'") quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (
      character === "#" &&
      (index === 0 || /\s/.test(raw[index - 1]))
    ) {
      return raw.slice(0, index).trimEnd();
    }
  }
  return raw.trimEnd();
}

function supportedCardValue(raw) {
  const value = valueWithoutComment(raw).trim();
  if (value === "") return true;
  if (value.startsWith("[")) {
    return /^\[\s*(?:[A-Za-z0-9][A-Za-z0-9._/-]*(?:\s*,\s*[A-Za-z0-9][A-Za-z0-9._/-]*)*)?\s*\]$/.test(
      value,
    );
  }
  if (value.startsWith('"')) {
    try {
      return typeof JSON.parse(value) === "string";
    } catch {
      return false;
    }
  }
  if (value.startsWith("'")) return /^'(?:[^']|'')*'$/.test(value);
  return (
    !/^[\]\{\},#&*!|>%@`"']/.test(value) &&
    !/^(?:-|\?|:)(?:\s|$)/.test(value) &&
    !/[\[\]\{\}]/.test(value) &&
    !/:\s/.test(value) &&
    !/:$/.test(value)
  );
}

function usesSupportedCardSyntax(lines) {
  const keys = new Set();
  let adoptionBlock = false;
  for (const line of lines) {
    if (
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffe\uffff]/.test(
        line,
      ) ||
      line.includes("\t")
    ) {
      return false;
    }
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    if (/^\s/.test(line)) {
      const item = /^  - ([^\s#]+)(?: +#.*)? *$/.exec(line);
      if (!adoptionBlock || !item || !ADOPTION_ID_RE.test(item[1])) {
        return false;
      }
      continue;
    }
    adoptionBlock = false;
    const mapping =
      /^([A-Za-z_][A-Za-z0-9_-]*):(?: +(.*))?$/.exec(line);
    if (!mapping) return false;
    const [, key, rawValue = ""] = mapping;
    if (keys.has(key) || !supportedCardValue(rawValue)) return false;
    keys.add(key);
    if (key === "adopts" && valueWithoutComment(rawValue).trim() === "") {
      adoptionBlock = true;
    }
  }
  return true;
}

function decodeUtf8(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function parseKingdomCardAdopts(bytes) {
  const text = decodeUtf8(bytes);
  if (text === null) return { state: "invalid-utf8", adopts: null };
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (
    lines.some((line) => /^(?:---|\.\.\.)\s*(?:#.*)?$/.test(line)) ||
    !usesSupportedCardSyntax(lines)
  ) {
    return { state: "unparsed", adopts: null };
  }

  const declarations = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => /^adopts:/.test(line));
  if (declarations.length === 0) {
    return { state: "not-declared", adopts: null };
  }
  if (declarations.length !== 1) {
    return { state: "unparsed", adopts: null };
  }

  const { line, index } = declarations[0];
  const flow = /^adopts: +\[([^\]]*)\](?: +#.*)? *$/.exec(line);
  if (flow) {
    const adopts =
      flow[1].trim() === ""
        ? []
        : flow[1].split(",").map((entry) => entry.trim());
    return validAdoptionIds(adopts)
      ? { state: "parsed", adopts }
      : { state: "unparsed", adopts: null };
  }

  if (!/^adopts:(?: +#.*)? *$/.test(line)) {
    return { state: "unparsed", adopts: null };
  }
  const adopts = [];
  for (let at = index + 1; at < lines.length; at += 1) {
    const candidate = lines[at];
    if (/^\s*(?:#.*)?$/.test(candidate)) continue;
    if (/^\S/.test(candidate)) break;
    const item = /^  - ([^\s#]+)(?: +#.*)? *$/.exec(candidate);
    if (!item || adopts.length >= MAX_ADOPTION_ENTRIES) {
      return { state: "unparsed", adopts: null };
    }
    adopts.push(item[1]);
  }
  return adopts.length > 0 && validAdoptionIds(adopts)
    ? { state: "parsed", adopts }
    : { state: "unparsed", adopts: null };
}
