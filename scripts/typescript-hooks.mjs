// Lets a Node script import the app's TypeScript as it is, without a build: the resolver's fixture
// tools (scripts/fixtures-record.mjs, scripts/fixtures-report.mjs) import the resolver service,
// the sources and the store through it.
//
//   import { registerTypeScript } from './typescript-hooks.mjs';
//   registerTypeScript();
//   const { something } = await import('../src/main/....ts');
//
// Why not Node's own type stripping, as scripts/fixtures-capture.mjs uses: the resolver's modules
// use TypeScript that cannot simply be erased (a parameter property in core/score.ts), and Node 26
// no longer has `--experimental-transform-types`. So each `.ts` file is compiled on load with the
// repo's own TypeScript (`transpileModule`, one file at a time, which the repo's settings allow:
// `isolatedModules` and `verbatimModuleSyntax` are on), and no dependency is added.
//
// Resolving, the way Vite and vitest do for the same files:
// - `@shared/...` is src/shared/... (the alias in electron.vite.config.ts and vitest.config.mts);
// - a relative import without an extension, from a `.ts` file, is `<path>.ts`, or
//   `<path>/index.ts` for a folder (`../core`).
// Everything else (node: builtins, packages such as better-sqlite3) is left to Node.
//
// Not a type check: `npm run typecheck` is. A compile error that `transpileModule` reports (a
// syntax error) is thrown with the file's name.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHARED = join(ROOT, 'src', 'shared');

const COMPILER_OPTIONS = {
  module: ts.ModuleKind.ESNext,
  target: ts.ScriptTarget.ES2023,
  verbatimModuleSyntax: true,
  isolatedModules: true,
  // Stack traces point at the TypeScript lines.
  inlineSourceMap: true,
  inlineSources: true,
};

const isFile = (path) => existsSync(path) && statSync(path).isFile();

/** The `.ts` file a path without an extension names, or null. */
function typeScriptFile(path) {
  for (const candidate of [path, `${path}.ts`, join(path, 'index.ts')]) {
    if (candidate.endsWith('.ts') && isFile(candidate)) return candidate;
  }
  return null;
}

let registered = false;

export function registerTypeScript() {
  if (registered) return;
  registered = true;
  process.setSourceMapsEnabled(true);
  registerHooks({
    resolve(specifier, context, nextResolve) {
      let path = null;
      if (specifier.startsWith('@shared/')) {
        path = typeScriptFile(join(SHARED, specifier.slice('@shared/'.length)));
      } else if (
        (specifier.startsWith('./') || specifier.startsWith('../')) &&
        context.parentURL?.endsWith('.ts')
      ) {
        path = typeScriptFile(fileURLToPath(new URL(specifier, context.parentURL)));
      }
      if (path === null) return nextResolve(specifier, context);
      return { url: pathToFileURL(path).href, format: 'module', shortCircuit: true };
    },
    load(url, context, nextLoad) {
      if (!url.startsWith('file:') || !url.endsWith('.ts')) return nextLoad(url, context);
      const fileName = fileURLToPath(url);
      const output = ts.transpileModule(readFileSync(fileName, 'utf8'), {
        fileName,
        compilerOptions: COMPILER_OPTIONS,
        reportDiagnostics: true,
      });
      const errors = (output.diagnostics ?? []).filter(
        (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
      );
      if (errors.length > 0) {
        const messages = errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
        throw new SyntaxError(`${fileName}: ${messages.join('; ')}`);
      }
      return { format: 'module', source: output.outputText, shortCircuit: true };
    },
  });
}
