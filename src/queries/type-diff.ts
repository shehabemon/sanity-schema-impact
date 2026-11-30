import type { ObjectAttribute, SchemaType, TypeNode } from 'groq-js';

/**
 * - `no-match`: the query, or part of it, matches no schema type any more.
 * - `always-null`: the value is always null now, as for a removed field.
 * - `removed`: an object no longer has the attribute, as with a `...` spread.
 * - `type-changed`: the value has a different kind.
 * - `now-nullable`: the value was never null and now can be.
 */
export type QueryFindingKind =
  'no-match' | 'always-null' | 'removed' | 'type-changed' | 'now-nullable';

export interface QueryFinding {
  /** Where in the result, e.g. `featuredImage` or `items[].author.name`. Empty for the whole result. */
  readonly path: string;
  readonly kind: QueryFindingKind;
  /** The base type in words, e.g. "a string" or "`post` documents". */
  readonly before: string;
  /** The head type in words, for `type-changed` only. */
  readonly after?: string;
}

export interface DiffSchemas {
  readonly base: SchemaType;
  readonly head: SchemaType;
}

type Resolve = (name: string) => TypeNode | undefined;

/** Deep enough for any real projection, and a stop for recursive types like Portable Text. */
const MAX_DEPTH = 24;

function resolver(schema: SchemaType | undefined): Resolve {
  const byName = new Map<string, TypeNode>();
  for (const entry of schema ?? []) {
    byName.set(
      entry.name,
      entry.type === 'type' ? entry.value : { type: 'object', attributes: entry.attributes },
    );
  }
  return (name) => byName.get(name);
}

interface Split {
  readonly nullable: boolean;
  readonly members: readonly TypeNode[];
}

/** A union flattened into its non-null members, and whether null is one of them. */
function split(node: TypeNode): Split {
  if (node.type === 'null') return { nullable: true, members: [] };
  if (node.type !== 'union') return { nullable: false, members: [node] };
  let nullable = false;
  const members: TypeNode[] = [];
  for (const member of node.of) {
    const inner = split(member);
    nullable ||= inner.nullable;
    members.push(...inner.members);
  }
  return { nullable, members };
}

function documentType(node: TypeNode): string | undefined {
  if (node.type !== 'object') return undefined;
  const value = node.attributes['_type']?.value;
  return value?.type === 'string' ? value.value : undefined;
}

/** Words for a type. A `_type` names documents only when the schema has a document of that name. */
function describe(node: TypeNode, documents: ReadonlySet<string>): string {
  const typeName = documentType(node);
  if (typeName !== undefined) {
    return documents.has(typeName)
      ? `\`${typeName}\` documents`
      : `an object of type \`${typeName}\``;
  }
  switch (node.type) {
    case 'object':
      return 'an object';
    case 'array':
      return 'an array';
    case 'string':
      return 'a string';
    case 'number':
      return 'a number';
    case 'boolean':
      return 'a boolean';
    case 'inline':
      return `\`${node.name}\``;
    default:
      return node.type;
  }
}

/** Document type names from both schemas. Without schemas, any `_type` reads as a document. */
function documentNames(schemas: DiffSchemas | undefined): ReadonlySet<string> | undefined {
  if (schemas === undefined) return undefined;
  return new Set(
    [...schemas.base, ...schemas.head]
      .filter((entry) => entry.type === 'document')
      .map((entry) => entry.name),
  );
}

/**
 * A lookup with no known target, like `*[_id == ^.ref][0]`, types as every document in the
 * schema. Deleting any type changes it, which says nothing about the query, so such a union is
 * left alone. Real queries rarely ask for this many document types by name.
 */
const ANY_DOCUMENT_MEMBERS = 4;

function isAnyDocument(members: readonly TypeNode[]): boolean {
  return (
    members.filter((member) => documentType(member) !== undefined).length >= ANY_DOCUMENT_MEMBERS
  );
}

/** The key two union members are paired by: their document type, or their kind. */
function memberKey(node: TypeNode): string {
  return documentType(node) ?? node.type;
}

function childPath(path: string, key: string): string {
  return path === '' ? key : `${path}.${key}`;
}

/** An optional attribute can be missing, which reads as null. */
function attributeType(attribute: ObjectAttribute): TypeNode {
  return attribute.optional === true
    ? { type: 'union', of: [attribute.value, { type: 'null' }] }
    : attribute.value;
}

class Differ {
  readonly findings: QueryFinding[] = [];

  constructor(
    private readonly resolveBase: Resolve,
    private readonly resolveHead: Resolve,
    private readonly documents: ReadonlySet<string> | undefined,
  ) {}

  private words(node: TypeNode): string {
    const typeName = documentType(node);
    const assumed = typeName === undefined ? new Set<string>() : new Set([typeName]);
    return describe(node, this.documents ?? assumed);
  }

  private wordsAll(members: readonly TypeNode[]): string {
    return [...new Set(members.map((member) => this.words(member)))].join(' or ');
  }

  /** Follows inline types, refusing a name already being followed on this path. */
  private resolve(node: TypeNode, resolve: Resolve, seen: ReadonlySet<string>): TypeNode | null {
    let current = node;
    const names = new Set(seen);
    while (current.type === 'inline') {
      if (names.has(current.name)) return null;
      names.add(current.name);
      const next = resolve(current.name);
      if (next === undefined) return null;
      current = next;
    }
    return current;
  }

  compare(base: TypeNode, head: TypeNode, path: string, depth: number, seen: Set<string>): void {
    if (depth > MAX_DEPTH) return;
    const before = split(base);
    const after = split(head);
    if (before.members.length === 0) return;
    if (before.members.some((member) => member.type === 'unknown')) return;
    if (after.members.some((member) => member.type === 'unknown')) return;
    if (isAnyDocument(before.members)) return;
    if (after.members.length === 0) {
      // At the top, a query whose documents are gone is null, as in `*[_type == "x"][0]`.
      const atTop = path === '' || path === '[]';
      const kind = after.nullable && !atTop ? 'always-null' : 'no-match';
      this.findings.push({ path, kind, before: this.wordsAll(before.members) });
      return;
    }
    if (!before.nullable && after.nullable) {
      this.findings.push({ path, kind: 'now-nullable', before: this.wordsAll(before.members) });
    }

    if (before.members.length === 1 && after.members.length === 1) {
      this.compareNode(
        before.members[0] as TypeNode,
        after.members[0] as TypeNode,
        path,
        depth,
        seen,
      );
      return;
    }
    const headByKey = new Map(after.members.map((member) => [memberKey(member), member]));
    if (before.members.some((member) => !headByKey.has(memberKey(member)))) {
      this.findings.push({
        path,
        kind: 'type-changed',
        before: this.wordsAll(before.members),
        after: this.wordsAll(after.members),
      });
    }
    for (const member of before.members) {
      const match = headByKey.get(memberKey(member));
      if (match !== undefined) this.compareNode(member, match, path, depth, seen);
    }
  }

  private compareNode(
    baseNode: TypeNode,
    headNode: TypeNode,
    path: string,
    depth: number,
    seen: Set<string>,
  ): void {
    const inlineName =
      baseNode.type === 'inline' && headNode.type === 'inline' && baseNode.name === headNode.name
        ? baseNode.name
        : undefined;
    const base = this.resolve(baseNode, this.resolveBase, seen);
    const head = this.resolve(headNode, this.resolveHead, seen);
    if (base === null || head === null) return;
    if (base.type === 'unknown' || head.type === 'unknown') return;
    if (base.type !== head.type) {
      this.findings.push({
        path,
        kind: 'type-changed',
        before: this.words(base),
        after: this.words(head),
      });
      return;
    }
    const nextSeen = inlineName === undefined ? seen : new Set([...seen, inlineName]);
    if (base.type === 'array' && head.type === 'array') {
      this.compare(base.of, head.of, `${path}[]`, depth + 1, nextSeen);
      return;
    }
    if (base.type === 'object' && head.type === 'object') {
      for (const [key, attribute] of Object.entries(base.attributes)) {
        const match = head.attributes[key];
        if (match === undefined) {
          if (head.rest !== undefined) continue;
          this.findings.push({
            path: childPath(path, key),
            kind: 'removed',
            before: this.wordsAll(split(attribute.value).members),
          });
          continue;
        }
        this.compare(
          attributeType(attribute),
          attributeType(match),
          childPath(path, key),
          depth + 1,
          nextSeen,
        );
      }
    }
  }
}

/**
 * What a schema change does to the type of one query's result. `base` and `head` come from
 * groq-js `typeEvaluate` with the base and head schemas. Only changes that can break a reader are
 * reported, so added fields and fields that became required are left out.
 */
export function diffTypes(base: TypeNode, head: TypeNode, schemas?: DiffSchemas): QueryFinding[] {
  const differ = new Differ(
    resolver(schemas?.base),
    resolver(schemas?.head),
    documentNames(schemas),
  );
  differ.compare(base, head, '', 0, new Set());
  return differ.findings;
}
