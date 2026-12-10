import * as React from "react"

/**
 * 为文字和图标提供独立的按压层，让控件的点击区域和外框保持固定。
 * @param children 控件内容；使用 asChild 时为承载控件语义的单个元素。
 * @param asChild 是否将按压层放入子元素内部。
 * @returns 包含按压层的内容，保留 asChild 元素的属性、事件和引用。
 */
export function wrapPressableContent(children: React.ReactNode, asChild = false): React.ReactNode {
  if (asChild) {
    if (!React.isValidElement<{ children?: React.ReactNode }>(children)) return children
    return React.cloneElement(children, {}, wrapPressableContent(children.props.children))
  }
  return <span data-slot="pressable-content" className="gan-pressable-content">{children}</span>
}
