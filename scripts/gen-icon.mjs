// 在 macOS 上运行 node scripts/gen-icon.mjs。源图由设计提供，打包只读取生成好的文件。
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const assets = join(root, "assets");
const iconset = join(root, "out", "Knock.iconset");
mkdirSync(iconset, { recursive: true });

// 直接用系统工具制作多尺寸 icns，保留原 PNG，避免打包器对 PNG 输入尺寸的限制。
for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
        const pixels = String(size * scale);
        const file = `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`;
        execFileSync("sips", ["-z", pixels, pixels, join(assets, "icon.png"), "--out", join(iconset, file)]);
    }
}
execFileSync("iconutil", ["-c", "icns", iconset, "-o", join(assets, "icon.icns")]);

// 菜单栏以 18 点显示，文件名中的 @2x 让 Electron 识别同一图标的高分辨率版本。
for (const scale of [1, 2]) {
    const pixels = String(18 * scale);
    const file = scale === 2 ? "trayTemplate@2x.png" : "trayTemplate.png";
    execFileSync("sips", ["-z", pixels, pixels, "-s", "format", "png", "trayTemplate.svg", "--out", file], {
        cwd: assets,
    });
}
