import React, { useEffect, useRef, useState } from 'react';
import { Send, Terminal, Trash2 } from 'lucide-react';
import type { ConsoleLine } from '../types';
import { useT } from '../i18n';

interface ConsoleViewProps {
  serverId: string;
  logs: ConsoleLine[];
  disabled: boolean;
  onSendCommand: (cmd: string) => void;
  onClearLocal: () => void;
}

function formatHHMM(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function getLineClass(line: ConsoleLine): string {
  if (line.kind === 'restart-divider') return 'text-sky-300/90 text-center font-medium';
  if (line.stream === 'stderr') return 'text-rose-400';
  if (line.stream === 'system') return 'text-sky-400';
  const text = line.text;
  if (/ERROR|FATAL|Exception|SEVERE/i.test(text)) return 'text-rose-400';
  if (/WARN/i.test(text)) return 'text-amber-300';
  if (/Done \([\d.]+s\)!/i.test(text)) return 'text-emerald-400 font-semibold';
  return 'text-slate-200';
}

const VIRTUAL_THRESHOLD = 80;
const ROW_HEIGHT_PX = 20;
const OVERSCAN_ROWS = 15;

export function ConsoleView({ serverId, logs, disabled, onSendCommand, onClearLocal }: ConsoleViewProps) {
  const t = useT();
  const [input, setInput] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(420);
  const [history, setHistory] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(`mc_cmd_history_${serverId}`);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [historyIndex, setHistoryIndex] = useState(-1);

  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    setViewportHeight(el.clientHeight || 420);
    if (autoScroll) {
      el.scrollTop = el.scrollHeight;
      setScrollTop(el.scrollTop);
    }
  }, [logs, autoScroll]);

  const useVirtual = logs.length > VIRTUAL_THRESHOLD;
  const totalHeight = logs.length * ROW_HEIGHT_PX;
  const startIndex = useVirtual ? Math.max(0, Math.floor(scrollTop / ROW_HEIGHT_PX) - OVERSCAN_ROWS) : 0;
  const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT_PX) + OVERSCAN_ROWS * 2;
  const endIndex = useVirtual ? Math.min(logs.length, startIndex + visibleCount) : logs.length;
  const visibleLogs = useVirtual ? logs.slice(startIndex, endIndex) : logs;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = input.trim();
    if (!cmd || disabled) return;
    onSendCommand(cmd);
    const nextHistory = [cmd, ...history.filter((h) => h !== cmd)].slice(0, 50);
    setHistory(nextHistory);
    localStorage.setItem(`mc_cmd_history_${serverId}`, JSON.stringify(nextHistory));
    setHistoryIndex(-1);
    setInput('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (history.length === 0) return;
      const next = Math.min(history.length - 1, historyIndex + 1);
      setHistoryIndex(next);
      setInput(history[next]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIndex <= 0) {
        setHistoryIndex(-1);
        setInput('');
      } else {
        const next = historyIndex - 1;
        setHistoryIndex(next);
        setInput(history[next]);
      }
    }
  };

  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-950">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/70 px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs font-medium text-slate-300">
          <Terminal className="h-4 w-4 text-emerald-400" />
          {t('console.title')}
          <span className="text-slate-500">{t('console.lines', { count: logs.length })}</span>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-400">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-700 bg-slate-900 text-emerald-500"
            />
            {t('console.autoScroll')}
          </label>
          <button
            type="button"
            onClick={onClearLocal}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            title={t('console.clear')}
          >
            <Trash2 className="h-3.5 w-3.5" /> {t('console.clear')}
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          setScrollTop(el.scrollTop);
          setViewportHeight(el.clientHeight || 420);
        }}
        className="h-[420px] overflow-y-auto p-4 font-mono text-xs leading-relaxed"
      >
        {logs.length === 0 ? (
          <div className="flex h-full items-center justify-center text-slate-500">{t('console.empty')}</div>
        ) : useVirtual ? (
          <div style={{ height: `${totalHeight}px`, position: 'relative' }}>
            <div style={{ transform: `translateY(${startIndex * ROW_HEIGHT_PX}px)` }}>
              {visibleLogs.map((line, idx) => (
                <div
                  key={`${line.ts}-${startIndex + idx}`}
                  style={{ minHeight: `${ROW_HEIGHT_PX}px` }}
                  data-testid={line.kind === 'restart-divider' ? 'console-restart-divider' : undefined}
                  className={`whitespace-pre-wrap break-words ${getLineClass(line)}`}
                >
                  {line.kind === 'restart-divider' ? t('console.restartedAt', { time: formatHHMM(line.ts) }) : line.text}
                </div>
              ))}
            </div>
          </div>
        ) : (
          visibleLogs.map((line, i) => (
            <div
              key={`${line.ts}-${i}`}
              data-testid={line.kind === 'restart-divider' ? 'console-restart-divider' : undefined}
              className={`whitespace-pre-wrap break-words ${getLineClass(line)}`}
            >
              {line.kind === 'restart-divider' ? t('console.restartedAt', { time: formatHHMM(line.ts) }) : line.text}
            </div>
          ))
        )}
      </div>

      <form onSubmit={handleSubmit} className="flex items-center gap-2 border-t border-slate-800 bg-slate-900/70 p-2.5">
        <span className="pl-2 font-mono text-sm text-emerald-400">&gt;</span>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={disabled}
          placeholder={disabled ? t('console.placeholderOff') : t('console.placeholderOn')}
          className="flex-1 bg-transparent px-1 py-1.5 font-mono text-sm text-white placeholder-slate-500 outline-none disabled:cursor-not-allowed disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={disabled || !input.trim()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
        >
          <Send className="h-3.5 w-3.5" /> {t('console.send')}
        </button>
      </form>
    </div>
  );
}
