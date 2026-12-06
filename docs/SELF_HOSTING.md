# Self-Hosting PatchPage

PatchPage is a normal Node HTTP service and runs anywhere that supports Node or containers. Azure Container Apps is the maintainer's deployment target, not a requirement — this guide covers the container image contract that release automation will publish and running your own instance from source. The [Azure OpenTofu](../infra/azure) directory is a worked example you can adapt.

Once your server is running, point the CLI at it and you have a self-hosted PatchPage. Every upload requires a bearer API token, on every configuration: a request with no `Authorization` header is rejected with 401, and a present but invalid credential stays a 401 rather than being downgraded to a credential-free upload. No server setting relaxes that. Draft viewer URLs are public and unlisted, so anyone with the link can view them.

## Prerequisites

- Docker or another OCI-compatible runtime when using the supported image.
- OpenSSL when using the example command to generate a bootstrap credential.
- Node.js 22.13 or newer when running from source (the CLI and server require Node 22+, and pnpm 11 needs at least 22.13). The container image bundles its own Node.
- pnpm when running from source (the repo pins `pnpm@11.5.2` via `packageManager`).
- A PostgreSQL database, if you use the `postgres` metadata driver. The default `json` driver needs no database and is fine for small or single-user instances.
- Git is optional; the CLI records repo/branch metadata with each upload when the file is inside a git repo.

## Supported container image contract

Release automation is configured to publish the supported image as `ghcr.io/allisonmahmood/patchpage-server`. Its tags are published from one verified image:

Reconciliation support begins with `v0.1.1`. The existing `v0.1.0` source tag predates the supported non-root `/data`, label, and license image contract, so scheduled reconciliation deliberately ignores it and never broadens or retags that legacy release.


- A stable semver tag without a `v` prefix, such as `1.2.3`, is intended not to move and is the recommended human-readable deployment tag. Prerelease versions such as `1.2.3-rc.1` are rejected by the release guard before npm or GHCR publication can begin.
- The full commit SHA tag is also intended not to move and identifies the source commit.
- The moving `latest` tag follows the newest release; use it only when automatic movement is intended. During a delayed release, a newer `latest` is left untouched only when its manifest digest and config match the paired release tags named by its stable version and revision labels; missing or mismatched state fails closed.

First-package gate: the workflow does not change package visibility or fabricate the GHCR Public visibility transition, and scheduled reconciliation likewise leaves visibility untouched. After the first authenticated push creates the package, a maintainer must set GHCR Public visibility in GitHub. Release acceptance for issue #17 stays open until the separate anonymous GHCR smoke jobs use fresh Docker configurations without credentials: the release smoke must prove the semver tag and exact digest match the publisher-bound manifest and config before booting that digest, while each reconciliation smoke must prove the semver and full-commit tags plus the digest match the bound manifest and config for every complete supported release, then verify exact `/healthz`. Repaired rows consume the newest exact immutable publisher-result artifact for their version/revision; already-complete rows consume the manifest and config digests captured by the inspect snapshot. Until those gates pass, these docs describe the intended supported image, not proof that a public package is already live.

GHCR publication uses OCI manifest digests as canonical identity. OCI Distribution manifest `PUT` does not provide an ordinary tag-level `If-Match`/`If-None-Match` compare-and-swap contract, so tag pointers are not immutable and this project does not claim they are. For an immutable deployment pin, use the publisher-verified manifest digest (`ghcr.io/allisonmahmood/patchpage-server@sha256:...`). The publisher reads authoritative registry state before and after every tag write, repairs only missing release-tag mates, and fails on post-write divergence, but an external repository writer can still race after the final read or transiently between reads. Repository-writer exclusivity remains a live human gate for releases, and issue #17 stays open until that operating constraint and the anonymous smoke gate are satisfied.

Release and GHCR reconciliation workflows use the shared `release-ghcr-patchpage-server` concurrency group with GitHub Actions `queue: max`. GitHub caps that maximum at 100 pending runs; the workflow relies on the documented `max` keyword rather than numeric queue syntax. Scheduled/manual reconciliation inspects every supported release, repairs a bounded batch of missing or incomplete pairs, and reconciles `latest` whenever at least one supported release is complete. Credentialless acceptance then runs for every complete supported pair, including zero-repair runs: already-complete rows use their digest-bound inspect snapshot, repaired rows use the newest exact immutable publisher-result artifact, and unrelated or stale artifacts from earlier attempts are ignored.

The image runs as the non-root `node` user (UID/GID 1000). Its supported writable persistence mount is `/data`. With the default `json` metadata and `filesystem` storage drivers, the image sets:

```env
PATCHPAGE_DB_FILE=/data/patchpage-db.json
PATCHPAGE_STORAGE_DIR=/data/drafts
```

After a release has published the image, start an instance with a named volume and a stable release version. The snippet uses a pre-existing non-empty `PATCHPAGE_BOOTSTRAP_API_TOKEN` first. When it is absent, the snippet reads `PATCHPAGE_BOOTSTRAP_TOKEN_FILE` or creates and reuses a mode-`0600` file at the default path. It exports the credential only to the current subshell and gives Docker only the environment variable name.

```sh
(
set +x
BOOTSTRAP_TOKEN_CREATED=false
BOOTSTRAP_TOKEN_READY=false

bootstrap_cleanup() {
  unset PATCHPAGE_BOOTSTRAP_API_TOKEN
  if test "$BOOTSTRAP_TOKEN_CREATED" = true &&
     test "$BOOTSTRAP_TOKEN_READY" != true; then
    rm -f "$BOOTSTRAP_TOKEN_FILE"
  fi
}
trap 'bootstrap_cleanup' 0
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if test "${PATCHPAGE_BOOTSTRAP_API_TOKEN+x}" = x; then
  if test -z "$PATCHPAGE_BOOTSTRAP_API_TOKEN"; then
    printf 'PATCHPAGE_BOOTSTRAP_API_TOKEN is set but empty.\n' >&2
    exit 1
  fi
else
  GENERATE_BOOTSTRAP_TOKEN=false
  if test -n "${PATCHPAGE_BOOTSTRAP_TOKEN_FILE:-}"; then
    BOOTSTRAP_TOKEN_FILE=$PATCHPAGE_BOOTSTRAP_TOKEN_FILE
  else
    GENERATE_BOOTSTRAP_TOKEN=true
    BOOTSTRAP_TOKEN_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/patchpage/bootstrap-api-token"
    BOOTSTRAP_TOKEN_DIR=$(dirname "$BOOTSTRAP_TOKEN_FILE")
    if ! mkdir -p "$BOOTSTRAP_TOKEN_DIR" || ! chmod 700 "$BOOTSTRAP_TOKEN_DIR"; then
      printf 'Could not secure the bootstrap token directory.\n' >&2
      exit 1
    fi
  fi

  if test -L "$BOOTSTRAP_TOKEN_FILE"; then
    printf 'The bootstrap token file must not be a symbolic link.\n' >&2
    exit 1
  fi
  if test -f "$BOOTSTRAP_TOKEN_FILE"; then
    :
  elif test "$GENERATE_BOOTSTRAP_TOKEN" = true &&
       ! test -e "$BOOTSTRAP_TOKEN_FILE"; then
    BOOTSTRAP_TOKEN_CREATED=true
    if ! (umask 077; set -C; openssl rand -hex 32 > "$BOOTSTRAP_TOKEN_FILE"); then
      rm -f "$BOOTSTRAP_TOKEN_FILE"
      printf 'Could not generate the bootstrap API token.\n' >&2
      exit 1
    fi
  else
    printf 'The bootstrap token path must be an existing regular file.\n' >&2
    exit 1
  fi
  if test "$GENERATE_BOOTSTRAP_TOKEN" = true; then
    if ! chmod 600 "$BOOTSTRAP_TOKEN_FILE" ||
       test -L "$BOOTSTRAP_TOKEN_FILE" ||
       ! test -f "$BOOTSTRAP_TOKEN_FILE" ||
       ! test -r "$BOOTSTRAP_TOKEN_FILE"; then
      printf 'Could not verify the generated bootstrap token file.\n' >&2
      exit 1
    fi
    BOOTSTRAP_TOKEN_MODE=$(LC_ALL=C ls -ld "$BOOTSTRAP_TOKEN_FILE" | awk '{ print $1 }')
    case "$BOOTSTRAP_TOKEN_MODE" in
      -rw-------|-rw-------@|-rw-------.) ;;
      *)
        printf 'The generated bootstrap token file must have mode 0600.\n' >&2
        exit 1
        ;;
    esac
  else
    if test -L "$BOOTSTRAP_TOKEN_FILE" ||
       ! test -f "$BOOTSTRAP_TOKEN_FILE" ||
       ! test -r "$BOOTSTRAP_TOKEN_FILE"; then
      printf 'The custom bootstrap token must be a readable regular file, not a symbolic link.\n' >&2
      exit 1
    fi
    BOOTSTRAP_TOKEN_MODE=$(LC_ALL=C ls -ld "$BOOTSTRAP_TOKEN_FILE" | awk '{ print $1 }')
    case "$BOOTSTRAP_TOKEN_MODE" in
      -r--------|-r--------@|-r--------.|-rw-------|-rw-------@|-rw-------.) ;;
      *)
        printf 'The custom bootstrap token file must have mode 0400 or 0600.\n' >&2
        exit 1
        ;;
    esac
  fi

  PATCHPAGE_BOOTSTRAP_API_TOKEN=''
  IFS= read -r PATCHPAGE_BOOTSTRAP_API_TOKEN < "$BOOTSTRAP_TOKEN_FILE" ||
    test -n "$PATCHPAGE_BOOTSTRAP_API_TOKEN" || {
      printf 'Could not read a non-empty bootstrap API token.\n' >&2
      exit 1
    }
  if test -z "$PATCHPAGE_BOOTSTRAP_API_TOKEN"; then
    printf 'Could not read a non-empty bootstrap API token.\n' >&2
    exit 1
  fi
fi
BOOTSTRAP_TOKEN_READY=true
export PATCHPAGE_BOOTSTRAP_API_TOKEN

docker volume create patchpage-data &&
docker run -d \
  --name patchpage \
  -p 3000:3000 \
  -e PATCHPAGE_PUBLIC_BASE_URL=https://post.example.com \
  -e PATCHPAGE_BOOTSTRAP_API_TOKEN \
  -e PATCHPAGE_ALLOW_SELF_SERVICE_TOKENS=false \
  -v patchpage-data:/data \
  ghcr.io/allisonmahmood/patchpage-server:1.2.3
)
```

Named volumes inherit the image's `/data` ownership. If you use a host bind mount instead, make that directory writable by UID/GID 1000 before starting the container. Persist `/data` for the single-instance JSON/filesystem setup; Postgres and Azure Blob deployments keep their durable data in those external services. Every configuration variable below is supported in the image and can be supplied with `-e` or your orchestrator's environment configuration.

## Clone, install, build

```sh
git clone https://github.com/allisonmahmood/PatchPage.git
cd PatchPage
pnpm install
pnpm build
```

## Configuration

PatchPage reads configuration from process environment variables. It does **not** auto-load a `.env` file, so export these in your shell, container, or process manager. The block below documents every variable the server understands; use it as a reference for what to set.

```env
# HTTP
PORT=3000
PATCHPAGE_PUBLIC_BASE_URL=https://post.example.com
# Leave unset for a direct deployment. Configure only after verifying the proxy path.
# PATCHPAGE_TRUST_PROXY=1

# Auth
# The bootstrap token becomes a usable admin+upload API token on startup/migration.
# Supply it through your secret manager; do not write the value in shell history.
# PATCHPAGE_BOOTSTRAP_API_TOKEN=
# Strict opt-in: only true lets a caller mint its own publishing token.
# Every upload still requires a bearer token regardless of this setting.
PATCHPAGE_ALLOW_SELF_SERVICE_TOKENS=false

# Upload limits
PATCHPAGE_MAX_HTML_BYTES=524288

# Abuse protection
PATCHPAGE_PROTECTED_API_RATE_LIMIT_PER_MINUTE=60
PATCHPAGE_AUTHENTICATED_UPLOAD_RATE_LIMIT_PER_MINUTE=20
PATCHPAGE_SELF_SERVICE_MINT_RATE_LIMIT_PER_MINUTE=5
PATCHPAGE_DRAFT_CREATE_RATE_LIMIT_PER_MINUTE=10
PATCHPAGE_REPORT_RATE_LIMIT_PER_MINUTE=10

# Per-token quotas
PATCHPAGE_LIVE_DRAFTS_PER_TOKEN=1000

# Per-address quotas (only used when self-service minting is on)
PATCHPAGE_SELF_SERVICE_MINTS_PER_IP_PER_DAY=5

# Retired. PATCHPAGE_ALLOW_ANONYMOUS_UPLOADS and
# PATCHPAGE_ANONYMOUS_CREATE_RATE_LIMIT_PER_MINUTE now fail startup; use
# PATCHPAGE_ALLOW_SELF_SERVICE_TOKENS and
# PATCHPAGE_SELF_SERVICE_MINT_RATE_LIMIT_PER_MINUTE instead.

# Server-side analytics. Unset means off: no key, no capture, no client.
PATCHPAGE_POSTHOG_API_KEY=
# Defaults to https://us.i.posthog.com. Only read when a key is set.
PATCHPAGE_POSTHOG_HOST=https://us.i.posthog.com

# Metadata store: "postgres" or "json"
# Defaults to "postgres" if DATABASE_URL is set, otherwise "json".
PATCHPAGE_DB_DRIVER=postgres
DATABASE_URL=postgres://user:password@host:5432/patchpage
# Only used by the "json" driver.
# Source default: .local/patchpage-db.json
# Container image default: /data/patchpage-db.json
PATCHPAGE_DB_FILE=.local/patchpage-db.json

# Object storage for pages and images: "filesystem" or "azure-blob"
# Defaults to "filesystem".
PATCHPAGE_STORAGE_DRIVER=filesystem
# Source default: .local/drafts
# Container image default: /data/drafts
PATCHPAGE_STORAGE_DIR=.local/drafts

# Only used by the "azure-blob" storage driver:
AZURE_STORAGE_ACCOUNT=
AZURE_STORAGE_CONTAINER=
# If a connection string is absent, azure-blob uses managed identity.
AZURE_STORAGE_CONNECTION_STRING=
```

Notes on values:

- `PATCHPAGE_PUBLIC_BASE_URL` is used to build the public draft URLs returned by uploads and rendered in the viewer. Set it to the externally reachable origin (scheme + host, no trailing slash). The Azure OpenTofu example requires a deployer-owned HTTPS origin; the application itself retains its `http://localhost:3000` default for local development.
- `PATCHPAGE_TRUST_PROXY` controls whether Fastify derives `request.ip` from `X-Forwarded-For`. Leave it undefined unless every route to the server has a verified trust boundary. See [Client IP attribution behind proxies](#client-ip-attribution-behind-proxies).
- `PATCHPAGE_MAX_HTML_BYTES` caps the size of a single HTML document (default 524288 = 512 KiB).
- `PATCHPAGE_PROTECTED_API_RATE_LIMIT_PER_MINUTE`, `PATCHPAGE_AUTHENTICATED_UPLOAD_RATE_LIMIT_PER_MINUTE`, `PATCHPAGE_SELF_SERVICE_MINT_RATE_LIMIT_PER_MINUTE`, `PATCHPAGE_DRAFT_CREATE_RATE_LIMIT_PER_MINUTE`, and `PATCHPAGE_REPORT_RATE_LIMIT_PER_MINUTE` are decimal integers from `1` through `10000`. Defaults are `60`, `20`, `5`, `10`, and `10`.
- `PATCHPAGE_LIVE_DRAFTS_PER_TOKEN` is a decimal integer from `1` through `1000000` and defaults to `1000`. See [Per-token draft quotas](#per-token-draft-quotas).
- `PATCHPAGE_ALLOW_SELF_SERVICE_TOKENS` is a strict `true`/`false` value and defaults to `false`. It gates the self-service mint route (`POST /api/tokens/self-service`) and nothing else; while it is `false` that route refuses every caller and your instance keeps its admin-only token posture. It never admits an upload that carries no bearer token. See [Self-service minting](#self-service-minting).
- `PATCHPAGE_SELF_SERVICE_MINTS_PER_IP_PER_DAY` is a decimal integer from `1` through `1000000` and defaults to `5`. It applies only while self-service minting is on.
- `PATCHPAGE_POSTHOG_API_KEY` and `PATCHPAGE_POSTHOG_HOST` configure server-side analytics. Leave the key unset — the default — and your instance reports nothing at all. See [Server-side analytics](#server-side-analytics).
- `PATCHPAGE_ALLOW_ANONYMOUS_UPLOADS` and `PATCHPAGE_ANONYMOUS_CREATE_RATE_LIMIT_PER_MINUTE` are retired. Setting either one fails server startup with an error naming its replacement; neither is silently ignored, so a deliberate posture is never dropped on upgrade.
- Uploads are authenticated on every path. A missing bearer token, and any malformed, invalid, revoked, or insufficiently scoped credential, is an authentication or authorization failure with no unauthenticated fallback.
- When running from source, the `json` metadata driver and `filesystem` storage driver write under `.local/` by default. The supported image overrides those path defaults to `/data` as shown above. Both modes need no external services and suit a quick or single-instance self-host. For a durable multi-instance deployment, use `postgres` and a shared object store (`azure-blob`).

### Abuse protection and rate limits

PatchPage applies deterministic fixed-window in-memory limits inside each server process:

- Protected `/api` requests are limited to `PATCHPAGE_PROTECTED_API_RATE_LIMIT_PER_MINUTE` attempts per minute per canonical Fastify `request.ip`. That IP follows `PATCHPAGE_TRUST_PROXY`, so configure the proxy boundary before relying on IP-based buckets.
- Authenticated upload requests are limited to `PATCHPAGE_AUTHENTICATED_UPLOAD_RATE_LIMIT_PER_MINUTE` attempts per minute per API token database identity. Rotating the raw bearer secret for the same token record does not create a fresh upload bucket.
- `PATCHPAGE_SELF_SERVICE_MINT_RATE_LIMIT_PER_MINUTE` limits self-service mints per minute per canonical Fastify `request.ip`, on instances where minting is enabled. It is keyed by address rather than by token because a caller asking for its first token has no token to key on.
- Draft *creates* are additionally limited to `PATCHPAGE_DRAFT_CREATE_RATE_LIMIT_PER_MINUTE` per minute per creating token. An upload carrying a `draftId` is an update and never consumes this bucket. Because the request body decides create versus update, this bucket is consumed after body parsing, unlike the buckets above.
- `PATCHPAGE_REPORT_RATE_LIMIT_PER_MINUTE` limits filed reports (`POST /report/:draftId`) per minute per canonical Fastify `request.ip`. This is the service's other unauthenticated write, and like the mint route it is keyed by address because a reader flagging a page carries no credential. The bucket is consumed *before* the draft is looked up, so a flood costs neither a metadata read nor a stored row. Reports the server cannot attribute to an address share one bucket rather than each escaping the count, as mints do. Opening the report form (`GET /report/:draftId`) consumes nothing. The limit bounds write volume and nothing else: a report has no automatic consequence at any volume, so hitting it never affects the reported page. See [Moderation](#moderation).

When a bucket is exceeded, PatchPage returns HTTP `429` with JSON `{ "ok": false, "code": "rate_limited", ... }` and an integer `Retry-After` header. Each limiter tracks up to `10000` live keys in memory. If all live key slots are occupied, an unseen key receives the same bounded `429` response until the earliest live bucket resets. Live buckets are never evicted to make room for an unseen key, because eviction would let an attacker bypass limits by cycling key values.

Expired buckets are pruned deterministically when the process observes a request at or after their reset boundary. A request exactly at the reset time starts a new fixed window for that key. Public `GET /healthz` and draft viewer routes under `/d/...` do not consume protected API or upload buckets.

These counters are process-local and memory-only. They reset on restart and are not shared across Node processes, containers, or replicas. For multi-instance deployments, treat them as a local safety net and add an ingress, load balancer, CDN, or shared external rate limiter if you need a global limit.

### Per-token draft quotas

Only per-minute limits live in memory. A long-window quota is derived from the database on every attempt, so restarting the process never hands anyone a fresh allowance.

`PATCHPAGE_LIVE_DRAFTS_PER_TOKEN` caps how many *live* drafts one token may hold at once. A draft is live while it is neither deleted nor disabled, and it belongs to the token that created it — a later update by a different token never moves it between tallies. Deleting or disabling a draft returns its slot immediately.

The cap is per token, not per account: two tokens on one account each get the full allowance. It applies uniformly, with no exemption for `admin`-scoped tokens.

A create that would exceed the quota is rejected with HTTP `403` and JSON `{ "ok": false, "code": "live_draft_quota_exceeded", "quota": <cap>, "error": "..." }`, where the error text names the cap. Updates are never rejected by this quota.

Unlike the buckets above, this ceiling is not process-local: it is recounted from the metadata store on every create, so restarting or scaling the server does not reset it.

### Draft expiry and pinned drafts

Every draft carries a retention clock. Publishing a new version restarts it at 90 days, and serving a draft with less than 30 days left tops it back up to 30 — so a page that is still read stays up, and one that nobody visits runs out. A draft whose clock has run out immediately stops serving (`404`) and is refused as an update target.

Expiry is a **hard delete**. An in-process sweep runs hourly, and once at startup, in the same process that serves pages: it deletes the expired draft's record, its versions, its upload events, and the stored content behind them. No copy is kept anywhere and there is no restore — republishing is the only way back, and it produces a new draft with a new URL. Deleted and disabled drafts age out the same way, which is what eventually frees their storage. The sweep is safe to run while serving and takes at most 1000 drafts per run, so a large backlog drains across several runs.

Because the record is deleted before its stored objects, a crash mid-sweep can leave an unreachable object behind. Nothing serves it and no later run will find it, so reclaim it from `PATCHPAGE_STORAGE_DIR` (or your blob container) by hand if you care about the bytes.

An expired draft still counts against its creator's [draft quota](#per-token-draft-quotas) until the sweep removes it, because its row and its content are both still there.

To exempt a page the instance itself maintains — a welcome page, your own docs — pin it with an `admin`-scoped token:

```sh
# Keep the credential out of argv: put the header in an owner-only file first.
PIN_TMP_DIR="$(mktemp -d)" && chmod 700 "$PIN_TMP_DIR"
(umask 077; printf 'Authorization: Bearer %s\n' "$ADMIN_TOKEN" \
  > "$PIN_TMP_DIR/auth.headers")

curl --fail --silent --show-error --request POST \
  --header "@$PIN_TMP_DIR/auth.headers" \
  "$API_URL/api/drafts/$DRAFT_ID/pin"
# {"ok":true,"pinned":true}

rm -rf "$PIN_TMP_DIR"
```

`POST /api/drafts/:draftId/unpin` reverses it. Both return `404` for a draft that is not there, and `403` for a token without the `admin` scope — including the token that created the draft. A pinned draft is never expired and never swept, however long it sits; in every other respect it is ordinary. Its clock keeps running underneath the pin and visits keep topping it up, so unpinning hands it back to whatever time it had left: a page still being read keeps its 30-day visit window, and one nobody has read in months expires at once.

A pin only ever holds a page that is **in service**. Deleting or disabling a draft ends its pin, and pinning a draft that is already deleted or disabled returns `404` — so a pin can never keep a moderated or withdrawn page's storage alive. Unpinning works on any draft that still has a row, which means a pin can never get stuck out of reach.

### Image hosting

Besides pages, an instance hosts images: one PNG, JPEG, GIF, or WebP file of up to 5 MiB, served as its raw bytes at `/i/<id>.<ext>`. There is nothing to configure and no setting to turn it on.

```sh
npx --yes patchpage upload-image ./screenshot.png --json
# {
#   "id": "k7f2m9x1a3b8",
#   "url": "https://post.example.com/i/k7f2m9x1a3b8.png"
# }
```

**Only a token you issued can host an image.** `POST /api/images` needs the `upload` scope and a token on a principal that was not self-service minted. A self-service token is refused with HTTP `403` and `{ "ok": false, "code": "operator_issued_token_required", "error": "..." }` before its body is read, whatever `PATCHPAGE_ALLOW_SELF_SERVICE_TOKENS` says. A page is framed, footered with a report link, and capped at 512 KiB; an image is raw bytes at a URL made to be embedded elsewhere, which is the thing an anonymous upload host gets abused for. So an instance that hands keys to strangers still hosts images only for the people its operator chose.

An image is a draft, so every guardrail on this page applies to it without a second copy:

- It takes a slot in its creating token's [draft quota](#per-token-draft-quotas) and a turn in `PATCHPAGE_DRAFT_CREATE_RATE_LIMIT_PER_MINUTE`, alongside pages.
- It carries the same [retention clock](#draft-expiry-and-pinned-drafts): 90 days from upload, topped up to 30 by a fetch, then hard-deleted by the sweep. A `HEAD` is not a visit. Pin an image that must outlive the clock.
- Its owner deletes it with `DELETE /api/images/:id` or `patchpage delete-image`, and the [moderation](#moderation) endpoints read, disable, and delete it by the same ID. The moderation read reports its `contentType`. `/report/<id>` takes a report on it, though a raw image carries no report link of its own.

What is different is what makes the URL safe to hand out:

- **Immutable.** An image has one version and cannot be updated; a page upload naming its ID is refused like any unknown draft, and serving always returns the version that was uploaded. The URL is cached `public, max-age=31536000, immutable`.
- **The bytes decide the format.** The server recognizes an image by its signature, not its filename or declared type, and that decides both the `Content-Type` it is served with and the extension in its URL. SVG is not accepted. Images are stored as uploaded: nothing is decoded or re-encoded, so metadata such as EXIF passes through.
- **Served as a file, not a document.** Responses carry `X-Content-Type-Options: nosniff`, `X-Robots-Tag: noindex`, and `Content-Security-Policy: default-src 'none'; sandbox`. No cookie, no credential, no redirect, and no client is turned away.

To send one without the CLI, post the bytes as the body with their image type:

```sh
# Keep the credential out of argv: put the header in an owner-only file first.
IMAGE_TMP_DIR="$(mktemp -d)" && chmod 700 "$IMAGE_TMP_DIR"
(umask 077; printf 'Authorization: Bearer %s\n' "$UPLOAD_TOKEN" \
  > "$IMAGE_TMP_DIR/auth.headers")

curl --fail --silent --show-error --request POST \
  --header "@$IMAGE_TMP_DIR/auth.headers" \
  --header 'Content-Type: image/png' \
  --data-binary @./screenshot.png \
  "$API_URL/api/images?filename=screenshot.png"
# {"ok":true,"id":"k7f2m9x1a3b8","url":"https://post.example.com/i/k7f2m9x1a3b8.png","contentType":"image/png","fileSize":48211}

rm -rf "$IMAGE_TMP_DIR"
```

Two consequences of that year-long cache are worth knowing before you rely on it:

- **Deleting an image stops your server serving it, and recalls nothing.** A browser that already fetched it keeps its copy, and so does any shared cache or CDN in front of your instance, for up to a year. PatchPage never calls a purge API. If you run a CDN and take an image down, purge it there yourself.
- **A fetch answered from a cache is not a visit.** Only requests that reach the server top up the retention clock. Behind a shared cache an image can be widely seen and still expire on schedule, 90 days after upload. Pin an image that has to stay.

The server serves an image itself, the same as a page, so a heavily hotlinked image is egress and memory your instance pays for.

### Self-service minting

Off by default. Leave `PATCHPAGE_ALLOW_SELF_SERVICE_TOKENS=false` and your instance behaves exactly as it always has: the only way to get a token is for you to issue one through the admin-scoped `POST /api/tokens`, and `POST /api/tokens/self-service` refuses every caller with HTTP `403` and `{ "ok": false, "code": "self_service_disabled", "error": "..." }`.

Setting it to `true` opens one route, `POST /api/tokens/self-service`. It is the only API route that accepts a request with no `Authorization` header — requiring a credential to obtain your first credential would be circular. It takes no input at all: an absent body and `{}` are both accepted, and nothing in the request influences the result. On success it answers HTTP `201` with `{ "ok": true, "token": "pp_...", "aupUrl": "..." }`. **That response is the only time the plaintext exists on your instance**; only its hash is stored, so a lost token cannot be recovered by you or anyone else, and the remedy is minting a fresh one.

Each mint creates a fresh principal — the internal ownership row behind a token — holding exactly one `upload`-scoped token. That reuses the ownership checks already described above rather than adding a second authorization model, so a self-service token can create drafts and update or delete only the ones it created. It is never `admin`, so it cannot moderate another principal's drafts and cannot issue further tokens through `POST /api/tokens`. The principal is marked as self-service minted, and every mint records its source address and time.

Two guardrails limit minting, and they are deliberately different in kind:

- `PATCHPAGE_SELF_SERVICE_MINT_RATE_LIMIT_PER_MINUTE` is the in-memory bucket, per source address. Exceeding it returns HTTP `429` with `{ "ok": false, "code": "rate_limited", "retryAfterSeconds": <n>, "error": "..." }` and a `Retry-After` header. Like every other limiter here it is process-local and resets on restart.
- `PATCHPAGE_SELF_SERVICE_MINTS_PER_IP_PER_DAY` is counted from the metadata store on every mint, over a **rolling** 24 hours ending now rather than a calendar day — a calendar day resets at an hour every caller can predict. Exceeding it returns HTTP `429` with `{ "ok": false, "code": "mint_quota_exceeded", "quota": <cap>, "error": "..." }`. Restarting or redeploying does not reset it.

Both key on the canonical Fastify `request.ip`, which follows `PATCHPAGE_TRUST_PROXY`. **Configure your proxy boundary before enabling minting**: behind an unconfigured proxy every request appears to come from one address, which collapses all callers into a single quota, and a wrongly trusted one lets a caller choose its own bucket by forging a header. Mints the server cannot attribute to an address share one bucket rather than escaping the count.

A self-service token's drafts are ordinary drafts in every respect that matters to the guardrails above: they carry the same retention clock, are swept on the same terms, and count against the same [per-token draft quota](#per-token-draft-quotas). Minting creates no exemption from anything.

Turning the flag back off stops new mints; it does not revoke tokens already minted or remove the drafts they own.

### Server-side analytics

Off by default. Leave `PATCHPAGE_POSTHOG_API_KEY` unset and your instance builds no analytics client, opens no connection, and reports nothing — this is the default posture and nothing else in the server changes with it.

Setting a key turns on capture for seven business events, and only those seven:

| Event | When | Properties |
| --- | --- | --- |
| `token.minted` | A token is issued, self-service or by an operator | `apiTokenId`, `selfService` |
| `draft.created` | An upload creates a draft | `draftId`, `apiTokenId`, `versionNumber`, and `htmlBytes` for a page or `contentType` and `imageBytes` for an image |
| `draft.updated` | An upload adds a version | `draftId`, `apiTokenId`, `versionNumber`, `htmlBytes` |
| `draft.reported` | A reader files a report | `draftId`, `reasonGiven` |
| `draft.disabled` | A draft is disabled | `draftId`, `admin` |
| `draft.deleted` | A draft is deleted | `draftId`, `admin` |
| `draft.expired` | The expiry sweep takes a draft | `draftId`, `versionsRemoved` |

Two properties of this are load-bearing rather than incidental:

- **Readers stay unwatched.** Serving a draft is deliberately not an event. No analytics JavaScript is ever added to a served page — the draft content security policy permits no script source of any kind — no cookie is set, and no event carries a source address, the sentence a reader typed into a report, page content, a filename, or a URL. Events are attributed to the principal that acted; the ones no principal performed are attributed to the instance.
- **Capture never affects a response.** Events are handed off without being awaited, capture failures are swallowed and logged, and requests to the analytics backend time out in three seconds. An analytics outage is invisible to everyone publishing or reading.

`PATCHPAGE_POSTHOG_HOST` points capture somewhere other than the default `https://us.i.posthog.com` — PostHog's EU cloud, or a self-hosted PostHog. It must be an `http` or `https` URL; a malformed one fails startup rather than silently discarding every event.

### JSON metadata durability

The `json` driver supports one PatchPage Node process. Within that process, database objects targeting the same backing-directory filesystem identity — including containing-directory bind-mount aliases and case aliases on case-insensitive filesystems — share one mutation serializer, even before the final file exists. Queue identity includes every existing ancestor, so creating a missing parent cannot move a later mutation onto a different queue. Each mutation completes its read, state-shape validation, update, and commit before the next mutation starts. This coordination is strictly process-local; the driver does not provide interprocess locking.

The final `PATCHPAGE_DB_FILE` path may be absent or a singly linked regular file, and every user-configurable parent component must be a real directory rather than a symbolic link (Darwin's fixed `/etc`, `/tmp`, and `/var` compatibility paths are treated as platform roots). Live or dangling parent-directory symlinks, live or dangling final-component symlinks, multiply linked regular files (hard links), FIFOs, directories, sockets, devices, and other special files are unsupported and rejected without changing the path, alias, or target. Existing invalid-UTF-8, malformed, truncated, unreadable, or invalid-shape files are likewise rejected without replacement. Mutated state must be losslessly JSON-representable; unsafe state is rejected before a temporary commit file is created.

For a fresh path, missing parent directories are created incrementally and each new directory entry is flushed through its containing directory where the platform supports directory flushing. On first use in each process, the existing ancestor chain is also re-flushed; if flushing a newly created directory's parent fails, a retry must complete that ancestor flush before any commit can succeed. Each commit acquires the target-directory handle before committing, writes and flushes a uniquely named temporary file in that directory, atomically renames it over the primary file, and flushes the already-open directory handle. A failure before rename leaves the primary uncommitted. If rename succeeds but the directory flush fails, the operation reports an **indeterminate commit outcome**; inspect the database state before retrying. On filesystems that honor same-directory atomic replacement, readers see either the previous complete state or the new complete state, not a partially written primary.

On Linux, do not configure `PATCHPAGE_DB_FILE` as a single-file bind mount. Linux does not permit rename-based replacement of that mount point, so the driver rejects the commit without modifying the mounted file. Mount a writable containing directory instead, then place `PATCHPAGE_DB_FILE` inside it. Crash and power-loss durability still depends on the operating system, filesystem, mount, and storage hardware honoring rename and flush semantics; network, FUSE, overlay/container, and synchronized filesystems may provide weaker guarantees. Keep backups.

Do not share one JSON file between multiple PatchPage processes, workers, or replicas. That setup can lose updates. Use `postgres` and a shared object store for a multi-process or multi-replica deployment.

### Storage drivers

- `filesystem` — writes pages and images to `PATCHPAGE_STORAGE_DIR` on local disk. Simplest option.
- `azure-blob` — Azure Blob Storage, authenticating with a connection string or, when none is set, a managed identity.

## Database migration

If you use the `postgres` driver, create the schema and the bootstrap token before starting the server. The migration uses a pre-existing non-empty `PATCHPAGE_BOOTSTRAP_API_TOKEN` first. When it is absent, the snippet reads `PATCHPAGE_BOOTSTRAP_TOKEN_FILE` or creates and reuses the protected default token file:

```sh
(
set +x
BOOTSTRAP_TOKEN_CREATED=false
BOOTSTRAP_TOKEN_READY=false

migration_cleanup() {
  unset PATCHPAGE_BOOTSTRAP_API_TOKEN
  if test "$BOOTSTRAP_TOKEN_CREATED" = true &&
     test "$BOOTSTRAP_TOKEN_READY" != true; then
    rm -f "$BOOTSTRAP_TOKEN_FILE"
  fi
}
trap 'migration_cleanup' 0
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if test "${PATCHPAGE_BOOTSTRAP_API_TOKEN+x}" = x; then
  if test -z "$PATCHPAGE_BOOTSTRAP_API_TOKEN"; then
    printf 'PATCHPAGE_BOOTSTRAP_API_TOKEN is set but empty.\n' >&2
    exit 1
  fi
else
  GENERATE_BOOTSTRAP_TOKEN=false
  if test -n "${PATCHPAGE_BOOTSTRAP_TOKEN_FILE:-}"; then
    BOOTSTRAP_TOKEN_FILE=$PATCHPAGE_BOOTSTRAP_TOKEN_FILE
  else
    GENERATE_BOOTSTRAP_TOKEN=true
    BOOTSTRAP_TOKEN_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/patchpage/bootstrap-api-token"
    BOOTSTRAP_TOKEN_DIR=$(dirname "$BOOTSTRAP_TOKEN_FILE")
    if ! mkdir -p "$BOOTSTRAP_TOKEN_DIR" || ! chmod 700 "$BOOTSTRAP_TOKEN_DIR"; then
      printf 'Could not secure the bootstrap token directory.\n' >&2
      exit 1
    fi
  fi

  if test -L "$BOOTSTRAP_TOKEN_FILE"; then
    printf 'The bootstrap token file must not be a symbolic link.\n' >&2
    exit 1
  fi
  if test -f "$BOOTSTRAP_TOKEN_FILE"; then
    :
  elif test "$GENERATE_BOOTSTRAP_TOKEN" = true &&
       ! test -e "$BOOTSTRAP_TOKEN_FILE"; then
    BOOTSTRAP_TOKEN_CREATED=true
    if ! (umask 077; set -C; openssl rand -hex 32 > "$BOOTSTRAP_TOKEN_FILE"); then
      rm -f "$BOOTSTRAP_TOKEN_FILE"
      printf 'Could not generate the bootstrap API token.\n' >&2
      exit 1
    fi
  else
    printf 'The bootstrap token path must be an existing regular file.\n' >&2
    exit 1
  fi
  if test "$GENERATE_BOOTSTRAP_TOKEN" = true; then
    if ! chmod 600 "$BOOTSTRAP_TOKEN_FILE" ||
       test -L "$BOOTSTRAP_TOKEN_FILE" ||
       ! test -f "$BOOTSTRAP_TOKEN_FILE" ||
       ! test -r "$BOOTSTRAP_TOKEN_FILE"; then
      printf 'Could not verify the generated bootstrap token file.\n' >&2
      exit 1
    fi
    BOOTSTRAP_TOKEN_MODE=$(LC_ALL=C ls -ld "$BOOTSTRAP_TOKEN_FILE" | awk '{ print $1 }')
    case "$BOOTSTRAP_TOKEN_MODE" in
      -rw-------|-rw-------@|-rw-------.) ;;
      *)
        printf 'The generated bootstrap token file must have mode 0600.\n' >&2
        exit 1
        ;;
    esac
  else
    if test -L "$BOOTSTRAP_TOKEN_FILE" ||
       ! test -f "$BOOTSTRAP_TOKEN_FILE" ||
       ! test -r "$BOOTSTRAP_TOKEN_FILE"; then
      printf 'The custom bootstrap token must be a readable regular file, not a symbolic link.\n' >&2
      exit 1
    fi
    BOOTSTRAP_TOKEN_MODE=$(LC_ALL=C ls -ld "$BOOTSTRAP_TOKEN_FILE" | awk '{ print $1 }')
    case "$BOOTSTRAP_TOKEN_MODE" in
      -r--------|-r--------@|-r--------.|-rw-------|-rw-------@|-rw-------.) ;;
      *)
        printf 'The custom bootstrap token file must have mode 0400 or 0600.\n' >&2
        exit 1
        ;;
    esac
  fi

  PATCHPAGE_BOOTSTRAP_API_TOKEN=''
  IFS= read -r PATCHPAGE_BOOTSTRAP_API_TOKEN < "$BOOTSTRAP_TOKEN_FILE" ||
    test -n "$PATCHPAGE_BOOTSTRAP_API_TOKEN" || {
      printf 'Could not read a non-empty bootstrap API token.\n' >&2
      exit 1
    }
  if test -z "$PATCHPAGE_BOOTSTRAP_API_TOKEN"; then
    printf 'Could not read a non-empty bootstrap API token.\n' >&2
    exit 1
  fi
fi
BOOTSTRAP_TOKEN_READY=true
export PATCHPAGE_BOOTSTRAP_API_TOKEN
PATCHPAGE_DB_DRIVER=postgres \
DATABASE_URL=postgres://user:password@host:5432/patchpage \
pnpm db:migrate
)
```

This runs the ordered schema migrations, recording each one in a `schema_migrations` ledger table so re-running is a no-op from any prior state — including a database created before that ledger existed. Together they create the `accounts`, `api_tokens`, `drafts`, `draft_versions`, and `upload_events` tables and their indexes. It then — when `PATCHPAGE_BOOTSTRAP_API_TOKEN` is set — provisions a bootstrap account and a bootstrap API token with `admin` and `upload` scopes. The `json` driver applies the same migrations and initialization automatically on startup, so no separate migration is needed for it. Adding a migration is documented in `packages/db/README.md`.

## Running the server

The same credential-loading block serves both source startup paths. It defaults to a production build and start; set `PATCHPAGE_SERVER_MODE=development` before running it for auto-reload. A pre-existing credential is copied into a shell-local variable and immediately removed from the inherited environment. The selected server child receives it, while the production build does not.

<!-- guide-test:self-hosting-source-start:start -->
```sh
(
set +x
BOOTSTRAP_TOKEN_CREATED=false
BOOTSTRAP_TOKEN_READY=false
SERVER_BOOTSTRAP_API_TOKEN=''
SERVER_MODE="${PATCHPAGE_SERVER_MODE:-production}"

server_cleanup() {
  unset PATCHPAGE_BOOTSTRAP_API_TOKEN SERVER_BOOTSTRAP_API_TOKEN
  if test "$BOOTSTRAP_TOKEN_CREATED" = true &&
     test "$BOOTSTRAP_TOKEN_READY" != true; then
    rm -f "$BOOTSTRAP_TOKEN_FILE"
  fi
}
trap 'server_cleanup' 0
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if test "${PATCHPAGE_BOOTSTRAP_API_TOKEN+x}" = x; then
  if test -z "$PATCHPAGE_BOOTSTRAP_API_TOKEN"; then
    printf 'PATCHPAGE_BOOTSTRAP_API_TOKEN is set but empty.\n' >&2
    exit 1
  fi
  SERVER_BOOTSTRAP_API_TOKEN=$PATCHPAGE_BOOTSTRAP_API_TOKEN
  unset PATCHPAGE_BOOTSTRAP_API_TOKEN
else
  GENERATE_BOOTSTRAP_TOKEN=false
  if test -n "${PATCHPAGE_BOOTSTRAP_TOKEN_FILE:-}"; then
    BOOTSTRAP_TOKEN_FILE=$PATCHPAGE_BOOTSTRAP_TOKEN_FILE
  else
    GENERATE_BOOTSTRAP_TOKEN=true
    BOOTSTRAP_TOKEN_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/patchpage/bootstrap-api-token"
    BOOTSTRAP_TOKEN_DIR=$(dirname "$BOOTSTRAP_TOKEN_FILE")
    if ! mkdir -p "$BOOTSTRAP_TOKEN_DIR" || ! chmod 700 "$BOOTSTRAP_TOKEN_DIR"; then
      printf 'Could not secure the bootstrap token directory.\n' >&2
      exit 1
    fi
  fi

  if test -L "$BOOTSTRAP_TOKEN_FILE"; then
    printf 'The bootstrap token file must not be a symbolic link.\n' >&2
    exit 1
  fi
  if test -f "$BOOTSTRAP_TOKEN_FILE"; then
    :
  elif test "$GENERATE_BOOTSTRAP_TOKEN" = true &&
       ! test -e "$BOOTSTRAP_TOKEN_FILE"; then
    BOOTSTRAP_TOKEN_CREATED=true
    if ! (umask 077; set -C; openssl rand -hex 32 > "$BOOTSTRAP_TOKEN_FILE"); then
      rm -f "$BOOTSTRAP_TOKEN_FILE"
      printf 'Could not generate the bootstrap API token.\n' >&2
      exit 1
    fi
  else
    printf 'The bootstrap token path must be an existing regular file.\n' >&2
    exit 1
  fi
  if test "$GENERATE_BOOTSTRAP_TOKEN" = true; then
    if ! chmod 600 "$BOOTSTRAP_TOKEN_FILE" ||
       test -L "$BOOTSTRAP_TOKEN_FILE" ||
       ! test -f "$BOOTSTRAP_TOKEN_FILE" ||
       ! test -r "$BOOTSTRAP_TOKEN_FILE"; then
      printf 'Could not verify the generated bootstrap token file.\n' >&2
      exit 1
    fi
    BOOTSTRAP_TOKEN_MODE=$(LC_ALL=C ls -ld "$BOOTSTRAP_TOKEN_FILE" | awk '{ print $1 }')
    case "$BOOTSTRAP_TOKEN_MODE" in
      -rw-------|-rw-------@|-rw-------.) ;;
      *)
        printf 'The generated bootstrap token file must have mode 0600.\n' >&2
        exit 1
        ;;
    esac
  else
    if test -L "$BOOTSTRAP_TOKEN_FILE" ||
       ! test -f "$BOOTSTRAP_TOKEN_FILE" ||
       ! test -r "$BOOTSTRAP_TOKEN_FILE"; then
      printf 'The custom bootstrap token must be a readable regular file, not a symbolic link.\n' >&2
      exit 1
    fi
    BOOTSTRAP_TOKEN_MODE=$(LC_ALL=C ls -ld "$BOOTSTRAP_TOKEN_FILE" | awk '{ print $1 }')
    case "$BOOTSTRAP_TOKEN_MODE" in
      -r--------|-r--------@|-r--------.|-rw-------|-rw-------@|-rw-------.) ;;
      *)
        printf 'The custom bootstrap token file must have mode 0400 or 0600.\n' >&2
        exit 1
        ;;
    esac
  fi

  SERVER_BOOTSTRAP_API_TOKEN=''
  IFS= read -r SERVER_BOOTSTRAP_API_TOKEN < "$BOOTSTRAP_TOKEN_FILE" ||
    test -n "$SERVER_BOOTSTRAP_API_TOKEN" || {
      printf 'Could not read a non-empty bootstrap API token.\n' >&2
      exit 1
    }
  if test -z "$SERVER_BOOTSTRAP_API_TOKEN"; then
    printf 'Could not read a non-empty bootstrap API token.\n' >&2
    exit 1
  fi
fi
BOOTSTRAP_TOKEN_READY=true

case "$SERVER_MODE" in
  development)
    PATCHPAGE_BOOTSTRAP_API_TOKEN=$SERVER_BOOTSTRAP_API_TOKEN
    export PATCHPAGE_BOOTSTRAP_API_TOKEN
    pnpm --filter @patchpage/server dev
    ;;
  production)
    if ! pnpm --filter @patchpage/server build; then
      printf 'The production build failed; the server was not started.\n' >&2
      exit 1
    fi
    PATCHPAGE_BOOTSTRAP_API_TOKEN=$SERVER_BOOTSTRAP_API_TOKEN
    export PATCHPAGE_BOOTSTRAP_API_TOKEN
    pnpm --filter @patchpage/server start
    ;;
  *)
    printf 'PATCHPAGE_SERVER_MODE must be development or production.\n' >&2
    exit 1
    ;;
esac
)
```
<!-- guide-test:self-hosting-source-start:end -->

The server listens on `0.0.0.0:$PORT` and exposes a `GET /healthz` endpoint that returns exactly `{"ok":true}` for health checks. To build an image from your checkout instead of pulling the supported release, run `pnpm --filter @patchpage/server docker` (see `apps/server/Dockerfile`).

## Minting API tokens

The bootstrap token (`PATCHPAGE_BOOTSTRAP_API_TOKEN`) is itself a valid API token with `admin` and `upload` scopes. You can use it to authenticate the CLI, but the better practice is to use it once to mint scoped, per-client tokens.

`POST /api/tokens` requires a token with the `admin` scope (the bootstrap token has it). The request body accepts an optional `name` and `scopes` array; if `scopes` is omitted it defaults to `["upload"]`. The snippet uses a pre-existing non-empty `PATCHPAGE_BOOTSTRAP_API_TOKEN` first and reads an owner-only regular token file only when the variable is absent. It captures the one-time response in a protected directory, validates the token without printing it, sends it to `auth set` through stdin, and verifies the saved credential. Any failure after the server mints the token retains the protected response or extracted token and prints only its recovery path.

```sh
(
set +x
API_URL='https://post.example.com'
PATCHPAGE_API_URL=$API_URL
export PATCHPAGE_API_URL
unset PATCHPAGE_API_TOKEN
MINT_TMP_DIR=''
AUTH_HEADER_FILE=''
RESPONSE_FILE=''
MINTED_TOKEN_FILE=''
MINT_PRESERVE=false

mint_cleanup() {
  unset PATCHPAGE_BOOTSTRAP_API_TOKEN
  if test -n "$AUTH_HEADER_FILE"; then
    rm -f "$AUTH_HEADER_FILE"
  fi
  if test -n "$MINT_TMP_DIR" &&
     test "$MINT_PRESERVE" != true; then
    rm -rf "$MINT_TMP_DIR"
  fi
}
trap 'mint_cleanup' 0
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if test "${PATCHPAGE_BOOTSTRAP_API_TOKEN+x}" = x; then
  if test -z "$PATCHPAGE_BOOTSTRAP_API_TOKEN"; then
    printf 'PATCHPAGE_BOOTSTRAP_API_TOKEN is set but empty.\n' >&2
    exit 1
  fi
else
  BOOTSTRAP_TOKEN_FILE="${PATCHPAGE_BOOTSTRAP_TOKEN_FILE:-${XDG_CONFIG_HOME:-$HOME/.config}/patchpage/bootstrap-api-token}"
  if test -L "$BOOTSTRAP_TOKEN_FILE" ||
     ! test -f "$BOOTSTRAP_TOKEN_FILE" ||
     ! test -r "$BOOTSTRAP_TOKEN_FILE"; then
    printf 'The bootstrap token must be a readable regular file, not a symbolic link.\n' >&2
    exit 1
  fi
  BOOTSTRAP_TOKEN_MODE=$(LC_ALL=C ls -ld "$BOOTSTRAP_TOKEN_FILE" | awk '{ print $1 }')
  case "$BOOTSTRAP_TOKEN_MODE" in
    -r--------|-r--------@|-r--------.|-rw-------|-rw-------@|-rw-------.) ;;
    *)
      printf 'The bootstrap token file must have mode 0400 or 0600.\n' >&2
      exit 1
      ;;
  esac
  PATCHPAGE_BOOTSTRAP_API_TOKEN=''
  IFS= read -r PATCHPAGE_BOOTSTRAP_API_TOKEN < "$BOOTSTRAP_TOKEN_FILE" ||
    test -n "$PATCHPAGE_BOOTSTRAP_API_TOKEN" || {
      printf 'Could not read a non-empty bootstrap API token.\n' >&2
      exit 1
    }
  if test -z "$PATCHPAGE_BOOTSTRAP_API_TOKEN"; then
    printf 'Could not read a non-empty bootstrap API token.\n' >&2
    exit 1
  fi
fi
if ! MINT_TMP_DIR="$(mktemp -d)" || ! chmod 700 "$MINT_TMP_DIR"; then
  printf 'Could not create the token-mint temporary directory.\n' >&2
  exit 1
fi
AUTH_HEADER_FILE="$MINT_TMP_DIR/auth.headers"
RESPONSE_FILE="$MINT_TMP_DIR/response.json"
MINTED_TOKEN_FILE="$MINT_TMP_DIR/minted-upload-token"
if ! (umask 077; printf 'Authorization: Bearer %s\n' \
  "$PATCHPAGE_BOOTSTRAP_API_TOKEN" > "$AUTH_HEADER_FILE") ||
   ! chmod 600 "$AUTH_HEADER_FILE" ||
   ! (umask 077; : > "$RESPONSE_FILE") ||
   ! chmod 600 "$RESPONSE_FILE"; then
  printf 'Could not create protected token-mint files.\n' >&2
  exit 1
fi
unset PATCHPAGE_BOOTSTRAP_API_TOKEN

if ! curl --fail --silent --show-error --request POST \
  --output "$RESPONSE_FILE" \
  --header "@$AUTH_HEADER_FILE" \
  --header "Content-Type: application/json" \
  --data '{"name":"laptop","scopes":["upload"]}' \
  "$API_URL/api/tokens"; then
  printf 'Could not mint the scoped token.\n' >&2
  exit 1
fi
MINT_PRESERVE=true
if ! rm -f "$AUTH_HEADER_FILE"; then
  MINT_PRESERVE=false
  printf 'Could not remove the temporary administrator authorization header.\n' >&2
  exit 1
fi
AUTH_HEADER_FILE=''
if ! (umask 077; set -C; jq -er \
  '.token | select(type == "string" and length > 0)' \
  "$RESPONSE_FILE" > "$MINTED_TOKEN_FILE") ||
   ! chmod 600 "$MINTED_TOKEN_FILE"; then
  printf 'Token extraction failed. Inspect the protected response at %s\n' \
    "$RESPONSE_FILE" >&2
  exit 1
fi

if ! patchpage auth set --token-stdin --api-url "$API_URL" < "$MINTED_TOKEN_FILE"; then
  MINT_PRESERVE=true
  printf 'Credential save failed. Recover the minted token from %s\n' \
    "$MINTED_TOKEN_FILE" >&2
  exit 1
fi
if ! patchpage whoami; then
  MINT_PRESERVE=true
  printf 'Credential verification failed. Recover the minted token from %s\n' \
    "$MINTED_TOKEN_FILE" >&2
  exit 1
fi
MINT_PRESERVE=false
)
```

The server's HTTP 201 body has this shape, but the command above never writes it to the terminal:

```json
{
  "ok": true,
  "apiToken": { "id": "tok_...", "name": "laptop" },
  "token": "pp_..."
}
```

After the minting block succeeds, the CLI is already configured for your instance and the new scoped token has been verified.

## Pointing the CLI at your instance

The CLI defaults to `https://post.patchyhq.com`, the free official instance, and would mint a key there on first upload — so the minting block selects the self-hosted origin explicitly and saves the new credential, keeping the setup pointed at your server rather than the default. On another machine, use this fail-closed quick start with a scoped token in a protected owner-readable file:

```sh
(
set -eu
set +x
PATCHPAGE_API_URL='https://post.example.com'
export PATCHPAGE_API_URL
unset PATCHPAGE_API_TOKEN
UPLOAD_TOKEN_FILE="${PATCHPAGE_UPLOAD_TOKEN_FILE:?Set PATCHPAGE_UPLOAD_TOKEN_FILE to the protected scoped-token file}"
if test -L "$UPLOAD_TOKEN_FILE" ||
   ! test -f "$UPLOAD_TOKEN_FILE" ||
   ! test -r "$UPLOAD_TOKEN_FILE"; then
  printf 'The upload token must be a readable regular file, not a symbolic link.\n' >&2
  exit 1
fi
UPLOAD_TOKEN_MODE=$(LC_ALL=C ls -ld "$UPLOAD_TOKEN_FILE" | awk '{ print $1 }')
case "$UPLOAD_TOKEN_MODE" in
  -r--------|-r--------@|-r--------.|-rw-------|-rw-------@|-rw-------.) ;;
  *)
    printf 'The upload token file must have mode 0400 or 0600.\n' >&2
    exit 1
    ;;
esac
patchpage auth set --token-stdin --api-url "$PATCHPAGE_API_URL" < "$UPLOAD_TOKEN_FILE"
patchpage whoami
patchpage validate ./plan.html
patchpage upload ./plan.html
)
```

An upload without a draft ID creates a draft with a cryptographically generated server ID. To add a version to a specific draft, assign the ID returned by the server and pass the quoted value:

```sh
DRAFT_ID='abc123def456'
patchpage upload ./plan.html --draft "$DRAFT_ID"
```

The `--draft` option is update-only: the target must already be active and owned by the authenticated account, and unknown, deleted, disabled, or unowned targets all return the same generic unavailable response without creating a draft. Use `--new` for an explicit create; `--new` and `--draft` cannot be combined.

`patchpage upload` needs a credential: `PATCHPAGE_API_TOKEN`, or a token stored by `auth set`. With neither, the request carries no bearer token and the server rejects it with 401. Authentication failures are returned directly and are never retried without credentials. The CLI's `--anonymous` flag is retired and no longer selects a working mode; the credential-free request it produces is rejected with 401 as well.

`auth set` reads the token from a non-echoing terminal prompt. Automation that needs to persist credentials must explicitly pipe one token to `--token-stdin`:

```sh
printf '%s' "$TOKEN" | patchpage auth set --token-stdin --api-url https://post.example.com
```

Alternatively, CI can set `PATCHPAGE_API_URL` and `PATCHPAGE_API_TOKEN` directly on ordinary authenticated commands such as `whoami` and `upload`, skipping `auth set` entirely. `auth set` does not read `PATCHPAGE_API_TOKEN`.

## Deployment notes

PatchPage serves plain HTTP and does not terminate TLS itself. Put it behind a reverse proxy or platform ingress (nginx, Caddy, a cloud load balancer, Azure Container Apps ingress, etc.) that terminates TLS and forwards to `$PORT`, and set `PATCHPAGE_PUBLIC_BASE_URL` to the public HTTPS origin. Provide `DATABASE_URL` and any storage credentials through your platform's secret management rather than committing them.

### Client IP attribution behind proxies

Fastify's `request.ip` is PatchPage's single attributed client address. Uploads persist that value in the `source_ip` fields of `draft_versions` and `upload_events`; code that needs the attributed client address must consume the same value rather than reparsing forwarding headers.

When `PATCHPAGE_TRUST_PROXY` is absent, Fastify ignores `X-Forwarded-For` and `request.ip` is the direct socket peer. This is the safe setting for a direct deployment. A defined blank or whitespace-only value is an error, not another spelling of "off".

The setting accepts exactly one of these forms:

- A decimal hop count from `1` through `32`, kept as a number for Fastify. Starting at PatchPage, Fastify considers the socket peer first, then the rightmost `X-Forwarded-For` entry, and continues right-to-left. Count `1` trusts the socket peer and selects the rightmost forwarded address. Count `2` also trusts that nearest forwarded hop and selects the next address to its left.
- One or more comma-separated literal IPv4/IPv6 addresses or CIDR networks. Fastify walks from the socket outward while each address belongs to the configured set; the first address outside the set becomes `request.ip`.

Values such as `0`, negative or fractional counts, `true`, `false`, `all`, `*`, empty list entries, malformed addresses, blanket `/0` networks, deprecated `::` plus dotted-IPv4 transitional aliases, IPv4-mapped IPv6 aliases, and CIDR lists whose effective union covers all IPv4 or all IPv6 addresses are rejected. IPv6 entries with dotted IPv4 tails must use canonical decimal octets; ambiguous forms with leading zeroes are rejected so OpenTofu and the Node.js runtime interpret the same trust boundary. Network entries are syntax-only until you replace them with the proxy addresses actually observed in your environment; for example:

```env
# Documentation addresses only; replace both entries with observed proxy egress ranges.
PATCHPAGE_TRUST_PROXY=192.0.2.10,2001:db8:1234::/48
```

For one nginx proxy, make nginx replace any client-supplied value and use count `1` only if nginx is the sole route to PatchPage:

```nginx
location / {
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_pass http://patchpage:3000;
}
```

```env
PATCHPAGE_TRUST_PROXY=1
```

nginx also provides `$proxy_add_x_forwarded_for`, which appends its peer address to an existing header. If you use it in a multi-proxy topology, validate the upstream before preserving its header and configure PatchPage for the whole observed chain. See nginx's [`proxy_set_header` and `$proxy_add_x_forwarded_for` documentation](https://nginx.org/en/docs/http/ngx_http_proxy_module.html).

For a single Caddy proxy, its normal reverse proxy behavior sets the forwarded headers and disregards client-supplied forwarded values. With no other path to PatchPage, count `1` is appropriate:

```caddyfile
post.example.com {
    reverse_proxy patchpage:3000
}
```

```env
PATCHPAGE_TRUST_PROXY=1
```

If another proxy or CDN precedes Caddy, configure Caddy's own trusted-proxy boundary first and then configure PatchPage for the chain Caddy actually sends. See Caddy's [`reverse_proxy` forwarding-header behavior](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#defaults).

For an invariant two-proxy path such as `client -> CDN/load balancer -> nginx/Caddy -> PatchPage`, count `2` selects the address two positions away from the application:

```env
PATCHPAGE_TRUST_PROXY=2
```

Hop counts are safe only when every reachable route has that exact proxy depth and each proxy overwrites or predictably appends forwarding data. A shorter bypass path can turn an attacker-supplied header entry into `request.ip`. Prefer a verified address/CIDR set when path length varies, but do not trust broad private networks shared with untrusted workloads. In either mode, prevent clients from reaching PatchPage around the trusted proxy and test every public hostname with a deliberately spoofed `X-Forwarded-For` value before relying on the attribution for audit.

The [`infra/azure`](../infra/azure) OpenTofu directory is an Azure-specific worked example for the platform resources: Container Apps and external ingress, a container registry, PostgreSQL, Blob Storage with a private container, managed identity, and server configuration. It intentionally does not provision the deployer's DNS records, Container App custom hostname, Azure managed certificate, or certificate binding. Its [README](../infra/azure/README.md) separates those resources from the complete manual custom-domain and certificate flow.

## Security

No instance publishes without credentials: every upload requires a bearer token, and no configuration accepts one that carries none. `PATCHPAGE_ALLOW_SELF_SERVICE_TOKENS` defaults to `false`; keep it `false` unless you intentionally plan to accept public token-minting traffic and have an appropriate external abuse-control layer, and read [Self-service minting](#self-service-minting) — particularly the proxy-boundary warning — before turning it on. An ordinary `upload` token can disable or delete only the drafts it owns; the `admin` scope additionally moderates any principal's draft, which is the operator's takedown path. Treat `PATCHPAGE_BOOTSTRAP_API_TOKEN` as a secret, and remember that draft viewer URLs are public and unlisted — anyone with a link can view the rendered HTML unless you add your own viewer access controls.

### Moderation

Four admin-scoped endpoints resolve a report end to end, so no operator ever edits rows by hand:

- `GET /api/drafts/:draftId` — the draft's owning principal and the token that created it. It answers for a draft that is already disabled, deleted, or expired, because those are exactly the ones reports arrive about. Once the expiry sweep has hard-deleted the draft, the row is gone and this answers 404 — the report outlives the page it was about.
- `GET /api/principals/:principalId/drafts` — that principal's other drafts, newest first. Deleted drafts are omitted; disabled ones are not. A `truncated` answer means the principal holds more than one page: **deleting** drafts is what reveals the rest, because deleting is what removes them from this list — disabling a draft leaves it on the page.
- `POST /api/drafts/:draftId/disable` and `DELETE /api/drafts/:draftId` — per-draft takedown, as above.
- `POST /api/tokens/:apiTokenId/revoke` — revoke the token.

Revocation is a state the token enters, never a deletion: the row survives with its mint provenance, and a revoked token authenticates nothing — the caller sees the same 401 any bad credential gets. Revoking twice is the same answer with the original timestamp, because that moment is when the token's drafts stopped receiving visit top-ups. Those drafts stay up and run out whatever retention clock they had left; nothing extends them again. There is no un-revoke; issue a replacement token instead.

Two things revocation does not do. A **pinned** draft is exempt from expiry, so revoking its creating token will never age it out — if the moderation read shows `pinnedAt`, unpin, disable, or delete the page yourself. And revocation is scoped to the token, not the principal: where an operator has minted several tokens on one principal, a surviving sibling can still update that principal's drafts and reset their retention clock. Self-service mints are 1:1 with their principal, so this only arises for operator-created tokens.
