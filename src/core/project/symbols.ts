import type { Language } from './files';

/**
 * Reads the structure of a project from its source: Laravel routes,
 * controllers, models and their relations, migrations (tables and columns),
 * jobs, events, listeners, middleware, commands and schedules; Flutter
 * screens, widgets, state, services, API calls, models and navigation. Plain
 * pattern matching on the text, so it is fast, works offline and never runs
 * the code. Every symbol keeps its file and line.
 */

export type SymbolKind =
  | 'route'
  | 'controller'
  | 'action'
  | 'model'
  | 'relation'
  | 'table'
  | 'service'
  | 'middleware'
  | 'job'
  | 'event'
  | 'listener'
  | 'command'
  | 'schedule'
  | 'screen'
  | 'widget'
  | 'state'
  | 'api-call'
  | 'nav-route'
  | 'class'
  | 'function';

export interface CodeSymbol {
  kind: SymbolKind;
  /** "VisitController", "GET /api/visits", "visits", "VisitScreen". */
  name: string;
  path: string;
  /** 1-based line where it is declared. */
  line: number;
  /** "VisitController@store", "belongsTo User", "columns: started_at, ended_at". */
  detail?: string;
}

/** 1-based line number of a character offset. */
function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

const short = (cls: string) => cls.replace(/^\\/, '').split('\\').pop() ?? cls;

/** Laravel route files: routes/api.php is served under /api. */
function laravelRoutes(path: string, text: string): CodeSymbol[] {
  const out: CodeSymbol[] = [];
  const prefix = /(^|\/)routes\/api\.php$/.test(path) ? '/api' : '';
  const re =
    /Route::(get|post|put|patch|delete|options|any|resource|apiResource)\(\s*['"]([^'"]*)['"]\s*(?:,\s*(?:\[\s*([\w\\]+)::class\s*,\s*['"](\w+)['"]\s*\]|['"]([\w\\]+)@(\w+)['"]|([\w\\]+)::class))?/g;
  for (const m of text.matchAll(re)) {
    const verb = m[1]!.toLowerCase();
    const uri = `${prefix}/${m[2]!.replace(/^\/+/, '')}`.replace(/\/+$/, '') || '/';
    const controller = m[3] ?? m[5] ?? m[7];
    const action = m[4] ?? m[6];
    const name = verb === 'resource' || verb === 'apiresource' ? `RESOURCE ${uri}` : `${verb === 'any' ? 'ANY' : verb.toUpperCase()} ${uri}`;
    out.push({
      kind: 'route',
      name,
      path,
      line: lineAt(text, m.index!),
      detail: controller ? `${short(controller)}${action ? `@${action}` : ''}` : undefined,
    });
  }
  return out;
}

/** Folders that say what a Laravel class is. */
const LARAVEL_FOLDERS: Array<[RegExp, SymbolKind]> = [
  [/(^|\/)app\/Http\/Controllers\//, 'controller'],
  [/(^|\/)app\/Models\//, 'model'],
  [/(^|\/)app\/Http\/Middleware\//, 'middleware'],
  [/(^|\/)app\/Jobs\//, 'job'],
  [/(^|\/)app\/Events\//, 'event'],
  [/(^|\/)app\/Listeners\//, 'listener'],
  [/(^|\/)app\/Console\/Commands\//, 'command'],
  [/(^|\/)app\/(Services|Actions|Repositories)\//, 'service'],
];

function laravelClass(path: string, text: string): CodeSymbol[] {
  const out: CodeSymbol[] = [];
  const kind = LARAVEL_FOLDERS.find(([re]) => re.test(path))?.[1] ?? 'class';
  for (const m of text.matchAll(/^[ \t]*(?:abstract\s+|final\s+)?class\s+(\w+)(?:\s+extends\s+([\w\\]+))?/gm)) {
    out.push({ kind, name: m[1]!, path, line: lineAt(text, m.index!), detail: m[2] ? `extends ${short(m[2])}` : undefined });
    const className = m[1]!;
    if (kind === 'controller') {
      for (const a of text.matchAll(/public\s+function\s+(\w+)\s*\(/g)) {
        if (a[1] === '__construct') continue;
        out.push({ kind: 'action', name: `${className}@${a[1]}`, path, line: lineAt(text, a.index!) });
      }
    }
    if (kind === 'model') {
      const table = /protected\s+\$table\s*=\s*['"](\w+)['"]/.exec(text);
      if (table) out.push({ kind: 'table', name: table[1]!, path, line: lineAt(text, table.index), detail: `model ${className}` });
      const rel = /function\s+(\w+)\s*\([^)]*\)[^{]*\{\s*return\s+\$this->(hasMany|hasOne|belongsTo|belongsToMany|hasManyThrough|hasOneThrough|morphMany|morphOne|morphTo|morphToMany)\(\s*([\w\\]+)?(?:::class)?/g;
      for (const r of text.matchAll(rel)) {
        out.push({
          kind: 'relation',
          name: `${className}.${r[1]}`,
          path,
          line: lineAt(text, r.index!),
          detail: `${r[2]}${r[3] ? ` ${short(r[3])}` : ''}`,
        });
      }
    }
    if (kind === 'command') {
      const signature = /protected\s+\$signature\s*=\s*['"]([\w:-]+)/.exec(text);
      if (signature) out.push({ kind: 'command', name: signature[1]!, path, line: lineAt(text, signature.index), detail: className });
    }
  }
  // Schedules: app/Console/Kernel.php or routes/console.php.
  for (const s of text.matchAll(/->(?:command|job)\(\s*(?:['"]([\w:-]+)['"]|new\s+([\w\\]+)|([\w\\]+)::class)[^;]*?->(\w+)\(/g)) {
    out.push({ kind: 'schedule', name: s[1] ?? short(s[2] ?? s[3] ?? ''), path, line: lineAt(text, s.index!), detail: s[4] });
  }
  return out;
}

/** Migrations: tables created or changed, with their columns. */
function laravelMigration(path: string, text: string): CodeSymbol[] {
  const out: CodeSymbol[] = [];
  const re = /Schema::(create|table)\(\s*['"](\w+)['"]\s*,\s*function\s*\([^)]*\)\s*\{([\s\S]*?)\n\s*\}\s*\)/g;
  for (const m of text.matchAll(re)) {
    const columns = [...m[3]!.matchAll(/\$table->(\w+)\(\s*['"](\w+)['"]/g)].map((c) => `${c[2]} (${c[1]})`);
    const foreign = [...m[3]!.matchAll(/(?:foreignId\(\s*['"](\w+)['"]\s*\)\s*->constrained\(\s*(?:['"](\w+)['"])?|references\(\s*['"]\w+['"]\s*\)\s*->on\(\s*['"](\w+)['"])/g)].map(
      (f) => (f[1] ? `${f[1]} → ${f[2] ?? f[1].replace(/_id$/, 's')}` : `→ ${f[3]}`),
    );
    out.push({
      kind: 'table',
      name: m[2]!,
      path,
      line: lineAt(text, m.index!),
      detail: [`${m[1] === 'create' ? 'created' : 'changed'}`, columns.length ? `columns: ${columns.join(', ')}` : '', foreign.length ? `links: ${foreign.join(', ')}` : '']
        .filter(Boolean)
        .join('; '),
    });
  }
  return out;
}

/** Plain SQL schema files. */
function sqlSchema(path: string, text: string): CodeSymbol[] {
  return [...text.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"[]?(\w+)[`"\]]?\s*\(([\s\S]*?)\)\s*;/gi)].map((m) => ({
    kind: 'table' as const,
    name: m[1]!,
    path,
    line: lineAt(text, m.index!),
    detail: `columns: ${[...m[2]!.matchAll(/^[ \t]*[`"[]?(\w+)[`"\]]?\s+\w+/gm)]
      .map((c) => c[1])
      .filter((c) => !/^(PRIMARY|KEY|UNIQUE|CONSTRAINT|INDEX|FOREIGN)$/i.test(c!))
      .join(', ')}`,
  }));
}

const API_CALL = /\b(?:http|dio|_dio|client|_client|api|_api|apiClient|_http)\s*\.\s*(get|post|put|patch|delete)\s*(?:<[^>]*>)?\s*\(\s*(?:Uri\.parse\(\s*)?(?:['"]([^'"]+)['"]|(?:'\$\{?[\w.]+\}?|"\$\{?[\w.]+\}?)([^'"]*)['"])/g;

function flutter(path: string, text: string): CodeSymbol[] {
  const out: CodeSymbol[] = [];
  const inScreens = /(^|\/)(screens?|pages?|views?)\//.test(path);
  for (const m of text.matchAll(/^[ \t]*(?:abstract\s+)?class\s+(\w+)(?:<[^>]*>)?(?:\s+extends\s+([\w.]+)(?:<([\w.]+)>)?)?(?:\s+with\s+[\w, ]+)?(?:\s+implements\s+[\w, ]+)?\s*\{/gm)) {
    const name = m[1]!;
    const base = m[2] ?? '';
    const line = lineAt(text, m.index!);
    if (/^(StatelessWidget|StatefulWidget|HookWidget|ConsumerWidget|ConsumerStatefulWidget|GetView|GetWidget)$/.test(base)) {
      const screen = inScreens || /(Screen|Page|View)$/.test(name);
      out.push({ kind: screen ? 'screen' : 'widget', name, path, line, detail: `extends ${base}` });
    } else if (base === 'State' || /^(ConsumerState)$/.test(base)) {
      out.push({ kind: 'state', name, path, line, detail: m[3] ? `state of ${m[3]}` : undefined });
    } else if (/^(ChangeNotifier|Cubit|Bloc|GetxController|StateNotifier|Notifier|AsyncNotifier)$/.test(base)) {
      out.push({ kind: 'state', name, path, line, detail: `extends ${base}` });
    } else if (/(Service|Api|ApiClient|Repository|Provider|Client)$/.test(name) || /(^|\/)(services?|api|repositories|data)\//.test(path)) {
      out.push({ kind: 'service', name, path, line });
    } else if (/fromJson|toJson/.test(text) && /(^|\/)models?\//.test(path)) {
      out.push({ kind: 'model', name, path, line });
    } else {
      out.push({ kind: 'class', name, path, line });
    }
  }
  for (const m of text.matchAll(API_CALL)) {
    const endpoint = (m[2] ?? m[3] ?? '').replace(/^https?:\/\/[^/]+/, '');
    if (!endpoint) continue;
    out.push({ kind: 'api-call', name: `${m[1]!.toUpperCase()} ${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`, path, line: lineAt(text, m.index!) });
  }
  // Navigation: GoRoute(path: '/visits', …) and routes: {'/visits': (context) => VisitScreen()}.
  for (const m of text.matchAll(/GoRoute\(\s*(?:name:\s*['"][^'"]*['"]\s*,\s*)?path:\s*['"]([^'"]+)['"]/g)) {
    const after = text.slice(m.index! + m[0].length, m.index! + m[0].length + 200).split('GoRoute(')[0]!;
    const screen = /=>\s*(?:const\s+)?(\w+)\(/.exec(after)?.[1];
    out.push({ kind: 'nav-route', name: m[1]!, path, line: lineAt(text, m.index!), detail: screen });
  }
  for (const m of text.matchAll(/['"](\/[\w/-]*)['"]\s*:\s*\([^)]*\)\s*=>\s*(?:const\s+)?(\w+)\(/g)) {
    out.push({ kind: 'nav-route', name: m[1]!, path, line: lineAt(text, m.index!), detail: m[2] });
  }
  return out;
}

/** JavaScript and TypeScript: Express-style routes, classes, exported functions and components. */
function script(path: string, text: string): CodeSymbol[] {
  const out: CodeSymbol[] = [];
  for (const m of text.matchAll(/\b(?:app|router|server)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g)) {
    out.push({ kind: 'route', name: `${m[1]!.toUpperCase()} ${m[2]}`, path, line: lineAt(text, m.index!) });
  }
  for (const m of text.matchAll(/^[ \t]*export\s+(?:default\s+)?(?:async\s+)?(class|function)\s+(\w+)/gm)) {
    const name = m[2]!;
    const component = /^[A-Z]/.test(name) && /\.(jsx|tsx)$/.test(path);
    out.push({ kind: m[1] === 'class' ? 'class' : component ? 'widget' : 'function', name, path, line: lineAt(text, m.index!) });
  }
  for (const m of text.matchAll(/^[ \t]*export\s+const\s+([A-Z]\w*)\s*(?::[^=]+)?=\s*(?:\([^)]*\)|\w+)\s*=>/gm)) {
    if (/\.(jsx|tsx)$/.test(path)) out.push({ kind: 'widget', name: m[1]!, path, line: lineAt(text, m.index!) });
  }
  for (const m of text.matchAll(/\b(?:fetch|axios\.(get|post|put|patch|delete)|api\.(get|post|put|patch|delete))\(\s*['"`]([^'"`]+)['"`]/g)) {
    const verb = (m[1] ?? m[2] ?? 'get').toUpperCase();
    out.push({ kind: 'api-call', name: `${verb} ${m[3]!.replace(/^https?:\/\/[^/]+/, '')}`, path, line: lineAt(text, m.index!) });
  }
  return out;
}

/** Other languages: class and function names, so they can still be found by name. */
function generic(path: string, text: string): CodeSymbol[] {
  const out: CodeSymbol[] = [];
  for (const m of text.matchAll(/^[ \t]*(?:public\s+|private\s+|internal\s+|open\s+|abstract\s+|final\s+|data\s+)*(?:class|struct|interface|enum|object)\s+(\w+)/gm)) {
    out.push({ kind: 'class', name: m[1]!, path, line: lineAt(text, m.index!) });
  }
  for (const m of text.matchAll(/^[ \t]*(?:def|func|fun)\s+(\w+)/gm)) out.push({ kind: 'function', name: m[1]!, path, line: lineAt(text, m.index!) });
  return out;
}

export function extractSymbols(path: string, language: Language, text: string): CodeSymbol[] {
  switch (language) {
    case 'php':
      if (/(^|\/)routes\/[\w-]+\.php$/.test(path)) return [...laravelRoutes(path, text), ...laravelClass(path, text)];
      if (/(^|\/)database\/migrations\//.test(path)) return laravelMigration(path, text);
      return laravelClass(path, text);
    case 'dart':
      return flutter(path, text);
    case 'javascript':
    case 'typescript':
    case 'vue':
      return script(path, text);
    case 'sql':
      return sqlSchema(path, text);
    case 'python':
    case 'java':
    case 'kotlin':
    case 'swift':
    case 'go':
    case 'ruby':
    case 'csharp':
      return generic(path, text);
    default:
      return [];
  }
}

/** "/api/visits/{visit}" and "/api/visits/$id" → "/api/visits/:". Used to match app calls to server routes. */
export function normaliseEndpoint(endpoint: string): string {
  return (
    endpoint
      .split('?')[0]!
      .replace(/^(GET|POST|PUT|PATCH|DELETE|ANY|RESOURCE)\s+/i, '')
      .replace(/\{[^}]+\}|\$\{[^}]+\}|\$\w+|:\w+|<[^>]+>/g, ':')
      .replace(/\/+$/, '')
      .toLowerCase() || '/'
  );
}

/**
 * Links across the stack: each app API call to the server route that
 * serves it ("GET /api/visits" in a Flutter service → the Laravel route and
 * its controller action). A call without "/api" also matches "/api/…".
 */
export function linkEndpoints(symbols: CodeSymbol[]): Array<{ call: CodeSymbol; route: CodeSymbol }> {
  const routes = symbols.filter((s) => s.kind === 'route');
  const links: Array<{ call: CodeSymbol; route: CodeSymbol }> = [];
  for (const call of symbols.filter((s) => s.kind === 'api-call')) {
    const verb = call.name.split(' ')[0]!;
    const end = normaliseEndpoint(call.name);
    const route = routes.find((r) => {
      const rEnd = normaliseEndpoint(r.name);
      const sameVerb = r.name.startsWith(`${verb} `) || r.name.startsWith('ANY ') || r.name.startsWith('RESOURCE ');
      const resourceMatch = r.name.startsWith('RESOURCE ') && (end === rEnd || end.startsWith(`${rEnd}/`) || `/api${end}`.startsWith(rEnd));
      return sameVerb && (rEnd === end || rEnd === `/api${end}` || resourceMatch);
    });
    if (route) links.push({ call, route });
  }
  return links;
}
