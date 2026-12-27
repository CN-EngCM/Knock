import { nativeImage, screen } from "electron";
import koffi from "koffi";
import type { Point, Rect, Target } from "./protocol";

const user = koffi.load("user32.dll"),
    gdi = koffi.load("gdi32.dll");
const getTop = user.func("uintptr_t __stdcall GetTopWindow(uintptr_t)");
const getNext = user.func("uintptr_t __stdcall GetWindow(uintptr_t, uint32)");
const visible = user.func("int __stdcall IsWindowVisible(uintptr_t)");
const minimized = user.func("int __stdcall IsIconic(uintptr_t)");
const windowRect = user.func("int __stdcall GetWindowRect(uintptr_t, void *)");
const attribute = koffi
    .load("dwmapi.dll")
    .func("int __stdcall DwmGetWindowAttribute(uintptr_t, uint32, void *, uint32)");
const mouseEvent = user.func("void __stdcall mouse_event(uint32, int, int, int, uintptr_t)");
const keyState = user.func("int16 __stdcall GetAsyncKeyState(int)");
/** @returns 贴图获得焦点前已经按下的空格也参与拖动。 */
export function holdingSpace(): boolean {
    return (keyState(0x20) & 0x8000) !== 0;
}

/** @returns 按叠放顺序排列的可见窗口。DWM 的边框比 GetWindowRect 少一圈透明的缩放手柄。 */
export function windows(): Target[] {
    const result: Target[] = [];
    const visited = new Set<number>();
    for (let handle = getTop(0); handle && !visited.has(handle); handle = getNext(handle, 2)) {
        visited.add(handle);
        if (!visible(handle) || minimized(handle)) continue;
        const hidden = new Uint32Array(1);
        if (attribute(handle, 14, hidden, 4) === 0 && hidden[0]) continue;
        const box = new Int32Array(4);
        if (attribute(handle, 9, box, 16) !== 0 && !windowRect(handle, box)) continue;
        const [x, y, right, bottom] = box;
        if (right - x < 4 || bottom - y < 4) continue;
        result.push({ ...screen.screenToDipRect(null, { x, y, width: right - x, height: bottom - y }), handle });
    }
    return result;
}

/** @param horizontal 横向向右滚动，纵向向下滚动。 */
export function scroll(horizontal: boolean): void {
    mouseEvent(horizontal ? 0x1000 : 0x800, 0, 0, horizontal ? 120 : -120, 0);
}

const getDC = user.func("void * __stdcall GetDC(void *)");
const releaseDC = user.func("int __stdcall ReleaseDC(void *, void *)");
const createDC = gdi.func("void * __stdcall CreateCompatibleDC(void *)");
const deleteDC = gdi.func("int __stdcall DeleteDC(void *)");
const createBitmap = gdi.func("void * __stdcall CreateCompatibleBitmap(void *, int, int)");
const select = gdi.func("void * __stdcall SelectObject(void *, void *)");
const dispose = gdi.func("int __stdcall DeleteObject(uintptr_t)");
const blit = gdi.func("int __stdcall BitBlt(void *,int,int,int,int,void *,int,int,uint32)");
const readBits = gdi.func("int __stdcall GetDIBits(void *,void *,uint32,uint32,void *,void *,uint32)");
const cursorInfo = user.func("int __stdcall GetCursorInfo(void *)");
const iconInfo = user.func("int __stdcall GetIconInfo(uintptr_t,void *)");
const drawIcon = user.func("int __stdcall DrawIconEx(void *,int,int,uintptr_t,int,int,uint32,void *,uint32)");

/** @param dc 内存设备上下文。 @param origin 画布左上角的屏幕像素位置。 */
function paintCursor(dc: bigint, origin: Point): void {
    // 目录版为 64 位，CURSORINFO 与 ICONINFO 的指针按 8 字节对齐。
    const cursor = Buffer.alloc(24);
    cursor.writeUInt32LE(cursor.length);
    if (!cursorInfo(cursor) || !cursor.readUInt32LE(4)) return;
    const handle = cursor.readBigUInt64LE(8),
        icon = Buffer.alloc(32);
    if (!iconInfo(handle, icon)) return;
    try {
        const x = cursor.readInt32LE(16) - icon.readInt32LE(4) - origin.x;
        const y = cursor.readInt32LE(20) - icon.readInt32LE(8) - origin.y;
        drawIcon(dc, x, y, handle, 0, 0, 0, null, 3);
    } finally {
        // GetIconInfo 分配了两张位图，光标句柄本身仍属于系统。
        for (const offset of [16, 24]) {
            const image = icon.readBigUInt64LE(offset);
            if (image) dispose(image);
        }
    }
}

/** @param bounds 单个显示器内的矩形。 @param cursor 是否叠加实际光标。 @returns 原始分辨率的 PNG。 */
export function capture(bounds: Rect, cursor: boolean): Buffer {
    // 只读选区的像素，长截图不必反复复制、缩小整个桌面。
    // 系统的矩形转换会向两侧取整，在 125% 缩放时可能凭空多出一行。
    // 起点按所属屏转换，尺寸保持固定，拼接时无需再对整帧做一次插值。
    const display = screen.getDisplayMatching(bounds);
    const origin = screen.dipToScreenPoint(display.bounds);
    const pixels = {
        x: origin.x + Math.round((bounds.x - display.bounds.x) * display.scaleFactor),
        y: origin.y + Math.round((bounds.y - display.bounds.y) * display.scaleFactor),
        width: Math.max(1, Math.round(bounds.width * display.scaleFactor)),
        height: Math.max(1, Math.round(bounds.height * display.scaleFactor)),
    };
    const { x, y, width, height } = pixels;
    const source = getDC(null),
        dc = createDC(source),
        bitmap = createBitmap(source, width, height);
    try {
        if (!source || !dc || !bitmap) throw new Error("GetDC");
        const previous = select(dc, bitmap);
        try {
            // SRCCOPY | CAPTUREBLT 同时保留透明窗口和菜单。
            if (!blit(dc, 0, 0, width, height, source, x, y, 0x40cc0020)) throw new Error("BitBlt");
            if (cursor) paintCursor(dc, pixels);
        } finally {
            select(dc, previous);
        }
        const info = Buffer.alloc(40);
        info.writeInt32LE(40);
        info.writeInt32LE(width, 4);
        info.writeInt32LE(-height, 8);
        info.writeUInt16LE(1, 12);
        info.writeUInt16LE(32, 14);
        const bgra = Buffer.alloc(width * height * 4);
        if (readBits(dc, bitmap, 0, height, bgra, info, 0) !== height) throw new Error("GetDIBits");
        // GDI 的第四个字节没有 alpha 语义，交给 NativeImage 前统一设为不透明。
        for (let i = 3; i < bgra.length; i += 4) bgra[i] = 255;
        return nativeImage.createFromBitmap(bgra, { width, height }).toPNG();
    } finally {
        if (bitmap) dispose(koffi.address(bitmap));
        if (dc) deleteDC(dc);
        if (source) releaseDC(null, source);
    }
}
