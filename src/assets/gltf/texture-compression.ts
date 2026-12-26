/**
 * Which compressed-texture family this GPU takes. Kept apart from the KTX2
 * parser (ktx2-gpu.ts + ktx-parse): the adapter probe asks this at boot, the
 * parser is only fetched when a prop actually carries a texture.
 */
import type { AdapterInfoSnapshot } from '../../webgpu-manager';

export type TextureCompressionKind = 'bc' | 'etc2' | 'astc' | 'none';

export const TEXTURE_COMPRESSION_FEATURES: Record<Exclude<TextureCompressionKind, 'none'>, GPUFeatureName> = {
  bc: 'texture-compression-bc',
  etc2: 'texture-compression-etc2',
  astc: 'texture-compression-astc'
};

export function selectTextureCompression(
  gpu: { features: GPUSupportedFeatures } | null | undefined,
  adapterInfo?: Partial<AdapterInfoSnapshot> | null
): TextureCompressionKind {
  if (!gpu?.features) return 'none';
  if (adapterInfo?.fallback || adapterInfo?.software) return 'none';
  const order: Exclude<TextureCompressionKind, 'none'>[] = ['bc', 'astc', 'etc2'];
  for (const kind of order) {
    if (gpu.features.has(TEXTURE_COMPRESSION_FEATURES[kind])) return kind;
  }
  return 'none';
}
