import type { ComponentProps } from "react";
import { Combobox, ComboboxContent, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox";

type Option<Value extends string> = {
    /** 提交给调用方的值。 */
    value: Value;
    /** 输入框和选项中显示的文案。 */
    label: string;
    /** 保留文案，但禁止选中该项。 */
    disabled?: boolean;
};

type Props<Value extends string> = Pick<
    ComponentProps<typeof ComboboxInput>,
    "id" | "className" | "size" | "aria-label" | "aria-describedby"
> & {
    /** 可供选择的固定选项。 */
    options: readonly Option<Value>[];
    /** 当前选中的值。 */
    value: Value;
    /** 选中有效选项时回填。 */
    onValueChange: (value: Value) => void;
    /** 可在展开时加载选项。 */
    onOpenChange?: (open: boolean) => void;
};

export function OptionCombobox<Value extends string>({
    options,
    value,
    onValueChange,
    onOpenChange,
    ...input
}: Props<Value>) {
    return (
        <Combobox
            items={options}
            value={options.find((option) => option.value === value) ?? null}
            itemToStringLabel={(option) => option.label}
            isItemEqualToValue={(item, selected) => item.value === selected.value}
            onOpenChange={onOpenChange}
            onValueChange={(option) => {
                if (option) onValueChange(option.value);
            }}
        >
            <ComboboxInput editable={false} {...input} />
            <ComboboxContent>
                <ComboboxList>
                    {(option: Option<Value>) => (
                        <ComboboxItem key={option.value} value={option} disabled={option.disabled}>
                            {option.label}
                        </ComboboxItem>
                    )}
                </ComboboxList>
            </ComboboxContent>
        </Combobox>
    );
}
