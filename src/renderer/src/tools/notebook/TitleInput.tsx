import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { api } from "@/api/client";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useI18n } from "@/i18n/useI18n";
import type { MessageKey } from "@/i18n/zh";
import { message, titleError } from "./actions";
import type { BookEntry } from "./catalog";

export type TitleEdit = {
    /** 关页和手动保存时也要等名称写入完成。 */
    save: () => Promise<boolean>;
    /** 等待其他页面保存期间是否又改了名称。 */
    pending: () => boolean;
};

type Props = {
    /** 正在改名的笔记。 */
    row: BookEntry;
    /** 提交前检查同级名称。 */
    entries: BookEntry[];
    /** 供所在笔记提交尚未失焦的输入。 */
    ref: Ref<TitleEdit>;
    /** 结束编辑，指针已移到别处时不抢回焦点。 */
    onDone: (returnFocus: boolean) => void;
};

/** @param props 当前笔记和提交入口。@returns 原地编辑的名称和可修正的错误。 */
export function TitleInput({ row, entries, ref, onDone }: Props) {
    const { t } = useI18n();
    const { id, title } = row;
    const input = useRef<HTMLInputElement>(null);
    const saved = useRef(title);
    const writing = useRef<Promise<boolean> | null>(null);
    const [error, setError] = useState<MessageKey>();
    const [saving, setSaving] = useState(false);
    const [value, setValue] = useState(title);

    /** @returns 名称已写入或无需修改。失焦和关闭可能由同一次点击触发。 */
    async function save() {
        if (writing.current) return writing.current;
        const next = value.trim();
        const issue = titleError(entries, row, next);
        if (issue) {
            setError(issue);
            return false;
        }
        if (next === saved.current) {
            onDone(document.activeElement === input.current);
            return true;
        }
        setSaving(true);
        setError(undefined);
        writing.current = api
            .notebookChange({ action: "rename", id, title: next })
            .catch(() => null)
            .then((r) => {
                writing.current = null;
                if (!r?.ok) {
                    setSaving(false);
                    setError(message(r?.error));
                    return false;
                }
                // 关闭检查可能先于目录刷新，直接使用已经确认写入的名称。
                saved.current = next;
                onDone(document.activeElement === input.current);
                return true;
            });
        return writing.current;
    }
    useImperativeHandle(ref, () => ({
        save,
        pending: () => !!writing.current || value.trim() !== saved.current,
    }));
    return (
        <span className="nb-title-edit relative">
            <Input
                ref={input}
                autoFocus
                readOnly={saving}
                aria-label={t("book.rename")}
                aria-invalid={!!error}
                aria-describedby={error ? `nb-title-error-${id}` : undefined}
                value={value}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => {
                    setValue(e.target.value);
                    setError(undefined);
                }}
                onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || writing.current) return;
                    if (e.key === "Enter") {
                        e.preventDefault();
                        void save();
                    } else if (e.key === "Escape") {
                        e.preventDefault();
                        onDone(true);
                    }
                }}
                onBlur={() => {
                    if (!error) void save();
                }}
            />
            {saving && <Spinner className="absolute end-1 top-1/2 -translate-y-1/2" label={t("book.saving")} />}
            {error && (
                <span id={`nb-title-error-${id}`} role="alert">
                    {t(error)}
                </span>
            )}
        </span>
    );
}
