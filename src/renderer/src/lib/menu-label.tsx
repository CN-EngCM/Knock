import { Children, type ReactNode } from "react"

/**
 * 合并相邻的文字标签，在宽度不足时单行省略。
 * @param children 菜单项的文字、图标、快捷键或自定义内容。
 * @returns 包含文字标签并保留其他子节点顺序的菜单内容。
 */
export function menuLabels(children: ReactNode) {
  const parts: ReactNode[] = []
  let text = ""
  const flush = () => {
    if (text.trim()) parts.push(<span key={`label-${parts.length}`} data-slot="menu-item-text" className="min-w-0 truncate" title={text}>{text}</span>)
    text = ""
  }
  for (const child of Children.toArray(children)) {
    if (typeof child === "string" || typeof child === "number") text += child
    else {
      flush()
      parts.push(child)
    }
  }
  flush()
  return parts
}
