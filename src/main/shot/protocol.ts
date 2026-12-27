import { z } from "zod";
import type { ShotConfig } from "../server/schemas";

const pixel = z.number().int().min(-100000).max(100000);
const point = z.object({ x: pixel, y: pixel });
const rect = point.extend({ width: pixel.positive(), height: pixel.positive() });
export type Rect = z.infer<typeof rect>;
export type Point = z.infer<typeof point>;
export interface ScreenArea {
    /** 屏幕在桌面的逻辑坐标，负坐标表示位于主屏左侧或上方。 */
    bounds: Rect;
    /** 系统设置的像素比例。 */
    scale: number;
}

export interface ScreenBitmap {
    /** 物理像素宽度，分数缩放下不能用逻辑宽度反推。 */
    width: number;
    /** 物理像素高度。 */
    height: number;
    /** 自上而下排列、每像素四字节的原始屏幕数据。 */
    bgra: Uint8Array;
}

/** 原生位图无需经过 PNG 压缩。系统提供的 PNG 保持原格式。 */
type ScreenPixels = { bitmap: ScreenBitmap; png?: never } | { png: Uint8Array; bitmap?: never };
export type Frame = ScreenArea & ScreenPixels;

export interface Target extends Rect {
    /** Windows 窗口句柄或 macOS 进程号，只在主进程用于查找控件。 */
    handle: number;
}
export type ShotInit =
    | (ScreenPixels & {
          /** 每个屏幕一张遮罩，共用同一次定格的原图。 */
          mode: "capture" | "quick";
          /** 当前遮罩所在屏的索引。 */
          index: number;
          /** 本次选区同步频道，各次截图互相隔离。 */
          group: string;
          /** 各屏用同一份鼠标位置绘制首帧的智能选区和放大镜。 */
          pointer: Point;
          /** 由前至后的可见窗口。 */
          targets: Target[];
          /** 各屏的位置与比例，跨屏时才按索引取其他屏的像素。 */
          frames: ScreenArea[];
      })
    | {
          /** 贴图和标注窗口都需要原图。 */
          mode: "pin" | "edit";
          /** 首次显示的完整图片。 */
          png: Uint8Array;
      }
    | {
          /** 对照识字窗口。 */
          mode: "image";
          /** 无图时等待用户拖入、粘贴或选文件。 */
          png?: Uint8Array;
      };

export interface ShotStart {
    /** 窗口展示的内容。 */
    view: ShotInit;
    /** 打开窗口时的偏好。 */
    config: ShotConfig;
    /** 菜单与键盘提示遵循当前平台。 */
    mac: boolean;
    /** 标注编辑器可将结果送回发起编辑的贴图。 */
    canReplace: boolean;
}

const png = z
    .instanceof(Uint8Array)
    .refine(
        (bytes) =>
            bytes.byteLength <= 256 * 1024 * 1024 &&
            bytes.length > 24 &&
            bytes[0] === 137 &&
            bytes[1] === 80 &&
            bytes[2] === 78 &&
            bytes[3] === 71,
    );
export const shotOp = z.discriminatedUnion("op", [
    z.object({ op: z.literal("init") }),
    z.object({ op: z.literal("ready") }),
    z.object({ op: z.literal("quickRead") }),
    z.object({ op: z.literal("close"), completed: z.boolean().optional() }),
    z.object({ op: z.literal("screen"), index: z.number().int().nonnegative() }),
    z.object({ op: z.literal("pinOutput"), action: z.enum(["copy", "save", "image", "edit"]) }),
    z.object({ op: z.literal("pinDrag") }),
    z.object({ op: z.literal("focus") }),
    z.object({ op: z.literal("moveCursor"), axis: z.enum(["x", "y"]), step: z.literal([-1, 1]) }),
    z.object({ op: z.literal("controls"), point, index: z.number().int().nonnegative() }),
    z.object({
        op: z.literal("output"),
        action: z.enum(["copy", "pin", "save", "image", "replace"]),
        png,
        bounds: rect.optional(),
    }),
    z.object({ op: z.literal("text"), text: z.string().max(4000000) }),
    z.object({
        op: z.literal("url"),
        url: z
            .string()
            .max(8192)
            .url()
            .regex(/^https?:\/\//i),
    }),
    z.object({ op: z.literal("move"), point }),
    z.object({ op: z.literal("zoom"), factor: z.number().min(0.01).max(50) }),
    z.object({ op: z.literal("opacity"), value: z.number().min(0.1).max(1) }),
    z.object({ op: z.literal("pass"), value: z.boolean() }),
    z.object({ op: z.literal("menu") }),
    z.object({ op: z.literal("long"), rect }),
    z.object({ op: z.literal("frame"), scroll: z.enum(["manual", "horizontal", "vertical"]) }),
    z.object({ op: z.literal("finish"), png }),
    z.object({ op: z.literal("readClipboard") }),
]);
export type ShotOp = z.infer<typeof shotOp>;
export type PinCommand = "copy" | "save" | "image" | "edit" | "reset" | "pass" | "close" | "restore";
export type ShotResult = {
    /** 初始化结果只回给请求它的专用窗口。 */
    start?: ShotStart;
    /** 智能选区从小到大的嵌套区域。 */
    controls?: Rect[];
    /** 当前光标的桌面位置，或恢复穿透按钮在贴图中的位置。 */
    point?: Point;
    /** 滚动时仅传回框中的像素。 */
    frames?: Frame[];
    /** 操作取消时留在编辑器内。 */
    cancelled?: boolean;
    /** 只在贴图文字处起拖时查询空格。 */
    space?: boolean;
    /** 当前会话指定屏的定格图，或识字窗口主动请求的剪贴板图片。 */
    png?: Uint8Array;
    /** 跨屏合成按需取得的原生定格位图。 */
    bitmap?: ScreenBitmap;
    /** 错误代码由窗口在本地翻译。 */
    error?: "failed" | "permission" | "outside";
};
export interface ShotBridge {
    /** @param command 专用窗口的操作。 @returns 主进程完成后的结果。 */
    invoke(command: ShotOp): Promise<ShotResult>;
    /** @param callback 贴图右键菜单动作。 @returns 退订函数。 */
    onMenu(callback: (command: PinCommand) => void): () => void;
}
