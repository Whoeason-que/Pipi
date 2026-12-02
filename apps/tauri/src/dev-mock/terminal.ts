// dev mock 的终端仿真：有界输出、游标读取与写入回显。
import { bytesToBase64 } from "../terminal/base64";

export interface DemoTerminal {
  id: string;
  workspace: string;
  shell: string;
  cols: number;
  rows: number;
  running: boolean;
  exitCode: number | null;
  createdAt: number;
  chunks: Uint8Array[];
  /** Unfinished command line; text arrives one keystroke at a time. */
  input: string;
}
export const demoTerminals = new Map<string, DemoTerminal>();
let demoTicket = 0;

export function nextTerminalTicket(): number {
  demoTicket += 1;
  return demoTicket;
}
export const demoEncoder = new TextEncoder();
export const demoDecoder = new TextDecoder();

export function demoTerminalSnapshot(terminal: DemoTerminal) {
  return {
    terminalId: terminal.id,
    workspace: terminal.workspace,
    shell: terminal.shell,
    cols: terminal.cols,
    rows: terminal.rows,
    running: terminal.running,
    exitCode: terminal.exitCode,
    createdAt: terminal.createdAt,
  };
}

export function demoTerminalRead(terminal: DemoTerminal, afterSeq: number) {
  return {
    chunks: terminal.chunks
      .slice(afterSeq)
      .map((data, index) => ({ seq: afterSeq + index, data: bytesToBase64(data) })),
    nextSeq: terminal.chunks.length,
    truncated: false,
    running: terminal.running,
    exitCode: terminal.exitCode,
  };
}

