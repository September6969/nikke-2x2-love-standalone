import { ALPHA_MODES, BaseTexture, Texture } from 'pixi.js';
import {
  AtlasAttachmentLoader,
  SkeletonBinary,
  SkeletonData,
  Spine,
  TextureAtlas,
} from '@pixi-spine/all-4.1';
import { assetUrl } from '../platform';

const skeletonCache = new Map<string, Promise<SkeletonData>>();

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(new Error(`纹理加载失败: ${url} (${String(err)})`));
    img.src = url;
  });
}

/**
 * 加载并缓存 Spine 4.1 二进制骨骼数据（.skel + .atlas + .png）
 * 自动检测 .atlas 内的 `pma:true` 声明并配置 PixiJS 预乘 Alpha 模式，消除边缘黑边。
 */
export function loadSpineData(
  cacheKey: string,
  skeletonPath: string,
  atlasPath: string,
  texturePaths: string[],
): Promise<SkeletonData> {
  const existing = skeletonCache.get(cacheKey);
  if (existing) return existing;

  const task = (async () => {
    const atlasUrl = assetUrl(atlasPath);
    const skelUrl = assetUrl(skeletonPath);
    const atlasBaseDir = atlasPath.includes('/') ? atlasPath.slice(0, atlasPath.lastIndexOf('/') + 1) : '';

    // 仅预取清单已明确列出的纹理页。实际使用的页仍由图集决定。
    const pending = new Map<string, Promise<HTMLImageElement>>();
    if (!window.nikkeHost) {
      for (const path of new Set(texturePaths)) {
        const image = loadImageElement(assetUrl(path));
        pending.set(path, image);
        void image.catch(() => pending.delete(path));
      }
    }
    const [atlasResp, skelResp] = await Promise.all([fetch(atlasUrl), fetch(skelUrl)]);
    if (!atlasResp.ok) throw new Error(`Atlas 加载失败 (${atlasResp.status}): ${atlasUrl}`);
    if (!skelResp.ok) throw new Error(`Skel 加载失败 (${skelResp.status}): ${skelUrl}`);

    const [atlasText, skelBuffer] = await Promise.all([
      atlasResp.text(),
      skelResp.arrayBuffer(),
    ]);

    const isPma = /^\s*pma\s*:\s*true\s*$/im.test(atlasText);
    const alphaMode = isPma ? ALPHA_MODES.PMA : ALPHA_MODES.NPM;

    // 从 .atlas 文本中解析纹理页名称，若缺失则退回传入的 texturePaths
    const pageNames: string[] = [];
    const lines = atlasText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (line && /\.(png|webp|jpg|jpeg)$/i.test(line) && !line.includes(':')) {
        if (!pageNames.includes(line)) pageNames.push(line);
      }
    }

    const baseTextures = new Map<string, BaseTexture>();
    const targets = pageNames.length > 0 ? pageNames : texturePaths.map((p) => p.split('/').pop() || p);

    await Promise.all(
      targets.map(async (pageName) => {
        const matchedPath =
          texturePaths.find((tp) => tp.endsWith('/' + pageName) || tp === pageName) ||
          `${atlasBaseDir}${pageName}`;
        const img = await (pending.get(matchedPath) ?? loadImageElement(assetUrl(matchedPath)));
        const baseTex = BaseTexture.from(img, { alphaMode });
        baseTextures.set(pageName, baseTex);
      }),
    );

    const atlas = await new Promise<TextureAtlas>((resolve, reject) => {
      new TextureAtlas(
        atlasText,
        (pageName, callback) => {
          const bt = baseTextures.get(pageName) || baseTextures.values().next().value;
          if (!bt) {
            reject(new Error(`Atlas 纹理页缺失: ${pageName}`));
            return;
          }
          callback(bt);
        },
        (doneAtlas) => {
          if (!doneAtlas) reject(new Error(`TextureAtlas 解析失败: ${atlasPath}`));
          else resolve(doneAtlas);
        },
      );
    });

    const attachmentLoader = new AtlasAttachmentLoader(atlas);
    const binary = new SkeletonBinary(attachmentLoader);
    const skeletonData = binary.readSkeletonData(new Uint8Array(skelBuffer));
    return skeletonData;
  })();

  skeletonCache.set(cacheKey, task);
  void task.catch(() => skeletonCache.delete(cacheKey));
  return task;
}

export function createSpineInstance(data: SkeletonData): Spine {
  const spine = new Spine(data);
  spine.autoUpdate = true;
  return spine;
}

const bgTextureCache = new Map<string, Promise<Texture>>();

export function loadBackgroundTexture(relPath: string): Promise<Texture> {
  const cached = bgTextureCache.get(relPath);
  if (cached) return cached;

  const task = loadImageElement(assetUrl(relPath)).then((img) => Texture.from(img));
  bgTextureCache.set(relPath, task);
  void task.catch(() => {
    if (bgTextureCache.get(relPath) === task) bgTextureCache.delete(relPath);
  });
  return task;
}
