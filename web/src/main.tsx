import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Check,
  Download,
  Loader2,
  MessageSquare,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Settings2,
  Square,
  AlertCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogClose,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { MarkdownContent } from "@/components/markdown-content";
import { downloadSession, type ExportFormat } from "@/lib/export-session";
import {
  sessionStatusLabels as labels,
  type Config,
  type Session,
  type State,
} from "@/lib/session";
import "katex/dist/katex.min.css";
import "./index.css";

async function api(path: string, method = "GET", body?: unknown) {
  const r = await fetch("/api" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const v = await r.json();
  if (!r.ok) throw new Error(v.error || "操作失败");
  return v;
}
function App() {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem("ai-dialogue.sidebar-collapsed") === "true";
    } catch {
      return false;
    }
  });
  const [state, setState] = useState<State | null>(null),
    [selected, setSelected] = useState<string | null>(null),
    [opening, setOpening] = useState(""),
    [rounds, setRounds] = useState(3),
    [settings, setSettings] = useState(false),
    [draft, setDraft] = useState<[Config, Config] | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [connected, setConnected] = useState(false),
    [saved, setSaved] = useState(false),
    [readOnly, setReadOnly] = useState(false);
  const scroll = useRef<HTMLDivElement>(null),
    following = useRef(true);
  const session = state?.sessions.find((s) => s.id === selected),
    stopping = session?.status === "stopping",
    running = session?.status === "running" || stopping;
  useEffect(() => {
    try {
      localStorage.setItem(
        "ai-dialogue.sidebar-collapsed",
        String(sidebarCollapsed),
      );
    } catch {
      // Folding still works when browser storage is unavailable.
    }
  }, [sidebarCollapsed]);
  useEffect(() => {
    const events = new EventSource("/api/events");
    events.onmessage = (e) => {
      setState(JSON.parse(e.data));
      setConnected(true);
    };
    events.onerror = () => setConnected(false);
    return () => events.close();
  }, []);
  useEffect(() => {
    if (!session) scroll.current?.scrollTo({ top: 0 });
    else if (following.current)
      scroll.current?.scrollTo({
        top: scroll.current.scrollHeight,
        behavior: "instant",
      });
  }, [session?.messages]);
  async function action(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }
  function openSettings() {
    if (!state) return;
    setDraft(state.configs.map((c) => ({ ...c, key: "" })) as [Config, Config]);
    setSaved(false);
    setReadOnly(false);
    setError("");
    setSettings(true);
  }
  async function start() {
    await action(async () => {
      let id = selected;
      if (!id) {
        const v = await api("/sessions", "POST", { opening });
        id = v.id;
        setSelected(id);
      }
      await api(`/sessions/${id}/run`, "POST", { rounds });
    });
  }
  const configReady = state?.configs.every(
    (c) => c.model.trim() && c.baseUrl.trim(),
  );
  function showSessionConfig() {
    if (!session) return;
    setDraft(
      session.configs.map((c) => ({ ...c, key: "" })) as [Config, Config],
    );
    setReadOnly(true);
    setSaved(false);
    setError("");
    setSettings(true);
  }
  function choose(id: string | null) {
    setSelected(id);
    setError("");
    following.current = true;
  }
  return (
    <div className="flex h-dvh min-h-0 bg-background text-foreground">
      <aside
        id="conversation-sidebar"
        className={`hidden w-64 shrink-0 flex-col border-r bg-muted/30 ${sidebarCollapsed ? "" : "md:flex"}`}
      >
        <div className="flex h-16 items-center gap-2 border-b px-5 font-semibold">
          <MessagesSquare className="size-5" />
          对谈{" "}
          <span className="ml-auto text-xs font-normal text-muted-foreground">
            AI Dialogue
          </span>
        </div>
        <div className="p-4">
          <Button className="w-full justify-start" onClick={() => choose(null)}>
            <Plus />
            新建对话
          </Button>
        </div>
        <div className="flex items-center justify-between px-5 pb-3 text-xs text-muted-foreground">
          对话记录
          <Badge variant="secondary">{state?.sessions.length || 0}</Badge>
        </div>
        <nav
          className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3"
          aria-label="历史对话"
        >
          {state?.sessions.length === 0 && (
            <p className="p-3 text-sm leading-6 text-muted-foreground">
              还没有对话。创建一场，开始探索。
            </p>
          )}
          {state?.sessions.map((s) => (
            <Button
              key={s.id}
              variant={selected === s.id ? "secondary" : "ghost"}
              className="h-auto w-full justify-start px-3 py-3 text-left"
              onClick={() => choose(s.id)}
            >
              <MessageSquare className="shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{s.title}</span>
                <span className="mt-1 block text-xs font-normal text-muted-foreground">
                  {new Date(s.created).toLocaleDateString("zh-CN", {
                    month: "short",
                    day: "numeric",
                  })}{" "}
                  · {s.messages.length} 条发言
                </span>
              </span>
              {(s.status === "running" || s.status === "stopping") && (
                <Loader2 className="shrink-0 animate-spin" />
              )}
            </Button>
          ))}
        </nav>
        <div className="space-y-3 border-t p-4">
          <Button
            variant="outline"
            className="w-full justify-start"
            onClick={openSettings}
            disabled={!state}
          >
            <Settings2 />
            默认模型配置
          </Button>
          <Connection connected={connected} />
        </div>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 shrink-0 items-center justify-between gap-3 border-b px-4 sm:px-6">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="hidden md:inline-flex"
            aria-label={sidebarCollapsed ? "展开侧边栏" : "折叠侧边栏"}
            title={sidebarCollapsed ? "展开侧边栏" : "折叠侧边栏"}
            aria-expanded={!sidebarCollapsed}
            aria-controls="conversation-sidebar"
            onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}
          >
            {sidebarCollapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          </Button>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1">
              <h1
                className="truncate text-base font-semibold"
                title={session?.title}
              >
                {session?.title || "新的对话"}
              </h1>
              {session && (
                <RenameSession
                  key={session.id}
                  session={session}
                  connected={connected}
                  onSaved={(id, title) =>
                    setState((current) =>
                      current
                        ? {
                            ...current,
                            sessions: current.sessions.map((s) =>
                              s.id === id ? { ...s, title } : s,
                            ),
                          }
                        : current,
                    )
                  }
                />
              )}
            </div>
            <p className="truncate text-xs text-muted-foreground">
              两个独立角色，一场持续的对话
            </p>
          </div>
          <Badge
            variant={running ? "default" : "secondary"}
            className="shrink-0"
          >
            {running && <Loader2 className="size-3 animate-spin" />}
            {session ? labels[session.status] : "准备就绪"}
          </Badge>
          {session && <ExportSession key={session.id} session={session} />}
        </header>
        <div className="flex items-center gap-2 border-b p-3 md:hidden">
          <Select
            value={selected || "new"}
            onValueChange={(v) => choose(v === "new" ? null : v)}
          >
            <SelectTrigger className="min-w-0 flex-1" aria-label="切换会话">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="new">＋ 新建对话</SelectItem>
              {state?.sessions.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="icon"
            aria-label="默认模型配置"
            onClick={openSettings}
            disabled={!state}
          >
            <Settings2 />
          </Button>
        </div>
        <div className="mx-auto grid w-full max-w-5xl grid-cols-2 gap-3 px-3 pt-4 sm:px-6">
          {(session?.configs || state?.configs)?.map((c, i) => (
            <Card key={i} className="gap-0 py-3 shadow-none">
              <CardContent className="flex min-w-0 items-center gap-2 px-3 sm:gap-3 sm:px-4">
                <SpeakerAvatar speaker={i} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    <span className="hidden sm:inline">对话者 </span>
                    {i === 0 ? "A" : "B"}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {c.model || "尚未配置"}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 shrink-0"
                  aria-label={session ? "查看会话设定" : "编辑默认配置"}
                  onClick={session ? showSessionConfig : openSettings}
                >
                  <Settings2 className="size-3.5" />
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
        <div
          ref={scroll}
          className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6"
          onScroll={() => {
            const e = scroll.current;
            if (e)
              following.current =
                e.scrollHeight - e.scrollTop - e.clientHeight < 100;
          }}
        >
          {!session ? (
            <div className="mx-auto flex min-h-full max-w-lg flex-col items-center justify-center py-6 text-center">
              <div className="mb-6 flex size-14 items-center justify-center rounded-xl border bg-muted">
                <MessagesSquare className="size-7" />
              </div>
              <Badge variant="outline">AI × AI</Badge>
              <h2 className="mt-4 text-2xl font-semibold tracking-tight sm:text-3xl">
                让想法，在对话中展开
              </h2>
              <p className="mt-3 text-sm leading-6 text-muted-foreground">
                为两个模型赋予不同角色。
                <br />
                从一个问题开始，或让它们自由交谈。
              </p>
              <div className="mt-7 grid w-full gap-2">
                {[
                  "讨论：AI 如何改变我们的学习方式？",
                  "一起构思一个周末可以完成的小项目",
                  "从不同角度谈谈「效率与创造力」",
                ].map((t) => (
                  <Button
                    key={t}
                    variant="outline"
                    className="h-auto justify-between whitespace-normal py-3 text-left text-xs sm:text-sm"
                    onClick={() => setOpening(t)}
                  >
                    {t}
                    <ArrowUpRight className="ml-2 shrink-0" />
                  </Button>
                ))}
              </div>
              {!configReady && (
                <Button
                  variant="link"
                  className="mt-3"
                  onClick={openSettings}
                  disabled={!state}
                >
                  先配置两个对话者 <ArrowRight />
                </Button>
              )}
            </div>
          ) : (
            <div className="mx-auto max-w-4xl space-y-7">
              {session.opening && (
                <Card className="gap-2 bg-muted/40 py-4 shadow-none">
                  <CardHeader className="px-4">
                    <CardDescription>开场消息</CardDescription>
                  </CardHeader>
                  <CardContent className="px-4">
                    <MarkdownContent text={session.opening} />
                  </CardContent>
                </Card>
              )}
              {session.messages.length === 0 && (
                <p className="py-12 text-center text-sm text-muted-foreground">
                  {running
                    ? "正在等待 A 开场…"
                    : "会话已创建，点击下方按钮开始。"}
                </p>
              )}
              {session.messages.map((m, i) => (
                <article key={i} data-testid="message" className="flex gap-3">
                  <SpeakerAvatar speaker={m.speaker} />
                  <div className="min-w-0 flex-1">
                    <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-medium">
                        对话者 {m.speaker === 0 ? "A" : "B"}
                      </span>
                      <span className="max-w-48 truncate text-xs text-muted-foreground">
                        {session.configs[m.speaker].model}
                      </span>
                      <span className="ml-auto text-xs text-muted-foreground">
                        #{i + 1}
                      </span>
                    </div>
                    <div>
                      {m.text ? (
                        <MarkdownContent text={m.text} />
                      ) : (
                        <span className="flex items-center gap-2 text-muted-foreground">
                          <Loader2 className="size-3 animate-spin" />
                          正在思考…
                        </span>
                      )}
                      {m.status === "streaming" && m.text && (
                        <span className="ml-1 inline-block h-4 w-1 animate-pulse bg-foreground align-middle" />
                      )}
                    </div>
                    {m.status === "interrupted" && (
                      <Badge className="mt-2" variant="outline">
                        已中断 · 已保留生成内容
                      </Badge>
                    )}
                  </div>
                </article>
              ))}
              {session.status === "completed" && (
                <p className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground">
                  <Check className="size-3.5" />
                  本轮对话已完成，可以继续探索
                </p>
              )}
            </div>
          )}
        </div>
        <div className="mx-auto w-full max-w-5xl shrink-0 space-y-3 px-3 pb-4 sm:px-6">
          {(error || session?.error) && (
            <ErrorAlert message={error || session?.error || ""} />
          )}
          <Card className="gap-3 py-3 shadow-sm">
            <CardContent className="space-y-3 px-3">
              {!session && (
                <Textarea
                  aria-label="开场消息"
                  className="min-h-20 resize-none"
                  placeholder="输入开场消息；留空时，让 A 主动开场。"
                  value={opening}
                  onChange={(e) => setOpening(e.target.value)}
                />
              )}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Label htmlFor="rounds" className="whitespace-nowrap text-xs">
                    {session ? "追加" : "对话"}轮数
                  </Label>
                  <Input
                    id="rounds"
                    aria-label="轮数"
                    type="number"
                    className="h-9 w-16"
                    min={1}
                    max={100}
                    value={rounds}
                    onChange={(e) => setRounds(Number(e.target.value))}
                    disabled={running}
                  />
                  <span className="hidden text-xs text-muted-foreground lg:inline">
                    一轮 = A、B 各发言一次
                  </span>
                </div>
                <div className="flex gap-2">
                  {session && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="滚动到底部"
                      onClick={() => {
                        following.current = true;
                        scroll.current?.scrollTo({
                          top: scroll.current.scrollHeight,
                          behavior: "smooth",
                        });
                      }}
                    >
                      <ArrowDown />
                    </Button>
                  )}
                  {running ? (
                    <Button
                      variant="destructive"
                      disabled={busy || stopping}
                      onClick={() =>
                        action(async () => {
                          await api(`/sessions/${selected}/stop`, "POST");
                        })
                      }
                    >
                      <Square />
                      {stopping ? "等待完成…" : "完成当前发言后停止"}
                    </Button>
                  ) : (
                    <Button
                      disabled={
                        busy ||
                        !connected ||
                        (!session && !configReady) ||
                        !Number.isInteger(rounds) ||
                        rounds < 1 ||
                        rounds > 100
                      }
                      onClick={start}
                    >
                      {busy ? (
                        <Loader2 className="animate-spin" />
                      ) : (
                        <ArrowRight />
                      )}
                      {session && session.messages.length
                        ? "继续对话"
                        : "开始对话"}
                    </Button>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
          <p className="text-center text-[11px] text-muted-foreground">
            {stopping
              ? "当前请求完成后停止，不再调用下一方"
              : running
                ? `正在生成 · 剩余 ${session.remaining} 次发言`
                : "完整历史作为上下文 · 双方角色设定彼此独立"}
          </p>
          <div className={sidebarCollapsed ? "" : "md:hidden"}>
            <Connection connected={connected} />
          </div>
        </div>
      </main>
      {draft && (
        <ConfigPanel
          open={settings}
          onOpenChange={setSettings}
          draft={draft}
          setDraft={(v) => {
            setDraft(v);
            setSaved(false);
          }}
          readOnly={readOnly}
          error={error}
          saved={saved}
          busy={busy}
          save={() =>
            action(async () => {
              // Use the server's view: a saved key is dropped when the
              // Base URL moves to a different scheme or host.
              const saved: State = await api("/config", "PUT", {
                configs: draft,
              });
              setDraft(
                saved.configs.map((c) => ({ ...c, key: "" })) as [
                  Config,
                  Config,
                ],
              );
              setSaved(true);
            })
          }
        />
      )}
    </div>
  );
}
function ExportSession({ session }: { session: Session }) {
  const [open, setOpen] = useState(false),
    [error, setError] = useState("");

  function download(format: ExportFormat) {
    try {
      downloadSession(session, format);
      setOpen(false);
    } catch {
      setError("导出失败，请重试。");
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        setError("");
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label="导出对话"
          title="导出当前对话"
        >
          <Download />
          <span className="hidden sm:inline">导出</span>
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>导出对话</DialogTitle>
          <DialogDescription>
            保存当前已收到的对话内容，选择适合你的格式。
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <Button
            variant="outline"
            className="h-auto justify-start py-4 text-left whitespace-normal"
            aria-label="导出 Markdown"
            onClick={() => download("markdown")}
          >
            <Download />
            <span className="min-w-0">
              <span className="block">Markdown (.md)</span>
              <span className="mt-1 block text-xs font-normal text-muted-foreground">
                适合阅读与分享，保留代码和公式原文
              </span>
            </span>
          </Button>
          <Button
            variant="outline"
            className="h-auto justify-start py-4 text-left whitespace-normal"
            aria-label="导出 JSON"
            onClick={() => download("json")}
          >
            <Download />
            <span className="min-w-0">
              <span className="block">JSON (.json)</span>
              <span className="mt-1 block text-xs font-normal text-muted-foreground">
                结构化保存会话、模型与消息，方便程序读取
              </span>
            </span>
          </Button>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          两种格式均不包含 API Key、服务地址和私有角色提示词。
        </p>
        {error && <ErrorAlert message={error} />}
      </DialogContent>
    </Dialog>
  );
}
function RenameSession({
  session,
  connected,
  onSaved,
}: {
  session: Session;
  connected: boolean;
  onSaved: (id: string, title: string) => void;
}) {
  const [open, setOpen] = useState(false),
    [title, setTitle] = useState(session.title),
    [saving, setSaving] = useState(false),
    [error, setError] = useState("");
  const trimmed = title.trim(),
    length = Array.from(trimmed).length,
    valid = length > 0 && length <= 100;

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saving || !connected || !valid) return;
    setSaving(true);
    setError("");
    try {
      const result = await api(`/sessions/${session.id}`, "PATCH", {
        title: trimmed,
      });
      onSaved(result.id, result.title);
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "标题保存失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (saving) return;
        if (next) {
          setTitle(session.title);
          setError("");
        }
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 shrink-0 text-muted-foreground"
          aria-label="修改对话标题"
          title="修改对话标题"
          disabled={!connected}
        >
          <Pencil className="size-3.5" />
        </Button>
      </DialogTrigger>
      <DialogContent showCloseButton={!saving}>
        <form onSubmit={save} className="space-y-4">
          <DialogHeader>
            <DialogTitle>修改对话标题</DialogTitle>
            <DialogDescription>
              为这场对话取一个便于查找的名字。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="session-title">对话标题</Label>
            <Input
              id="session-title"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setError("");
              }}
              onFocus={(e) => e.target.select()}
              disabled={saving}
              aria-describedby="session-title-hint"
              aria-invalid={!valid}
              autoComplete="off"
            />
            <p
              id="session-title-hint"
              className={`text-xs ${valid ? "text-muted-foreground" : "text-destructive"}`}
            >
              {length} / 100 字符 · 标题不能为空
            </p>
          </div>
          {error && <ErrorAlert message={error} />}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={saving}>
                取消
              </Button>
            </DialogClose>
            <Button type="submit" disabled={saving || !connected || !valid}>
              {saving && <Loader2 className="animate-spin" />}
              {saving ? "保存中…" : "保存标题"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
function SpeakerAvatar({ speaker }: { speaker: number }) {
  return (
    <Avatar className="size-9 shrink-0">
      <AvatarFallback
        className={
          speaker === 0
            ? "bg-primary text-primary-foreground"
            : "bg-secondary text-secondary-foreground"
        }
      >
        {speaker === 0 ? "A" : "B"}
      </AvatarFallback>
    </Avatar>
  );
}
function Connection({ connected }: { connected: boolean }) {
  return (
    <p className="flex items-center justify-center gap-2 text-[11px] text-muted-foreground">
      <span
        className={`size-1.5 rounded-full ${connected ? "bg-emerald-500" : "bg-amber-500"}`}
      />
      {connected ? "本地运行 · 数据保存在本机" : "正在连接本地后端…"}
    </p>
  );
}
function ErrorAlert({ message }: { message: string }) {
  return (
    <Alert variant="destructive">
      <AlertCircle />
      <AlertTitle>操作未完成</AlertTitle>
      <AlertDescription className="break-words">{message}</AlertDescription>
    </Alert>
  );
}
function ConfigPanel({
  open,
  onOpenChange,
  draft,
  setDraft,
  save,
  saved,
  busy,
  readOnly,
  error,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: [Config, Config];
  setDraft: (c: [Config, Config]) => void;
  save: () => void;
  saved: boolean;
  busy: boolean;
  readOnly: boolean;
  error: string;
}) {
  function update(i: number, k: keyof Config, v: string) {
    const next = draft.map((c) => ({ ...c })) as [Config, Config];
    next[i] = { ...next[i], [k]: v };
    setDraft(next);
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {readOnly ? "本场对话设定" : "配置你的对话者"}
          </DialogTitle>
          <DialogDescription>
            {readOnly
              ? "会话使用创建时的配置快照。"
              : "分别设置连接与角色。保存后用于新会话，已有会话保持原配置。"}
          </DialogDescription>
        </DialogHeader>
        {error && <ErrorAlert message={error} />}
        <div className="grid gap-5 py-2 sm:grid-cols-2">
          {draft.map((c, i) => (
            <Card key={i} className="gap-4 py-4 shadow-none">
              <CardHeader className="px-4">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <SpeakerAvatar speaker={i} />
                  对话者 {i === 0 ? "A" : "B"}
                </CardTitle>
              </CardHeader>
              <CardContent className="px-4">
                <fieldset disabled={readOnly} className="space-y-4">
                  <legend className="sr-only">
                    对话者 {i === 0 ? "A" : "B"} 配置
                  </legend>
                  <div className="space-y-2">
                    <Label htmlFor={`url-${i}`}>Base URL</Label>
                    <Input
                      id={`url-${i}`}
                      value={c.baseUrl}
                      onChange={(e) => update(i, "baseUrl", e.target.value)}
                      placeholder="https://api.example.com/v1"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor={`key-${i}`}>API Key</Label>
                    <Input
                      id={`key-${i}`}
                      type="password"
                      autoComplete="new-password"
                      value={c.key || ""}
                      onChange={(e) => update(i, "key", e.target.value)}
                      placeholder={
                        c.hasKey
                          ? "已保存 · 留空保持不变（更换服务地址需重填）"
                          : "本地服务可留空"
                      }
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor={`model-${i}`}>模型名称</Label>
                    <Input
                      id={`model-${i}`}
                      value={c.model}
                      onChange={(e) => update(i, "model", e.target.value)}
                      placeholder="填写服务提供的模型 ID"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor={`prompt-${i}`}>System 提示词</Label>
                    <Textarea
                      id={`prompt-${i}`}
                      rows={5}
                      className="min-h-32"
                      value={c.prompt}
                      onChange={(e) => update(i, "prompt", e.target.value)}
                      placeholder="定义它的角色、风格和目标…"
                    />
                  </div>
                </fieldset>
              </CardContent>
            </Card>
          ))}
        </div>
        <Separator />
        <DialogFooter className="items-center sm:justify-between">
          <p className="text-xs text-muted-foreground">
            密钥仅保存在本机后端，不返回浏览器。
          </p>
          <div className="flex gap-2">
            <DialogClose asChild>
              <Button variant="outline">关闭设置</Button>
            </DialogClose>
            {!readOnly && (
              <Button disabled={busy} onClick={save}>
                {busy ? (
                  <Loader2 className="animate-spin" />
                ) : saved ? (
                  <Check />
                ) : (
                  <Settings2 />
                )}
                {saved ? "已保存" : "保存配置"}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
