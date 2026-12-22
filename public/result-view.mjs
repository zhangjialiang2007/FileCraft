const PAGE_SIZE = 30;
const MAX_TEXT_LENGTH = 60000;

function appendValue(parent, value, label) {
  const item = document.createElement('li');
  if (label !== undefined) {
    const name = document.createElement('strong');
    name.textContent = `${String(label)}: `;
    item.append(name);
  }
  if (value === null || typeof value !== 'object') {
    item.append(document.createTextNode(value === null ? 'null' : String(value)));
  } else if (Array.isArray(value)) {
    if (value.length === 0) item.append(document.createTextNode('[]'));
    else {
      const list = document.createElement('ul');
      value.forEach((entry, index) => appendValue(list, entry, index));
      item.append(list);
    }
  } else {
    const entries = Object.entries(value);
    if (entries.length === 0) item.append(document.createTextNode('{}'));
    else {
      const list = document.createElement('ul');
      entries.forEach(([key, entry]) => appendValue(list, entry, key));
      item.append(list);
    }
  }
  parent.append(item);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isTabular(data) {
  if (!Array.isArray(data) || data.length === 0) return false;
  const first = data.find(value => value !== null && value !== undefined);
  return isRecord(first) && data.every(value => value === null || value === undefined || isRecord(value));
}

export function renderResult(container, dataset) {
  const parsed = dataset?.parsed ?? dataset;
  const data = parsed?.data;
  const fragment = document.createDocumentFragment();
  const summary = document.createElement('dl');
  summary.className = 'result-summary';
  const fields = [
    ['来源', dataset?.name],
    ['状态', dataset?.status],
    ['格式', dataset?.format],
    ['版本', parsed?.version === undefined ? undefined : `v${parsed.version}`],
    ['坐标系', parsed?.coordinates?.crs],
    ['单位', parsed?.coordinates?.unit]
  ];
  for (const [label, value] of fields) {
    if (value === undefined || value === null || value === '') continue;
    const term = document.createElement('dt');
    term.textContent = label;
    const description = document.createElement('dd');
    description.textContent = String(value);
    summary.append(term, description);
  }
  if (summary.childElementCount) fragment.append(summary);

  if (dataset?.detection?.evidence?.length || dataset?.agent?.sources?.length || dataset?.analysis) {
    const details = document.createElement('details');
    details.className = 'result-provenance';
    const title = document.createElement('summary');
    title.textContent = '分析与来源';
    details.append(title);
    const info = document.createElement('ul');
    for (const evidence of dataset.detection?.evidence ?? []) appendValue(info, evidence);
    if (dataset.analysis) appendValue(info, dataset.analysis.purpose, '用途');
    for (const source of dataset.agent?.sources ?? []) appendValue(info, source.summary, source.id);
    details.append(info);
    fragment.append(details);
  }

  if (parsed?.warnings?.length || dataset?.diagnostic) {
    const warnings = document.createElement('ul');
    warnings.className = 'result-warnings';
    for (const warning of parsed?.warnings ?? []) appendValue(warnings, warning);
    if (dataset?.diagnostic) appendValue(warnings, dataset.diagnostic);
    fragment.append(warnings);
  }

  const view = document.createElement('section');
  view.className = 'result-data';
  const heading = document.createElement('h2');
  heading.textContent = '解析数据';
  view.append(heading);
  if (isTabular(data)) {
    let page = 0;
    const pages = Math.max(1, Math.ceil(data.length / PAGE_SIZE));
    const controls = document.createElement('div');
    controls.className = 'result-pages';
    const previous = document.createElement('button');
    previous.type = 'button';
    previous.textContent = '上一页';
    const label = document.createElement('span');
    const next = document.createElement('button');
    next.type = 'button';
    next.textContent = '下一页';
    const table = document.createElement('table');
    table.className = 'result-table';
    const renderPage = () => {
      const columns = [...new Set(data.flatMap(row => Object.keys(row ?? {})))];
      const head = document.createElement('thead');
      const header = document.createElement('tr');
      for (const column of columns) {
        const cell = document.createElement('th');
        cell.scope = 'col';
        cell.textContent = column;
        header.append(cell);
      }
      head.append(header);
      const body = document.createElement('tbody');
      for (const row of data.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
        const tr = document.createElement('tr');
        for (const column of columns) {
          const td = document.createElement('td');
          const value = row?.[column];
          td.textContent = value === null ? 'null' : value === undefined ? '—' : typeof value === 'object' ? JSON.stringify(value) : String(value);
          tr.append(td);
        }
        body.append(tr);
      }
      table.replaceChildren(head, body);
      label.textContent = `${page + 1} / ${pages}`;
      previous.disabled = page === 0;
      next.disabled = page === pages - 1;
    };
    previous.addEventListener('click', () => { page--; renderPage(); });
    next.addEventListener('click', () => { page++; renderPage(); });
    controls.append(previous, label, next);
    view.append(controls, table);
    renderPage();
  } else if (isRecord(data) || Array.isArray(data)) {
    const tree = document.createElement('ul');
    tree.className = 'result-tree';
    appendValue(tree, data);
    view.append(tree);
  } else {
    const text = document.createElement('pre');
    text.className = 'result-text';
    const value = data === undefined ? '' : typeof data === 'string' ? data : JSON.stringify(data, null, 2);
    text.textContent = value.length > MAX_TEXT_LENGTH ? `${value.slice(0, MAX_TEXT_LENGTH)}\n… 内容已截断` : value;
    view.append(text);
  }
  fragment.append(view);
  container.replaceChildren(fragment);
  return container;
}
