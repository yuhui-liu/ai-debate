import assert from "node:assert/strict";
import test from "node:test";
import { exportSession, exportSessionJson } from "./export-session";
import type { Session } from "./session";

const exportedAt = new Date(2026, 9, 25, 17, 30);
function fixture(overrides: Partial<Session> = {}): Session {
  return {
    id: "session-1",
    title: "学习与创造力",
    created: "2026-10-24T16:00:00+08:00",
    configs: [
      {
        model: "model-a",
        baseUrl: "https://private-a.example/v1",
        key: "secret-key-a",
        hasKey: true,
        prompt: "private-prompt-a",
      },
      {
        model: "model-b",
        baseUrl: "https://private-b.example/v1",
        key: "secret-key-b",
        hasKey: true,
        prompt: "private-prompt-b",
      },
    ],
    opening: "从 **一个问题** 开始。",
    messages: [
      {
        speaker: 0,
        text: "公式 \\(x_i^2\\)\n\n```python\nprint('你好')\n```\n",
        status: "complete",
      },
      {
        speaker: 1,
        text: "| 变量 | 值 |\n| --- | --- |\n| x | 1 |\n\n- [x] 完成",
        status: "complete",
      },
    ],
    status: "completed",
    error: "private-error-with-secret-key-a",
    next: 0,
    remaining: 0,
    ...overrides,
  };
}

test("exports opening and all speakers in order, preserving Markdown and LaTeX source", () => {
  const session = fixture();
  const before = JSON.stringify(session);
  const { filename, content } = exportSession(session, exportedAt);
  assert.equal(filename, "对谈-学习与创造力-2026-10-25.md");
  assert.ok(content.startsWith("# 学习与创造力\n\n"));
  assert.ok(content.includes(`导出时间：${exportedAt.toISOString()}`));
  assert.match(content, /对话状态：本轮已完成/);
  assert.match(content, /发言数量：2/);
  const sections = [
    "## 开场消息",
    session.opening,
    "## 1. 对话者 A",
    session.messages[0].text,
    "## 2. 对话者 B",
    session.messages[1].text,
  ];
  let previous = -1;
  for (const section of sections) {
    const position = content.indexOf(section);
    assert.ok(
      position > previous,
      `missing or out-of-order section: ${section}`,
    );
    previous = position;
  }
  assert.equal(JSON.stringify(session), before);
});

test("omits connection credentials, private prompts, and raw errors", () => {
  for (const serialize of [exportSession, exportSessionJson]) {
    const session = fixture();
    Object.assign(session, { futurePrivateField: "future-secret" });
    Object.assign(session.messages[0], { futurePrivateField: "future-secret" });
    const { content } = serialize(session, exportedAt);
    for (const secret of [
      "secret-key-a",
      "secret-key-b",
      "private-a.example",
      "private-b.example",
      "private-prompt-a",
      "private-prompt-b",
      "private-error",
      "hasKey",
      "future-secret",
    ]) {
      assert.ok(!content.includes(secret), `export contains ${secret}`);
    }
  }
});

test("labels running and stopping snapshots, empty streaming replies, and interrupted text", () => {
  for (const status of ["running", "stopping"]) {
    const { content } = exportSession(
      fixture({
        status,
        messages: [
          { speaker: 1, text: "保留的部分内容", status: "interrupted" },
          { speaker: 0, text: "", status: "streaming" },
        ],
      }),
      exportedAt,
    );
    assert.match(content, /对话仍在生成中/);
    assert.match(content, /## 1\. 对话者 B · 已中断（内容可能不完整）/);
    assert.match(content, /保留的部分内容/);
    assert.match(content, /## 2\. 对话者 A · 生成中（未完成）/);
    assert.match(content, /尚未收到内容/);
  }
});

test("exports sessions before the first reply with or without an opening", () => {
  for (const opening of ["", "只有开场消息"]) {
    const { content } = exportSession(
      fixture({ status: "idle", messages: [], opening }),
      exportedAt,
    );
    assert.match(content, /尚未开始/);
    assert.match(content, /尚无发言/);
    assert.equal(content.includes("## 开场消息"), Boolean(opening));
    assert.doesNotMatch(content, /## 1\./);
  }
});

test("escapes metadata and produces bounded Unicode filenames without path characters", () => {
  const session = fixture({ title: '../你好/\\:*?"<>|\n[标题](url) &copy;' });
  session.configs[0].model = "model_*[test]\n# fake heading";
  const { filename, content } = exportSession(session, exportedAt);
  assert.ok(filename.startsWith("对谈-"));
  assert.ok(filename.includes("你好"));
  assert.doesNotMatch(filename, /[<>:"/\\|?*\p{Cc}]/u);
  assert.equal(
    exportSessionJson(session, exportedAt).filename,
    filename.replace(/\.md$/, ".json"),
  );
  assert.ok(content.includes("\\[标题\\]\\(url\\) \\&copy;"));
  assert.ok(content.includes("model\\_\\*\\[test\\] \\# fake heading"));
  assert.doesNotMatch(content, /\n# fake heading/);

  const long = exportSession(fixture({ title: "🧠".repeat(100) }), exportedAt);
  assert.equal(Array.from(long.filename).filter((c) => c === "🧠").length, 50);
  assert.ok(Buffer.byteLength(long.filename) < 255);
  assert.equal(
    exportSession(fixture({ title: " . " }), exportedAt).filename,
    "对谈-未命名对话-2026-10-25.md",
  );
});

test("JSON exports a versioned public schema and preserves all text after parsing", () => {
  const session = fixture({ title: '标题 "引号" 🧠\n第二行' });
  session.messages[1].text += '\n"quoted"\r\n\\path\t制表符\u0000';
  const before = JSON.stringify(session);
  const { filename, content } = exportSessionJson(session, exportedAt);
  assert.ok(filename.endsWith(".json"));
  assert.ok(content.startsWith('{\n  "schemaVersion": 1,'));
  assert.deepEqual(JSON.parse(content), {
    schemaVersion: 1,
    exportedAt: exportedAt.toISOString(),
    session: {
      id: session.id,
      title: session.title,
      createdAt: session.created,
      status: "completed",
      opening: session.opening,
      participants: [
        { id: "A", model: "model-a" },
        { id: "B", model: "model-b" },
      ],
      messages: [
        {
          sequence: 1,
          speaker: "A",
          text: session.messages[0].text,
          status: "complete",
        },
        {
          sequence: 2,
          speaker: "B",
          text: session.messages[1].text,
          status: "complete",
        },
      ],
    },
  });
  assert.equal(JSON.stringify(session), before);
});

test("JSON preserves interrupted and streaming messages, including empty replies", () => {
  for (const status of ["running", "stopping", "stopped", "error"]) {
    const { content } = exportSessionJson(
      fixture({
        status,
        messages: [
          { speaker: 1, text: "部分内容", status: "interrupted" },
          { speaker: 0, text: "", status: "streaming" },
        ],
      }),
      exportedAt,
    );
    const data = JSON.parse(content);
    assert.equal(data.session.status, status);
    assert.deepEqual(data.session.messages, [
      { sequence: 1, speaker: "B", text: "部分内容", status: "interrupted" },
      { sequence: 2, speaker: "A", text: "", status: "streaming" },
    ]);
  }
});

test("JSON represents an empty conversation without placeholder text", () => {
  const { content } = exportSessionJson(
    fixture({ status: "idle", opening: "", messages: [] }),
    exportedAt,
  );
  const data = JSON.parse(content);
  assert.equal(data.session.status, "idle");
  assert.equal(data.session.opening, "");
  assert.deepEqual(data.session.messages, []);
});
