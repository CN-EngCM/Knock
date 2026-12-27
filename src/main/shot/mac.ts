import koffi from "koffi";
import type { Point, Rect, Target } from "./protocol";

// CoreGraphics 的坐标原点同 Electron，都在主屏左上方。
const cf = koffi.load("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation");
const cg = koffi.load("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics");
const ax = koffi.load("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices");
const release = cf.func("void CFRelease(void *)");
const makeString = cf.func("void *CFStringCreateWithCString(void *,const char *,uint32)");
const count = cf.func("long CFArrayGetCount(void *)");
const at = cf.func("void *CFArrayGetValueAtIndex(void *,long)");
const value = cf.func("void *CFDictionaryGetValue(void *,void *)");
const number = cf.func("bool CFNumberGetValue(void *,int,void *)");
const windowInfo = cg.func("void *CGWindowListCopyWindowInfo(uint32,uint32)");
const readRect = cg.func("bool CGRectMakeWithDictionaryRepresentation(void *,void *)");
const keyState = cg.func("bool CGEventSourceKeyState(int,uint16)");
const cgPoint = koffi.struct({ x: "double", y: "double" });
const createEvent = cg.func("void *CGEventCreate(void *)");
const location = cg.func("CGEventGetLocation", cgPoint, ["void *"]);
const warp = cg.func("CGWarpMouseCursorPosition", "int", [cgPoint]);
/** @returns 当前登录会话中空格键的状态。 */
export function holdingSpace(): boolean {
    return keyState(0, 49);
}

/** @returns 保留 Retina 屏幕小数坐标的鼠标位置。 */
function cursorPosition(): Point {
    const event = createEvent(null);
    if (!event) throw new Error("CGEventCreate");
    try {
        return location(event);
    } finally {
        release(event);
    }
}

/** @param axis 移动的坐标轴。 @param step 一个物理像素对应的逻辑位移。 @returns 系统限制到屏幕内的实际位置。 */
export function moveCursor(axis: "x" | "y", step: number): Point {
    const point = cursorPosition();
    point[axis] += step;
    if (warp(point) !== 0) throw new Error("CGWarpMouseCursorPosition");
    return cursorPosition();
}

// 字段名在本进程生命周期内复用。
const strings = new Map<string, bigint>();
/** @param name 系统字典键。 @returns 对应的 CFStringRef。 */
function key(name: string): bigint {
    if (!strings.has(name)) strings.set(name, makeString(null, name, 0x08000100));
    return strings.get(name)!;
}
/** @param dict 窗口字典。 @param name 数值字段名。 @returns 32 位整数。 */
function integer(dict: bigint, name: string): number {
    const entry = value(dict, key(name));
    const result = new Int32Array(1);
    if (entry) number(entry, 3, result);
    return result[0];
}

/** @returns 排除桌面背景后的前台窗口列表。 */
export function windows(): Target[] {
    const list = windowInfo(1 | 16, 0);
    if (!list) return [];
    const result: Target[] = [];
    try {
        const length = count(list);
        for (let i = 0; i < length; i++) {
            const item = at(list, i);
            if (integer(item, "kCGWindowLayer") !== 0) continue;
            const bounds = value(item, key("kCGWindowBounds"));
            const coords = new Float64Array(4);
            if (!bounds || !readRect(bounds, coords)) continue;
            const [x, y, width, height] = Array.from(coords, Math.round);
            if (width > 3 && height > 3)
                result.push({ x, y, width, height, handle: integer(item, "kCGWindowOwnerPID") });
        }
        return result;
    } finally {
        release(list);
    }
}

/** @param pid 命中窗口的应用。 @param point 屏幕位置。 @returns 命中的子控件到父控件边界。 */
export function controls(pid: number, point: Point): Rect[] {
    const create = ax.func("void *AXUIElementCreateApplication(int)");
    const hit = ax.func("int AXUIElementCopyElementAtPosition(void *,float,float,void *)");
    const attribute = ax.func("int AXUIElementCopyAttributeValue(void *,void *,void *)");
    const unpack = ax.func("bool AXValueGetValue(void *,int,void *)");
    const setTimeout = ax.func("int AXUIElementSetMessagingTimeout(void *,float)");
    const app = create(pid);
    if (!app) return [];
    const out = new BigUint64Array(1);
    const boxes: Rect[] = [];
    try {
        setTimeout(app, 0.12);
        if (hit(app, point.x, point.y, out) !== 0) return [];
        let element = out[0];
        for (let i = 0; element && i < 18; i++) {
            const pos = new Float64Array(2),
                size = new Float64Array(2);
            const read = (name: string, type: number, buffer: Float64Array) => {
                if (attribute(element, key(name), out) !== 0) return false;
                try {
                    return unpack(out[0], type, buffer);
                } finally {
                    release(out[0]);
                }
            };
            if (read("AXPosition", 1, pos) && read("AXSize", 2, size)) {
                boxes.push({
                    x: Math.round(pos[0]),
                    y: Math.round(pos[1]),
                    width: Math.round(size[0]),
                    height: Math.round(size[1]),
                });
            }
            const parent = i < 17 && attribute(element, key("AXParent"), out) === 0 ? out[0] : 0n;
            release(element);
            element = parent;
        }
        return boxes;
    } finally {
        release(app);
    }
}

/** @param horizontal 横向向右滚动，纵向向下滚动。 */
export function scroll(horizontal: boolean): void {
    const create = cg.func("void *CGEventCreateScrollWheelEvent2(void *,uint32,uint32,int32,int32,int32)");
    const send = cg.func("void CGEventPost(uint32,void *)");
    const event = create(null, 0, horizontal ? 2 : 1, horizontal ? 0 : -100, horizontal ? -100 : 0, 0);
    if (!event) throw new Error("CGEvent");
    try {
        send(0, event);
    } finally {
        release(event);
    }
}
