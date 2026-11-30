import { posix } from 'node:path';
import { parse, type ParserPlugin } from '@babel/parser';

export interface SourceFile {
  /** Repository-relative path with forward slashes. */
  readonly path: string;
  readonly text: string;
}

/** A module path alias from a tsconfig, e.g. `@/` for `web/src/`. Both end with a slash. */
export interface PathAlias {
  readonly prefix: string;
  /** Repository-relative folder. */
  readonly target: string;
}

export interface FoundQuery {
  /** The variable the query is assigned to. Inline queries have none. */
  readonly name?: string;
  readonly file: string;
  readonly line: number;
  /** The query text, with constant interpolations filled in. */
  readonly query: string;
}

export interface SkippedQuery {
  readonly name?: string;
  readonly file: string;
  readonly line: number;
  readonly reason: string;
}

export interface FindResult {
  readonly queries: FoundQuery[];
  readonly skipped: SkippedQuery[];
  /** Files the parser couldn't read. */
  readonly unparsed: string[];
}

export interface FindOptions {
  readonly aliases?: readonly PathAlias[];
}

/** What a plain string or template has to start with to count as a query. */
const QUERY_START = /^\s*(count\s*\(\s*)?\*\s*\[/;
const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];
const MAX_RESOLVE_DEPTH = 32;
const SNIPPET_LENGTH = 40;
const DEFAULT_EXPORT = '*default';
/** A file without any of these holds no query. It's only parsed if a query imports from it. */
const HINTS = ['*[', 'groq', 'defineQuery'];
const SKIPPED_KEYS = new Set([
  'loc',
  'start',
  'end',
  'extra',
  'leadingComments',
  'trailingComments',
  'innerComments',
]);

interface AstNode {
  readonly type: string;
  readonly start?: number | null;
  readonly end?: number | null;
  readonly loc?: { readonly start: { readonly line: number } } | null;
  readonly [key: string]: unknown;
}

function isNode(value: unknown): value is AstNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { type?: unknown }).type === 'string'
  );
}

function child(node: AstNode, key: string): AstNode | undefined {
  const value = node[key];
  return isNode(value) ? value : undefined;
}

function children(node: AstNode, key: string): AstNode[] {
  const value = node[key];
  return Array.isArray(value) ? value.filter(isNode) : [];
}

function identifierName(node: AstNode | undefined): string | undefined {
  return node?.type === 'Identifier' && typeof node['name'] === 'string' ? node['name'] : undefined;
}

/** The name an import or export specifier uses: an identifier, or a string as in `export { a as "b" }`. */
function specifierName(node: AstNode | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (node.type === 'StringLiteral' && typeof node['value'] === 'string') return node['value'];
  return identifierName(node);
}

function isGroqTag(node: AstNode): boolean {
  if (node.type !== 'TaggedTemplateExpression') return false;
  const tag = child(node, 'tag');
  if (identifierName(tag) === 'groq') return true;
  return tag?.type === 'MemberExpression' && identifierName(child(tag, 'property')) === 'groq';
}

function isDefineQuery(node: AstNode): boolean {
  if (node.type !== 'CallExpression') return false;
  const callee = child(node, 'callee');
  return (
    identifierName(callee) === 'defineQuery' ||
    (callee?.type === 'MemberExpression' &&
      identifierName(child(callee, 'property')) === 'defineQuery')
  );
}

/** The static text a literal starts with, for the query check. */
function leadingText(node: AstNode): string | undefined {
  if (node.type === 'StringLiteral') {
    return typeof node['value'] === 'string' ? node['value'] : undefined;
  }
  if (node.type === 'TemplateLiteral') {
    const first = children(node, 'quasis')[0];
    const value = first?.['value'] as { cooked?: string | null } | undefined;
    return value?.cooked ?? undefined;
  }
  return undefined;
}

function plugins(path: string): ParserPlugin[] {
  const extension = posix.extname(path);
  if (extension === '.tsx') return ['typescript', 'jsx'];
  if (['.ts', '.mts', '.cts'].includes(extension)) return ['typescript'];
  return ['jsx'];
}

interface ImportBinding {
  readonly source: string;
  readonly imported: string;
}

interface Candidate {
  readonly node: AstNode;
  readonly name?: string;
  readonly line: number;
}

interface FileContext {
  readonly path: string;
  readonly text: string;
  /** Every `const`/`let` with an initialiser, by name. Shadowing is rare in query modules. */
  readonly bindings: Map<string, AstNode>;
  readonly imports: Map<string, ImportBinding>;
  /** Exported name to local name, from `export { local as exported }`. */
  readonly exportAliases: Map<string, string>;
  readonly reexports: Map<string, ImportBinding>;
  readonly candidates: Candidate[];
}

type Resolved = { readonly text: string } | { readonly reason: string };

function collect(path: string, text: string): FileContext | undefined {
  let ast: unknown;
  try {
    ast = parse(text, {
      sourceType: 'unambiguous',
      plugins: plugins(path),
      errorRecovery: false,
    });
  } catch {
    return undefined;
  }
  const context: FileContext = {
    path,
    text,
    bindings: new Map(),
    imports: new Map(),
    exportAliases: new Map(),
    reexports: new Map(),
    candidates: [],
  };
  // Literals already inside a query: a groq tag's template, a defineQuery argument.
  const claimed = new Set<AstNode>();

  const add = (node: AstNode, name: string | undefined): void => {
    claimed.add(node);
    context.candidates.push({
      node,
      ...(name === undefined ? {} : { name }),
      line: node.loc?.start.line ?? 0,
    });
  };

  const visit = (node: AstNode, name: string | undefined): void => {
    switch (node.type) {
      case 'ImportDeclaration': {
        const source = child(node, 'source')?.['value'];
        if (typeof source !== 'string') return;
        for (const specifier of children(node, 'specifiers')) {
          const local = identifierName(child(specifier, 'local'));
          if (local === undefined) continue;
          if (specifier.type === 'ImportSpecifier') {
            const imported = specifierName(child(specifier, 'imported'));
            if (imported !== undefined) context.imports.set(local, { source, imported });
          } else if (specifier.type === 'ImportDefaultSpecifier') {
            context.imports.set(local, { source, imported: 'default' });
          }
        }
        return;
      }
      case 'ExportNamedDeclaration': {
        const source = child(node, 'source')?.['value'];
        for (const specifier of children(node, 'specifiers')) {
          const local = specifierName(child(specifier, 'local'));
          const exported = specifierName(child(specifier, 'exported'));
          if (local === undefined || exported === undefined) continue;
          if (typeof source === 'string') {
            context.reexports.set(exported, { source, imported: local });
          } else {
            context.exportAliases.set(exported, local);
          }
        }
        const declaration = child(node, 'declaration');
        if (declaration !== undefined) visit(declaration, undefined);
        return;
      }
      case 'ExportAllDeclaration':
        return;
      case 'ExportDefaultDeclaration': {
        const declaration = child(node, 'declaration');
        if (declaration === undefined) return;
        const local = identifierName(declaration);
        if (local !== undefined) {
          context.exportAliases.set('default', local);
          return;
        }
        // `export default` with a value: stored under a name no identifier can have.
        context.bindings.set(DEFAULT_EXPORT, declaration);
        context.exportAliases.set('default', DEFAULT_EXPORT);
        visit(declaration, undefined);
        return;
      }
      case 'VariableDeclarator': {
        const id = identifierName(child(node, 'id'));
        const init = child(node, 'init');
        if (init === undefined) return;
        if (id !== undefined) context.bindings.set(id, init);
        visit(init, id);
        return;
      }
      case 'TaggedTemplateExpression':
        if (isGroqTag(node)) {
          const quasi = child(node, 'quasi');
          if (quasi !== undefined && !claimed.has(node)) {
            add(node, name);
            claimed.add(quasi);
          }
        }
        break;
      case 'CallExpression':
        if (isDefineQuery(node)) {
          const argument = children(node, 'arguments')[0];
          if (argument !== undefined && !claimed.has(argument)) {
            add(argument, name);
            if (argument.type === 'TaggedTemplateExpression') {
              const quasi = child(argument, 'quasi');
              if (quasi !== undefined) claimed.add(quasi);
            }
          }
        }
        break;
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSTypeAssertion':
      case 'TSNonNullExpression':
      case 'ParenthesizedExpression': {
        const expression = child(node, 'expression');
        if (expression !== undefined) visit(expression, name);
        return;
      }
      case 'StringLiteral':
      case 'TemplateLiteral':
        if (!claimed.has(node) && QUERY_START.test(leadingText(node) ?? '')) add(node, name);
        break;
      default:
        break;
    }
    for (const [key, value] of Object.entries(node)) {
      if (SKIPPED_KEYS.has(key)) continue;
      // A property name is never a query. TypeGen's output keys an interface by query text.
      if (key === 'key' && node['computed'] !== true) continue;
      const nested = Array.isArray(value) ? value.filter(isNode) : isNode(value) ? [value] : [];
      for (const item of nested) visit(item, undefined);
    }
  };

  const program = isNode(ast) ? child(ast, 'program') : undefined;
  if (program === undefined) return undefined;
  visit(program, undefined);
  return context;
}

function snippet(context: FileContext, node: AstNode): string {
  const { start, end } = node;
  const raw =
    typeof start === 'number' && typeof end === 'number'
      ? context.text.slice(start, end)
      : node.type;
  const flat = raw.replace(/\s+/g, ' ');
  return flat.length > SNIPPET_LENGTH ? `${flat.slice(0, SNIPPET_LENGTH - 3)}...` : flat;
}

/** Source files by path, parsed the first time they're needed. */
class Files {
  private readonly parsed = new Map<string, FileContext | undefined>();
  readonly unparsed: string[] = [];

  constructor(private readonly texts: ReadonlyMap<string, string>) {}

  has(path: string): boolean {
    return this.texts.has(path);
  }

  get(path: string): FileContext | undefined {
    if (this.parsed.has(path)) return this.parsed.get(path);
    const text = this.texts.get(path);
    const context = text === undefined ? undefined : collect(path, text);
    if (text !== undefined && context === undefined) this.unparsed.push(path);
    this.parsed.set(path, context);
    return context;
  }
}

class Resolver {
  /** Bindings whose text went into another query, so they are fragments and not queries. */
  readonly usedAsFragment = new Set<AstNode>();

  constructor(
    private readonly files: Files,
    private readonly aliases: readonly PathAlias[],
  ) {}

  private modulePath(from: string, source: string): string | undefined {
    let base: string | undefined;
    if (source.startsWith('./') || source.startsWith('../')) {
      base = posix.join(posix.dirname(from), source);
    } else {
      const alias = this.aliases.find((entry) => source.startsWith(entry.prefix));
      if (alias !== undefined) base = posix.join(alias.target, source.slice(alias.prefix.length));
    }
    if (base === undefined) return undefined;
    const stems = [base];
    const jsExtension = /\.(m|c)?jsx?$/.exec(base);
    if (jsExtension !== null) stems.push(base.slice(0, jsExtension.index));
    for (const stem of stems) {
      const options = [
        stem,
        ...EXTENSIONS.map((extension) => `${stem}${extension}`),
        ...EXTENSIONS.map((extension) => `${stem}/index${extension}`),
      ];
      const match = options.find((option) => this.files.has(option));
      if (match !== undefined) return match;
    }
    return undefined;
  }

  resolve(context: FileContext, node: AstNode, stack: readonly string[]): Resolved {
    if (stack.length > MAX_RESOLVE_DEPTH) return { reason: 'the constants nest too deeply' };
    switch (node.type) {
      case 'StringLiteral':
        return { text: String(node['value']) };
      case 'NumericLiteral':
        return { text: String(node['value']) };
      case 'TemplateLiteral': {
        const quasis = children(node, 'quasis');
        const expressions = children(node, 'expressions');
        let text = '';
        for (const [index, quasi] of quasis.entries()) {
          const value = quasi['value'] as { cooked?: string | null } | undefined;
          text += value?.cooked ?? '';
          const expression = expressions[index];
          if (expression === undefined) continue;
          const part = this.resolve(context, expression, stack);
          if ('reason' in part) return part;
          text += part.text;
        }
        return { text };
      }
      case 'TaggedTemplateExpression': {
        const quasi = child(node, 'quasi');
        if (isGroqTag(node) && quasi !== undefined) return this.resolve(context, quasi, stack);
        break;
      }
      case 'CallExpression': {
        const argument = children(node, 'arguments')[0];
        if (isDefineQuery(node) && argument !== undefined) {
          return this.resolve(context, argument, stack);
        }
        break;
      }
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSTypeAssertion':
      case 'TSNonNullExpression':
      case 'ParenthesizedExpression': {
        const expression = child(node, 'expression');
        if (expression !== undefined) return this.resolve(context, expression, stack);
        break;
      }
      case 'Identifier':
        return this.resolveName(context, String(node['name']), stack);
      default:
        break;
    }
    return { reason: `\`${snippet(context, node)}\` is not a constant` };
  }

  private resolveName(context: FileContext, name: string, stack: readonly string[]): Resolved {
    const key = `${context.path}#${name}`;
    if (stack.includes(key)) return { reason: `\`${name}\` refers to itself` };
    const next = [...stack, key];
    const binding = context.bindings.get(name);
    if (binding !== undefined) {
      this.usedAsFragment.add(binding);
      const inner = this.unwrap(binding);
      if (inner !== binding) this.usedAsFragment.add(inner);
      return this.resolve(context, binding, next);
    }
    const imported = context.imports.get(name);
    if (imported !== undefined) return this.resolveImport(context, name, imported, next);
    return { reason: `\`${name}\` is not a constant this check can read` };
  }

  /** The node a candidate was recorded as: the argument inside a defineQuery call. */
  private unwrap(node: AstNode): AstNode {
    if (isDefineQuery(node)) return children(node, 'arguments')[0] ?? node;
    return node;
  }

  private resolveImport(
    context: FileContext,
    local: string,
    binding: ImportBinding,
    stack: readonly string[],
  ): Resolved {
    const target = this.modulePath(context.path, binding.source);
    const file = target === undefined ? undefined : this.files.get(target);
    if (file === undefined) {
      return {
        reason: `\`${local}\` comes from ${binding.source}, which is not in the scanned folders`,
      };
    }
    const reexport = file.reexports.get(binding.imported);
    if (reexport !== undefined) return this.resolveImport(file, local, reexport, stack);
    const name = file.exportAliases.get(binding.imported) ?? binding.imported;
    if (!file.bindings.has(name)) {
      return { reason: `\`${local}\` is not a constant exported by ${file.path}` };
    }
    return this.resolveName(file, name, stack);
  }
}

/**
 * Finds the GROQ queries in source files: `groq` tagged templates, `defineQuery` calls, and plain
 * strings and templates that start with `*[`. Interpolated constants are filled in from the same
 * file, or from another scanned file through a relative import or a path alias. Nothing is run.
 */
export function findQueries(files: readonly SourceFile[], options: FindOptions = {}): FindResult {
  const store = new Files(new Map(files.map((file) => [file.path, file.text])));
  const resolver = new Resolver(store, options.aliases ?? []);
  const resolved: { context: FileContext; candidate: Candidate; result: Resolved }[] = [];
  for (const file of files) {
    if (!HINTS.some((hint) => file.text.includes(hint))) continue;
    const context = store.get(file.path);
    if (context === undefined) continue;
    for (const candidate of context.candidates) {
      resolved.push({ context, candidate, result: resolver.resolve(context, candidate.node, []) });
    }
  }

  const queries: FoundQuery[] = [];
  const skipped: SkippedQuery[] = [];
  for (const { context, candidate, result } of resolved) {
    if (resolver.usedAsFragment.has(candidate.node)) continue;
    const where = {
      ...(candidate.name === undefined ? {} : { name: candidate.name }),
      file: context.path,
      line: candidate.line,
    };
    if ('reason' in result) skipped.push({ ...where, reason: result.reason });
    else queries.push({ ...where, query: result.text });
  }
  return { queries, skipped, unparsed: store.unparsed };
}
