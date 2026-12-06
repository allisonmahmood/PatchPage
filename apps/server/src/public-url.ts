import { imageFormatForContentType } from "@patchpage/core";
import type { ImageFormat } from "@patchpage/core";
import type { DraftRecord } from "@patchpage/db";

export function getDraftPublicUrl(options: {
  draftId: string;
  publicBaseUrl: string;
  requestBaseUrl?: string;
}): string {
  const baseUrl = normalizeUrl(options.publicBaseUrl || options.requestBaseUrl || "");
  return `${baseUrl}/d/${options.draftId}`;
}

/**
 * Where an image is served: its draft ID under `/i/`, carrying the one
 * extension its format has. The extension is part of the address, so there is
 * exactly one URL per image.
 */
export function getImagePublicUrl(options: {
  draftId: string;
  format: ImageFormat;
  publicBaseUrl: string;
}): string {
  return `${normalizeUrl(options.publicBaseUrl)}/i/${options.draftId}.${options.format.extension}`;
}

/** Where a draft is served, whichever it is: a page at `/d/`, an image at `/i/`. */
export function getServedDraftUrl(
  draft: Pick<DraftRecord, "id" | "contentType">,
  publicBaseUrl: string
): string {
  const format = imageFormatForContentType(draft.contentType);
  return format
    ? getImagePublicUrl({ draftId: draft.id, format, publicBaseUrl })
    : getDraftPublicUrl({ draftId: draft.id, publicBaseUrl });
}

/**
 * Where a reader goes to report a draft, root-relative on purpose. The footer
 * link lives inside a served page, so keeping it same-origin by construction
 * means a misconfigured public origin can never route a report off the host
 * that served the page — and the link needs no configuration to be correct.
 */
export function getDraftReportPath(draftId: string): string {
  return `/report/${draftId}`;
}

/** The image a link preview shows, absolute because previews require it. */
export function getPreviewImageUrl(publicBaseUrl: string): string {
  return `${normalizeUrl(publicBaseUrl)}/icon.png`;
}

export function getRequestBaseUrl(request: { protocol: string; hostname: string; port?: number }): string {
  const port = request.port ? `:${request.port}` : "";
  return `${request.protocol}://${request.hostname}${port}`;
}

function normalizeUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}
