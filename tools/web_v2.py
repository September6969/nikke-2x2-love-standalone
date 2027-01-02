from pathlib import Path
import hashlib, os, shutil, sys, zipfile
from optimize_web_assets import build_woff2_fonts, get_cache_dir, optimize_media_lossless_webp, write_cf_headers

# 原始音画与绑定由本机资源目录提供，不进入 Git。
root = Path(__file__).resolve().parents[1]
config = Path.home() / '.config' / 'nikke-2x2-love' / 'v2-root.txt'
base = Path(os.environ.get('NIKKE_V2_ROOT') or (config.read_text(encoding='utf8').strip() if config.exists() else root.parent/'rc-prism-final-v2'))
output = root/'dist-web'
archive = base/'2x2-love-v2-web.zip'
mode = sys.argv[1]
if mode == 'configure':
    base = Path(sys.argv[2]).resolve(strict=True)
    assert (base/archive.name).is_file() and (base/'assets/arena-ui').is_dir()
    config.parent.mkdir(parents=True,exist_ok=True)
    config.write_text(str(base),encoding='utf8')
    sys.exit()
if not archive.is_file():
    sys.exit('请设置 NIKKE_V2_ROOT 指向本地 V2 资源目录，参见 README。')
if mode == 'prepare':
    for name in ['assets/arena-ui', *['src/ui/'+f for f in ('choiceMotion.json','choiceEntryMotion.json','flowLayout.json','uvShaderSource.ts')]]:
        src, dst = base/name, root/name
        if not src.exists(): sys.exit(f'缺少资源 {src}')
        if not dst.exists():
            if src.is_dir(): shutil.copytree(src,dst)
            else: shutil.copyfile(src,dst)
    build_woff2_fonts(root/'assets'/'arena-ui', get_cache_dir())
    sys.exit()
if mode not in ('pack','verify'): sys.exit('未知操作')
with archive.open('rb') as f:
    if hashlib.file_digest(f,'sha256').hexdigest() != 'aebc9233d939b13ae8c243d4ceed76f9ec5a684a20b47f1f10c03d227d7a49ba':
        sys.exit('V2 输入包校验失败')
with zipfile.ZipFile(archive) as z:
    if mode == 'pack':
        for name in z.namelist():
            # 入口、样式和脚本始终由当前源码生成。旧发布目录另有一份无引用的历史文件。
            if name.startswith(('media/','data/')) or name in ('404.html','_headers','assets/index-C4YcSKXn.js'):
                z.extract(name,output)
        optimize_media_lossless_webp(output, get_cache_dir())
        write_cf_headers(output)
    else:
        actual={p.relative_to(output).as_posix() for p in output.rglob('*') if p.is_file()}
        diff=actual.symmetric_difference(z.namelist())
        for name in actual.intersection(z.namelist()):
            if (output/name).read_bytes()!=z.read(name): diff.add(name)
        if diff: sys.exit(f'与 V2 不一致的文件共 {len(diff)} 个，前十个为 {sorted(diff)[:10]}')
        print(f'V2 OK {len(actual)}')
