import { GroqSyntaxError, parse, typeEvaluate, type SchemaType } from 'groq-js';
import type { FindResult, SkippedQuery } from './find.js';
import { diffTypes, type QueryFinding } from './type-diff.js';

export interface QueryImpact {
  readonly name?: string;
  readonly file: string;
  readonly line: number;
  readonly findings: readonly QueryFinding[];
}

export interface QueryCheck {
  /** Queries that parsed and were typed against both schemas. */
  readonly checked: number;
  /** The checked queries whose result changes in a way a reader would notice. */
  readonly affected: readonly QueryImpact[];
  /** Queries that couldn't be checked, with the reason. A line of 0 means the whole file. */
  readonly skipped: readonly SkippedQuery[];
}

/**
 * Types each query against the base and head schemas with groq-js, and keeps the queries whose
 * result changes. Discovery's skipped queries and unparsed files are passed on, so the report
 * can say what wasn't covered.
 */
export function checkQueries(found: FindResult, base: SchemaType, head: SchemaType): QueryCheck {
  const affected: QueryImpact[] = [];
  const skipped: SkippedQuery[] = [...found.skipped];
  let checked = 0;
  for (const query of found.queries) {
    const where = {
      ...(query.name === undefined ? {} : { name: query.name }),
      file: query.file,
      line: query.line,
    };
    let findings: QueryFinding[];
    try {
      const ast = parse(query.query);
      findings = diffTypes(typeEvaluate(ast, base), typeEvaluate(ast, head), { base, head });
    } catch (error) {
      const reason =
        error instanceof GroqSyntaxError
          ? `not valid GROQ (line ${String(error.line)}, column ${String(error.column)})`
          : 'its result type could not be worked out';
      skipped.push({ ...where, reason });
      continue;
    }
    checked += 1;
    if (findings.length > 0) affected.push({ ...where, findings });
  }
  for (const file of found.unparsed) {
    skipped.push({ file, line: 0, reason: 'the file could not be parsed' });
  }
  return { checked, affected, skipped };
}
