import type { Mark } from "./drawing";

interface Edit {
    /** 在原绘制顺序中的位置，撤销删除时也要恢复遮挡关系。 */
    index: number;
    /** 新建时没有旧对象。 */
    before: Mark | null;
    /** 删除时没有新对象。 */
    after: Mark | null;
}

export interface MarkHistory {
    /** 按绘制顺序排列，修改一笔时借用其他笔的原对象。 */
    marks: Mark[];
    /** 已完成的标注操作，选区大小和位置不参与撤销。 */
    edits: Edit[];
    /** 已撤销、可重做的操作。 */
    undone: Edit[];
}

/** @param marks 原有标注。 @param edit 单次增删或替换。 @returns 更新后的绘制顺序。 */
function apply(marks: Mark[], edit: Edit): Mark[] {
    const next = marks.slice();
    next.splice(edit.index, edit.before ? 1 : 0, ...(edit.after ? [edit.after] : []));
    return next;
}

/** @param state 当前记录。 @param index 修改的下标，追加时等于标注数量。 @param after 新对象，删除时为空。 @param repeat 同一次长按的后续位移。 @returns 包含新操作的标注记录。 */
export function record(state: MarkHistory, index: number, after: Mark | null, repeat = false): MarkHistory {
    const edit = { index, before: state.marks[index] ?? null, after };
    const edits = state.edits.slice();
    const last = edits.at(-1);
    if (repeat && last?.index === index && last.after === edit.before) {
        edits[edits.length - 1] = { ...last, after };
    } else edits.push(edit);
    return { marks: apply(state.marks, edit), edits, undone: [] };
}

/** @param state 当前记录。 @param redo 是否恢复最近撤销的操作。 @returns 恢复后的标注和受影响的对象下标。 */
export function restore(state: MarkHistory, redo: boolean) {
    const from = redo ? state.undone : state.edits;
    const edit = from.at(-1);
    if (!edit) return;
    const { index, before, after } = edit;
    const change = redo ? edit : { index, before: after, after: before };
    return {
        marks: apply(state.marks, change),
        edits: redo ? [...state.edits, edit] : state.edits.slice(0, -1),
        undone: redo ? state.undone.slice(0, -1) : [...state.undone, edit],
        selected: change.after ? index : -1,
    };
}
