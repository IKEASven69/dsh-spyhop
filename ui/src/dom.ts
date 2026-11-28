/** 命令式 DOM 小工具（零依赖）。用户数据一律走 textContent / 属性，不拼进 innerHTML。 */

export function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function svgEl<K extends keyof SVGElementTagNameMap>(doc: Document, tag: K): SVGElementTagNameMap[K] {
  return doc.createElementNS('http://www.w3.org/2000/svg', tag);
}

/** 查询必需元素；壳模板与查询不一致属于编程错误。 */
export function must<T extends Element>(root: ParentNode, selector: string): T {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(`壳模板缺少元素：${selector}`);
  return found;
}
