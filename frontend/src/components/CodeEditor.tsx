import React, { useMemo, useRef } from 'react';

interface CodeEditorProps {
  value: string;
  onChange: (val: string) => void;
  format: 'yaml' | 'toml' | 'json' | 'text';
  readOnly?: boolean;
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function highlightLine(line: string, format: 'yaml' | 'toml' | 'json' | 'text'): string {
  const esc = escapeHtml(line);
  if (format === 'text') return esc;

  // Comments (#) for YAML & TOML
  if ((format === 'yaml' || format === 'toml') && /^\s*#/.test(line)) {
    return `<span class="text-slate-500 italic">${esc}</span>`;
  }

  // TOML section headers [section]
  if (format === 'toml' && /^\s*\[+[^\]]+\]+/.test(line)) {
    return `<span class="text-purple-400 font-semibold">${esc}</span>`;
  }

  // JSON key: value
  if (format === 'json') {
    return esc
      .replace(/(&quot;|")([^"]*)(&quot;|")(\s*:)/g, '<span class="text-sky-300">"$2"</span>$4')
      .replace(/:\s*(&quot;|")([^"]*)(&quot;|")/g, ': <span class="text-emerald-300">"$2"</span>')
      .replace(/\b(true|false|null)\b/g, '<span class="text-amber-300">$1</span>')
      .replace(/:\s*(-?\d+(?:\.\d+)?)/g, ': <span class="text-orange-300">$1</span>');
  }

  // YAML / TOML key: value or key = value
  const sep = format === 'toml' ? '=' : ':';
  const idx = line.indexOf(sep);
  if (idx > 0) {
    const keyPart = escapeHtml(line.slice(0, idx));
    let valPart = escapeHtml(line.slice(idx + 1));
    // Highlight inline comment
    const commentMatch = valPart.match(/(\s+#.*)$/);
    let commentHtml = '';
    if (commentMatch) {
      commentHtml = `<span class="text-slate-500 italic">${commentMatch[1]}</span>`;
      valPart = valPart.slice(0, valPart.length - commentMatch[1].length);
    }
    const trimmed = valPart.trim();
    if (/^(true|false|null|~)$/i.test(trimmed)) {
      valPart = valPart.replace(trimmed, `<span class="text-amber-300">${trimmed}</span>`);
    } else if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      valPart = valPart.replace(trimmed, `<span class="text-orange-300">${trimmed}</span>`);
    } else if (/^['"].*['"]$/.test(trimmed)) {
      valPart = valPart.replace(trimmed, `<span class="text-emerald-300">${trimmed}</span>`);
    } else if (trimmed.length > 0) {
      valPart = valPart.replace(trimmed, `<span class="text-emerald-200">${trimmed}</span>`);
    }
    return `<span class="text-sky-300">${keyPart}</span><span class="text-slate-400">${sep}</span>${valPart}${commentHtml}`;
  }

  // YAML list item "- something"
  if (format === 'yaml' && /^\s*-\s+/.test(line)) {
    return esc.replace(/^(\s*-\s+)(.*)$/, '<span class="text-amber-400">$1</span><span class="text-emerald-200">$2</span>');
  }

  return esc;
}

export function CodeEditor({ value, onChange, format, readOnly }: CodeEditorProps) {
  const preRef = useRef<HTMLPreElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const lines = useMemo(() => value.split('\n'), [value]);
  const highlightedHtml = useMemo(
    () => lines.map((l) => highlightLine(l, format)).join('\n') + '\n',
    [lines, format]
  );

  const syncScroll = () => {
    if (textareaRef.current && preRef.current) {
      preRef.current.scrollTop = textareaRef.current.scrollTop;
      preRef.current.scrollLeft = textareaRef.current.scrollLeft;
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab' && !readOnly) {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = value.substring(0, start) + '  ' + value.substring(end);
      onChange(next);
      requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = start + 2;
      });
    }
  };

  return (
    <div className="relative flex h-[380px] overflow-hidden rounded-xl border border-slate-800 bg-slate-950 font-mono text-xs leading-5">
      {/* Line numbers */}
      <div className="select-none border-r border-slate-800 bg-slate-900/60 px-2.5 py-3 text-right text-slate-600">
        {lines.map((_, i) => (
          <div key={i}>{i + 1}</div>
        ))}
      </div>

      {/* Overlay highlighted layer + transparent textarea */}
      <div className="relative flex-1 overflow-hidden">
        <pre
          ref={preRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre p-3 font-mono text-xs leading-5 text-slate-200"
          dangerouslySetInnerHTML={{ __html: highlightedHtml }}
        />
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onScroll={syncScroll}
          onKeyDown={handleKeyDown}
          readOnly={readOnly}
          spellCheck={false}
          className="absolute inset-0 h-full w-full resize-none overflow-auto whitespace-pre bg-transparent p-3 font-mono text-xs leading-5 text-transparent caret-emerald-400 outline-none"
        />
      </div>
    </div>
  );
}
