import { normalizeAppName } from "./grouping.js";
import { normalizeBoolean, normalizeString } from "./normalize.js";

export type DuplicateApp = {
  app: string;
  merge: boolean;
  ignoreTitle: string;
  ignoreBody: string;
};

type CompiledDuplicateApp = {
  merge: boolean;
  ignoreTitle: RegExp | null;
  ignoreBody: RegExp | null;
};

export type DuplicateApps = Map<string, CompiledDuplicateApp>;

export function normalizeDuplicateApp(candidate: unknown): DuplicateApp {
  const object = (candidate ?? {}) as Partial<DuplicateApp>;
  return {
    app: normalizeString(object.app, ""),
    merge: normalizeBoolean(object.merge, true),
    ignoreTitle: normalizeString(object.ignoreTitle, ""),
    ignoreBody: normalizeString(object.ignoreBody, ""),
  };
}

export function parseDuplicateApps(contents: string): DuplicateApp[] {
  try {
    const parsed = JSON.parse(contents);
    return Array.isArray(parsed) ? parsed.map(normalizeDuplicateApp) : [];
  } catch {
    return [];
  }
}

function compileIgnoredText(pattern: string) {
  if (!pattern.trim()) return null;
  try {
    return new RegExp(pattern, "i");
  } catch {
    return null;
  }
}

export function compileDuplicateApps(apps: DuplicateApp[]): DuplicateApps {
  const compiled: DuplicateApps = new Map();
  for (const { app, merge, ignoreTitle, ignoreBody } of apps) {
    const name = normalizeAppName(app);
    if (!name || compiled.has(name)) continue;
    compiled.set(name, {
      merge,
      ignoreTitle: compileIgnoredText(ignoreTitle),
      ignoreBody: compileIgnoredText(ignoreBody),
    });
  }
  return compiled;
}
