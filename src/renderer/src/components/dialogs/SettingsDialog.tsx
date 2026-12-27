import { WifiSection } from "./settings/WifiSection";
import { useEffect, useState } from "react";
import { Blocks, Keyboard, Languages, Settings, SlidersHorizontal, Sparkles, Wifi } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { Kbd } from "@/components/ui/kbd";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
    type FontConfig,
    type FontPatch,
    type TermConfig,
    type TermPatch,
    type ThemeId,
    type ToolAliasPatch,
    type ToolAliases,
} from "@/api/client";
import { useI18n } from "@/i18n/useI18n";
import type { Lang } from "@/i18n";
import { BasicSection } from "./settings/BasicSection";
import { ToolsSection } from "./settings/ToolsSection";
import { TranslateSection } from "./settings/TranslateSection";
import { AiSection } from "./settings/AiSection";
import { ShortcutsSection } from "./settings/ShortcutsSection";
import { Scan } from "lucide-react";
import { ShotSection } from "./settings/ShotSection";

type Props = {
    open: boolean;
    onClose: () => void;
    lang: Lang;
    onChangeLang: (lang: Lang) => void;
    platform: string;
    /** 界面主题（App 状态）：提交走 onTheme（App 负责落库与全局换装） */
    theme: ThemeId;
    onTheme: (theme: ThemeId) => void;
    /** 终端设置：shell 候选与当前值；提交走 onTermPatch（App 负责落库与回填） */
    termCfg: TermConfig | null;
    onTermPatch: (patch: TermPatch) => Promise<boolean>;
    /** 字体设置（界面/等宽）：提交走 onFontPatch（App 负责落库、回填与写 CSS 变量） */
    fontCfg: FontConfig | null;
    onFontPatch: (patch: FontPatch) => Promise<boolean>;
    /** 临时工作区小工具自动关闭时长（分钟，0 = 关，null = 尚未读到）：提交走 onScratchMinutes（App 负责落库与重新计时） */
    scratchMinutes: number | null;
    onScratchMinutes: (minutes: number) => Promise<boolean>;
    /** 工具别名：提交走 onToolAlias（App 负责落库与回填，SearchBox 随之生效） */
    toolAliases: ToolAliases | null;
    onToolAlias: (patch: ToolAliasPatch) => Promise<boolean>;
    /** 打开时直接定位的分节（工具内「打开设置」引导；缺省回基础设置） */
    initialSection?: SectionId;
};

// 分节导航定义：新增设置分节 = 这里加一项 + dialogs/settings/ 下加分节组件 + 下方渲染分支补一段
const SECTION_DEFS = [
    { id: "basic", labelKey: "settings.basic", icon: SlidersHorizontal },
    { id: "shortcuts", labelKey: "settings.shortcuts", icon: Keyboard },
    { id: "tools", labelKey: "settings.tools", icon: Blocks },
    { id: "shot", labelKey: "shot.settingsShort", icon: Scan },
    { id: "wifi", labelKey: "wifi.title", icon: Wifi },
    { id: "translate", labelKey: "settings.translate", icon: Languages },
    { id: "ai", labelKey: "settings.ai", icon: Sparkles },
] as const;
export type SectionId = (typeof SECTION_DEFS)[number]["id"];

// 每个分节只滚动自己的正文，切回时仍在之前编辑的位置。
const sectionClass = "grid min-h-0 content-start gap-3 overflow-y-auto py-6 ps-6 pe-8 [scrollbar-gutter:stable]";

// 外壳只管结构：弹窗骨架、分节导航、按 sec 渲染对应分节组件。
// 各分节的表单状态/数据拉取/提交逻辑内聚在 settings/ 下的组件里，随开关挂卸载。
export function SettingsDialog({
    open,
    onClose,
    lang,
    onChangeLang,
    platform,
    theme,
    onTheme,
    termCfg,
    onTermPatch,
    fontCfg,
    onFontPatch,
    scratchMinutes,
    onScratchMinutes,
    toolAliases,
    onToolAlias,
    initialSection,
}: Props) {
    const { t } = useI18n();
    const [sec, setSec] = useState<SectionId>("basic");
    // 备份和切换指针之间不能关闭设置回去编辑，避免刚保存的接口留在旧目录里。
    const [migrating, setMigrating] = useState(false);

    // 打开时回到定位分节（或第一个分节）
    useEffect(() => {
        if (!open) return;
        setSec(initialSection ?? "basic");
    }, [open, initialSection]);

    return (
        <Dialog open={open} onOpenChange={(v) => !v && !migrating && onClose()}>
            <DialogContent
                showCloseButton={!migrating}
                className="flex h-[638px] max-h-[92vh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[min(812px,calc(100%-2rem))] [&_[data-slot=dialog-close]]:size-7"
            >
                {/* 两栏：左=分节导航（SECTION_DEFS 驱动），右=当前分节内容。
                    forceMount 让各分节常驻，切走再切回不丢未提交的表单草稿；
                    非激活面板由库的 data-[state=inactive]:hidden 隐藏。 */}
                <Tabs
                    inert={migrating}
                    orientation="vertical"
                    value={sec}
                    onValueChange={(value) => setSec(value as SectionId)}
                    className="flex min-h-0 flex-1 gap-0"
                >
                    <div className="flex w-44 flex-none flex-col gap-3 border-e border-line bg-sidebar p-3">
                        <DialogTitle className="flex h-10 items-center gap-2 px-2 text-base font-semibold">
                            <Settings className="size-5 text-primary" aria-hidden />
                            {t("settings.title")}
                        </DialogTitle>
                        <TabsList
                            aria-label={t("settings.title")}
                            className="w-full gap-1 bg-transparent p-0 shadow-none! before:rounded-lg before:bg-(--state-selected) before:shadow-none! dark:before:bg-(--state-selected)"
                        >
                            {SECTION_DEFS.filter((s) => s.id !== "wifi" || platform === "win32").map((s) => (
                                <TabsTrigger
                                    key={s.id}
                                    value={s.id}
                                    className="h-9 gap-2.5 rounded-lg px-3 text-sm hover:text-foreground data-[state=active]:font-semibold data-[state=active]:text-primary [&_svg]:size-4"
                                >
                                    <s.icon aria-hidden className="shrink-0" />
                                    {t(s.labelKey)}
                                </TabsTrigger>
                            ))}
                        </TabsList>
                        <Button
                            type="button"
                            variant="ghost"
                            className="mt-auto h-9 justify-between px-3 text-muted-foreground"
                            onClick={onClose}
                        >
                            {t("common.close")}
                            <Kbd>Esc</Kbd>
                        </Button>
                    </div>
                    {platform === "win32" && (
                        <TabsContent value="wifi" forceMount className={sectionClass}>
                            <WifiSection />
                        </TabsContent>
                    )}
                    <TabsContent value="basic" forceMount className={sectionClass}>
                        <BasicSection
                            migrating={migrating}
                            onMigrating={setMigrating}
                            lang={lang}
                            onChangeLang={onChangeLang}
                            platform={platform}
                            theme={theme}
                            onTheme={onTheme}
                            termCfg={termCfg}
                            onTermPatch={onTermPatch}
                            fontCfg={fontCfg}
                            onFontPatch={onFontPatch}
                            scratchMinutes={scratchMinutes}
                            onScratchMinutes={onScratchMinutes}
                        />
                    </TabsContent>
                    <TabsContent value="shortcuts" forceMount className={sectionClass}>
                        <ShortcutsSection />
                    </TabsContent>
                    <TabsContent
                        value="tools"
                        forceMount
                        className={`${sectionClass} [@media(max-height:600px)]:gap-2`}
                    >
                        <ToolsSection toolAliases={toolAliases} onToolAlias={onToolAlias} />
                    </TabsContent>
                    <TabsContent value="shot" forceMount className={sectionClass}>
                        <ShotSection mac={platform === "darwin"} />
                    </TabsContent>
                    <TabsContent value="translate" forceMount className={sectionClass}>
                        <TranslateSection />
                    </TabsContent>
                    <TabsContent value="ai" forceMount className={sectionClass}>
                        <AiSection />
                    </TabsContent>
                </Tabs>
            </DialogContent>
        </Dialog>
    );
}
