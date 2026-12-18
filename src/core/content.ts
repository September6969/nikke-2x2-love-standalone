const CONTENT_ROOTS = { data: 'compiled', media: 'media' } as const;

function contentUrl(kind: keyof typeof CONTENT_ROOTS, relPath: string): string {
  const clean = relPath.replace(/^\/+/, '');
  // Electron's preload bridge is also available during its HTTP-based Vite dev session.
  if (window.nikkeHost || !['http:', 'https:'].includes(window.location.protocol)) {
    return `asset://${kind}/${clean}`;
  }
  const segments = clean.split('/');
  if (segments.some((part) => part === '.' || part === '..' || part.includes('\\'))) {
    throw new Error('无效的媒体或剧情文件路径');
  }
  const encoded = segments.map((part) => encodeURIComponent(part).replace(/'/g, '%27')).join('/');
  return new URL(`./${CONTENT_ROOTS[kind]}/${encoded}`, document.baseURI).href;
}

export function assetUrl(relPath: string): string {
  return contentUrl('media', relPath);
}

export function dataUrl(relPath: string): string {
  return contentUrl('data', relPath);
}
