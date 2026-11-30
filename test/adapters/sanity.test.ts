import { describe, expect, it } from 'vitest';
import { createSanityReader, queryFailureMessage, redact } from '../../src/adapters/sanity.js';

const options = {
  projectId: 'abc123',
  dataset: 'fixture-dev',
  token: 'token-value',
  apiVersion: '2025-02-19',
};

describe('redact', () => {
  it('replaces every occurrence of the secret in a message', () => {
    expect(redact('bad token sk-123 used with sk-123', 'sk-123')).toBe(
      'bad token [redacted] used with [redacted]',
    );
  });

  it('leaves the message alone when there is no secret', () => {
    expect(redact('Unauthorized', '')).toBe('Unauthorized');
  });
});

describe('queryFailureMessage', () => {
  const refused = (statusCode: number, message: string) =>
    Object.assign(new Error(message), { statusCode });

  it('adds a hint about the Viewer token and project on a 401', () => {
    expect(
      queryFailureMessage(
        refused(401, 'Unauthorized - Session not found'),
        'abc123',
        'token-value',
      ),
    ).toBe(
      'Unauthorized - Session not found. Check that SANITY_AUTH_TOKEN is a Viewer token for project abc123.',
    );
  });

  it('adds the same hint on a 403', () => {
    expect(queryFailureMessage(refused(403, 'Forbidden'), 'abc123', 'token-value')).toBe(
      'Forbidden. Check that SANITY_AUTH_TOKEN is a Viewer token for project abc123.',
    );
  });

  it('does not add a second full stop when the message already ends in one', () => {
    expect(queryFailureMessage(refused(401, 'Forbidden.'), 'abc123', 'token-value')).toBe(
      'Forbidden. Check that SANITY_AUTH_TOKEN is a Viewer token for project abc123.',
    );
  });

  it('leaves the hint out for other failures', () => {
    expect(queryFailureMessage(refused(500, 'Server error'), 'abc123', 'token-value')).toBe(
      'Server error',
    );
    expect(queryFailureMessage(new Error('socket hang up'), 'abc123', 'token-value')).toBe(
      'socket hang up',
    );
  });

  it('redacts the token from the message before adding the hint', () => {
    expect(queryFailureMessage(refused(401, 'rejected token-value'), 'abc123', 'token-value')).toBe(
      'rejected [redacted]. Check that SANITY_AUTH_TOKEN is a Viewer token for project abc123.',
    );
  });

  it('describes an error that is not an Error', () => {
    expect(queryFailureMessage('boom', 'abc123', 'token-value')).toBe('unknown error');
  });
});

describe('createSanityReader', () => {
  it.each(['projectId', 'dataset', 'token', 'apiVersion'] as const)(
    'refuses a blank %s without echoing any value',
    (key) => {
      expect(() => createSanityReader({ ...options, [key]: '   ' })).toThrow(
        `Missing Sanity option: ${key}.`,
      );
    },
  );
});
