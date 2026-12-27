import { clipboard } from "electron";
import { createRequire } from "node:module";
import { getSetting } from "./server/util/settings";

let windowSeconds = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let lastText = "";
let lastChangedAt = 0;

/** @returns 读取系统剪贴板变化标记的函数。无法获取标记时仍按文本变化打点。 */
function clipboardCounter(): () => number | undefined {
    try {
        const koffi = createRequire(import.meta.url)("koffi") as typeof import("koffi");
        if (process.platform === "win32") {
            const sequence = koffi.load("user32.dll").func("uint32 __stdcall GetClipboardSequenceNumber()");
            // 零也可能表示当前无权查询，不能据此认定文本没变。
            return () => sequence() || undefined;
        }
        if (process.platform === "darwin") {
            const objc = koffi.load("/usr/lib/libobjc.A.dylib");
            const getClass = objc.func("void *objc_getClass(const char *)");
            const selector = objc.func("void *sel_registerName(const char *)");
            const getBoard = objc.func("void *objc_msgSend(void *, void *)");
            const getCount = objc.func("long objc_msgSend(void *, void *)");
            const pasteboard = getClass("NSPasteboard");
            const general = selector("generalPasteboard");
            const changeCount = selector("changeCount");
            // 每次从系统取当前的共享对象，不在两次回调间持有未 retain 的指针。
            if (pasteboard) return () => Number(getCount(getBoard(pasteboard, general), changeCount));
        }
    } catch {
        // 系统接口不可用时使用下面的文本比对。
    }
    return () => undefined;
}

/** @param seconds 自动带入的时限。启动时读一次设置，设置保存后直接传入新值。 */
export function configureClipWatch(seconds = Number(getSetting("clipPasteWindow", "5"))): void {
    if (!Number.isFinite(seconds) || seconds <= 0) {
        clearInterval(timer);
        timer = undefined;
        windowSeconds = 0;
        lastText = "";
        lastChangedAt = 0;
        return;
    }
    windowSeconds = seconds;
    if (timer) return;

    // 启动和重新开启时只建立基准，已有的剪贴板内容不算刚复制。
    const counter = clipboardCounter();
    let version = counter();
    lastText = clipboard.readText();
    timer = setInterval(() => {
        const current = counter();
        if (current !== undefined && current === version) return;
        version = current;
        const text = clipboard.readText();
        // 格式变更也会更新计数，只有文本变化才刷新带入时限。
        if (text !== lastText) {
            lastText = text;
            lastChangedAt = Date.now();
        }
    }, 500);
    timer.unref();
}

/** @returns 呼出时仍在时限内的非空文本，关闭或超时返回 null。 */
export function freshClipboardText(): string | null {
    if (!windowSeconds) return null;
    // 呼出时直接读，覆盖两次轮询之间的复制以及系统延迟提供文本的情况。
    const text = clipboard.readText();
    if (!text) return null;
    if (Date.now() - lastChangedAt <= windowSeconds * 1000 || text !== lastText) {
        lastText = text;
        return text;
    }
    return null;
}
