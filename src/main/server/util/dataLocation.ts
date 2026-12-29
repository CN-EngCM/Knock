import {
    cpSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// ── 数据目录指针（数据目录的唯一事实来源）──
// 默认根下固定放一个 data-location.json，内容是当前数据目录的绝对路径：
//   无指针 = 从未启动过（首次引导一生只弹一次的依据——选默认也写指针）；
//   有指针 = 数据就在指针指向的目录。
// 本模块必须保持纯 fs：禁止 import db / dataDir——dataDir 要读指针并兜底默认根，
// 而 db 在 import 链上同步开库，反向依赖会把开库时机拖回模块求值期，
// 启动引导（src/main/dataBoot.ts）就再也没机会在开库前弹对话框了。

/** 数据目录迁移涉及的数据库和子目录名称 */
export const DB_NAME = "mypage.db";
export const FAVICONS_NAME = "favicons";
// 便签图片目录（server/notes.ts）
export const NOTES_NAME = "notes";
/** 版本化笔记附件目录。 */
export const BOOK_ASSETS_NAME = "notebook-assets";

const POINTER_NAME = "data-location.json";

// 平台应用数据基点（原 dataDir() 的平台分支）：新旧两个数据根共用
function appDataBase(): string {
    if (process.platform === "win32") return process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
    if (process.platform === "darwin") return join(homedir(), "Library", "Application Support");
    return process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
}

/** @returns 敲敲的默认数据目录，也是目录指针的固定位置。 */
export function defaultDataRoot(): string {
    return join(appDataBase(), "Knock");
}

/** 旧默认数据根（项目早期目录名 MyPage）：仅供一次性升级迁移判定，新代码勿引用 */
export function legacyDataRoot(): string {
    return join(appDataBase(), "MyPage");
}

export function pointerPath(): string {
    return join(defaultDataRoot(), POINTER_NAME);
}

function readPointerAt(file: string): string | null {
    try {
        const raw = JSON.parse(readFileSync(file, "utf8")) as { dir?: unknown };
        return typeof raw?.dir === "string" && raw.dir ? raw.dir : null;
    } catch {
        return null;
    }
}

/** 读指针：缺失 / 损坏一律返回 null（视同「从未启动」，下次启动走首次引导） */
export function readPointer(): string | null {
    return readPointerAt(pointerPath());
}

/** 旧根处的指针（中间版本可能写过）：升级迁移时原样搬到新根或随旧数据清理 */
function legacyPointerPath(): string {
    return join(legacyDataRoot(), POINTER_NAME);
}

/** @param dir 引导或迁移成功后生效的业务数据目录。 */
export function writePointer(dir: string): void {
    mkdirSync(defaultDataRoot(), { recursive: true });
    // 先写完再替换，磁盘空间不足时仍能按原指针打开当前数据库。
    const file = pointerPath();
    const temp = `${file}.${process.pid}.tmp`;
    try {
        writeFileSync(temp, JSON.stringify({ dir }));
        renameSync(temp, file);
    } catch (error) {
        rmSync(temp, { force: true });
        throw error;
    }
}

/** 路径等同判断：resolve 归一化后比较；Windows 文件系统大小写不敏感，一并折掉 */
export function samePath(a: string, b: string): boolean {
    const norm = (p: string) => {
        const r = resolve(p);
        return process.platform === "win32" ? r.toLowerCase() : r;
    };
    return norm(a) === norm(b);
}

/**
 * 新数据目录的准入校验：「空或不存在」。
 * 目标 = 默认根时容忍指针文件本身——恢复默认时指针一定已在那里。
 * 目录读不了（权限等）按不可用处理。
 */
export function targetIsEmpty(dir: string): boolean {
    if (!existsSync(dir)) return true;
    let entries: string[];
    try {
        entries = readdirSync(dir);
    } catch {
        return false;
    }
    const toleratePointer = samePath(dir, defaultDataRoot());
    return entries.filter((e) => !(toleratePointer && e === POINTER_NAME)).length === 0;
}

/**
 * changeDataDir 的目标准入：自定义目录严格沿用 targetIsEmpty；默认根例外——
 * 只要求里面没有旧 mypage.db。默认根常混有 Electron 历史版本留下的
 * Cache / Preferences 等杂项（与具名数据文件互不相干），若同样按非空拒绝，
 * 「恢复默认」在这类机器上将永远失败。
 */
export function canAcceptAsDataDir(dir: string): boolean {
    if (samePath(dir, defaultDataRoot())) return !existsSync(join(dir, DB_NAME));
    return targetIsEmpty(dir);
}

/**
 * 目录间的整体搬迁（纯 fs，调用方保证此刻 db 尚未打开或已关闭）：
 * 复制数据库、图标缓存、便签图片和笔记附件 → 校验文件齐全且 db 大小一致 → 写指针 → 删源目录处的
 * 旧数据（只删具名文件）。指针写入前的失败由调用方清理残留并兜底。
 */
export function migrateDataFiles(from: string, target: string): void {
    const dbFiles: [string, string][] = [];
    for (const name of [DB_NAME, `${DB_NAME}-wal`, `${DB_NAME}-shm`]) {
        const src = join(from, name);
        if (existsSync(src)) dbFiles.push([src, join(target, name)]);
    }
    const faviconsSrc = join(from, FAVICONS_NAME);
    const hasFavicons = existsSync(faviconsSrc);
    const notesSrc = join(from, NOTES_NAME);
    const hasNotes = existsSync(notesSrc);

    mkdirSync(target, { recursive: true });
    for (const [src, dst] of dbFiles) cpSync(src, dst);
    if (hasFavicons) cpSync(faviconsSrc, join(target, FAVICONS_NAME), { recursive: true });
    if (hasNotes) cpSync(notesSrc, join(target, NOTES_NAME), { recursive: true });
    const bookAssets = join(from, BOOK_ASSETS_NAME);
    if (existsSync(bookAssets)) cpSync(bookAssets, join(target, BOOK_ASSETS_NAME), { recursive: true });

    // 校验：复制的文件齐全，且主库大小与源一致（不一致 = 复制中途出错，库不完整）
    for (const [, dst] of dbFiles) {
        if (!existsSync(dst)) throw new Error(`copy missing: ${dst}`);
    }
    if (statSync(join(from, DB_NAME)).size !== statSync(join(target, DB_NAME)).size) {
        throw new Error("db size mismatch after copy");
    }

    writePointer(target);

    // 指针已指向副本，源库也可能已删了一部分；清理失败不能再让调用方回滚副本。
    try {
        removeDataFiles(from);
    } catch (e) {
        console.error("[dataLocation] old data cleanup failed:", e);
    }
}

/** @returns 启动前先检查待接管的目录，不覆盖已存在的默认数据库。 */
export function pendingLegacyDataDir(): string | null {
    if (existsSync(pointerPath()) || existsSync(join(defaultDataRoot(), DB_NAME))) return null;
    const old = readPointerAt(legacyPointerPath());
    if (old && !samePath(old, legacyDataRoot())) return old;
    return existsSync(join(legacyDataRoot(), DB_NAME)) ? legacyDataRoot() : null;
}

/** @param source 通过只读检查的来源目录。自定义路径只需要更新指针。 */
export function upgradeLegacyData(source: string): void {
    const legacy = legacyDataRoot();
    if (!samePath(source, legacy)) writePointer(source);
    else {
        try {
            migrateDataFiles(legacy, defaultDataRoot());
        } catch (e) {
            console.error("[dataLocation] legacy upgrade failed, stay on legacy root:", e);
            // 只有副本尚未生效时才可清理。原目录仍可使用。
            try {
                removeDataFiles(defaultDataRoot());
            } catch {
                // 目标文件被占用时仍需让指针指向可用数据。
            }
            writePointer(legacy);
            return;
        }
    }
    // 新指针生效后，清理旧指针失败不能撤销数据库副本。
    try {
        rmSync(legacyPointerPath(), { force: true });
    } catch (error) {
        console.warn("[dataLocation] old pointer cleanup failed", error);
    }
}

/** @param dir 只清理数据库、图标缓存、便签图片和笔记附件，保留图库和本机会话。 */
export function removeDataFiles(dir: string): void {
    for (const name of [DB_NAME, `${DB_NAME}-wal`, `${DB_NAME}-shm`]) {
        rmSync(join(dir, name), { force: true });
    }
    rmSync(join(dir, FAVICONS_NAME), { recursive: true, force: true });
    rmSync(join(dir, NOTES_NAME), { recursive: true, force: true });
    rmSync(join(dir, BOOK_ASSETS_NAME), { recursive: true, force: true });
}
