# ADR-0002 — Images are drafts, hosted for operator-issued tokens only

- **Status**: Accepted
- **Date**: 2026-12-06
- **Contexts**: Hosting (`apps/server`) and Publishing (`packages/cli`), through the shared kernel (`packages/core`) — so it lives in the root ADR home.

## Context

Agents publishing through PatchPage need somewhere to put a screenshot: a URL
that returns the raw image, with the right `Content-Type`, to a fetcher such as
a social scheduler. A page cannot do that. It is HTML in a frame, and the image
inside it is not addressable.

Two things make this harder than adding a route.

Every guardrail the service has is keyed on the draft row: the live-draft
quota, the per-minute create limit, the retention clock and its visit top-up,
the expiry sweep, the pin, disable and delete, the report path, revocation's
freeze, and the admin moderation loop. A second kind of hosted thing either
inherits those or reimplements each one, in both database drivers, and then
again for every guardrail added later.

And an image is a different abuse surface from a page. A page is framed, capped
at 512 KiB, and carries a report link in its footer. An image is raw bytes at a
URL built to be embedded elsewhere, with no wrapper to hang a report link on.
On an instance that mints a token for anyone who asks (ADR-0001), an open image
route is a free anonymous image host.

## Decision

1. **An image is a draft.** A draft gains one fact, its content type, fixed
   when it is created: `text/html` for a page, or one of the hosted image
   types. There is no image table and no second lifecycle. An image takes a
   slot in its creator's draft quota, runs on the same retention clock, is
   swept, pinned, disabled, deleted, reported, and moderated as a draft,
   because it is one.

2. **An image is immutable.** It has exactly one version. An update is for a
   page and nothing else, so the store refuses to add a version to an image,
   and serving names that one version rather than following the draft's
   current one. What an image URL returns is fixed on the write and on the
   read. That is what lets the URL be cached for a year.

3. **Images are hosted only for operator-issued tokens.** The image route
   requires the `upload` scope and refuses a token whose principal carries the
   self-service provenance mark, before reading the body. This is hardcoded,
   not configured. ADR-0001 put that mark on self-minted principals "so
   guardrails can key on them"; this is the first guardrail that does.

4. **The bytes decide the format.** A format is recognized by its signature,
   using the patterns browsers sniff by, in the shared kernel so the CLI and
   the server agree. The recognized format fixes the stored content type and
   the one extension the URL carries. SVG is not a hosted format. Images are
   not decoded or re-encoded.

5. **Storage holds bytes.** The storage port stops being HTML-specific: it
   stores and returns bytes under a key, and a caller holding text encodes it.

## Consequences

**Images expire.** The request that prompted this asked for a URL that never
expires. It gets the draft clock instead: 90 days, topped up by fetches. A
fetcher that copies the image needs the URL for minutes, and expiry is what
cleans up after a revoked token. An operator can pin an image that must stay.

**A new guardrail covers images for free, and must mean to.** Anything keyed on
the draft row now applies to images too. A guardrail that should treat them
differently has the content type to key on.

**Opening images to self-service tokens is a deliberate later decision, not a
flag flip.** It needs three things this change does not build: a quota that
bounds image bytes rather than draft count, a report path a reader of a raw
image can find, and a decision about egress, since the instance serves its own
bytes with no CDN and a hotlinked image reaches the egress tripwire about ten
times sooner than a page does.

**Tokens re-homed by the go-public flip are refused.** The flip marks them
self-service on purpose, as the fail-closed direction for any guardrail keyed
on the mark. Tokens issued through the admin route are not marked.

**Taking an image down does not recall it.** A year-long immutable cache means
a copy already fetched stays wherever it was cached. Deleting or disabling an
image stops the origin serving it; a CDN in front of an instance keeps serving
it until purged, and the service never purges. The same is already true of a
page's version URLs. It matters more here, because the cached URL is the
image's only one.

**A fetch a cache answers is not a visit.** Only requests that reach the server
move the retention clock, so an image seen entirely through caches expires on
schedule.

**The first deploy has a window.** While a server from before this change runs
beside one from after it, the older one will accept a page update naming an
image's ID from that image's own token. Serving the image's first version is
what keeps that from changing the image.

**A `HEAD` on an image is not a visit.** It is answered from the draft's record
without reading the stored image, so a link checker neither costs a storage
read nor keeps an unread image alive.

## Alternatives considered

- **A separate image entity.** Rejected: it duplicates every guardrail in both
  drivers and the contract suite, and every future guardrail has to be written
  twice or silently skip images.
- **Images as attachments of a page.** Rejected: the need is a standalone URL
  for a file, with no page behind it.
- **A new `images` scope.** Rejected: operators would have to re-mint working
  tokens, and the provenance mark already says what the scope would.
- **A setting to open images to self-service tokens.** Rejected for now: on its
  own it is a switch that turns on an unbounded image host. It belongs with the
  quota and report path that would make it safe.
- **Decoding or re-encoding uploads.** Rejected: it puts an image parser in
  front of untrusted input to gain metadata stripping nobody asked for.
