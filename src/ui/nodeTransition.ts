const selectUrl = new URL('../../assets/arena-ui/2x2love_ingame_node_select.png', import.meta.url).href;
const transitionUrl = new URL('../../assets/arena-ui/Default-Transition.png', import.meta.url).href;

// Unity UITransition Fade 的片元程序使用 saturate(2 * factor - 1 + transitionAlpha)。
let source: Promise<{ rgb: ImageData; transition: Uint8ClampedArray }> | undefined;
function loadSource() {
  return source ??= Promise.all([selectUrl, transitionUrl].map(url => new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image(); image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`节点转场纹理加载失败 ${url}`)); image.src = url;
  }))).then(([sprite, transition]) => {
    const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 188;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法创建节点转场画布');
    ctx.drawImage(sprite, 0, 0, 256, 188); const rgb = ctx.getImageData(0, 0, 256, 188);
    ctx.clearRect(0, 0, 256, 188); ctx.drawImage(transition, 0, 0, 256, 188);
    return { rgb, transition: ctx.getImageData(0, 0, 256, 188).data };
  }).catch(error => { source = undefined; throw error; });
}

export function playNodeTransition(host: HTMLElement, frames: number[][], reduced: boolean): () => void {
  let cancelled = false, raf = 0;
  const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 188;
  canvas.className = 'flow-card__select-effect'; canvas.setAttribute('aria-hidden', 'true');
  host.append(canvas);
  void loadSource().then(({ rgb, transition }) => {
    if (cancelled) return;
    const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('无法绘制节点转场');
    const output = new ImageData(new Uint8ClampedArray(rgb.data), 256, 188);
    const start = performance.now();
    const draw = (now: number) => {
      if (cancelled) return;
      const frame = reduced ? frames.length - 1 : Math.max(0, Math.min(frames.length - 1, Math.floor((now - start) * 60 / 1000)));
      const factor = frames[frame][12];
      for (let i = 3; i < output.data.length; i += 4) {
        const fade = Math.max(0, Math.min(1, factor * 2 - 1 + transition[i] / 255));
        output.data[i] = Math.round(rgb.data[i] * fade);
      }
      ctx.putImageData(output, 0, 0);
      canvas.dataset.frame = String(frame); canvas.dataset.factor = String(factor);
      if (frame < frames.length - 1) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
  }).catch(error => { if (!cancelled) console.error(error); });
  return () => { cancelled = true; cancelAnimationFrame(raf); canvas.remove(); };
}

const titleUrl = new URL('../../assets/arena-ui/2x2love_ingame_node_txt_select.png', import.meta.url).href;
const inkUrl = new URL('../../assets/arena-ui/ele_ink_transition.png', import.meta.url).href;
let detailSource: Promise<{ sprite: ImageData; transition: Uint8ClampedArray }> | undefined;
function loadDetailSource() {
  return detailSource ??= Promise.all([titleUrl, inkUrl].map(url => new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image(); image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`节点标题转场纹理加载失败 ${url}`)); image.src = url;
  }))).then(([sprite, ink]) => {
    const canvas = document.createElement('canvas'); canvas.width = 244; canvas.height = 100;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法创建节点标题转场画布');
    ctx.drawImage(sprite, 0, 0, 244, 100); const source = ctx.getImageData(0, 0, 244, 100);
    ctx.clearRect(0, 0, 244, 100);
    // GetEffectArea 在宽大于高且保持正方形比例时，将计算区域高度扩到 244，底边不变。
    const fraction = 100 / 244;
    ctx.drawImage(ink, 0, ink.height * (1 - fraction), ink.width, ink.height * fraction, 0, 0, 244, 100);
    return { sprite: source, transition: ctx.getImageData(0, 0, 244, 100).data };
  }).catch(error => { detailSource = undefined; throw error; });
}

// UITransition Dissolve 的阈值、边缘宽度和颜色均取自此节点的组件与片元程序。
export function playDetailTransition(host: HTMLElement, frames: number[][], reduced: boolean): () => void {
  let cancelled = false, raf = 0;
  const canvas = document.createElement('canvas'); canvas.width = 244; canvas.height = 100;
  canvas.className = 'flow-card__detail-effect'; canvas.setAttribute('aria-hidden', 'true'); host.prepend(canvas);
  void loadDetailSource().then(({ sprite, transition }) => {
    if (cancelled) return;
    const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('无法绘制节点标题转场');
    const output = new ImageData(new Uint8ClampedArray(sprite.data), 244, 100);
    const width = 0.324, softness = 0.797, color = [1, 0.8488487601280212, 0.1650943160057068];
    const clamp = (v: number) => Math.max(0, Math.min(1, v));
    const start = performance.now();
    const draw = (now: number) => {
      if (cancelled) return;
      const frame = reduced ? frames.length - 1 : Math.max(0, Math.min(frames.length - 1, Math.floor((now - start) * 60 / 1000)));
      const factor = frames[frame][14];
      for (let i = 0; i < output.data.length; i += 4) {
        const threshold = transition[i + 3] / 255 - (1 - factor) * (1 + width * 0.25) + width * 0.25;
        const alpha = sprite.data[i + 3] / 255;
        const edge = alpha >= threshold ? clamp((width * 0.25 - threshold) * 16 / softness) : 0;
        for (let channel = 0; channel < 3; channel++) output.data[i + channel] = Math.round(255 * clamp(sprite.data[i + channel] / 255 + color[channel] * edge));
        output.data[i + 3] = Math.round(255 * alpha * clamp(threshold * 32 / softness));
      }
      ctx.putImageData(output, 0, 0); canvas.dataset.frame = String(frame); canvas.dataset.factor = String(factor);
      if (frame < frames.length - 1) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
  }).catch(error => { if (!cancelled) console.error(error); });
  return () => { cancelled = true; cancelAnimationFrame(raf); canvas.remove(); };
}
