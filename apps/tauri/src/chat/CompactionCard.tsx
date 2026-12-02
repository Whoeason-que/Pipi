import type { ChatEntry } from "../chat-runtime";
import { IconAlertTriangle, IconCheck, IconRefresh } from "../icons";
import { Markdown } from "../Markdown";
import type { ImageAgent } from "../files/MarkdownImage";
import SystemEventCard from "./SystemEventCard";

export default function CompactionCard({ entry, agent }: { entry: ChatEntry; agent: ImageAgent }) {
  const failed = entry.status === "error";
  const running = entry.transient && !failed && !entry.summary;
  const icon = failed ? <IconAlertTriangle size={16} /> : running ? <IconRefresh /> : <IconCheck />;
  const title = entry.text.replace(/^♻\s*/, "");
  if (entry.summary) return (
    <SystemEventCard collapsible tone="ok" icon={icon} title={title}>
      <div className="compaction-summary"><Markdown text={entry.summary} imageAgent={agent} /></div>
    </SystemEventCard>
  );
  return (
    <SystemEventCard tone={failed ? "danger" : running ? "running" : "ok"} icon={icon} title={title} role="status">
      {entry.errorMessage && <div className="compaction-error">{entry.errorMessage}</div>}
    </SystemEventCard>
  );
}
