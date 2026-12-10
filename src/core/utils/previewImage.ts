import type { LocalAsset } from '../../types/document';

export function resolvePreviewImage(
  src: string,
  assets?: ReadonlyMap<string, LocalAsset>,
): string | undefined {
  const url = assets?.get(src)?.dataUrl ?? src;
  return /^data:image\/[a-z0-9.+-]+[;,]/i.test(url) || url.startsWith('blob:') ? url : undefined;
}
