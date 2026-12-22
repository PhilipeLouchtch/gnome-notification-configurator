import { normalizeBoolean, normalizeString } from "./normalize.js";

export const GROUP_KEY = "group_key";
export const GROUPING_FIELDS = ["title", "body"] as const;

export type GroupingField = (typeof GROUPING_FIELDS)[number];

export type GroupingPattern = {
  field: GroupingField;
  pattern: string;
};

export type GroupingRule = {
  app: string;
  enabled: boolean;
  patterns: GroupingPattern[];
};

export type GroupingExpression = {
  expression: RegExp | null;
  captures: number;
  keyed: boolean;
};

type CompiledGroupingPattern = GroupingExpression & {
  field: GroupingField;
};

export type GroupingPatterns = Map<string, CompiledGroupingPattern[]>;

export function normalizeAppName(name: string) {
  return name.trim().toLowerCase();
}

function captureGroups(expression: RegExp) {
  const match = new RegExp(`(?:${expression.source})|`).exec("");
  return {
    count: (match?.length ?? 1) - 1,
    names: Object.keys(match?.groups ?? {}),
  };
}

export function compileGroupingExpression(pattern: string): GroupingExpression {
  if (!pattern.trim()) return { expression: null, captures: 0, keyed: false };
  const expression = new RegExp(pattern, "i");
  const groups = captureGroups(expression);
  return {
    expression,
    captures: groups.count,
    keyed: groups.names.includes(GROUP_KEY),
  };
}

export function normalizeGroupingRule(candidate: unknown): GroupingRule {
  const object = (candidate ?? {}) as Partial<GroupingRule>;
  const patterns: unknown[] = Array.isArray(object.patterns)
    ? object.patterns
    : [];
  return {
    app: normalizeString(object.app, ""),
    enabled: normalizeBoolean(object.enabled, true),
    patterns: patterns.map((pattern) => {
      const entry = (pattern ?? {}) as Partial<GroupingPattern>;
      return {
        field: entry.field === "body" ? "body" : "title",
        pattern: normalizeString(entry.pattern, ""),
      };
    }),
  };
}

export function parseGroupingRules(value: string): GroupingRule[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(normalizeGroupingRule) : [];
  } catch {
    return [];
  }
}

export function activeGroupingRules(rules: GroupingRule[]) {
  const active = new Map<string, GroupingRule>();
  for (const rule of rules) {
    const app = normalizeAppName(rule.app);
    if (rule.enabled && app && !active.has(app)) active.set(app, rule);
  }
  return active;
}

export function compileGroupingRules(rules: GroupingRule[]): GroupingPatterns {
  const grouping: GroupingPatterns = new Map();
  for (const [app, rule] of activeGroupingRules(rules)) {
    const patterns: CompiledGroupingPattern[] = [];
    for (const { field, pattern } of rule.patterns) {
      try {
        patterns.push({ field, ...compileGroupingExpression(pattern) });
      } catch {}
    }
    grouping.set(app, patterns);
  }
  return grouping;
}

export function resolveGroupKey(
  grouping: GroupingPatterns,
  app: string,
  title: string,
  body: string,
): string | null {
  const patterns = grouping.get(normalizeAppName(app)) ?? [];
  for (const { field, expression, keyed } of patterns) {
    const text = field === "title" ? title : body;
    let candidate: string | undefined = text;
    if (expression) {
      const match = expression.exec(text);
      candidate = keyed ? match?.groups?.[GROUP_KEY] : match?.[0];
    }
    const key = candidate?.trim();
    if (key) return key;
  }
  return null;
}
