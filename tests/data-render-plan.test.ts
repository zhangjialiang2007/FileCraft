import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localPlan, buildDataGeometry } from '../src/data-render-plan.ts';
import { executeParser, generateParser } from '../src/execution.ts';

test('LAS INDEX 高度别名、AC 颜色和宽度生成可变化条带', async()=>{
  const input='~Version\nVERS. 2.0\nWRAP. NO\n~Well\nNULL. -999.25\n~Curve\nDEPT.M : Depth\nAC.API : Acoustic\n~ASCII\n100 80\n101 100\n102 120';
  const parsed=await executeParser(generateParser('las'),input);
  const rule='请绘制一条曲面条带，曲线从上到下，以index为高度值，然后以AC为颜色值，值越大颜色越深，曲面条带越宽，反之越浅越窄';
  const plan=localPlan(rule,Object.keys((parsed.data as Record<string,unknown>[])[0]));
  assert.deepEqual(plan.axes,[0,'DEPT',0]); assert.equal(plan.primitive,'ribbon'); assert.equal(plan.colorField,'AC'); assert.equal(plan.widthField,'AC'); assert.equal(plan.reverseWidth,true);
  const geometry=buildDataGeometry(parsed.data as Record<string,unknown>[],plan,[.3,.8,1,1])[0];
  assert.equal(geometry.mode,'triangles'); assert.equal(geometry.positions.length,12); assert.equal(geometry.colors?.length,12);
  const widths=geometry.positions.slice(0,6).map(p=>p[0]); assert.notDeepEqual(widths.slice(0,2),widths.slice(2,4));
});

test('补充坐标说明可更新同一映射而保留曲面规则',()=>{
  const keys=['INDEX','AC'];
  const initial=localPlan('以index为高度，AC作为颜色值和曲面宽度值，绘制条带',keys);
  const revised=localPlan('X和Z坐标不变，都设置为0即可',keys,initial);
  assert.deepEqual(revised.axes,[0,'INDEX',0]); assert.equal(revised.primitive,'ribbon'); assert.equal(revised.colorField,'AC'); assert.equal(revised.widthField,'AC');
});

test('INDEX 无法唯一匹配时提供字段列表，而不是要求 XYZ',()=>{
  assert.throws(()=>localPlan('INDEX 作高度，AC 着色并改变条带宽度', ['INDEX','index','AC']),/无法唯一匹配字段/);
});
