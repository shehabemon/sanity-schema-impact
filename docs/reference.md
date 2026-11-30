# Reference

Everything the [README](../README.md) leaves out: every Action input, every CLI option, migration scaffolds, the security model and the known limitations.

- [GitHub Action](#github-action)
- [CLI](#cli)
- [Query check](#query-check)
- [Migration scaffolds](#migration-scaffolds)
- [Token setup](#token-setup)
- [What a run costs](#what-a-run-costs)
- [Security](#security)
- [Supported setups](#supported-setups)
- [Limitations](#limitations)

## GitHub Action

### Inputs

| Input             | Default               | Meaning                                                                                                                                                                                                  |
| ----------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `studio`          | required              | Studio directory inside the repository.                                                                                                                                                                  |
| `base`            | `''`                  | Branch to compare with, or `deployed` for the schema bound to the dataset. Empty means the pull request's base branch, or `main` outside pull requests. See [The deployed schema](#the-deployed-schema). |
| `fail-on`         | `''`                  | Rules that fail the step, as in the CLI. Empty uses the CLI defaults. `none` makes the check report-only.                                                                                                |
| `skip-validation` | `false`               | Skip the validation diff.                                                                                                                                                                                |
| `install`         | `false`               | Run `pnpm install --frozen-lockfile` at the repository root before the check. pnpm must be set up already.                                                                                               |
| `pass-env`        | `''`                  | Public variables for the Studio's Sanity processes, as in `--pass-env`. Other names are refused.                                                                                                         |
| `workspace`       | `''`                  | Studio workspace to check, as in `--workspace`. Needed when `sanity.config.ts` defines more than one.                                                                                                    |
| `queries`         | `''`                  | Comma-separated app folders whose GROQ queries are checked, as in `--queries`. See [Query check](#query-check).                                                                                          |
| `allow-label`     | `''`                  | Pull request label that lets failed rules pass, as in `--accepted-label`. See [Accepting a change with a label](#accepting-a-change-with-a-label).                                                       |
| `comment`         | `true`                | Create or update the pull request comment. Only on `pull_request` events.                                                                                                                                |
| `github-token`    | `${{ github.token }}` | Token for the comment. Needs `pull-requests: write`.                                                                                                                                                     |

### Environment

| Variable                   | Required | Meaning                                                                        |
| -------------------------- | -------- | ------------------------------------------------------------------------------ |
| `SANITY_AUTH_TOKEN`        | yes      | Viewer token, from a repository secret.                                        |
| `SANITY_STUDIO_PROJECT_ID` | yes      | Sanity project ID. Not a secret, so it can sit in the file.                    |
| `SANITY_STUDIO_DATASET`    | yes      | Dataset to count and validate against. A comma-separated list checks each one. |

The Sanity values come from `env:`, not `with:`, so the token never appears in a workflow input. To keep the project and dataset out of the file, store them as repository variables and write `${{ vars.SANITY_PROJECT_ID }}`.

### Behaviour

- The Studio's dependencies must be installed before the action runs. Install them in an earlier step (`npm ci`, `pnpm install --frozen-lockfile` after `pnpm/action-setup`, or `yarn install --frozen-lockfile`), or set `install: 'true'` in a pnpm repository that already set pnpm up.
- The action fetches the base branch tip itself, so a default `actions/checkout` is enough.
- The action installs `sanity-schema-impact` from npm, at the version of the action you use.
- The step exits with the CLI's exit code, so `fail-on` decides whether the check fails. A comment that can't be posted is reported as a failed step, and it doesn't hide the check's result.
- The comment is found by its first line, `<!-- sanity-schema-impact -->`, or the workspace or deployed-schema form of it (see below), and updated in place. Only a comment from a bot or from the token's own user is reused, so a marked comment from anyone else is left alone. GitHub caps a comment at 65,536 characters. A longer report is cut at a line break, with a note that the full report is in the job summary.
- The report is also written to the job summary.
- Two runs of the same workflow can race on the comment, so set `concurrency` to cancel the older one. The README example does this:

  ```yaml
  concurrency:
    group: schema-impact-${{ github.event.pull_request.number || github.ref }}
    cancel-in-progress: true
  ```

- A check against the deployed schema gets its own comment: its first line carries `base=deployed`, so it never overwrites the git-base comment for the same workspace.
- A Studio with several workspaces needs `workspace`. To check more than one, add a step for each, with the matching `SANITY_STUDIO_DATASET`. Each workspace gets its own comment, so the steps don't overwrite each other.
- On a pull request the report names the pull request's branch and head commit. The checkout is the merge commit, so the report doesn't show that SHA.
- A pull request that doesn't change the schema still gets a comment, saying "No schema changes found". To skip those runs, add a `paths` filter:

  ```yaml
  on:
    pull_request:
      paths:
        - 'studio/**'
  ```

  A filtered-out run doesn't report at all. If the check is a required status check in branch protection, GitHub then waits for it and the pull request can't merge, so leave the filter out in that case.

- Pin a full commit SHA if your policy requires it (`uses: shehabemon/sanity-schema-impact@<sha> # v0.1.3`). Releases are tagged `v0.x.y`, and `v0` follows the latest `v0.x.y`.

### Posting the comment from another CI

`sanity-schema-impact comment --file report.md` posts or updates the comment from any shell. It reads `GITHUB_TOKEN`, `GITHUB_REPOSITORY`, `GITHUB_EVENT_PATH` and `GITHUB_API_URL`. Outside a pull request event it warns and exits 0.

## CLI

Run the CLI from a checkout of the branch you want to check:

```bash
npx sanity-schema-impact --studio ./studio --base main
```

Requirements: Node 22.12 or newer, Sanity 3.33 or newer in the Studio (the first release with `sanity schema extract`), and the Studio's dependencies installed. An older Sanity, or a Studio v2, stops the run before anything starts, with a message that names the version found. In a workspace the `sanity` binary sits in the root's `node_modules`, and the CLI looks for it there too.

It needs a Viewer token in `SANITY_AUTH_TOKEN`, and a project and dataset from `--project` and `--dataset` or from `SANITY_STUDIO_PROJECT_ID` and `SANITY_STUDIO_DATASET`. Locally, Node's `--env-file` flag is enough: `node --env-file=.env ./node_modules/.bin/sanity-schema-impact --studio ./studio`.

| Option                    | Meaning                                                                                                                       |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `--studio <dir>`          | Studio directory inside the repo (required).                                                                                  |
| `--base <ref>`            | Ref to compare with, or `deployed` for the schema bound to the dataset (default `main`). See below.                           |
| `--base-name <name>`      | Name shown for the base in the report (default: the `--base` value).                                                          |
| `--head-name <name>`      | Name shown for the head in the report (default: the checked-out branch).                                                      |
| `--head-sha <sha>`        | Full commit SHA shown for the head in the report (default: the checked-out commit).                                           |
| `--format <format>`       | `table` (default), `md` for a PR comment, or `json`.                                                                          |
| `--fail-on <rules>`       | Comma-separated rules that make the exit code 1. Default `data-loss,newly-required,type-changed,validation-error`.            |
| `--skip-validation`       | Skip the validation diff. Only the structural diff and the counts run.                                                        |
| `--pass-env <names>`      | Comma-separated public variables passed to the Studio's Sanity processes. See below.                                          |
| `--project`, `--dataset`  | Override the Sanity project and dataset. `--dataset production,staging` checks several datasets in one run.                   |
| `--workspace <name>`      | Studio workspace to check. Needed when the Studio config defines more than one. See below.                                    |
| `--queries <dirs>`        | Comma-separated app folders whose GROQ queries are checked against the change. See [Query check](#query-check).               |
| `--accepted-label <name>` | Pass even when rules fail, and say in the report that the pull request has this label. The Action sets it from `allow-label`. |
| `--migrations`            | Write migration scaffolds to `<studio>/migrations`. See below.                                                                |
| `--migrations-dir <dir>`  | Write migration scaffolds to `<dir>` instead. Turns `--migrations` on.                                                        |

Rules: `data-loss` (a removed field or type still has documents), `newly-required` (a field became required, or a required field was added, and documents lack it), `type-changed` (documents hold data the new field type no longer allows: a changed type, or a removed member or reference target that documents still use), `options-changed`, `validation-error` (an introduced error), `validation-warning` (an introduced warning or error), `query-change` (a checked query reads something the change removes or changes), `any`, `none`.

Rules that match but aren't in `--fail-on` are listed as warnings, under the failed rules: "Warnings, not failing the check" in the comment, and `warnings` in JSON. `validation-warning` is only listed as a warning for warning-level problems, because errors are already listed as `validation-error`. On GitHub Actions (`GITHUB_ACTIONS=true`) each matched rule is also written as an annotation on the run: an error for a failed rule, a warning for the rest.

Exit codes: 0 when no rule failed or the failures were accepted with `--accepted-label`, 1 when one failed, 2 for a usage or runtime error.

### Accepting a change with a label

With `allow-label: schema-change-approved`, a pull request that has that label passes the check even when rules fail. The report still lists the failed rules and adds that the label accepted them, and their annotations become warnings. The labels are read from the event that started the run, so the workflow has to run on label changes:

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, labeled, unlabeled]
```

Anyone with triage access can label a pull request, so anyone with triage access can accept a change. For a stricter gate, leave `allow-label` empty and rely on required reviews. Each label change starts a new run.

### How the base is checked out

The base is checked out as a detached git worktree at the base ref's commit, which has none of the head's untracked files. So the CLI links the head's `node_modules` folders and its `.env` files into the base for the run, and removes the links afterwards. A variable the Studio reads at load time that the CLI doesn't set has to be named with `--pass-env`.

The head is the current checkout, including uncommitted Studio edits. The report shows the last commit's SHA, followed by "+ uncommitted changes". `NO_COLOR` turns off the table colours.

### Variables the Studio reads

The Studio's Sanity processes get a clean environment: `PATH`, `HOME`, the project and dataset as `SANITY_STUDIO_PROJECT_ID` and `SANITY_STUDIO_DATASET`, and the token for the validation run only, so no other secret reaches Studio code by accident. A Studio config that reads another variable at load time needs it named in `--pass-env`. Only public names are accepted, the ones frameworks already ship to the browser: `SANITY_STUDIO_*`, `NEXT_PUBLIC_*`, `PUBLIC_*` (Astro, SvelteKit) and `VITE_*`. A Studio embedded in a Next.js app usually reads `NEXT_PUBLIC_SANITY_PROJECT_ID` and `NEXT_PUBLIC_SANITY_DATASET`, so it needs both:

```yaml
- uses: shehabemon/sanity-schema-impact@v0
  env:
    SANITY_AUTH_TOKEN: ${{ secrets.SANITY_AUTH_TOKEN }}
    SANITY_STUDIO_PROJECT_ID: abc123xy
    SANITY_STUDIO_DATASET: production
    NEXT_PUBLIC_SANITY_PROJECT_ID: abc123xy
    NEXT_PUBLIC_SANITY_DATASET: production
  with:
    studio: apps/web # the folder with sanity.config.ts and sanity.cli.ts
    pass-env: NEXT_PUBLIC_SANITY_PROJECT_ID,NEXT_PUBLIC_SANITY_DATASET
```

Locally, a `.env` or `.env.local` file in the Studio folder works too, because the Sanity CLI reads it.

### Several datasets in one run

With `--dataset production,staging`, or the same list in `SANITY_STUDIO_DATASET`, the schemas are extracted once, and each dataset is counted and validated on its own, one after another. The report gets a Structure and Validation section per dataset, the Queries section once, and a result that names each dataset that failed. The exit code is 1 when any dataset matches a rule. Migration scaffolds are written for every change that has documents in any of the datasets. In JSON, `datasets` lists every dataset with its own `changes`, `validation`, `summary` and `failures`, and the top-level fields repeat the first one.

The Studio processes get the first dataset in `SANITY_STUDIO_DATASET`, so a Studio config that reads it sees one name, not the list.

### The deployed schema

`--base deployed` (Action input `base: deployed`) compares the head with the schema deployed to the dataset, not with a git ref. Both reads use the Viewer token:

1. The dataset's schema binding, if it has one (set up through Blueprints or Sanity's schema API), and the descriptor it names.
2. Otherwise, the schema the Studio deployed for the workspace: the `_.schemas.<workspace>` document that `sanity deploy` and `sanity schemas deploy` write. The workspace is `default`, or the one named with `--workspace`.

The deployed schema is converted by the Studio's own Sanity in a child process that gets no token. The base is called "deployed schema" in the report, unless `--base-name` says otherwise.

- With a binding, `--workspace` still chooses the head's schema, but the check doesn't confirm that the binding is that workspace's schema. A binding belongs to a dataset, not a workspace.
- One dataset per run, because each dataset can have its own deployed schema. `--dataset production,staging` is refused, so run one check per dataset.
- There is no validation diff, because a deployed schema has no code to validate documents with. The report says so. Changes to validation rules aren't compared.
- A git ref named `deployed` makes the keyword ambiguous, so the run stops until the ref is renamed or deleted.
- The Studio needs Sanity 4.5.0 or newer, and its dependencies installed, as with the other checks.
- A dataset with neither a binding nor a deployed schema for the workspace stops the run with exit 2 and says how to deploy one. Tagged schemas (`sanity schemas deploy --tag`) aren't read.
- A schema read through a binding loses the inline types of portable text blocks, because of the format Sanity stores it in. A schema deployed from the Studio keeps them.

### Studios with several workspaces

`sanity schema extract` and `sanity documents validate` refuse to guess which workspace to use, so a Studio whose config defines more than one needs `--workspace`. The same workspace is used for the base and the head. The dataset still comes from `--dataset` or `SANITY_STUDIO_DATASET`, so set it to the dataset that workspace uses.

If the head has the workspace and the base doesn't, which happens when the pull request adds it, the run stops with exit 2 and says so. There is no base schema to compare with yet. A single-workspace Studio ignores `--workspace`.

## Query check

With `--queries apps/web` (Action input `queries`), the report gets a Queries section: the GROQ queries in those folders whose result changes with the schema.

### What it finds

It reads every `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs` and `.cjs` file under the folders, skipping `node_modules`, build output and `.d.ts` files, and parses them with Babel. Nothing is run. A query is any of these:

- a `groq` tagged template, inline or assigned
- the argument of `defineQuery`
- a plain string or template literal that starts with `*[` or `count(*[`

Interpolations are filled in when they are constants: strings, templates, numbers and other `groq` fragments, from the same file or from another file in the folders through a relative import, a default or named export, a re-export, or a path alias from the folder's `tsconfig.json` or `jsconfig.json` (such as `@/`). A fragment that's only used inside other queries isn't listed on its own.

### What it reports

Each query is typed against the base and the head extract with [groq-js](https://github.com/sanity-io/groq-js), the library Sanity's TypeGen uses, and the two result types are compared. A query is listed when part of its result:

- matches no document type in the new schema (a deleted type)
- has no type in the new schema (a removed field, or a reference to a deleted type)
- is not in the new schema (a field a `...` spread no longer returns)
- changes kind, for example from an object to a string
- can be null now, where it never could before

Added fields and fields that became required aren't listed, because they can't break a reader. The schema doesn't change stored content, so an affected query keeps returning what existing documents hold until a migration changes it. New and edited documents follow the new schema, and TypeGen types the values from it.

`query-change` fails the check when any query is listed. It isn't in the defaults.

### What it skips

A query that interpolates something it can't read, such as a function call or a value from a package, is listed under "could not be checked" with the reason, and so is a file Babel can't parse. A lookup with no known target, like `*[_id == ^.ref][0]`, types as every document in the schema, so it isn't compared.

## Migration scaffolds

With `--migrations`, the CLI writes one migration for each change that still has documents. Each one is a folder under `<studio>/migrations`, the place the Sanity CLI looks for migrations:

- Removed field: unsets the field on every document that has it.
- Possible rename: copies the value to the new field, then unsets the old one. A document that already has a value in the new field is left alone, so nothing is dropped.
- Removed type: a migration with the delete commented out. It changes nothing until you uncomment the line.

Changes with no documents get no file. Type changes, option changes, newly required fields, added required fields, and renames inside arrays or across objects are listed on stderr as not scaffolded, because those need a decision from you.

The tool never runs a migration, and it never writes to the dataset. A folder that already exists is skipped and reported, so your edits survive a second run. Drafts and release versions are covered, the same as in the impact counts. Check each file, then dry-run it. A dry run is the default:

```bash
sanity migrations run unset-post-featured-image --project <id> --dataset <name>
sanity migrations run unset-post-featured-image --project <id> --dataset <name> --no-dry-run
```

On Sanity v3 the command is `sanity migration run`, singular. The flags are the same.

The report on stdout doesn't change. The scaffold messages go to stderr.

## Token setup

The tool only reads, so it needs a Viewer token and nothing more. Never give it an editor or admin token.

Create it at [sanity.io/manage](https://www.sanity.io/manage), logged in to the account that owns the project: open the project, go to API, then Tokens, and add a token with the Viewer role. `sanity manage`, run from the Studio folder, opens the right page.

On Sanity v4 and later you can also create it from the Studio folder with the Sanity CLI. Sanity v3 has no `tokens` command.

```bash
cd studio
npx sanity tokens add "schema impact" --role viewer
```

Add `-p <projectId>` if the Studio's Sanity config doesn't name the project.

Store the token as a repository secret named `SANITY_AUTH_TOKEN` (Settings, then Secrets and variables, then Actions).

## What a run costs

Each run extracts the schema twice, once for the base and once for the head. It also runs `sanity documents validate` twice, once for each Studio. That command downloads a full export of the dataset every time (checked in `@sanity/cli` 8.35, in `validateDocuments.worker.js`, `downloadFromExport`). So the time and the API bandwidth of a run grow with the dataset, not with the size of the change.

For a large dataset, do one of these:

- Add a `paths` filter to the workflow so it only runs when the Studio changes (see [Behaviour](#behaviour)). This limits how often the run happens. It doesn't make one run cheaper.
- Set `skip-validation: true`. The structural diff and the counts still run. So do the `type-changed` and `newly-required` rules, because they come from the schema and the counts. Only the validation messages are lost.

## Security

- The validation diff runs `sanity documents validate` from the Studio's own `node_modules`. Custom validators in the Studio run inside that process, with the token in its environment. Use a dedicated Viewer token for this tool. A Viewer token can't write to the dataset, even if a validator tries.
- Pull requests from forks don't receive secrets. The action then prints a warning, the check is skipped, and the job passes.
- Never use `pull_request_target`. That event runs the workflow with the secrets while it checks out code from the pull request, and the Studio runs that code during the check. Use `pull_request`, where forks get no secrets.
- The tool is read-only. It never writes to a dataset, and migration scaffolds are files that you review and run yourself.
- The comment and the job summary show type and field names, document counts and validation messages. They never show document contents or document IDs. `--format json` is different: it includes sample document IDs.
- A custom validator whose message includes a field value puts that value in the comment. On a public repository the comment is public, so keep such messages free of values.
- The token is read from `SANITY_AUTH_TOKEN` and is never printed in a report or a log.
- npm releases are published from CI with [provenance](https://docs.npmjs.com/generating-provenance-statements), so you can check that a version was built from this repository: `npm audit signatures`.
- Each npm version includes an `npm-shrinkwrap.json`, so every install of that version gets the same runtime dependencies.

## Supported setups

| Setup                                                         | Works    | Notes                                                                                                                           |
| ------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Standalone Studio in its own folder or at the repository root | yes      | `studio: studio`, or `studio: .`                                                                                                |
| Monorepo (Turborepo, Nx, npm, pnpm or yarn workspaces)        | yes      | The `sanity` binary is found in the Studio folder or any parent up to the repository root.                                      |
| Studio embedded in a Next.js app                              | yes      | Point `studio` at the folder with `sanity.config.ts`. Pass `NEXT_PUBLIC_*` variables, see [above](#variables-the-studio-reads). |
| Several workspaces in one Studio                              | yes      | One step per workspace, with `workspace`.                                                                                       |
| Several datasets                                              | yes      | A comma-separated `SANITY_STUDIO_DATASET`.                                                                                      |
| npm, pnpm, yarn 1, yarn with `nodeLinker: node-modules`, bun  | yes      | Install the dependencies before the action runs.                                                                                |
| Yarn Plug'n'Play                                              | no       | There's no `node_modules/.bin/sanity` to run.                                                                                   |
| Sanity Studio before 3.33, or Studio v2                       | no       | Stops with a message that names the version.                                                                                    |
| GitHub Actions                                                | yes      | The comment, the job summary and annotations.                                                                                   |
| Linux and macOS runners                                       | yes      |                                                                                                                                 |
| Windows runners                                               | untested |                                                                                                                                 |
| GitLab, Bitbucket, CircleCI and other CI                      | CLI      | Run the CLI and post `--format md` yourself. Only the comment step is GitHub-specific.                                          |
| GitHub merge queue (`merge_group`)                            | partly   | Outside pull requests the base is `main`, so set `base` if your default branch differs. No comment is posted there.             |
| Pull requests from forks                                      | skip     | Forks get no secrets, so the check skips with a warning and passes.                                                             |

## Limitations

- `sanity schema extract`, which the structural diff relies on, is marked experimental by Sanity. Its output may change between Sanity releases.
- The extracted schema carries no validation rules except `required`. `min`, `max`, `regex`, custom validators, `deprecated` and `hidden` are absent, so rule changes are caught only by the validation diff.
- `datetime`, `date`, `text` and `url` all extract as `string`, so a change between them isn't reported as a type change.
- Rename detection is a heuristic. A removed and an added field with the same shape and a shared name word are reported as a possible rename.
- Adding a second object type to an array of objects is reported as a type change of the array's members (`field[]`), and it counts every document with a non-empty array. Nothing was removed, so the count overstates the effect. The `type-changed` rule fails on it by default. Until this is fixed, leave `type-changed` out of `fail-on` if that false failure matters to you.
- Counts use GROQ `defined()`, which treats an empty string or an empty array as set. The Studio may treat them as missing, so the two counts can differ. The report shows that difference when it matters.
- The query check's types come from groq-js `typeEvaluate`, which Sanity marks as beta. It only sees queries in the folders you name, and it reads the head's code, not the base's. A tsconfig's `extends` isn't followed for path aliases.
- The validation diff runs the Studio twice, once for the base and once for the head, and each run takes about 8 seconds.
- `--base deployed` converts the stored schema with Sanity's manifest format, which drops the inline types of portable text blocks. Only the structural diff and the counts are unaffected, as the normalised structure matches. A query on an inline block type may type differently against the deployed base.
