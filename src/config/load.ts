import fs from 'node:fs';
import path from 'node:path';
import { JSON_SCHEMA, load as loadYaml, YAMLException } from 'js-yaml';
import { MiaConfigSchema, type MiaConfig } from './schema.js';

export interface ConfigIssue {
  path: string;
  message: string;
  hint: string;
}

export type LoadConfigResult =
  | { ok: true; path: string; config: MiaConfig }
  | { ok: false; path: string; issues: ConfigIssue[] };

function formatIssuePath(segments: readonly PropertyKey[]): string {
  if (segments.length === 0) {
    return '<root>';
  }
  return segments.map((s) => String(s)).join('.');
}

function deriveActionHint(pathStr: string, message: string, code: string): string {
  if (code === 'unrecognized_keys') {
    return `Remove or rename unrecognized keys under "${pathStr}" to match schema/mia.config.schema.json.`;
  }
  if (pathStr === 'config_version') {
    return 'Set "config_version: 1" at the top of your mia.config.yaml.';
  }
  if (pathStr === 'default_model') {
    return 'Set "default_model" to a non-empty paid fallback model id (fail-open target for I10).';
  }
  if (pathStr.startsWith('tiers.')) {
    return 'Ensure all five tiers (smallest, small, medium, big, biggest) define valid slots and ascend monotonically.';
  }
  if (pathStr.startsWith('budgets.')) {
    return 'Ensure positive USD ceilings with per_turn_usd <= per_session_usd <= per_day_usd.';
  }
  if (message.toLowerCase().includes('expected')) {
    return `Update "${pathStr}" to match the expected type/value in mia.config.example.yaml.`;
  }
  return `Fix "${pathStr}" according to schema/mia.config.schema.json.`;
}

export function loadConfigFromYamlString(
  rawYaml: string,
  sourcePath = '<inline>',
): LoadConfigResult {
  let parsed: unknown;
  try {
    parsed = loadYaml(rawYaml, {
      filename: sourcePath,
      schema: JSON_SCHEMA,
    });
  } catch (err) {
    if (err instanceof YAMLException) {
      return {
        ok: false,
        path: sourcePath,
        issues: [
          {
            path: '<yaml>',
            message: `Invalid YAML syntax: ${err.message}`,
            hint: 'Check indentation (use spaces, not tabs), colons, and string quoting.',
          },
        ],
      };
    }
    return {
      ok: false,
      path: sourcePath,
      issues: [
        {
          path: '<yaml>',
          message:
            err instanceof Error ? err.message : 'Failed to parse YAML input',
          hint: 'Ensure the configuration file contains valid YAML.',
        },
      ],
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      path: sourcePath,
      issues: [
        {
          path: '<root>',
          message: 'Configuration must be a non-empty YAML object/mapping.',
          hint: 'Start from mia.config.example.yaml with "config_version: 1".',
        },
      ],
    };
  }

  const validation = MiaConfigSchema.safeParse(parsed);
  if (!validation.success) {
    const issues: ConfigIssue[] = validation.error.issues.map((issue) => {
      const pathStr = formatIssuePath(issue.path);
      return {
        path: pathStr,
        message: issue.message,
        hint: deriveActionHint(pathStr, issue.message, issue.code),
      };
    });
    return { ok: false, path: sourcePath, issues };
  }

  return {
    ok: true,
    path: sourcePath,
    config: validation.data,
  };
}

export function loadConfig(configPath = 'mia.config.yaml'): LoadConfigResult {
  const resolved = path.resolve(configPath);
  if (!fs.existsSync(resolved)) {
    return {
      ok: false,
      path: resolved,
      issues: [
        {
          path: '<file>',
          message: `Configuration file not found at "${resolved}".`,
          hint: 'Copy mia.config.example.yaml to mia.config.yaml or pass --config <path>.',
        },
      ],
    };
  }

  let raw: string;
  try {
    raw = fs.readFileSync(resolved, 'utf8');
  } catch (err) {
    return {
      ok: false,
      path: resolved,
      issues: [
        {
          path: '<file>',
          message: `Cannot read configuration file at "${resolved}": ${err instanceof Error ? err.message : 'unknown error'}`,
          hint: 'Verify that the path points to a readable YAML file.',
        },
      ],
    };
  }

  return loadConfigFromYamlString(raw, resolved);
}
