import { app, dialog } from "electron";
import { closeSync, existsSync, mkdirSync, openSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import {
    DB_NAME,
    defaultDataRoot,
    migrateDataFiles,
    pendingLegacyDataDir,
    readPointer,
    removeDataFiles,
    samePath,
    targetIsEmpty,
    upgradeLegacyData,
    writePointer,
} from "./server/util/dataLocation";
import { checkExistingDataDir, hasProtectedNotebook } from "./server/util/existingDataDir";

// ── 启动引导：开库前确定数据目录 ──
// server 侧模块在 import 求值链上同步打开 SQLite，因此本文件必须先于
// await import("./app") 执行（index.ts 的 whenReady 里编排）；
// 引导阶段对已有库只做只读检查，SQLite 由后续 app.ts 的导入链统一初始化。
//
// 弹窗文案内联双语（app.getLocale() 判断），不 import src/renderer/src/i18n——那是渲染层的东西。

export async function resolveDataDirOnBoot(): Promise<boolean> {
    const zh = app.getLocale().startsWith("zh");
    // 检查必须早于写指针和搬动源文件。空的工作区笔记表在正式开库时按事务重建。
    const pending = pendingLegacyDataDir();
    const source = readPointer() ?? pending ?? defaultDataRoot();
    if (existsSync(join(source, DB_NAME)) && hasProtectedNotebook(source)) return recoverUnavailable(zh, source, true);
    if (pending) upgradeLegacyData(pending);
    const dir = readPointer();

    // 无指针 = 从未启动过：问一次「存哪里」，选默认也写指针，一生只弹一次
    if (dir === null) {
        await firstBoot(zh);
        return true;
    }
    // 指针有效（目录里有 mypage.db）→ 正常启动，开库的事交给后面的动态 import
    if (existsSync(join(dir, DB_NAME))) return true;

    // 指针存在但目标不可用：绝不能静默新建空库（那等于丢掉全部数据），
    // 走恢复流程——让用户把指针指回已有数据的那份 mypage.db
    return recoverUnavailable(zh, dir);
}

function selectInitialDataDir(dir: string): void {
    const dbPath = join(dir, DB_NAME);
    const existing = existsSync(dbPath);
    if (!existing) {
        // 下次启动凭库文件判断目录是否可用，所以先建空库再落指针。
        mkdirSync(dir, { recursive: true });
        closeSync(openSync(dbPath, "ax"));
    }
    try {
        writePointer(dir);
    } catch (e) {
        if (!existing) rmSync(dbPath, { force: true });
        throw e;
    }
}

/**
 * @param zh 原生引导对话框是否使用中文。
 * @returns 选到可用数据库并写入指针时返回 true，取消或选错时回到上一级。
 */
async function chooseExistingDataDir(zh: boolean): Promise<boolean> {
    const picked = await dialog.showOpenDialog({
        title: zh ? "选择包含 mypage.db 的数据目录" : "Choose the data directory containing mypage.db",
        properties: ["openDirectory"],
    });
    if (picked.canceled || !picked.filePaths[0]) return false;
    const target = resolve(picked.filePaths[0]);
    const reason = checkExistingDataDir(target);
    if (!reason) {
        writePointer(target);
        return true;
    }
    const messages = {
        missing: zh ? "请选择包含 mypage.db 的文件夹。" : "Choose a folder containing mypage.db.",
        unavailable: zh
            ? "请检查目录和 mypage.db 的读写权限。"
            : "Check read and write access to the folder and mypage.db.",
        legacyNotebook: zh
            ? "该目录含工作区笔记，数据已保留。请另选目录，或使用支持工作区笔记的版本打开这份数据。"
            : "This folder contains workspace notes. Choose another folder or open this data with a version that supports workspace notes. Your data is unchanged.",
        invalid: zh
            ? "无法读取有效的敲敲数据库，请检查 mypage.db。"
            : "Could not read a valid Knock database. Check mypage.db.",
    };
    await dialog.showMessageBox({
        type: "warning",
        message: messages[reason],
        buttons: [zh ? "好" : "OK"],
        noLink: true,
    });
    return false;
}

/** @param zh 首次引导使用的语言。关闭引导时使用默认位置。 */
async function firstBoot(zh: boolean): Promise<void> {
    // 此刻窗口还没建，dialog 没有父窗口——macOS 不会自动把应用带到前台，
    // 弹窗会藏在其他应用后面像「没反应」，先抢一次焦点（Windows 无感）
    app.focus();
    const root = defaultDataRoot();
    for (;;) {
        const { response } = await dialog.showMessageBox({
            type: "question",
            message: zh ? "数据将存放在哪里？" : "Where should your data be stored?",
            detail: zh
                ? "已有备份可直接选择包含 mypage.db 的文件夹。之后可在设置中切换数据目录。"
                : "To use a backup, select the folder containing mypage.db. You can switch directories later in Settings.",
            buttons: [
                zh ? `使用默认位置（${root}）` : `Use default location (${root})`,
                zh ? "选择新数据目录" : "Choose a new data directory",
                zh ? "使用已有数据目录" : "Use existing data directory",
            ],
            cancelId: 0, // Esc / 关闭视为选默认
            noLink: true,
        });

        // 选默认也写指针：无指针的语义是「从未启动」，写过就不再引导
        if (response === 0) {
            selectInitialDataDir(root);
            return;
        }
        if (response === 2) {
            if (await chooseExistingDataDir(zh)) return;
            continue;
        }

        const picked = await dialog.showOpenDialog({ properties: ["openDirectory"] });
        // 取消选择 = 落回默认
        if (picked.canceled || !picked.filePaths[0]) {
            selectInitialDataDir(root);
            return;
        }
        const target = resolve(picked.filePaths[0]);

        // 手选了默认根 = 点「使用默认位置」
        //（不能落进下面的迁移分支——源=目标会把库复制到自己身上）
        if (samePath(target, root)) {
            selectInitialDataDir(root);
            return;
        }

        // 自定义目录必须「空或不存在」，违规则提示后重选
        if (!targetIsEmpty(target)) {
            await dialog.showMessageBox({
                type: "warning",
                message: zh
                    ? "所选文件夹不是空的，请换一个空文件夹。"
                    : "The selected folder is not empty — pick an empty one.",
                buttons: [zh ? "好" : "OK"],
                noLink: true,
            });
            continue;
        }

        if (existsSync(join(root, DB_NAME))) {
            // 默认根已有老库：搬迁保留数据，避免把选择新位置当成创建空库。
            try {
                migrateDataFiles(root, target);
            } catch (e) {
                // 搬迁失败：清残留、留在默认根——老库原封未动（指针没写，dataDir()
                // 兜底也是默认根），应用照常可用
                console.error("[dataBoot] migrate failed, fallback to default:", e);
                try {
                    removeDataFiles(target);
                    writePointer(root);
                } catch (e2) {
                    console.error("[dataBoot] fallback cleanup failed:", e2);
                }
            }
            return;
        }

        selectInitialDataDir(target);
        return;
    }
}

/** @param zh 系统语言。@param dir 需要重新选择的目录。@param protectedNotes 有工作区内容时保留原库。@returns 是否已选好可用目录。 */
async function recoverUnavailable(zh: boolean, dir: string, protectedNotes = false): Promise<boolean> {
    app.focus(); // 同 firstBoot：无父窗口的弹窗在 mac 要先抢前台才可见
    for (;;) {
        const canInitialize = !protectedNotes && existsSync(dir) && targetIsEmpty(dir);
        const buttons = [zh ? "选择其他目录" : "Choose another folder", zh ? "退出" : "Quit"];
        if (canInitialize) buttons.push(zh ? "在此新建数据库" : "Create a new database here");
        const { response } = await dialog.showMessageBox({
            type: "warning",
            message: zh ? `数据目录不可用：${dir}` : `Data directory unavailable: ${dir}`,
            detail: protectedNotes
                ? zh
                    ? "此目录含工作区笔记，原数据已保留。请选择其他已有数据目录，或退出后用支持工作区笔记的版本打开。"
                    : "This folder contains workspace notes. Choose another existing data folder or quit and use a version that supports workspace notes. Your data is unchanged."
                : zh
                  ? "目录不存在，或里面没有 mypage.db。"
                  : "The folder is missing, or contains no mypage.db.",
            buttons,
            cancelId: 1, // Esc = 退出：没有可用数据就无法继续
            noLink: true,
        });
        if (response === 1) return false;
        if (response === 2 && canInitialize) {
            selectInitialDataDir(dir);
            return true;
        }

        if (await chooseExistingDataDir(zh)) return true;
    }
}
