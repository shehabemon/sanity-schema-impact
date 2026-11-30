import { redact } from '../adapters/process.js';
import { COMMENT_MARKER, NOTHING_TO_REPORT } from '../report/markdown.js';

/** GitHub rejects issue comment bodies longer than this. */
export const COMMENT_BODY_LIMIT = 65_536;

export const TRUNCATION_NOTE =
  "The report was cut to fit GitHub's comment size limit. The full report is in the job summary.";

const DEFAULT_API_URL = 'https://api.github.com';
const PAGE_SIZE = 100;
const MAX_ERROR_MESSAGE = 200;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface CommentAuthor {
  readonly login: string;
  /** `Bot` for GitHub Apps, including the Actions token. `User` for people and personal tokens. */
  readonly type: string;
}

export interface IssueComment {
  readonly id: number;
  readonly body: string;
  readonly created_at: string;
  readonly author: CommentAuthor;
}

export interface PullRequestContext {
  readonly owner: string;
  readonly repo: string;
  readonly number: number;
}

export interface UpsertOptions {
  readonly token: string;
  readonly owner: string;
  readonly repo: string;
  readonly number: number;
  readonly body: string;
  /** The marker the comment starts with. Defaults to the report marker. */
  readonly marker?: string;
  /** GitHub Enterprise Server API root. Defaults to api.github.com. */
  readonly apiUrl?: string;
  readonly fetch?: FetchLike;
}

/**
 * `skipped` means the body has nothing to report and no comment existed, so none was created.
 */
export type UpsertResult =
  { readonly action: 'created' | 'updated'; readonly id: number } | { readonly action: 'skipped' };

interface ApiReply {
  readonly data: unknown;
  readonly link: string | null;
}

type ApiCall = (method: string, url: string, payload?: unknown) => Promise<ApiReply>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const REPORT_MARKER =
  /^<!-- sanity-schema-impact(?: workspace=[a-z0-9][a-z0-9_-]*)?(?: base=deployed)? -->$/i;

/**
 * The marker a report carries on its first line: a workspace marker when the report is for one
 * workspace, and the plain marker otherwise.
 */
export function markerOf(body: string): string {
  const first = body.trimStart().split('\n', 1)[0]?.trimEnd() ?? '';
  return REPORT_MARKER.test(first) ? first : COMMENT_MARKER;
}

/** True when the comment's first line is exactly the marker, so no marker can match a longer one. */
function isMarked(comment: IssueComment, marker: string): boolean {
  const first = comment.body.trimStart().split('\n', 1)[0]?.trimEnd() ?? '';
  return first === marker;
}

/**
 * The newest comment that starts with `marker` and that this tool could have written: one from a
 * bot, or from `ownLogin`, the user behind a personal token. Anyone can comment on a public pull
 * request, so a stranger's comment that starts with the marker is skipped, and the report never
 * lands under their name.
 */
export function findMarkedComment(
  comments: readonly IssueComment[],
  marker: string,
  ownLogin?: string,
): IssueComment | undefined {
  let found: IssueComment | undefined;
  for (const comment of comments) {
    if (!isMarked(comment, marker)) continue;
    const ours = comment.author.type === 'Bot' || comment.author.login === ownLogin;
    if (!ours) continue;
    if (found === undefined || isNewer(comment, found)) found = comment;
  }
  return found;
}

function isNewer(a: IssueComment, b: IssueComment): boolean {
  if (a.created_at !== b.created_at) return a.created_at > b.created_at;
  return a.id > b.id;
}

/**
 * The pull request an event refers to, or null when the event isn't a pull request event. A
 * malformed repository name on a pull request event is an error, not a skip.
 */
export function readPullRequestContext(
  event: unknown,
  env: Readonly<Record<string, string | undefined>>,
): PullRequestContext | null {
  if (!isRecord(event) || !isRecord(event['pull_request'])) return null;
  const number = event['pull_request']['number'];
  if (typeof number !== 'number') return null;

  const [owner, repo, ...rest] = (env['GITHUB_REPOSITORY'] ?? '').split('/');
  if (!owner || !repo || rest.length > 0) {
    throw new Error('GITHUB_REPOSITORY must be owner/repo.');
  }
  return { owner, repo, number };
}

/** The `rel="next"` URL from a Link header, if there is one. */
export function nextPageUrl(linkHeader: string | null): string | undefined {
  if (linkHeader === null) return undefined;
  for (const part of linkHeader.split(',')) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (match?.[1] !== undefined) return match[1];
  }
  return undefined;
}

/**
 * Cuts a body to GitHub's limit. The cut moves back to a line break when one falls in the second
 * half of the budget, so a table row or code line isn't left half-written. It never splits a
 * surrogate pair. The note goes last.
 */
export function fitCommentBody(body: string): string {
  if (body.length <= COMMENT_BODY_LIMIT) return body;

  const note = `\n\n${TRUNCATION_NOTE}`;
  const budget = COMMENT_BODY_LIMIT - note.length;
  let kept = body.slice(0, budget);
  const lineBreak = kept.lastIndexOf('\n');
  if (lineBreak > budget / 2) kept = kept.slice(0, lineBreak);
  if (isHighSurrogate(kept.charCodeAt(kept.length - 1))) kept = kept.slice(0, -1);
  return `${kept.trimEnd()}${note}`;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function parseComment(value: unknown): IssueComment {
  if (!isRecord(value) || typeof value['id'] !== 'number') {
    throw new Error('GitHub API returned a comment without an id.');
  }
  const user = isRecord(value['user']) ? value['user'] : {};
  return {
    id: value['id'],
    body: typeof value['body'] === 'string' ? value['body'] : '',
    created_at: typeof value['created_at'] === 'string' ? value['created_at'] : '',
    author: {
      login: typeof user['login'] === 'string' ? user['login'] : '',
      type: typeof user['type'] === 'string' ? user['type'] : '',
    },
  };
}

/**
 * The login behind the token, or undefined when GitHub won't say. The Actions token and other
 * GitHub App tokens get a 403 here, and their comments are from a bot anyway.
 */
async function tokenLogin(call: ApiCall, apiRoot: string): Promise<string | undefined> {
  try {
    const { data } = await call('GET', `${apiRoot}/user`);
    return isRecord(data) && typeof data['login'] === 'string' ? data['login'] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Creates the pull request comment, or updates the one that starts with the marker. Every page
 * of comments is read first, following the Link header. A Link header that points off the API
 * host is refused, so the token never goes anywhere else. The token's own login is looked up only
 * when a marked comment came from someone other than a bot.
 */
export async function upsertComment(options: UpsertOptions): Promise<UpsertResult> {
  const { token, owner, repo, number } = options;
  const marker = options.marker ?? markerOf(options.body);
  const fetchFn = options.fetch ?? globalThis.fetch;
  const apiRoot = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, '');
  const repoPath = `${apiRoot}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const body = fitCommentBody(options.body);

  const call: ApiCall = (method, url, payload) =>
    apiRequest({ fetchFn, token, method, url, payload });

  const comments = await listComments(
    call,
    `${repoPath}/issues/${String(number)}/comments`,
    apiRoot,
  );
  const needsLogin = comments.some(
    (comment) => isMarked(comment, marker) && comment.author.type !== 'Bot',
  );
  const ownLogin = needsLogin ? await tokenLogin(call, apiRoot) : undefined;
  const existing = findMarkedComment(comments, marker, ownLogin);
  if (existing !== undefined) {
    const updated = parseComment(
      (await call('PATCH', `${repoPath}/issues/comments/${String(existing.id)}`, { body })).data,
    );
    return { action: 'updated', id: updated.id };
  }
  if (body.split('\n', 2)[1]?.trimEnd() === NOTHING_TO_REPORT) return { action: 'skipped' };
  const created = parseComment(
    (await call('POST', `${repoPath}/issues/${String(number)}/comments`, { body })).data,
  );
  return { action: 'created', id: created.id };
}

interface RequestOptions {
  readonly fetchFn: FetchLike;
  readonly token: string;
  readonly method: string;
  readonly url: string;
  readonly payload: unknown;
}

async function apiRequest(options: RequestOptions): Promise<ApiReply> {
  const { fetchFn, token, method, url, payload } = options;
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'x-github-api-version': '2022-11-28',
    'user-agent': 'sanity-schema-impact',
  };
  if (payload !== undefined) headers['content-type'] = 'application/json';
  const label = `${method} ${new URL(url).pathname}`;

  let response: Response;
  try {
    response = await fetchFn(url, {
      method,
      headers,
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown error';
    throw new Error(redact(`GitHub API ${label} could not be reached: ${reason}`, [token]));
  }
  if (!response.ok) {
    const message = await apiMessage(response);
    const status = String(response.status);
    throw new Error(
      redact(`GitHub API ${label} failed with status ${status}: ${message}`, [token]),
    );
  }
  const data: unknown = await response.json();
  return { data, link: response.headers.get('link') };
}

async function listComments(
  call: ApiCall,
  firstUrl: string,
  apiRoot: string,
): Promise<IssueComment[]> {
  const comments: IssueComment[] = [];
  const origin = new URL(apiRoot).origin;
  const seen = new Set<string>();
  let url: string | undefined = `${firstUrl}?per_page=${String(PAGE_SIZE)}`;

  while (url !== undefined) {
    if (seen.has(url)) throw new Error('GitHub API pagination repeated a page.');
    seen.add(url);

    const reply = await call('GET', url);
    if (!Array.isArray(reply.data)) throw new Error('GitHub API returned no comment list.');
    comments.push(...reply.data.map(parseComment));

    url = nextPageUrl(reply.link);
    if (url !== undefined && new URL(url).origin !== origin) {
      throw new Error('Refusing to follow a page link outside the API host.');
    }
  }
  return comments;
}

async function apiMessage(response: Response): Promise<string> {
  const text = await response.text().catch(() => '');
  let message = response.statusText;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (isRecord(parsed) && typeof parsed['message'] === 'string') message = parsed['message'];
  } catch {
    // Not JSON: keep the status text.
  }
  return message.slice(0, MAX_ERROR_MESSAGE);
}
