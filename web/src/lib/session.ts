export type Config = {
  baseUrl: string;
  key?: string;
  hasKey: boolean;
  model: string;
  prompt: string;
};
export type Message = { speaker: number; text: string; status: string };
export type Session = {
  id: string;
  title: string;
  created: string;
  configs: [Config, Config];
  opening: string;
  messages: Message[];
  status: string;
  error: string;
  next: number;
  remaining: number;
};
export type State = { configs: [Config, Config]; sessions: Session[] };

export const sessionStatusLabels: Record<string, string> = {
  idle: "尚未开始",
  running: "对话进行中",
  stopping: "等待当前发言完成",
  stopped: "已暂停",
  completed: "本轮已完成",
  error: "需要处理",
};
