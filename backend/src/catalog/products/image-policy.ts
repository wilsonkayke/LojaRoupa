import { BadRequestException } from '@nestjs/common';

/**
 * Product images are referenced by URL. No storage service is configured and
 * the deployment filesystem is ephemeral, so files are not stored here. A
 * future upload endpoint only has to store the file (validating type and size
 * with this same policy) and return its public URL: the rest of the flow
 * (ProductImage rows, ordering, main image, color) does not change.
 */
export const IMAGE_POLICY = {
  maxImages: 12,
  maxUrlLength: 2048,
  extensions: ['jpg', 'jpeg', 'png', 'webp', 'avif'],
  /** For the future upload endpoint. */
  mimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/avif'],
  maxUploadBytes: 5 * 1024 * 1024,
} as const;

/** HTTPS URL, no embedded credentials, path ending in an allowed image extension. */
export function validateImageUrl(raw: string): string {
  const value = raw.trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid();
  }
  const ext = url.pathname.split('.').pop()?.toLowerCase() ?? '';
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    value.length > IMAGE_POLICY.maxUrlLength ||
    !(IMAGE_POLICY.extensions as readonly string[]).includes(ext)
  ) {
    throw invalid();
  }
  return url.toString();
}

function invalid() {
  return new BadRequestException({
    code: 'INVALID_IMAGE_URL',
    message: `URL de imagem inválida: use um endereço https terminado em ${IMAGE_POLICY.extensions.join(', ')}.`,
  });
}
