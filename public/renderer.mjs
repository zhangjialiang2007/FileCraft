export function localize(positions, origin) {
  // 先在 CPU 双精度域减原点，最后才量化为 GPU Float32。
  const result = new Float32Array(positions.length * 3);
  for (let i = 0; i < positions.length; i++) for (let axis = 0; axis < 3; axis++) result[i * 3 + axis] = positions[i][axis] - origin[axis];
  return result;
}
export function bounds(positions) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of positions) for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], p[i]); max[i] = Math.max(max[i], p[i]); }
  return { min, max, center: min.map((v, i) => v + (max[i] - v) / 2), size: max.map((v, i) => v - min[i]) };
}
const defaultColor = [.3,.8,1,1];
export function createRenderer(canvas, datasets, onStatus = () => {}) {
  const started = performance.now(), gl = canvas.getContext('webgl', { antialias: true, preserveDrawingBuffer: true });
  if (!gl) throw new Error('当前设备不支持 WebGL');
  if (datasets.length !== 1) throw new Error('每次仅支持一个文件');
  const [dataset] = datasets;
  if (!dataset.parsed?.geometries?.length) throw new Error('没有可绘制数据');
  const extent = bounds(dataset.parsed.geometries.flatMap(g => g.positions));
  let program, buffers = [], objects = [], disposed = false, lost = false, yaw = -.6, pitch = .45, zoom = 1, dragging = null;
  const scale = 1.5 / Math.max(1e-6, ...extent.size), frames = [];
  const diagnostics = [];
  const shader = (type, source) => {
    const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { const error = gl.getShaderInfoLog(s); gl.deleteShader(s); throw new Error(error); }
    return s;
  };
  function initialize() {
    const vs = shader(gl.VERTEX_SHADER, 'attribute vec3 position; uniform mat4 transform; void main(){ gl_Position=transform*vec4(position,1.0); gl_PointSize=5.0; }');
    const fs = shader(gl.FRAGMENT_SHADER, 'precision mediump float; uniform vec4 color; void main(){gl_FragColor=color;}');
    program = gl.createProgram(); gl.attachShader(program, vs); gl.attachShader(program, fs); gl.linkProgram(program); gl.deleteShader(vs); gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('WebGL 程序链接失败');
    buffers = []; objects = [];
    for (const g of dataset.parsed.geometries) {
      let positions = g.positions;
      if (g.mode === 'triangles') {
        const valid = [];
        for (let i = 0; i < positions.length; i += 3) {
          const a = positions[i], b = positions[i+1], c = positions[i+2];
          const u = b.map((v,k) => v-a[k]), v = c.map((v,k) => v-a[k]);
          const area = Math.hypot(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]);
          if (area > 0) valid.push(a,b,c); else diagnostics.push('退化三角形已隔离，源数据不变');
        }
        positions = valid;
        diagnostics.push('使用双面基础色绘制，不依赖缺失法线；共面重叠可能产生深度冲突');
      }
      if (!positions.length) continue;
      let color = g.color || defaultColor;
      if(!Array.isArray(color)||![3,4].includes(color.length)||!color.every(v=>Number.isFinite(v)&&v>=0&&v<=1)){
        color=defaultColor;diagnostics.push('无效材质已回退到默认配色');
      }
      const stride=g.mode==='triangles'?3:g.mode==='lines'?2:1;
      // 按完整图元分块，每块保留双精度原点。
      const step=Math.max(...extent.size)>10000?stride*1024:positions.length;
      for(let start=0;start<positions.length;start+=step){
        const vertices=positions.slice(start,start+step),origin=bounds(vertices).center;
        const buffer=gl.createBuffer();buffers.push(buffer);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
        gl.bufferData(gl.ARRAY_BUFFER,localize(vertices,origin),gl.STATIC_DRAW);
        objects.push({buffer,origin,vertices,count:vertices.length,mode:stride===3?gl.TRIANGLES:stride===2?gl.LINES:gl.POINTS,color:[...color.slice(0,3),color[3]??1]});
      }
    }
    if (!objects.length) throw new Error('有效图元为空');
    gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
    fit();
  }
  function fit() { zoom=1; draw(); }
  function draw() {
    if (disposed || lost || !program) return;
    const begin=performance.now(), ratio=Math.min(devicePixelRatio || 1,2), rect=canvas.getBoundingClientRect();
    const w=Math.max(1,Math.floor(rect.width*ratio)), h=Math.max(1,Math.floor(rect.height*ratio));
    if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
    gl.viewport(0,0,w,h); gl.clearColor(.035,.055,.085,1); gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT); gl.useProgram(program);
    const position=gl.getAttribLocation(program,'position'), transform=gl.getUniformLocation(program,'transform'), color=gl.getUniformLocation(program,'color');
    const cy=Math.cos(yaw),sy=Math.sin(yaw),cx=Math.cos(pitch),sx=Math.sin(pitch),s=scale*zoom,aspect=w/h;
    const rotate=p=>[cy*p[0]+sy*p[2],sx*sy*p[0]+cx*p[1]-sx*cy*p[2],-cx*sy*p[0]+sx*p[1]+cx*cy*p[2]];
    // 先用双精度计算块原点相对文件中心的偏移，再提交给 GPU。
    const sorted=objects;
    for(const o of sorted)o.offset=rotate(o.origin.map((v,k)=>v-extent.center[k]));
    // 透明面按视空间质心从远到近混合；超预算时回退到块排序并明确诊断。
    const fine=sorted.reduce((n,o)=>n+(o.color[3]<1&&o.mode===gl.TRIANGLES?o.count/3:0),0)<=10000;
    const queue=[];
    for(const o of sorted){
      if(o.color[3]===0)continue;
      if(o.mode!==gl.TRIANGLES||o.color[3]===1||!fine){queue.push({o,start:0,count:o.count,z:o.offset[2]});continue;}
      for(let i=0;i<o.count;i+=3){
        const center=o.origin.map((v,k)=>((o.vertices[i][k]-v)+(o.vertices[i+1][k]-v)+(o.vertices[i+2][k]-v))/3);
        queue.push({o,start:i,count:3,z:o.offset[2]+rotate(center)[2]});
      }
    }
    if(!fine&&!diagnostics.includes('透明面超过一万，按块排序'))diagnostics.push('透明面超过一万，按块排序');
    queue.sort((a,b)=>Number(b.o.color[3]===1)-Number(a.o.color[3]===1)||b.z-a.z);
    for(const {o,start,count} of queue){
      const offset=o.offset,t=s;
      const matrix=o.matrix=new Float32Array([cy*t/aspect,sx*sy*t,-cx*sy*t/8,0,0,cx*t,sx*t/8,0,sy*t/aspect,-sx*cy*t,cx*cy*t/8,0,offset[0]*s/aspect,offset[1]*s,offset[2]*s/8,1]);
      gl.bindBuffer(gl.ARRAY_BUFFER,o.buffer);gl.enableVertexAttribArray(position);gl.vertexAttribPointer(position,3,gl.FLOAT,false,0,0);gl.uniformMatrix4fv(transform,false,matrix);gl.uniform4fv(color,o.color);
      if(o.color[3]<1){gl.enable(gl.BLEND);gl.depthMask(false);}else{gl.disable(gl.BLEND);gl.depthMask(true);}
      gl.drawArrays(o.mode,start,count);
    }
    gl.depthMask(true);
    const error=gl.getError();if(error!==gl.NO_ERROR)onStatus({status:'failed',diagnostic:`WebGL 错误 ${error}`});
    frames.push(performance.now()-begin);if(frames.length>120)frames.shift();
  }
  // 点选最近的可见顶点，直接返回原始双精度数据，避免从像素反算造成误差。
  function pick(x,y){
    const rect=canvas.getBoundingClientRect();let hit=null,best=64;
    for(const o of objects){
      if(!o.matrix||!o.color[3])continue;
      const m=o.matrix;
      for(const p of o.vertices){
        const a=p[0]-o.origin[0],b=p[1]-o.origin[1],c=p[2]-o.origin[2];
        const z=m[2]*a+m[6]*b+m[10]*c+m[14];if(Math.abs(z)>1)continue;
        const dx=(1+m[0]*a+m[4]*b+m[8]*c+m[12])*rect.width/2-x;
        const dy=(1-m[1]*a-m[5]*b-m[9]*c-m[13])*rect.height/2-y;
        const dist=dx*dx+dy*dy;
        if(dist<best||(dist===best&&z<hit?.depth)){best=dist;hit={id:dataset.id,source:[...p],depth:z};}
      }
    }
    return hit;
  }
  const pointerdown=e=>{dragging=[e.clientX,e.clientY];canvas.setPointerCapture(e.pointerId);};
  const pointermove=e=>{if(!dragging)return;yaw+=(e.clientX-dragging[0])*.008;pitch=Math.max(-1.5,Math.min(1.5,pitch+(e.clientY-dragging[1])*.008));dragging=[e.clientX,e.clientY];draw();};
  const pointerup=()=>{dragging=null;};
  const wheel=e=>{e.preventDefault();zoom=Math.max(.1,Math.min(30,zoom*Math.exp(-e.deltaY*.001)));draw();};
  const contextlost=e=>{e.preventDefault();lost=true;onStatus({status:'failed',diagnostic:'WebGL 上下文丢失，等待恢复'});};
  const contextrestored=()=>{lost=false;try{initialize();onStatus({status:'success',diagnostic:'上下文已恢复'});}catch(e){onStatus({status:'failed',diagnostic:e.message});}};
  canvas.addEventListener('pointerdown',pointerdown);canvas.addEventListener('pointermove',pointermove);canvas.addEventListener('pointerup',pointerup);canvas.addEventListener('pointercancel',pointerup);canvas.addEventListener('wheel',wheel,{passive:false});canvas.addEventListener('webglcontextlost',contextlost);canvas.addEventListener('webglcontextrestored',contextrestored);
  const observer=new ResizeObserver(draw);observer.observe(canvas);
  initialize();
  function verify() {
    const previous=[yaw,pitch];yaw+=.1;draw();yaw-=.2;draw();[yaw,pitch]=previous;draw();
    const pixels=new Uint8Array(canvas.width*canvas.height*4);gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    // 与清屏色比较，黑色材质也应通过验证。空帧仅允许一次重置视角并重新拟合。
    const count=()=>{let n=0;for(let i=0;i<pixels.length;i+=4)if(Math.abs(pixels[i]-9)>2||Math.abs(pixels[i+1]-14)>2||Math.abs(pixels[i+2]-22)>2)n++;return n;};
    let visiblePixels=count();
    if(!visiblePixels&&!lost){
      yaw=0;pitch=0;fit();gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      visiblePixels=count();if(visiblePixels)diagnostics.push('初始视角不可见，已重新拟合并验证');
    }
    if(!visiblePixels||lost||gl.isContextLost()||gl.getError()!==gl.NO_ERROR)throw new Error('实际绘制未检测到可见图元或上下文异常');
    return {status:diagnostics.length?'partial':'success',visiblePixels,firstFrameMs:performance.now()-started,frameMs:frames.reduce((a,b)=>a+b,0)/frames.length,buffers:buffers.length,vertices:objects.reduce((s,o)=>s+o.count,0),diagnostics:[...new Set(diagnostics)],device:gl.getParameter(gl.RENDERER),heapBytes:performance.memory?.usedJSHeapSize ?? null};
  }
  return {draw,verify,fit,pick,dispose(){disposed=true;observer.disconnect();gl.useProgram(null);gl.bindBuffer(gl.ARRAY_BUFFER,null);for(const b of buffers)gl.deleteBuffer(b);gl.deleteProgram(program);buffers=[];objects=[];canvas.removeEventListener('pointerdown',pointerdown);canvas.removeEventListener('pointermove',pointermove);canvas.removeEventListener('pointerup',pointerup);canvas.removeEventListener('pointercancel',pointerup);canvas.removeEventListener('wheel',wheel);canvas.removeEventListener('webglcontextlost',contextlost);canvas.removeEventListener('webglcontextrestored',contextrestored);}};
}
