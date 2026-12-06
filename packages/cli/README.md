# patchpage

Command-line uploader for [PatchPage](https://github.com/allisonmahmood/PatchPage), a self-hostable service for publishing static HTML drafts behind unlisted, link-viewable URLs. Every upload requires a bearer API token, on every configuration; draft viewer URLs are public and unlisted, so anyone with the link can view the rendered artifact.

The CLI defaults to the host `https://post.patchyhq.com` — the free official instance. No signup: the first `upload` mints a publishing key for you, saves it locally, and publishing accepts the [acceptable use policy](https://patchyhq.com/acceptable-use). To run your own server instead, point the CLI at it with `--api-url` or the `PATCHPAGE_API_URL` environment variable; see the [self-hosting guide](https://github.com/allisonmahmood/PatchPage/blob/main/docs/SELF_HOSTING.md).

## Install and use

Requires Node.js 22 or newer.

```sh
npx --yes patchpage upload ./plan.html
```

That is the whole hosted flow: a publishing key is minted on first use, the URL prints on success, and uploading the same file again updates the same draft.

For CI and other automation against a server you control, set `PATCHPAGE_SETUP_URL` to your self-hosted origin and provide `PATCHPAGE_SETUP_TOKEN` through a secret environment variable. This scoped workflow pins the intended server, clears inherited credential overrides, verifies the stored token, and exits before upload if authentication or validation fails:

<!-- patchpage-packed-cli-e2e:start -->
```sh
(
  set +x
  set -eu
  : "${PATCHPAGE_SETUP_URL:?Set PATCHPAGE_SETUP_URL to your self-hosted server}"
  : "${PATCHPAGE_SETUP_TOKEN:?Set PATCHPAGE_SETUP_TOKEN to a PatchPage API token}"
  PATCHPAGE_API_URL="$PATCHPAGE_SETUP_URL"
  export PATCHPAGE_API_URL
  unset PATCHPAGE_SETUP_URL
  unset PATCHPAGE_API_TOKEN
  unset TOKEN
  ARTIFACT_PATH='./review artifact.html'

  printf '%s' "$PATCHPAGE_SETUP_TOKEN" | npx --yes patchpage auth set --token-stdin --api-url "$PATCHPAGE_API_URL"
  unset PATCHPAGE_SETUP_TOKEN
  npx --yes patchpage whoami &&
    npx --yes patchpage validate "$ARTIFACT_PATH" &&
    npx --yes patchpage upload "$ARTIFACT_PATH"
)
```
<!-- patchpage-packed-cli-e2e:end -->

Or install globally, then replace `npx --yes patchpage` above with `patchpage`:

```sh
npm install -g patchpage
```

## Commands

### `patchpage auth set [--token-stdin] [--api-url <url>]`

Save an API token to local state, under the instance it resolves for: `--api-url`, else `PATCHPAGE_API_URL`, else the stored config, else the default instance. Saving a token for one instance leaves tokens saved for other instances untouched. By default, `auth set` requires a terminal and reads the token from a non-echoing prompt. Pass `--api-url` to also store the base URL of a self-hosted instance, so later commands don't need the flag.

```sh
patchpage auth set --api-url https://post.example.com
```

For automation, use the fail-closed workflow above. It clears inherited URL and token overrides, stores the setup token through stdin, and verifies the stored credential before validation or upload.

### `patchpage whoami [--api-url <url>]`

Verify the stored credentials against the server. Prints the account, the token name, and the token's scopes.

```sh
patchpage whoami
# Account: Bootstrap Account (acct_bootstrap)
# API token: laptop (tok_1a2b3c...)
# Scopes: upload
```

### `patchpage status --json [--api-url <url>]`

Report what the publishing state looks like on this machine for the resolved instance. It is strictly local — it never contacts the instance it names — and it exits `0` whether or not anything is configured, so it answers rather than checks. JSON is its only output format.

```sh
patchpage status --json
# {
#   "instanceUrl": "https://post.example.com",
#   "instanceSource": "config",
#   "hasToken": true,
#   "tokenSource": "auth-set",
#   "stateDir": "/home/you/.patchpage",
#   "hasDefaultStyle": false,
#   "cliVersion": "0.1.1"
# }
```

`instanceSource` names the link of the precedence chain that chose `instanceUrl`: `flag` (`--api-url`), `env` (`PATCHPAGE_API_URL`), `config` (the saved `config.json`), or `default`. `hasToken` walks the same credential chain an upload would, so `true` means an upload would have that token to send. Read `false` as *no token this command can vouch for* — usually nothing is stored, but it also covers local state the probe declined to interpret. `tokenSource` is the stored credential's own `source` (`mint` or `auth-set`); it is `null` when there is no token, when the token came from `PATCHPAGE_API_TOKEN`, or when the stored entry predates that field. The token itself is never printed.

Local state the probe cannot read — a file in the retired single-instance format, malformed JSON, an unreadable file, or an invalid entry for this instance — is reported as `hasToken: false` rather than raised as an error, because a probe that cannot answer is worse than one that answers narrowly. The commands that would actually spend a token keep failing closed on exactly those files: `upload` and `whoami` stop with an error naming the file and its next action, and never treat it as a reason to publish without credentials.

So this report is a picture of local state, not a prediction of what `upload` will do. `hasToken: false` does not promise the next upload proceeds without a token, and it never means this machine has no token — a token may be sitting in a file the probe refused to guess about.

### `patchpage validate <file>`

Validate an HTML file locally without uploading. Exits non-zero if validation fails; prints warnings otherwise.

```sh
patchpage validate ./plan.html
```

### `patchpage upload <file> [--draft <draft-id>] [--new] [--api-url <url>]`

Validate the file, then upload it. On success it prints the public URL, the draft ID, and the version number.

```sh
patchpage upload ./plan.html
# Uploaded draft
# URL: https://post.example.com/d/k7f2m9x1a3b8
# Draft ID: k7f2m9x1a3b8
# Version: 1
```

Credential selection is deterministic: `PATCHPAGE_API_TOKEN` wins over the token stored for the resolved instance. When neither exists, the CLI mints a publishing token for that instance and uses it. Every upload carries a bearer token; no configuration accepts a credential-free upload, and an authentication failure is reported as-is rather than retried without credentials.

With credentials, uploading a file the CLI has seen before updates that same draft (a new version). If that cached draft is unavailable, the upload fails; pass `--new` to create a brand-new draft with a server-generated ID. `--draft <draft-id>` is update-only: it can add a version to an existing active draft your own token owns, but it never creates a draft at a caller-chosen ID. Unknown, unavailable, or unowned targets fail with the same generic update error.

### `patchpage upload-image <file> [--json] [--api-url <url>]`

Host one image and print its URL. Accepts PNG, JPEG, GIF, and WebP, up to 5 MiB; the format is read from the file's content, not its name.

```sh
patchpage upload-image ./screenshot.png
# Uploaded image
# URL: https://post.example.com/i/k7f2m9x1a3b8.png
# Image ID: k7f2m9x1a3b8
```

With `--json` it prints the ID and URL as JSON and nothing else:

```sh
patchpage upload-image ./screenshot.png --json
# {
#   "id": "k7f2m9x1a3b8",
#   "url": "https://post.example.com/i/k7f2m9x1a3b8.png"
# }
```

The URL returns the image's raw bytes to any client, with no login and no redirect, so another service can fetch it or a page can embed it. It is public and unlisted like a page's. Its content never changes: an image cannot be updated, and hosting the same file again makes a second image with its own URL. It stays up as long as a page does — at least 90 days, and longer while it is still being fetched.

**It needs a token the instance's operator issued.** An instance hosts images only for those, so a publishing key minted by `upload` is refused, and `upload-image` never mints a key: with none stored it stops and says so. On the official instance that means image hosting is not open to self-serve keys.

### `patchpage delete-image <id> [--api-url <url>]`

Delete an image hosted with this token, named by the ID `upload-image` printed. It takes the ID rather than the URL because the instance it asks is resolved the way every command resolves it, never read out of an argument. It deletes images only; handed a page's ID it reports nothing to delete.

```sh
patchpage delete-image k7f2m9x1a3b8
# Deleted image k7f2m9x1a3b8
```

## Flags

- `--api-url <url>` — override the API base URL for this command (available on `auth set`, `whoami`, `status`, `upload`, `upload-image`, and `delete-image`).
- `--json` — on `status`, print the report as JSON. It is required, because JSON is the only format `status` offers. On `upload-image`, print the image's `id` and `url` as JSON and nothing else.
- `--token-stdin` — on `auth set`, read exactly one non-empty token from redirected stdin. This is the explicit automation path and is rejected when stdin is a terminal.
- `--new` — on `upload`, always create a new draft with a server-generated ID instead of updating the one previously uploaded from this path. It cannot be combined with `--draft`.
- `--draft <draft-id>` — on `upload`, update a specific existing draft. This is update-only and never creates a new draft. It cannot be combined with `--new`.
- `--anonymous` — deprecated and ignored. Uploads always use a publishing token; one is minted automatically when none is stored for the instance.

## Environment variables

- `PATCHPAGE_API_URL` — API base URL. Overrides the stored config; overridden by `--api-url`. Default: `https://post.patchyhq.com`.
- `PATCHPAGE_API_TOKEN` — API token for ordinary authenticated commands such as `whoami`, `upload`, `upload-image`, and `delete-image`. It overrides the token stored for the resolved instance and is useful in CI; `auth set` does not read it. When neither it nor a stored token exists, `upload` mints a publishing token for the resolved instance and uses that; there is no credential-free upload. The image commands never mint.
- `PATCHPAGE_STATE_DIR` — directory for the CLI's config, credentials, and draft cache. Default: `~/.patchpage`.

Setting any of these to the empty string means the same thing as leaving it unset.

## State

The CLI stores state under `~/.patchpage` (or `PATCHPAGE_STATE_DIR`):

- `config.json` — the saved API base URL.
- `credentials.json` — saved API tokens, keyed by instance. On Unix, every save creates or repairs this file to owner-only (`0600`) permissions.
- `drafts.json` — the draft cache, keyed by instance and then by absolute file path, so later uploads from the same path update the same draft.
- `style.md` — the default style, owned and written by the agent skill. The CLI never reads its contents; `status` reports only whether it exists.

Both files are keyed by the resolved API base URL under exact string equality, so instances that differ only by scheme, host, or port are separate entries by design:

```jsonc
// credentials.json
{ "hosts": { "https://post.example.com": { "token": "…", "updatedAt": "…", "source": "auth-set" } } }
// drafts.json
{ "hosts": { "https://post.example.com": { "files": { "/abs/plan.html": { "draftId": "…", "publicUrl": "…", "latestVersionNumber": 3, "updatedAt": "…" } } } } }
```

A token saved for one instance is never sent to another, and a draft ID cached for one instance is never replayed against another. Files written by an older CLI in the previous single-instance format are not migrated: the CLI stops with an error naming the file, so a token that still controls live drafts is never discarded silently. Copy anything you need out of the old file, then delete it.

## Agent skill

This package bundles an agent skill at `skills/patchpage/SKILL.md` that teaches an assistant to produce safe static HTML artifacts in the Patchy visual style and publish them with this CLI.

## Self-hosting

See the [self-hosting guide](https://github.com/allisonmahmood/PatchPage/blob/main/docs/SELF_HOSTING.md) to deploy your own PatchPage server and mint tokens.

## Security

Report vulnerabilities privately by following the [PatchPage security policy](https://github.com/allisonmahmood/PatchPage/blob/main/SECURITY.md).

## License

MIT
