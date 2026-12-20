/* Run with node --test tools/verify_portrait_grounding.mjs. No game media. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../src/stage/portraitActorLayout.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { neutralPortraitPose, composePortraitPair } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));

const actor = (leftOfPivot, rightOfPivot, fromTop, headWidth = 95) => ({
  height: 1000, leftOfPivot, rightOfPivot,
  face: { fromTop, left: headWidth / 2, right: headWidth / 2 },
});
const frames = [
  { width: 390, height: 844, left: 16, right: 374, top: 118, feet: 746, faceBottom: 555 },
  { width: 360, height: 640, left: 16, right: 344, top: 112, feet: 542, faceBottom: 414 },
];
const normal = [actor(330, 238, 120), actor(164, 190, 100)];
const wide = [actor(525, 665, 130), actor(770, 450, 140)];
const project = (f, cam, pose) => ({
  x: f.width / 2 + cam.x + pose.x * cam.scale, y: f.height / 2 + cam.y + pose.y * cam.scale,
  scale: cam.scale * pose.scale,
});
const slots = (f, cast) => cast.map((bounds, i) => ({
  bounds, pose: neutralPortraitPose(f, bounds, [0.37, 0.63][i], 0.98, 2), opacity: 1,
}));
const near = (a,b) => assert.ok(Math.abs(a - b) < 1e-7, a + ' != ' + b);
for (const f of frames) for (const [name, cast] of Object.entries({ normal, wide })) {
  test(`${f.width}×${f.height} · ${name}: both actors stay on the floor through the camera pan`, () => {
    const [a,b] = slots(f, cast);
    for (const zoom of [0.92, 1, 1.12, 1.38]) for (let step=-12; step<=12; step++) {
      const cam = {x:f.width * step / 100, y: f.height * 0.04, scale:zoom};
      const poses = composePortraitPair(f,a,b,cam).map(p=>project(f,cam,p));
      for (const [i,p] of poses.entries()) {
        near(p.y, f.feet);
        const b = cast[i], y = p.y - (b.height-b.face.fromTop)*p.scale;
        assert.ok(p.y-b.height*p.scale >= f.top-1e-7 && y<=f.faceBottom+1e-7);
        assert.ok(p.x-b.face.left*p.scale>=f.left-1e-7 && p.x+b.face.right*p.scale<=f.right+1e-7);
        assert.ok(p.scale>0 && Number.isFinite(p.scale));
      }
      assert.ok(poses[0].x+cast[0].face.right*poses[0].scale < poses[1].x-cast[1].face.left*poses[1].scale);
      const ratio=poses[0].scale/poses[1].scale;
      assert.ok(ratio>0.84 && ratio<1.19, '旁人不应缩成壁饰');
      if(name==='normal') assert.ok(poses[0].x+cast[0].rightOfPivot*poses[0].scale < poses[1].x-cast[1].leftOfPivot*poses[1].scale);
      assert.deepEqual(composePortraitPair(f,b,a,cam).reverse(), composePortraitPair(f,a,b,cam));
    }
  });
}
test('a fade or crossing remains continuous rather than jumping straight to opposite columns',()=>{
  const f=frames[0], cam={x:0,y:0,scale:1}, [a,b]=slots(f,normal);
  const compared=(fade,x)=>composePortraitPair(f,a,{...b,opacity:fade,pose:{...b.pose,x}},cam).map(p=>project(f,cam,p));
  for(const x of [a.pose.x, a.pose.x+0.01,b.pose.x]){
    const s=compared(0,x), mid=compared(0.5,x), e=compared(1,x);
    for(const i of [0,1]) for(const k of ['x','y','scale']) near(mid[i][k],(s[i][k]+e[i][k])/2);
  }
  const lo=compared(1,a.pose.x-0.001),hi=compared(1,a.pose.x+0.001);
  for(const i of [0,1]) assert.ok(Math.abs(lo[i].x-hi[i].x)<0.02);
});
