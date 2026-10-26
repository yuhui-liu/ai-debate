import { sessionStatusLabels, type Session } from "./session";

export type ExportFormat = "markdown" | "json";

// Only metadata is escaped. Opening/message bodies retain their Markdown source.
function inlineText(text: string) {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\`*_{}[\]<>()#+.!|~&$-]/g, "\\$&");
}

export function exportSession(session: Session, exportedAt = new Date()) {
  const sections = [
    `# ${inlineText(session.title) || "未命名对话"}`,
    [
      `- 创建时间：${inlineText(session.created)}`,
      `- 导出时间：${exportedAt.toISOString()}`,
      `- 对话状态：${inlineText(sessionStatusLabels[session.status] || session.status)}`,
      `- 对话者 A：${inlineText(session.configs[0].model) || "未配置"}`,
      `- 对话者 B：${inlineText(session.configs[1].model) || "未配置"}`,
      `- 发言数量：${session.messages.length}`,
    ].join("\n"),
    "> 本文件为导出时页面已接收的对话快照。仅包含公开对话及模型名称，不包含连接配置和私有角色提示词。",
  ];
  if (session.status === "running" || session.status === "stopping") {
    sections.push(
      "> 对话仍在生成中，以下内容可能尚未完整；后续生成的内容需重新导出。",
    );
  }
  if (session.opening) {
    sections.push("## 开场消息", session.opening);
  }
  session.messages.forEach((message, index) => {
    const status =
      message.status === "streaming"
        ? " · 生成中（未完成）"
        : message.status === "interrupted"
          ? " · 已中断（内容可能不完整）"
          : "";
    sections.push(
      `## ${index + 1}. 对话者 ${message.speaker === 0 ? "A" : "B"}${status}`,
      message.text || "*尚未收到内容。*",
    );
  });
  if (session.messages.length === 0) {
    sections.push("*尚无发言。*");
  }

  return {
    filename: exportFilename(session.title, exportedAt, "md"),
    content: sections.join("\n\n") + "\n",
  };
}

export function exportSessionJson(session: Session, exportedAt = new Date()) {
  // Explicitly select public fields so future session/config fields stay private.
  const data = {
    schemaVersion: 1,
    exportedAt: exportedAt.toISOString(),
    session: {
      id: session.id,
      title: session.title,
      createdAt: session.created,
      status: session.status,
      opening: session.opening,
      participants: session.configs.map((config, index) => ({
        id: index === 0 ? "A" : "B",
        model: config.model,
      })),
      messages: session.messages.map((message, index) => ({
        sequence: index + 1,
        speaker: message.speaker === 0 ? "A" : "B",
        text: message.text,
        status: message.status,
      })),
    },
  };
  return {
    filename: exportFilename(session.title, exportedAt, "json"),
    content: JSON.stringify(data, null, 2) + "\n",
  };
}

function exportFilename(title: string, exportedAt: Date, extension: string) {
  // Bound the filename by Unicode code points and avoid path/control characters.
  const safeTitle = Array.from(
    title
      .normalize("NFC")
      .replace(/[<>:"/\\|?*\p{Cc}]/gu, "_")
      .replace(/\s+/g, " "),
  )
    .slice(0, 50)
    .join("")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  const date = [
    exportedAt.getFullYear(),
    String(exportedAt.getMonth() + 1).padStart(2, "0"),
    String(exportedAt.getDate()).padStart(2, "0"),
  ].join("-");

  return `对谈-${safeTitle || "未命名对话"}-${date}.${extension}`;
}

export function downloadSession(
  session: Session,
  format: ExportFormat = "markdown",
) {
  const { filename, content } =
    format === "json" ? exportSessionJson(session) : exportSession(session);
  const url = URL.createObjectURL(
    new Blob([content], {
      type:
        format === "json"
          ? "application/json;charset=utf-8"
          : "text/markdown;charset=utf-8",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Keep the object URL alive until the browser has begun the download.
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
