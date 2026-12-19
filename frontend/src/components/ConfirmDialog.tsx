import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { useT } from '../i18n';

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  defaultFocus?: 'confirm' | 'cancel';
}

type ConfirmFn = (options: string | ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

interface PendingRequest {
  options: ConfirmOptions;
  resolve: (value: boolean) => void;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const t = useT();
  const [current, setCurrent] = useState<PendingRequest | null>(null);
  const queueRef = useRef<PendingRequest[]>([]);
  const okBtnRef = useRef<HTMLButtonElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);

  const showNext = useCallback(() => {
    const next = queueRef.current.shift() ?? null;
    setCurrent(next);
  }, []);

  const confirm = useCallback<ConfirmFn>((input) => {
    const options: ConfirmOptions = typeof input === 'string' ? { message: input } : input;
    return new Promise<boolean>((resolve) => {
      const req: PendingRequest = { options, resolve };
      setCurrent((prev) => {
        if (prev) {
          queueRef.current.push(req);
          return prev;
        }
        return req;
      });
    });
  }, []);

  const finish = useCallback(
    (result: boolean) => {
      setCurrent((prev) => {
        if (prev) prev.resolve(result);
        const next = queueRef.current.shift() ?? null;
        return next;
      });
    },
    []
  );

  useEffect(() => {
    if (!current) return;
    // Hành động nguy hiểm (xoá, kill...) chọn sẵn nút Huỷ để lỡ bấm Enter không xoá mất dữ liệu;
    // hành động thường thì chọn sẵn nút xác nhận.
    const isDanger = current.options.danger ?? true;
    const focusCancel =
      current.options.defaultFocus === 'cancel' || (current.options.defaultFocus === undefined && isDanger);
    const timer = setTimeout(() => (focusCancel ? cancelBtnRef : okBtnRef).current?.focus(), 0);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [current, finish]);

  // Dọn dẹp nếu provider unmount
  useEffect(() => {
    return () => {
      for (const req of queueRef.current) req.resolve(false);
      queueRef.current = [];
    };
  }, [showNext]);

  const title = current?.options.title || t('common.confirmTitle');
  const confirmText = current?.options.confirmText || t('common.confirm');
  const cancelText = current?.options.cancelText || t('common.cancel');
  const danger = current?.options.danger ?? true;

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {current && (
        <div
          data-testid="confirm-dialog"
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          onClick={() => finish(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-slate-900 shadow-2xl overflow-hidden animate-fade-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-4">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                    danger ? 'bg-rose-500/15 text-rose-400' : 'bg-emerald-500/15 text-emerald-400'
                  }`}
                >
                  <AlertTriangle className="h-4 w-4" />
                </div>
                <h3 className="text-sm font-semibold text-white truncate">{title}</h3>
              </div>
              <button
                type="button"
                onClick={() => finish(false)}
                title={t('common.close')}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-white/[0.06] hover:text-white transition"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="px-5 py-4 text-sm text-slate-300 leading-relaxed whitespace-pre-line">
              {current.options.message}
            </div>

            <div className="flex items-center justify-end gap-2.5 border-t border-white/[0.06] px-5 py-3.5 bg-white/[0.01]">
              <button
                ref={cancelBtnRef}
                type="button"
                data-testid="confirm-dialog-cancel"
                onClick={() => finish(false)}
                className="h-9 rounded-xl border border-white/[0.08] bg-white/[0.03] px-4 text-xs font-medium text-slate-200 hover:bg-white/[0.07] transition whitespace-nowrap"
              >
                {cancelText}
              </button>
              <button
                ref={okBtnRef}
                type="button"
                data-testid="confirm-dialog-ok"
                onClick={() => finish(true)}
                className={
                  danger
                    ? 'h-9 rounded-xl border border-rose-500/25 bg-rose-500/10 px-4 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 transition whitespace-nowrap'
                    : 'h-9 rounded-xl bg-emerald-500 px-4 text-xs font-semibold text-emerald-950 hover:bg-emerald-400 transition whitespace-nowrap'
                }
              >
                {confirmText}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  if (!ctx) {
    throw new Error('useConfirm must be used inside ConfirmProvider');
  }
  return ctx;
}
