// 本模块为受信解析模板，既用于隔离执行，也作为同源下载入口。
export function parse(text, options = {}) {
  const warnings = [];
  const geometries = [];
  let data;
  let coordinates = { crs: 'unknown', unit: 'unknown' };
  const add = (mode, positions, color) => {
    if (!Array.isArray(positions)) throw new Error('坐标必须为数组');
    const clean = positions.filter(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite));
    if (clean.length !== positions.length) warnings.push('已隔离无效坐标，源数据保留');
    if (mode === 'triangles' && clean.length !== positions.length) { warnings.push('无效三角形集合已跳过'); return; }
    if (mode === 'triangles' && clean.length % 3) throw new Error('三角形顶点数量须为 3 的倍数');
    if (mode === 'lines' && clean.length % 2) throw new Error('独立线段顶点数量须为偶数');
    if (clean.length) geometries.push({ mode, positions: clean, ...(color ? { color } : {}) });
  };
  if (options.format === 'las') {
    const lines = text.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
    const section = line => /^\s*~\s*([A-Za-z]+)/.exec(line)?.[1]?.toUpperCase();
    let current = '', wrap = false;
    const curves = [], rows = [], metadata = {};
    for (const raw of lines) {
      const trimmed = raw.trim();
      const next = section(trimmed);
      if (next) { current = next; continue; }
      if (!trimmed || /^[#;]/.test(trimmed)) continue;
      if (current === 'WELL' || current === 'VERSION') {
        const wrapMatch=/^WRAP\s*\.\s*(\S+)/i.exec(trimmed), nullMatch=/^NULL\s*\.\s*(\S+)/i.exec(trimmed);
        if(wrapMatch)wrap=/^YES$/i.test(wrapMatch[1]);
        if(nullMatch)metadata.nullValue=Number(nullMatch[1]);
      }
      if (current === 'CURVE') {
        const m=/^([^\s.]+)\s*\.\s*(\S+)(?:\s*:\s*(.*))?$/.exec(trimmed);
        if(m)curves.push({name:m[1],unit:m[2],description:m[3]??''});
      }
      if (current === 'ASCII') {
        const values = trimmed.split(/[\s,]+/).map(Number);
        if (values.some(v => !Number.isFinite(v))) throw new Error(`LAS 第 ${rows.length+1} 条 ASCII 记录含非数值内容`);
        if (!wrap && values.length !== curves.length) throw new Error(`LAS 第 ${rows.length+1} 条记录有 ${values.length} 列，曲线定义为 ${curves.length} 列`);
        rows.push(...(wrap ? values : [values]));
      }
    }
    if (!curves.length || !rows.length) throw new Error('LAS 缺少有效的 ~Curve 曲线定义或 ~ASCII 数据段');
    const flat = wrap ? rows : rows.flat();
    if (flat.length % curves.length) throw new Error('LAS WRAP 数据未形成完整记录');
    const records = [];
    for (let i=0;i<flat.length;i+=curves.length) records.push(Object.fromEntries(curves.map((curve,j)=>[curve.name,flat[i+j]===metadata.nullValue?null:flat[i+j]])));
    data = records;
    warnings.push(`LAS ${curves.length} 条曲线、${records.length} 条记录。${wrap?'已按 WRAP=yes 重组。':''} NULL 哨兵值已保留为空值。`);
    coordinates = { crs: 'las-depth-index', unit: curves[0]?.unit || 'unknown' };
  } else if (options.format === 'text') {
    // 只在记录结构稳定时拆列，无法判断的内容按原文展示。
    const lines = text.split(/\r\n?|\n/).map(s => s.trim()).filter(s => s && !/^(?:#|\/\/|!)/.test(s));
    const separators = [...',;|，；~^:@#%$!&*+=?/'].filter(c => lines[0]?.includes(c) && lines[1]?.includes(c));
    if (separators.length > 1) {
      warnings.push('存在多种可能的记录结构，无法可靠拆列，已保留原文。');
      return { version: 1, data: text, geometries, coordinates, warnings };
    }
    const sep = separators.find(c => ',;|，；~^'.includes(c));
    const split = line => sep ? line.split(sep).map(s => s.trim()) : line.split(/\s+/);
    const first = lines.length ? split(lines[0]) : [];
    const numeric = s => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s);
    const second = lines.length > 1 ? split(lines[1]) : [];
    const table = first.length >= 2 && first.length <= 256 && second.length && !text.includes('"') &&
      (sep || first.some(numeric) || second.some(numeric));
    data = text;
    if (table) {
      // 数字、科学计数法及混合数据行均不能因含字母而被当成表头。
      const header = first.every(s => /\p{L}/u.test(s) && !numeric(s)) && new Set(first).size === first.length && second.some(numeric);
      const keys = header ? first : first.map((_, i) => `列${i + 1}`);
      const rows = [];
      for (let i = header ? 1 : 0; i < lines.length; i++) {
        const cells = split(lines[i]);
        if (cells.length !== keys.length) {
          warnings.push(`第 ${i + 1} 条记录列数不一致，无法可靠拆列，已保留原文。`);
          break;
        }
        rows.push(Object.fromEntries(keys.map((key, j) => [key, cells[j]])));
      }
      if (!warnings.length) data = rows;
    } else warnings.push('未识别出稳定的记录结构，已保留原文。');
  } else if (options.format === 'csv') {
    // 状态机兼容引号、双引号转义及字段内换行。
    const rows = []; let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '"') { if (quoted && text[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted; }
      else if (c === (options.delimiter ?? ',') && !quoted) { row.push(field); field = ''; }
      else if ((c === '\n' || c === '\r') && !quoted) { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); if (row.some(Boolean)) rows.push(row); row = []; field = ''; }
      else field += c;
    }
    if (quoted) throw new Error('CSV 引号未闭合');
    row.push(field); if (row.some(Boolean)) rows.push(row);
    if (!rows.length) throw new Error('CSV 为空');
    const headers = rows.shift().map(h => h.trim());
    if (new Set(headers).size !== headers.length || headers.some(h => !h)) throw new Error('CSV 表头为空或重复');
    if (rows.some(r => r.length !== headers.length)) throw new Error('CSV 列数不一致');
    data = rows.map(r => Object.fromEntries(headers.map((h, i) => [h, r[i]])));
  } else {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (options.format === 'gltf') {
      if (data.asset?.version !== '2.0') throw new Error('仅支持 glTF 2.0');
      if (data.extensionsRequired?.length) throw new Error('不支持所需 glTF 扩展');
      const buffers = (data.buffers || []).map(b => {
        if (!/^data:.*;base64,/.test(b.uri || '')) throw new Error('首期 glTF 只支持内嵌 base64 buffer，不请求外部资源');
        return Uint8Array.from(atob(b.uri.split(',')[1]), c => c.charCodeAt(0));
      });
      const accessor = index => {
        const a = data.accessors?.[index];
        if (!a || a.sparse) throw new Error('不支持缺失或 sparse accessor');
        const b = data.bufferViews?.[a.bufferView];
        if (!b || !buffers[b.buffer]) throw new Error('glTF bufferView 缺失');
        const sizes = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
        const types = { 5120: ['getInt8', 1], 5121: ['getUint8', 1], 5122: ['getInt16', 2], 5123: ['getUint16', 2], 5125: ['getUint32', 4], 5126: ['getFloat32', 4] };
        const type = types[a.componentType], width = sizes[a.type];
        if (!type || !width || !Number.isSafeInteger(a.count) || a.count < 0) throw new Error('glTF accessor 超出支持范围');
        const bytes = buffers[b.buffer], view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const offset = (b.byteOffset || 0) + (a.byteOffset || 0), stride = b.byteStride || type[1] * width;
        // 按实际缓冲区容量校验元素数量，避免异常步长绕过越界检查。
        if (!Number.isSafeInteger(stride) || stride < type[1] * width || a.count > bytes.length / stride + 1) throw new Error('glTF accessor 越界');
        const end = offset + Math.max(0, a.count - 1) * stride + type[1] * width;
        if (offset < (b.byteOffset || 0) || end > (b.byteOffset || 0) + b.byteLength || end > bytes.length) throw new Error('glTF accessor 越界');
        return Array.from({ length: a.count }, (_, i) => Array.from({ length: width }, (_, j) => view[type[0]](offset + i * stride + j * type[1], true)));
      };
      const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
      const multiply = (a, b) => Array.from({ length: 16 }, (_, i) => { const r = i % 4, c = Math.floor(i / 4); return [0, 1, 2, 3].reduce((s, k) => s + a[k * 4 + r] * b[c * 4 + k], 0); });
      const matrix = n => {
        if (n.matrix) return n.matrix;
        const [x, y, z, w] = n.rotation || [0, 0, 0, 1], s = n.scale || [1, 1, 1], t = n.translation || [0, 0, 0];
        return [(1 - 2*y*y - 2*z*z)*s[0], (2*x*y + 2*z*w)*s[0], (2*x*z - 2*y*w)*s[0], 0, (2*x*y - 2*z*w)*s[1], (1 - 2*x*x - 2*z*z)*s[1], (2*y*z + 2*x*w)*s[1], 0, (2*x*z + 2*y*w)*s[2], (2*y*z - 2*x*w)*s[2], (1 - 2*x*x - 2*y*y)*s[2], 0, ...t, 1];
      };
      const visit = (index, parent, ancestors) => {
        if (ancestors.has(index)) throw new Error('glTF 节点循环引用');
        const n = data.nodes?.[index]; if (!n) throw new Error('glTF 节点不存在');
        const world = multiply(parent, matrix(n)), path = new Set(ancestors); path.add(index);
        if (n.skin !== undefined) warnings.push('蒙皮暂不支持，显示静态几何');
        if (n.mesh !== undefined) for (const primitive of data.meshes?.[n.mesh]?.primitives || []) {
          const positions = accessor(primitive.attributes.POSITION).map(p => {
            if (p.length !== 3) throw new Error('POSITION 必须为 VEC3');
            return [0, 1, 2].map(r => world[r]*p[0] + world[4+r]*p[1] + world[8+r]*p[2] + world[12+r]);
          });
          const indices = primitive.indices === undefined ? positions.map((_, i) => i) : accessor(primitive.indices).flat();
          if (indices.some(i => !Number.isInteger(i) || !positions[i])) throw new Error('glTF 索引越界');
          const mode = primitive.mode ?? 4;
          if (![1, 4].includes(mode)) { warnings.push('暂不支持该 glTF 图元模式'); continue; }
          const material = data.materials?.[primitive.material];
          if (material?.pbrMetallicRoughness?.baseColorTexture) warnings.push('首期使用基础颜色，未加载纹理');
          add(mode === 1 ? 'lines' : 'triangles', indices.map(i => positions[i]), material?.pbrMetallicRoughness?.baseColorFactor);
        }
        for (const child of n.children || []) visit(child, world, path);
      };
      const roots = data.scenes?.[data.scene ?? 0]?.nodes;
      if (!roots) throw new Error('glTF 默认场景不存在');
      for (const root of roots) visit(root, identity, new Set());
      coordinates = { crs: 'gltf-local', unit: 'm' };
      if (data.animations?.length) warnings.push('首期显示静态场景，不播放动画');
    } else if (data && typeof data === 'object' && !Array.isArray(data)) {
      coordinates = { crs: typeof data.crs === 'string' ? data.crs : 'unknown', unit: typeof data.unit === 'string' ? data.unit : 'unknown' };
      if (data.lines) for (const line of data.lines) { if (!Array.isArray(line)) throw new Error('线数据须为坐标数组'); const segments = []; for (let i = 1; i < line.length; i++) segments.push(line[i-1], line[i]); add('lines', segments); }
      if (data.meshes) for (const mesh of data.meshes) {
        if (!Array.isArray(mesh.positions)) throw new Error('网格缺少顶点');
        const vertices = mesh.indices ? mesh.indices.map(i => mesh.positions[i]) : mesh.positions;
        add('triangles', vertices, mesh.color);
      }
    }
  }
  return { version: 1, data, geometries, coordinates, warnings };
}
