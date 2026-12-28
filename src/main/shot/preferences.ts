import { globalShortcut } from "electron";
import { getSetting, setSetting } from "../server/util/settings";
import { shotConfig, type ShotConfig, type ShotSettings } from "../server/schemas";
import type { ApiResult } from "../server/api";

const defaults: ShotConfig = {
    capture: process.platform === "darwin" ? "Command+Alt+A" : "Control+Alt+A",
    detect: "control",
    cursor: false,
    directory: "",
    merge: false,
};
let activeKey = "";
let run: () => void;
let config = defaults;

/** @returns 已保存但未能注册的快捷键保留在设置页，便于改键。 */
export function shotSettings(): ShotSettings {
    return { config, conflict: config.capture !== activeKey };
}

/** @param key 规范化后的 Electron 组合键。 @returns 是否注册成功。 */
function bind(key: string): boolean {
    try {
        return globalShortcut.register(key, run);
    } catch {
        return false;
    }
}

/** @param trigger 触发截图的主进程入口。 */
export function initShotKey(trigger: () => void): void {
    run = trigger;
    try {
        config = shotConfig.parse(JSON.parse(getSetting("shotConfig", "null")));
    } catch {
        config = defaults;
    }
    if (config.capture && bind(config.capture)) activeKey = config.capture;
}

/** @param next 经主进程入口校验的配置。 @returns 成功时返回实际生效的设置。 */
export function saveShotSettings(next: ShotConfig): ApiResult<ShotSettings> {
    // 先注册新键，写入失败时原键仍然可用。已保存的冲突键允许重试，不阻止修改其他偏好。
    const key = next.capture;
    let added = false;
    if (key && key !== activeKey) {
        added = bind(key);
        if (!added && key !== config.capture) return { ok: false, error: { kind: "conflict" } };
    }
    try {
        setSetting("shotConfig", JSON.stringify(next));
    } catch {
        if (added) globalShortcut.unregister(key);
        return { ok: false, error: { kind: "shot", reason: "failed" } };
    }
    if (activeKey !== key) releaseShotKey();
    if (added) activeKey = key;
    config = next;
    return { ok: true, data: shotSettings() };
}

/** 只释放截图拥有的组合键，保留独立的主窗口呼出键。 */
export function releaseShotKey(): void {
    if (activeKey) globalShortcut.unregister(activeKey);
    activeKey = "";
}
