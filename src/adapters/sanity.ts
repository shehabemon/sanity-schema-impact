import { createClient } from '@sanity/client';
import { redact as redactSecrets } from './process.js';

/** The only read the impact step needs. Tests pass a fake that implements this. */
export interface SanityReader {
  fetch<T>(query: string, params: Record<string, unknown>): Promise<T>;
}

export interface SanityReaderOptions {
  readonly projectId: string;
  readonly dataset: string;
  readonly token: string;
  readonly apiVersion: string;
}

/** Removes every occurrence of a secret from a message. */
export function redact(message: string, secret: string): string {
  return redactSecrets(message, [secret]);
}

/**
 * The message for a failed query. A 401 or 403 means the token or the project is wrong, so the
 * message says what to check. The token is removed from the message first.
 */
export function queryFailureMessage(error: unknown, projectId: string, token: string): string {
  const message = redact(error instanceof Error ? error.message : 'unknown error', token);
  const status =
    error instanceof Error ? (error as { statusCode?: unknown }).statusCode : undefined;
  if (status !== 401 && status !== 403) return message;
  const sentence = /[.!?]$/.test(message) ? message : `${message}.`;
  return `${sentence} Check that SANITY_AUTH_TOKEN is a Viewer token for project ${projectId}.`;
}

/**
 * Reads from a dataset with the raw perspective, so drafts and release versions are included.
 * Error messages are passed through `redact`, and the token is never part of an error.
 */
export function createSanityReader(options: SanityReaderOptions): SanityReader {
  for (const key of ['projectId', 'dataset', 'token', 'apiVersion'] as const) {
    if (options[key].trim() === '') throw new Error(`Missing Sanity option: ${key}.`);
  }
  const { projectId, dataset, token, apiVersion } = options;
  const client = createClient({
    projectId,
    dataset,
    token,
    apiVersion,
    perspective: 'raw',
    useCdn: false,
  });

  return {
    async fetch<T>(query: string, params: Record<string, unknown>): Promise<T> {
      try {
        return await client.fetch<T>(query, params);
      } catch (error) {
        throw new Error(`Sanity query failed: ${queryFailureMessage(error, projectId, token)}`);
      }
    },
  };
}
