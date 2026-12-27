import { globalShortcut } from "electron";
import { getSetting, setSetting } from "../server/util/settings";
import { shotConfig, type ShotConfig, type ShotHotkey, type ShotSettings } from "./protocol";
import type { ApiResult } from "../server/api";

const defaults: ShotConfig = {
    capture: process.platform === "darwin" ? "Command+Alt+A" : "Control+Alt+A",
    quick: "",
    paste: "",
    detect: "control",
    cursor: false,
    directory: "",
    merge: false,
};
const keys: ShotHotkey[] = ["capture", "quick", "paste"];
const active = new Map<string, ShotHotkey>();
let run: (action: ShotHotkey) => void;
let config = defaults;

/** @returns 已保存但未能在系统注册的键保留在设置页，便于用户改键。 */
export function shotSettings(): ShotSettings {
    return { config, conflicts: keys.filter((k) => !!config[k] && active.get(config[k]) !== k) };
}

/** @param action 全局动作。 @param key 规范化后的 Electron 组合键。 @returns 是否注册成功。 */
function bind(action: ShotHotkey, key: string): boolean {
    try {
        if (!globalShortcut.register(key, () => run(active.get(key)!))) return false;
        active.set(key, action);
        return true;
    } catch {
        return false;
    }
}

/** @param trigger 触发截图的主进程入口。 */
export function initShotKeys(trigger: (action: ShotHotkey) => void): void {
    run = trigger;
    try {
        config = shotConfig.parse(JSON.parse(getSetting("shotConfig", "null")));
    } catch {
        config = defaults;
    }
    for (const action of keys) if (config[action]) bind(action, config[action]);
}

/** @param value 设置页提交的完整配置。 @returns 成功时返回实际生效的设置。 */
export function saveShotSettings(value: ShotConfig): ApiResult<ShotSettings> {
    const parsed = shotConfig.safeParse(value);
    if (!parsed.success) return { ok: false, error: { kind: "bad-request" } };
    const next = parsed.data;
    const requested = keys.map((k) => next[k]).filter(Boolean);
    if (new Set(requested).size !== requested.length) return { ok: false, error: { kind: "conflict" } };
    // 先取得新按键，失败只回滚这次取得的组合键，不影响呼出和其它已生效动作。
    const added: string[] = [];
    const undoAdded = () => {
        for (const key of added) {
            globalShortcut.unregister(key);
            active.delete(key);
        }
    };
    for (const action of keys) {
        const key = next[action];
        if (!key || active.has(key)) continue;
        if (!bind(action, key)) {
            // 其它程序可能刚刚释放快捷键，每次提交都重试，不阻止用户调整无关设置。
            if (config[action] === key) continue;
            undoAdded();
            return { ok: false, error: { kind: "conflict" } };
        }
        added.push(key);
    }
    try {
        setSetting("shotConfig", JSON.stringify(next));
    } catch {
        undoAdded();
        return { ok: false, error: { kind: "shot", reason: "failed" } };
    }
    for (const key of active.keys()) {
        const action = keys.find((k) => next[k] === key);
        if (action) active.set(key, action);
        else {
            globalShortcut.unregister(key);
            active.delete(key);
        }
    }
    config = next;
    return { ok: true, data: shotSettings() };
}

/** 只释放截图拥有的组合键，保留独立的主窗口呼出键。 */
export function releaseShotKeys(): void {
    for (const key of active.keys()) globalShortcut.unregister(key);
    active.clear();
}
