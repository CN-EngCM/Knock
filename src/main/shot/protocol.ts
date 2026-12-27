import { z } from "zod";

// 只接受可显示、可重新录入的组合，避免把单字母注册成系统热键。
const shortcut = z
    .string()
    .max(64)
    .regex(
        /^(?:$|(?:Command\+)?(?:Control\+)?(?:Alt\+)?(?:Shift\+)?(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|Space|PrintScreen))$/,
    )
    .refine(
        (value) => !value || /^(Command|Control|Alt)\+/.test(value) || /^(Shift\+)?(F\d+|PrintScreen)$/.test(value),
    );
export const shotAction = z.enum(["capture", "quick", "image", "paste"]);
export type ShotAction = z.infer<typeof shotAction>;
export const shotConfig = z.object({
    /** 全局截图组合键，空字符串表示已清除。 */
    capture: shortcut,
    /** 框选后直接提取文字。 */
    quick: shortcut,
    /** 从剪贴板创建贴图。 */
    paste: shortcut,
    /** 智能选区的最细粒度。 */
    detect: z.enum(["off", "window", "control"]),
    /** 在静态截图中保留指针。 */
    cursor: z.boolean(),
    /** 另存为对话框的起始目录，空值使用图片目录。 */
    directory: z
        .string()
        .max(32767)
        .refine((path) => !path.includes("\0")),
    /** 识字结果按段落合并软换行。 */
    merge: z.boolean(),
});
export type ShotConfig = z.infer<typeof shotConfig>;
export type ShotHotkey = "capture" | "quick" | "paste";
export interface ShotSettings {
    /** 已保存的偏好。 */
    config: ShotConfig;
    /** 启动时被其他应用占用的组合键。 */
    conflicts: ShotHotkey[];
}

const pixel = z.number().int().min(-100000).max(100000);
const point = z.object({ x: pixel, y: pixel });
const rect = point.extend({ width: pixel.positive(), height: pixel.positive() });
export type Rect = z.infer<typeof rect>;
export type Point = z.infer<typeof point>;
export interface Frame {
    /** 屏幕在桌面的逻辑坐标，负坐标表示位于主屏左侧或上方。 */
    bounds: Rect;
    /** 系统设置的像素比例。 */
    scale: number;
    /** 原始屏幕像素，只在截图会话内传递。 */
    png: Uint8Array;
}
export interface Target extends Rect {
    /** Windows 窗口句柄或 macOS 进程号，只在主进程用于查找控件。 */
    handle: number;
}
export type ShotInit =
    | {
          /** 每个屏幕一张遮罩，共用同一次定格的原图。 */
          mode: "capture" | "quick";
          /** 当前遮罩所在屏的索引。 */
          index: number;
          /** 本次选区同步频道，各次截图互相隔离。 */
          group: string;
          /** 由前至后的可见窗口。 */
          targets: Target[];
          /** 全部显示器的定格图。 */
          frames: Frame[];
      }
    | {
          /** 贴图、标注或对照识字窗口。 */
          mode: "pin" | "edit" | "image";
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
    z.object({ op: z.literal("cursor") }),
    z.object({ op: z.literal("pinDrag") }),
    z.object({ op: z.literal("focus") }),
    z.object({ op: z.literal("controls"), point, index: z.number().int().nonnegative() }),
    z.object({
        op: z.literal("output"),
        action: z.enum(["copy", "pin", "save", "image", "edit", "replace"]),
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
    /** 长图控制窗的位置，或移动后的贴图位置。 */
    bounds?: Rect;
    /** 操作取消时留在编辑器内。 */
    cancelled?: boolean;
    /** 只在贴图文字处起拖时查询空格。 */
    space?: boolean;
    /** 仅在点击识字窗口的粘贴按钮时读取。 */
    png?: Uint8Array;
    /** 错误代码由窗口在本地翻译。 */
    error?: "failed" | "permission" | "outside";
};
export interface ShotBridge {
    /** @param command 专用窗口的操作。 @returns 主进程完成后的结果。 */
    invoke(command: ShotOp): Promise<ShotResult>;
    /** @param callback 贴图右键菜单动作。 @returns 退订函数。 */
    onMenu(callback: (command: PinCommand) => void): () => void;
}
