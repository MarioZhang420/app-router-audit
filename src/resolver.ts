import fs from "node:fs";
import path from "node:path";

export interface TsPathAliases {
  baseUrl: string; // absolute path
  paths: Array<{ prefix: string; suffix: string; hasWildcard: boolean; targets: string[] }>;
}

const RESOLVE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

function stripJsonComments(input: string): string {
  let out = "";
  let inString = false;
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    const next = input[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\" && i + 1 < input.length) {
        out += next!;
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < input.length && input[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  // Remove trailing commas before } or ]
  return out.replace(/,(\s*[}\]])/g, "$1");
}

export function loadTsPathAliases(rootDir: string): TsPathAliases {
  const fallback: TsPathAliases = { baseUrl: rootDir, paths: [] };
  const candidates = ["tsconfig.json", "jsconfig.json"];

  for (const filename of candidates) {
    const fullPath = path.join(rootDir, filename);
    if (!fs.existsSync(fullPath)) continue;
    try {
      const raw = fs.readFileSync(fullPath, "utf8");
      const parsed = JSON.parse(stripJsonComments(raw)) as {
        compilerOptions?: {
          baseUrl?: string;
          paths?: Record<string, string[]>;
        };
      };
      const co = parsed.compilerOptions;
      if (!co) continue;
      const baseUrl = co.baseUrl ? path.resolve(rootDir, co.baseUrl) : rootDir;
      const paths: TsPathAliases["paths"] = [];
      if (co.paths) {
        for (const [pattern, targets] of Object.entries(co.paths)) {
          const starIdx = pattern.indexOf("*");
          if (starIdx === -1) {
            paths.push({ prefix: pattern, suffix: "", hasWildcard: false, targets });
          } else {
            paths.push({
              prefix: pattern.slice(0, starIdx),
              suffix: pattern.slice(starIdx + 1),
              hasWildcard: true,
              targets,
            });
          }
        }
      }
      return { baseUrl, paths };
    } catch {
      // Ignore malformed tsconfig silently so audit can still proceed
      continue;
    }
  }

  return fallback;
}

function tryResolveAsFile(candidate: string, fileSet: Set<string>): string | null {
  const norm = path.normalize(candidate);
  if (fileSet.has(norm)) return norm;

  // Handle TypeScript NodeNext `.js` -> `.ts`/`.tsx` imports
  if (/\.(m|c)?js$/.test(norm)) {
    const withoutExt = norm.replace(/\.(m|c)?js$/, "");
    for (const ext of [".ts", ".tsx", ".mts", ".cts"]) {
      const mapped = withoutExt + ext;
      if (fileSet.has(mapped)) return mapped;
    }
  }

  for (const ext of RESOLVE_EXTENSIONS) {
    const withExt = norm + ext;
    if (fileSet.has(withExt)) return withExt;
  }

  for (const ext of RESOLVE_EXTENSIONS) {
    const indexFile = path.join(norm, `index${ext}`);
    if (fileSet.has(indexFile)) return indexFile;
  }

  return null;
}

export function resolveImportToFile(
  specifier: string,
  fromAbsPath: string,
  aliases: TsPathAliases,
  fileSet: Set<string>,
): string | null {
  // Relative import
  if (specifier.startsWith("./") || specifier.startsWith("../") || specifier === ".") {
    return tryResolveAsFile(path.resolve(path.dirname(fromAbsPath), specifier), fileSet);
  }

  // Absolute path import
  if (path.isAbsolute(specifier)) {
    return tryResolveAsFile(specifier, fileSet);
  }

  // tsconfig paths alias match
  for (const entry of aliases.paths) {
    if (!entry.hasWildcard) {
      if (specifier !== entry.prefix) continue;
      for (const target of entry.targets) {
        const resolved = tryResolveAsFile(path.resolve(aliases.baseUrl, target), fileSet);
        if (resolved) return resolved;
      }
      continue;
    }
    if (specifier.startsWith(entry.prefix) && specifier.endsWith(entry.suffix)) {
      const matched = specifier.slice(
        entry.prefix.length,
        entry.suffix.length > 0 ? specifier.length - entry.suffix.length : undefined,
      );
      for (const target of entry.targets) {
        const replaced = target.replace("*", matched);
        const resolved = tryResolveAsFile(path.resolve(aliases.baseUrl, replaced), fileSet);
        if (resolved) return resolved;
      }
    }
  }

  return null;
}

export function matchesPackagePattern(specifier: string, pattern: string): boolean {
  if (pattern.endsWith("/")) {
    return specifier.startsWith(pattern);
  }
  return specifier === pattern || specifier.startsWith(`${pattern}/`);
}
