import { describe, expect, it } from 'vitest';
import { detectFrameworks, gitignorePatterns, isDataDump, languageOf, looksBinary, matchesPattern, redactSecrets, skipReason } from '../../../src/core/project/files';
import { chunkCode, CodeIndex, codeTerms, evidenceSources, findExact, formatEvidence, type CodeChunk } from '../../../src/core/project/search';
import { extractSymbols, linkEndpoints, normaliseEndpoint, type CodeSymbol } from '../../../src/core/project/symbols';

const ROUTES = `<?php
use App\\Http\\Controllers\\VisitController;
use Illuminate\\Support\\Facades\\Route;

Route::middleware('auth:sanctum')->group(function () {
    Route::get('/visits', [VisitController::class, 'index']);
    Route::post('visits/{visit}/end', [VisitController::class, 'end']);
    Route::apiResource('attendance', AttendanceController::class);
});
`;

const CONTROLLER = `<?php
namespace App\\Http\\Controllers;

class VisitController extends Controller
{
    public function __construct(private VisitService $visits) {}

    public function index()
    {
        return Visit::with('fieldManager')->latest()->paginate();
    }

    public function end(Visit $visit)
    {
        $visit->ended_at = now();
        $visit->duration_minutes = $visit->started_at->diffInMinutes($visit->ended_at);
        $visit->save();
        return $visit;
    }
}
`;

const MODEL = `<?php
namespace App\\Models;

class Visit extends Model
{
    protected $table = 'field_visits';

    public function fieldManager()
    {
        return $this->belongsTo(User::class);
    }

    public function photos()
    {
        return $this->hasMany(VisitPhoto::class);
    }
}
`;

const MIGRATION = `<?php
return new class extends Migration {
    public function up(): void
    {
        Schema::create('field_visits', function (Blueprint $table) {
            $table->id();
            $table->foreignId('user_id')->constrained();
            $table->timestamp('started_at');
            $table->timestamp('ended_at')->nullable();
            $table->integer('duration_minutes')->nullable();
        });
    }
};
`;

const SCREEN = `import 'package:flutter/material.dart';

class VisitScreen extends StatefulWidget {
  const VisitScreen({super.key});
  @override
  State<VisitScreen> createState() => _VisitScreenState();
}

class _VisitScreenState extends State<VisitScreen> {
  @override
  Widget build(BuildContext context) => const Placeholder();
}
`;

const SERVICE = `class VisitService {
  final Dio dio;
  VisitService(this.dio);

  Future<void> endVisit(int id) async {
    await dio.post('/visits/$id/end');
  }

  Future<List> visits() => dio.get('/api/visits');
}
`;

const ROUTER = `final router = GoRouter(routes: [
  GoRoute(path: '/visit', builder: (context, state) => const VisitScreen()),
]);
`;

describe('which files are read', () => {
  it('skips dependencies, builds, secrets and lock files', () => {
    expect(skipReason('vendor/laravel/framework/src/Foundation.php', 100)).toBe('excluded folder');
    expect(skipReason('app/node_modules/x/index.js', 100)).toBe('excluded folder');
    expect(skipReason('storage/logs/laravel.log', 100)).toBe('excluded folder');
    expect(skipReason('.env', 10)).toBe('secret');
    expect(skipReason('.env.production', 10)).toBe('secret');
    expect(skipReason('android/app/google-services.json', 10)).toBe('secret');
    expect(skipReason('certs/server.key', 10)).toBe('secret');
    expect(skipReason('composer.lock', 10)).toBe('secret');
    expect(skipReason('database/backup.sqlite', 10)).toBe('secret');
    expect(skipReason('public/images/logo.png', 10)).toBe('not code or docs');
    expect(skipReason('app/Big.php', 900_000)).toBe('too large');
    expect(skipReason('app/Http/Controllers/VisitController.php', 900)).toBeNull();
    expect(skipReason('lib/screens/visit_screen.dart', 900)).toBeNull();
    expect(skipReason('docs/api.md', 900)).toBeNull();
  });

  it('follows the owner exclusions and .gitignore', () => {
    const rules = { dirs: ['tests'], patterns: gitignorePatterns('# comment\n*.spec.ts\n/legacy/\n!keep.php\n') };
    expect(skipReason('tests/Feature/VisitTest.php', 10, rules)).toBe('excluded folder');
    expect(skipReason('src/visit.spec.ts', 10, rules)).toBe('ignored');
    expect(skipReason('legacy/old.php', 10, rules)).toBe('ignored');
    expect(skipReason('app/legacy/old.php', 10, rules)).toBeNull();
    expect(matchesPattern('a/b/c.log', '*.log')).toBe(true);
    expect(matchesPattern('docs/old/x.md', 'docs/**')).toBe(true);
  });

  it('knows languages, binaries and data dumps', () => {
    expect(languageOf('resources/views/visit.blade.php')).toBe('blade');
    expect(languageOf('lib/main.dart')).toBe('dart');
    expect(looksBinary(new Uint8Array([80, 75, 3, 4, 0, 1]))).toBe(true);
    expect(looksBinary(new TextEncoder().encode('<?php echo 1;'))).toBe(false);
    expect(isDataDump('db/dump.sql', 'INSERT INTO users VALUES (1);\n'.repeat(30))).toBe(true);
    expect(isDataDump('db/schema.sql', 'CREATE TABLE users (id int);')).toBe(false);
  });

  it('hides secret values but keeps config lookups', () => {
    const { text, hidden } = redactSecrets(
      [
        "'password' => 'Sup3rSecret!',",
        "'key' => env('APP_KEY'),",
        "'secret' => env('STRIPE_SECRET'),",
        'const token = "ghp_abcdefghijklmnopqrstuvwxyz123456";',
        'STRIPE=sk_live_abcdefghijklmnop',
        '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----',
      ].join('\n'),
    );
    expect(text).toContain("'password' => '[hidden]'");
    expect(text).toContain("env('APP_KEY')");
    expect(text).not.toContain('Sup3rSecret');
    expect(text).not.toContain('ghp_abc');
    expect(text).not.toContain('sk_live_');
    expect(text).toContain('[private key hidden]');
    expect(hidden).toBe(4);
  });

  it('recognises Laravel and Flutter projects', () => {
    expect(detectFrameworks(['artisan', 'composer.json', 'app/Models/Visit.php'])).toEqual(['laravel']);
    expect(detectFrameworks(['pubspec.yaml', 'lib/main.dart'], () => 'dependencies:\n  flutter:\n    sdk: flutter')).toEqual(['flutter']);
    expect(detectFrameworks(['package.json'], (p) => (p === 'package.json' ? '{"dependencies":{"react":"18","next":"14"}}' : undefined)).sort()).toEqual(['next', 'react']);
    expect(detectFrameworks(['package.json'], () => '{"dependencies":{"express":"4"}}')).toEqual(['node']);
  });
});

describe('project structure', () => {
  const symbols: CodeSymbol[] = [
    ...extractSymbols('routes/api.php', 'php', ROUTES),
    ...extractSymbols('app/Http/Controllers/VisitController.php', 'php', CONTROLLER),
    ...extractSymbols('app/Models/Visit.php', 'php', MODEL),
    ...extractSymbols('database/migrations/2024_01_01_create_field_visits_table.php', 'php', MIGRATION),
    ...extractSymbols('lib/screens/visit_screen.dart', 'dart', SCREEN),
    ...extractSymbols('lib/services/visit_service.dart', 'dart', SERVICE),
    ...extractSymbols('lib/router.dart', 'dart', ROUTER),
  ];
  const find = (kind: string, name: string) => symbols.find((s) => s.kind === kind && s.name === name);

  it('reads Laravel routes with their controller actions and lines', () => {
    expect(find('route', 'GET /api/visits')).toMatchObject({ path: 'routes/api.php', line: 6, detail: 'VisitController@index' });
    expect(find('route', 'POST /api/visits/{visit}/end')).toMatchObject({ detail: 'VisitController@end', line: 7 });
    expect(find('route', 'RESOURCE /api/attendance')).toMatchObject({ detail: 'AttendanceController' });
  });

  it('reads controllers, actions, models, relations and tables', () => {
    expect(find('controller', 'VisitController')).toMatchObject({ line: 4, detail: 'extends Controller' });
    expect(find('action', 'VisitController@end')).toMatchObject({ line: 13 });
    expect(find('action', 'VisitController@__construct')).toBeUndefined();
    expect(find('model', 'Visit')).toBeTruthy();
    expect(find('relation', 'Visit.fieldManager')).toMatchObject({ detail: 'belongsTo User' });
    expect(find('relation', 'Visit.photos')).toMatchObject({ detail: 'hasMany VisitPhoto' });
    expect(find('table', 'field_visits')?.detail).toBe('model Visit');
    const migration = symbols.find((s) => s.kind === 'table' && s.path.startsWith('database/'));
    expect(migration?.detail).toContain('started_at (timestamp)');
    expect(migration?.detail).toContain('duration_minutes (integer)');
    expect(migration?.detail).toContain('user_id → users');
  });

  it('reads Flutter screens, state, services, API calls and navigation', () => {
    expect(find('screen', 'VisitScreen')).toMatchObject({ path: 'lib/screens/visit_screen.dart', line: 3 });
    expect(find('state', '_VisitScreenState')?.detail).toBe('state of VisitScreen');
    expect(find('service', 'VisitService')).toBeTruthy();
    expect(find('api-call', 'POST /visits/$id/end')).toMatchObject({ line: 6 });
    expect(find('api-call', 'GET /api/visits')).toBeTruthy();
    expect(find('nav-route', '/visit')?.detail).toBe('VisitScreen');
  });

  it('links app API calls to the Laravel routes that serve them', () => {
    expect(normaliseEndpoint('POST /api/visits/{visit}/end')).toBe('/api/visits/:/end');
    expect(normaliseEndpoint('/visits/$id/end')).toBe('/visits/:/end');
    const links = linkEndpoints(symbols).map((l) => `${l.call.name} → ${l.route.detail}`);
    expect(links).toContain('POST /visits/$id/end → VisitController@end');
    expect(links).toContain('GET /api/visits → VisitController@index');
  });

  it('reads plain SQL schemas and JavaScript routes', () => {
    const sql = extractSymbols('db/schema.sql', 'sql', 'CREATE TABLE `visits` (\n  `id` int NOT NULL,\n  `ended_at` datetime,\n  PRIMARY KEY (`id`)\n);');
    expect(sql[0]).toMatchObject({ kind: 'table', name: 'visits', detail: 'columns: id, ended_at' });
    const js = extractSymbols('server/routes.ts', 'typescript', "router.get('/visits', list);\nexport async function list() {}");
    expect(js.map((s) => `${s.kind} ${s.name}`)).toEqual(['route GET /visits', 'function list']);
  });
});

describe('code search', () => {
  const files = [
    { path: 'app/Http/Controllers/VisitController.php', language: 'php' as const, text: CONTROLLER },
    { path: 'app/Models/Visit.php', language: 'php' as const, text: MODEL },
    { path: 'database/migrations/create_field_visits.php', language: 'php' as const, text: MIGRATION },
    { path: 'lib/screens/visit_screen.dart', language: 'dart' as const, text: SCREEN },
    { path: 'lib/services/visit_service.dart', language: 'dart' as const, text: SERVICE },
    { path: 'app/Http/Controllers/InvoiceController.php', language: 'php' as const, text: '<?php\nclass InvoiceController {\n  public function pdf() { return Invoice::render(); }\n}\n' },
  ];
  const chunks: CodeChunk[] = files.flatMap((f) => chunkCode(f.path, f.language, f.text).map((c, i) => ({ ...c, id: `${f.path}#${i}` })));
  const symbols = files.flatMap((f) => extractSymbols(f.path, f.language, f.text));
  const index = new CodeIndex(chunks, symbols);

  it('splits code into numbered chunks', () => {
    const long = Array.from({ length: 150 }, (_, i) => `line ${i + 1}`).join('\n');
    const parts = chunkCode('x.php', 'php', long);
    expect(parts[0]).toMatchObject({ startLine: 1 });
    expect(parts.at(-1)!.endLine).toBe(150);
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.startLine).toBe(parts[i - 1]!.endLine + 1);
  });

  it('splits code words', () => {
    expect(codeTerms('VisitController@end duration_minutes')).toEqual(['visit', 'controller', 'end', 'duration', 'minut']);
  });

  it('finds the code behind a question asked on a call', () => {
    const hits = index.search('How is the visit duration calculated when a visit ends?');
    expect(hits[0]!.chunk.path).toBe('app/Http/Controllers/VisitController.php');
    expect(hits.some((h) => h.chunk.path.includes('Invoice'))).toBe(false);
    const evidence = formatEvidence(hits, 3000);
    expect(evidence).toContain('app/Http/Controllers/VisitController.php:1-');
    expect(evidence).toContain('diffInMinutes');
    expect(evidenceSources(hits)[0]).toMatch(/^app\/Http\/Controllers\/VisitController\.php:\d+$/);
  });

  it('finds symbols by name and exact text', () => {
    expect(index.findSymbols('visit controller')[0]!.name).toBe('VisitController');
    expect(index.findSymbols('visit screen').map((s) => s.name)).toContain('VisitScreen');
    expect(findExact(files, 'diffInMinutes')).toEqual([
      { path: 'app/Http/Controllers/VisitController.php', line: 16, text: "$visit->duration_minutes = $visit->started_at->diffInMinutes($visit->ended_at);" },
    ]);
  });

  it('keeps evidence within the budget and returns nothing for unrelated words', () => {
    expect(formatEvidence(index.search('visit'), 500).length).toBeLessThanOrEqual(520);
    expect(index.search('the and of')).toEqual([]);
  });
});
