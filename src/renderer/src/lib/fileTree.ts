import type { DirEntry } from "@/api/client";
import { nameCollator } from "./itemOrder";

/**
 * @param entries 同一层的目录项。
 * @returns 目录在前、文件在后，各自按名称升序的新数组。
 */
export function sortEntries(entries: DirEntry[]): DirEntry[] {
    return [...entries].sort((a, b) => Number(b.isDir) - Number(a.isDir) || nameCollator.compare(a.name, b.name));
}
