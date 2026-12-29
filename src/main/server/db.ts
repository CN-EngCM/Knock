import Database from "better-sqlite3";
import { join } from "node:path";
import { dataDir } from "./util/dataDir";
import { workspaceNotebookState } from "./util/existingDataDir";

// SQLite 连接（better-sqlite3 是同步 API，个人工具规模下最简单可靠）。
// WAL 模式提升读写并发表现，对单用户应用无副作用。
const db = new Database(join(dataDir(), "mypage.db"));
db.pragma("journal_mode = WAL");
// 开启外键约束，删除工作区时同步清理便签、接口集合和快捷启动项。
db.pragma("foreign_keys = ON");

// 建表语句（幂等）。
// kind 用 CHECK 约束收窄为四种条目类型的联合，脏数据在数据库层就被挡住。
const schema = `
  CREATE TABLE IF NOT EXISTS items (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    kind   TEXT    NOT NULL CHECK (kind IN ('bookmark', 'app', 'file', 'command')),
    title  TEXT    NOT NULL,
    target TEXT    NOT NULL,          -- bookmark: URL / app: 程序路径 / file: 文件或文件夹路径 / command: 命令行
    args   TEXT,                      -- app: 启动参数 / command: 工作目录，可空
    -- 图标名，空 = 自动匹配：不带前缀是图标包（Material Icon Theme）里的名字，带「库名:」前缀（如 mdi:home）
    -- 是其他图标库。旧版这里存过网站图标的缓存文件名，现已不用；渲染端认不得的值一律当「自动」，所以老库不用迁移
    icon   TEXT,
    -- 空 = 左侧快捷启动；非空 = 该工作区的快捷启动工具栏。workspaces 表在后面才建，
    -- SQLite 允许外键前向引用，只要插数据时父表已存在
    workspace_id INTEGER REFERENCES workspaces(id) ON DELETE CASCADE,
    -- 仅 command：1 = 命令成功后自动关掉终端面板（失败时保留，方便看报错）
    auto_close INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- AI 助手（工具 ai）的专家：提示词预设。出厂三条由 server/experts.ts 播种——
  -- 不能在这里插（播种要写 settings 标记，db.ts 调 util/settings 会循环依赖）
  CREATE TABLE IF NOT EXISTS experts (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    name     TEXT    NOT NULL,
    prompt   TEXT    NOT NULL,
    multi    INTEGER NOT NULL DEFAULT 0,
    recommend INTEGER NOT NULL DEFAULT 0,
    effort   TEXT    NOT NULL DEFAULT 'default',  -- 思考强度词汇（见 schemas.AI_EFFORT_IDS）
    model_id TEXT    NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_experts_pos ON experts(position);

  -- 工作区：每个工作区一套独立的停靠区。builtin = 1 是自带的「临时工作区」：
  -- 显示名走渲染端 i18n，库里 name 存空串；不可删除/改名，排序恒在第一。
  -- 播种按 builtin 行存在与否幂等（见 server/workspaces.ts）
  CREATE TABLE IF NOT EXISTS workspaces (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    name     TEXT    NOT NULL,
    folder   TEXT    NOT NULL DEFAULT '',  -- 工作区文件夹；临时工作区为空串
    position INTEGER NOT NULL DEFAULT 0,
    builtin  INTEGER NOT NULL DEFAULT 0,
    color    TEXT                          -- 用户选的标识色 #rrggbb；NULL = 按 id 自动取色
  );

  CREATE INDEX IF NOT EXISTS idx_workspaces_pos ON workspaces(position);

  -- 一个工作区只有一个接口编辑面板。整棵树一起保存，移动文件夹时顺序和父子关系同时生效。
  CREATE TABLE IF NOT EXISTS api_collections (
    workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    nodes        TEXT NOT NULL,
    request_count INTEGER NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS api_credentials_cleanup AFTER DELETE ON api_collections
  BEGIN
    DELETE FROM settings WHERE key = 'apiCredentials:' || OLD.workspace_id;
  END;

  -- 目录和内容分开，打开工具或按标题检索时不读取编辑器数据。
  CREATE TABLE IF NOT EXISTS notebook_nodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    -- 父目录独立到期后，恢复子项时再回退到根目录。
    parent_id INTEGER,
    kind TEXT NOT NULL CHECK(kind IN ('folder','document','sheet','grid','drawing','mind')),
    title TEXT NOT NULL,
    position INTEGER NOT NULL,
    favorite INTEGER NOT NULL DEFAULT 0,
    trash_id INTEGER,
    deleted_at INTEGER,
    modified INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    archived_at INTEGER NOT NULL,
    archived_revision INTEGER NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX IF NOT EXISTS notebook_names ON notebook_nodes(IFNULL(parent_id,0),title COLLATE NOCASE)
      WHERE trash_id IS NULL;
  CREATE INDEX IF NOT EXISTS notebook_trash ON notebook_nodes(deleted_at) WHERE deleted_at IS NOT NULL;
  CREATE INDEX IF NOT EXISTS notebook_tree ON notebook_nodes(parent_id,position);

  -- 同一篇可固定到多个普通工作区；空目标代表左侧全局快捷启动。
  CREATE TABLE IF NOT EXISTS notebook_pins (
    node_id INTEGER NOT NULL REFERENCES notebook_nodes(id) ON DELETE CASCADE,
    workspace_id INTEGER REFERENCES workspaces(id) ON DELETE CASCADE
  );
  CREATE UNIQUE INDEX IF NOT EXISTS notebook_pin_target ON notebook_pins(node_id, IFNULL(workspace_id,0));
  -- 每篇只有一个当前稿。历史稿和当前稿用同样的附件关系，避免删除仍被使用的文件。
  CREATE TABLE IF NOT EXISTS notebook_content (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL REFERENCES notebook_nodes(id) ON DELETE CASCADE,
    archived INTEGER NOT NULL DEFAULT 0,
    stamp INTEGER NOT NULL,
    body TEXT NOT NULL DEFAULT 'null',
    plain TEXT NOT NULL DEFAULT '',
    links TEXT NOT NULL DEFAULT '[]',
    inline_links TEXT NOT NULL DEFAULT '[]'
  );
  CREATE UNIQUE INDEX IF NOT EXISTS notebook_current ON notebook_content(node_id) WHERE archived=0;
  CREATE INDEX IF NOT EXISTS notebook_history ON notebook_content(node_id,archived,id);
  CREATE TABLE IF NOT EXISTS notebook_assets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS notebook_asset_refs (
    content_id INTEGER NOT NULL REFERENCES notebook_content(id) ON DELETE CASCADE,
    file_id TEXT NOT NULL REFERENCES notebook_assets(id) ON DELETE CASCADE,
    PRIMARY KEY(content_id,file_id)
  );
  CREATE INDEX IF NOT EXISTS notebook_asset_uses ON notebook_asset_refs(file_id);
  -- 旧图库表留在原库中，由数据目录迁移随整个数据库复制。

  -- 便签（工具 notes）：每个工作区一份，删工作区时外键级联删行（图片文件由 server/notes.ts 另行清理）。
  -- 图片文件在数据目录 notes/<图片id>.<format>，经 mpimg://note/<图片id> 读取。
  -- 按 workspace_id 的索引不在这里建：老库的 notes 可能没有这一列，建索引会直接报错、
  -- 让整个启动中断，改放到下面补列迁移之后
  CREATE TABLE IF NOT EXISTS notes (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    text         TEXT    NOT NULL DEFAULT '',
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS note_images (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,  -- 不复用 id：mpimg://note/<id> 不会命中旧图缓存
    note_id  INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    format   TEXT    NOT NULL,                  -- jpg/png/gif/webp/bmp，由主进程按文件头判定
    position INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_note_images_note ON note_images(note_id, position);
`;

db.transaction(() => {
    // 在同一个写事务里复核空表并建库，避免只读预检之后又有旧版写入。
    const state = workspaceNotebookState(db);
    if (state === "protected") throw Error("legacyNotebook");
    if (state === "empty") {
        db.exec(`DROP TABLE IF EXISTS notebook_pins;
            DROP TABLE IF EXISTS notebook_asset_refs;
            DROP TABLE IF EXISTS notebook_content;
            DROP TABLE IF EXISTS notebook_assets;
            DROP TABLE IF EXISTS notebook_nodes;`);
    }
    db.exec(schema);
}).immediate();

// 存量库幂等迁移：folder 列是后加的，CREATE IF NOT EXISTS 对已存在的表不补列，
// 老库必须用 ALTER 补上。PRAGMA 探测列存在性后再动（列已在则跳过，重启可重入）。
// 只补列不回填：没有文件夹的旧工作区保留空串，等用户第一次修改时再选目录。
const workspaceCols = db.prepare("PRAGMA table_info(workspaces)").all() as { name: string }[];
if (!workspaceCols.some((c) => c.name === "folder")) {
    db.exec("ALTER TABLE workspaces ADD COLUMN folder TEXT NOT NULL DEFAULT ''");
}
// color 列同理后加：旧工作区保持 NULL，颜色仍按 id 自动取，升级后一个都不变
if (!workspaceCols.some((c) => c.name === "color")) {
    db.exec("ALTER TABLE workspaces ADD COLUMN color TEXT");
}

// 存量库幂等迁移：effort 列是后加的，CREATE IF NOT EXISTS 对已存在的表不补列，
// 老库必须用 ALTER 补上。PRAGMA 探测列存在性后再动（列已在则跳过，重启可重入）。
const expertCols = db.prepare("PRAGMA table_info(experts)").all() as { name: string }[];
if (!expertCols.some((c) => c.name === "effort")) {
    db.exec("ALTER TABLE experts ADD COLUMN effort TEXT NOT NULL DEFAULT 'default'");
}

// 存量库幂等迁移：启动器条目从「分组 → 条目」两层结构改成扁平列表，items 不再有
// group_id/position 两列。SQLite 删列要重建表（标准做法：建新表 → 拷数据 → 删旧表 →
// 改名），因此用 PRAGMA 探测 group_id 是否存在来决定是否重建；新库由上面的 CREATE
// 直接建成扁平结构，命中跳过分支，重启可重入。
// 这同一次重建顺带解决旧库 CHECK 可能不含 'command' 的问题——约束改不了，重建新表时
// 直接写全四值，不必再单独跑一遍重建。
// groups 表是已删除的概念，任何分支都清掉：留着只会让后续维护误以为仍有分组数据。
const itemCols = db.prepare("PRAGMA table_info(items)").all() as { name: string }[];
db.transaction(() => {
    if (itemCols.some((c) => c.name === "group_id")) {
        db.exec(`
          CREATE TABLE items_new (
            id     INTEGER PRIMARY KEY AUTOINCREMENT,
            kind   TEXT    NOT NULL CHECK (kind IN ('bookmark', 'app', 'file', 'command')),
            title  TEXT    NOT NULL,
            target TEXT    NOT NULL,
            args   TEXT,
            icon   TEXT
          );
          INSERT INTO items_new (id, kind, title, target, args, icon)
            SELECT id, kind, title, target, args, icon FROM items;
          DROP TABLE items;
          ALTER TABLE items_new RENAME TO items;
        `);
    }
    // 先重建 items 再删 groups：开着外键时 DROP 父表会触发级联删除，顺序反了条目会被清空
    db.exec("DROP TABLE IF EXISTS groups");
})();

// 存量库幂等迁移：workspace_id 是后加的（条目归属工作区），建表语句对已存在的 items
// 不补列。必须放在上面的 items 重建之后：老库重建出来的 items_new 没有这一列，
// 重建后再探测才能把列补到新表上。只加列不回填，现有条目全部留在左侧快捷启动（NULL）。
const itemColsAfterRebuild = db.prepare("PRAGMA table_info(items)").all() as { name: string }[];
if (!itemColsAfterRebuild.some((c) => c.name === "workspace_id")) {
    db.exec("ALTER TABLE items ADD COLUMN workspace_id INTEGER REFERENCES workspaces(id) ON DELETE CASCADE");
}

// 存量库幂等迁移：auto_close 是后加的（命令跑完自动关终端），同样要在 items 重建之后补；
// 已有条目一律 0，行为不变。
if (!itemColsAfterRebuild.some((c) => c.name === "auto_close")) {
    db.exec("ALTER TABLE items ADD COLUMN auto_close INTEGER NOT NULL DEFAULT 0");
}

// 存量库幂等迁移：notes.workspace_id 缺失。成因是库被「没有工作区」的分支打开过——那边的迁移
// 会把 notes 重建成没有这一列的样子。这里必须重建而不能 ALTER：带外键的新增列只能可空，
// 而这一列是 NOT NULL。旧便签全部并进「临时工作区」，不丢数据。
// 重建要先关外键：开着时 DROP notes 会级联清空 note_images（PRAGMA 在事务里无效，所以放事务外）。
const noteCols = db.prepare("PRAGMA table_info(notes)").all() as { name: string }[];
if (!noteCols.some((c) => c.name === "workspace_id")) {
    db.pragma("foreign_keys = OFF");
    try {
        db.transaction(() => {
            // 临时工作区的播种在 server/workspaces.ts，晚于本文件执行，所以这里先补一行好让旧便签有归属；
            // 那边按 builtin 行存在与否播种，不会重复
            if (!db.prepare("SELECT 1 FROM workspaces WHERE builtin = 1").get()) {
                db.exec("INSERT INTO workspaces (name, position, builtin) VALUES ('', 0, 1)");
            }
            db.exec(`
              CREATE TABLE notes_new (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
                text         TEXT    NOT NULL DEFAULT '',
                created_at   INTEGER NOT NULL,
                updated_at   INTEGER NOT NULL
              );
              INSERT INTO notes_new (id, workspace_id, text, created_at, updated_at)
                SELECT id, (SELECT id FROM workspaces WHERE builtin = 1), text, created_at, updated_at FROM notes;
              DROP TABLE notes;
              ALTER TABLE notes_new RENAME TO notes;
            `);
        })();
    } finally {
        db.pragma("foreign_keys = ON");
    }
}
// 列保证存在之后才建；重建 notes 会连旧索引一起丢掉，这里一并补回
db.exec("CREATE INDEX IF NOT EXISTS idx_notes_ws ON notes(workspace_id, created_at DESC, id DESC)");

export default db;
