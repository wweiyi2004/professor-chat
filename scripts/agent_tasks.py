"""Professor Chat 本机共享工作区的任务登记工具。"""

import argparse
import json
import re
import sqlite3
import sys
from contextlib import closing
from pathlib import Path, PurePosixPath


ROOT = Path(__file__).resolve().parents[1]
POOL = ROOT / "docs" / "agent-tasks.md"
DATABASE = ROOT / "docs" / "handoffs" / "registry.sqlite3"
LABELS = {"open": "可领取", "active": "进行中", "ready": "待集成", "integrated": "已集成"}
SCHEMA = """
    CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY,
        task TEXT NOT NULL,
        agent TEXT NOT NULL,
        state TEXT NOT NULL,
        paths TEXT NOT NULL,
        note TEXT NOT NULL
    )
"""


def nonempty(value):
    if not value.strip():
        raise argparse.ArgumentTypeError("请填写非空值")
    return value.strip()


def read_pool():
    tasks = re.findall(r"^\| (M\d+-[A-Z0-9]+|FINAL) \|", POOL.read_text(encoding="utf-8"), re.M)
    if not tasks or len(set(tasks)) != len(tasks):
        raise ValueError("任务池为空或任务 ID 重复，请检查 docs/agent-tasks.md")
    return tasks


def parse_args(tasks):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    listing = commands.add_parser("list", help="查看任务状态、负责人和路径")
    listing.add_argument("task", choices=tasks, nargs="?")
    for name, help_text in [
        ("claim", "领取任务或补登可写路径"),
        ("release", "释放未完成任务"),
        ("finish", "完成开发并交接"),
        ("integrate", "记录集成完成"),
    ]:
        command = commands.add_parser(name, help=help_text)
        command.add_argument("task", choices=tasks)
        command.add_argument("--agent", required=True, type=nonempty, help="本会话唯一代号")
        if name == "claim":
            command.add_argument("--paths", nargs="+", required=True, help="项目内具体文件或目录")
        else:
            command.add_argument("--note", required=True, type=nonempty, help="进度、交接或集成说明")
    return parser.parse_args()


def normalize_path(raw):
    raw = raw.replace("\\", "/")
    path = Path(raw)
    if not raw.strip() or path.anchor or any(c in raw for c in '*?[]:'):
        raise ValueError(f"请使用项目内的相对文件或目录，避免使用通配符：{raw!r}")
    try:
        relative = (ROOT / path).resolve().relative_to(ROOT)
    except ValueError:
        raise ValueError(f"路径超出项目：{raw}") from None
    return relative.as_posix().casefold()


def overlaps(left, right):
    a, b = PurePosixPath(left), PurePosixPath(right)
    return a == b or a in b.parents or b in a.parents


def current_records(db):
    db.row_factory = sqlite3.Row
    rows = db.execute("""
        SELECT task, agent, state, paths, note FROM events
        WHERE id IN (SELECT MAX(id) FROM events GROUP BY task)
    """)
    return {row["task"]: row for row in rows}


def describe(task, row):
    if row is None:
        return f"{task}  可领取"
    paths = ", ".join(json.loads(row["paths"]))
    return "  ".join(filter(None, [task, LABELS[row["state"]], row["agent"], paths, row["note"]]))


def list_tasks(tasks):
    records = {}
    if DATABASE.exists():
        with closing(sqlite3.connect(DATABASE.as_uri() + "?mode=ro", uri=True, timeout=15)) as db:
            if db.execute("SELECT 1 FROM sqlite_master WHERE name = 'events'").fetchone():
                records = current_records(db)
    for task in tasks:
        print(describe(task, records.get(task)))


def change(db, args):
    # 先取得写锁，再检查任务及所有活动路径，最后在同一事务里登记。
    db.execute("BEGIN IMMEDIATE")
    db.execute(SCHEMA)
    records = current_records(db)
    row = records.get(args.task)
    state = row["state"] if row else "open"
    paths = []
    note = ""
    if args.command == "claim":
        if state != "open" and not (state == "active" and row["agent"] == args.agent):
            raise ValueError("任务已登记：" + describe(args.task, row))
        note = row["note"] if row else ""
        paths = sorted({normalize_path(raw) for raw in args.paths})
        if state == "active":
            paths = sorted(set(paths).union(json.loads(row["paths"])))
        for task, other in records.items():
            if other["state"] != "active" or task == args.task:
                continue
            for held in json.loads(other["paths"]):
                if any(overlaps(held, path) for path in paths):
                    raise ValueError(f"路径冲突：{held} 已由 {other['agent']} 在 {task} 中登记")
        state = "active"
    elif args.command == "integrate":
        if state != "ready":
            raise ValueError("只有待集成的任务可以记录集成结果")
        state, note = "integrated", args.note
    else:
        if state != "active" or row["agent"] != args.agent:
            raise ValueError("只有该任务的当前领取者可以完成或释放任务")
        state = "ready" if args.command == "finish" else "open"
        note = args.note
    db.execute(
        "INSERT INTO events(task, agent, state, paths, note) VALUES (?, ?, ?, ?, ?)",
        (args.task, args.agent, state, json.dumps(paths, ensure_ascii=False), note),
    )
    return describe(args.task, current_records(db)[args.task])


def main():
    tasks = read_pool()
    args = parse_args(tasks)
    if args.command == "list":
        list_tasks([args.task] if args.task else tasks)
        return
    DATABASE.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(DATABASE, timeout=15)) as db, db:
        result = change(db, args)
    print(result)


if __name__ == "__main__":
    # Windows 终端和 Agent 捕获的管道都使用相同的中文输出编码。
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    try:
        main()
    except (ValueError, OSError, sqlite3.Error) as exc:
        sys.exit(f"登记失败：{exc}")
